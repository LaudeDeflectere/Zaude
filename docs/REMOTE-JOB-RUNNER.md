# Zaude remote job packets & durable Tranklena runner

Zaude can hand a job to any connected remote machine as a **self-contained job packet**, execute it
on that machine, stream the same events the UI always gets, download outputs progressively, and
download final results into the normal local folders. The laptop may sleep, lose network, or close
its lid while the job runs; the remote machine keeps working and Zaude resumes automatically.

## Connected machines

`~/.config/zaude/remote-runner.json` may list any number of connected agents:

```json
{
  "enabled": true,
  "poll_wait_sec": 20,
  "machines": [
    {
      "id": "tranklena",
      "name": "Tranklena RTX 3090",
      "url": "http://tranklena:8799",
      "token": "<runner token>",
      "priority": 100,
      "enabled": true,
      "capabilities": ["mannimmate","zidf","zaude_task","packet","node","python","comfy","ffmpeg"]
    }
  ]
}
```

The older single-machine `{ "url": ..., "token": ... }` form still works and is treated as a legacy
agent with `mannimmate`, `zidf`, and `comfy` capabilities. Environment overrides still work:
`ZAUDE_REMOTE_RUNNER_URL`, `ZAUDE_REMOTE_RUNNER_TOKEN`, `ZAUDE_REMOTE_RUNNER_DISABLE=1`.

For every remote job Zaude probes each machine's `GET /health` (capabilities, protocol version),
filters to online machines that advertise all required capabilities, and prefers the requested
`machineId` then highest priority. If a capable machine is temporarily offline the selected machine
is kept and uploads/polling retry with backoff forever (durable behavior); job records store the
selected machine URL/id so a resumed job goes back to the right machine.

## Packet kinds (agent `server.py`)

All endpoints require `Authorization: Bearer <token>` except `/health`.

| Kind | Purpose | Payload |
|---|---|---|
| `mannimmate` | AI Studio / Mannimmate CLI jobs (text-render, RefMod, restyle/render, coverage, voice/refine/upscale modes) | `args` with `{{file:key}}` and `{{out_dir}}`, uploaded files |
| `zidf` | Multi-Shot `.zidf` storyboard/render | `.zidf` upload + args placeholders; URL forced to box ComfyUI |
| `zaude_task` | Any Zaude Node/Python runner handler | `task` object + uploaded input files; agent writes resolved `task.json` and runs `zaude_task_worker.cjs` |
| `packet` | Generic future script packet | `runtime: "node"|"python"`, `args` with placeholders, files |

Placeholders substituted by the agent, recursively inside `args` and `task`:
`{{file:<key>}}`, `{{out_dir}}`, `{{job_dir}}`, `{{preview_dir}}`, `{{comfy_url}}`, `{{core_dir}}`.
Every file is uploaded first to `/uploads/<job_id>/<key>?name=...` with a SHA-256 header and
verified by the agent; `POST /jobs` is idempotent by job id. The agent executes one job at a time,
persists `job.json`, `events.jsonl`, `stdout.log`, `stderr.log`, previews, result JSON, and outputs
under `data/jobs/<id>/`.

## Universal task packet (`zaude_task`)

`electron/tranklena-runner.cjs#runNodeTask` builds a packet from a handler name plus request/options.
It recursively finds all existing local file paths in the request/options, uploads each once, and
replaces it with a `{{file:key}}` placeholder. RefMod names (`refmods` etc.) are left untouched so the
GPU machine's installed RefMod library is used. Uploaded files + task JSON are all the worker needs.

On the GPU machine `zaude-core/electron/zaude_task_worker.cjs` loads the matching Zaude runner module
from the installed Zaude core and calls it with remote `outDir`, `previewDir`, `jobId`, and an event
callback. Events are streamed as `@@ZAUDE@@<json>`, preview frames arrive through the normal preview
channel, and final results are written to `result.json`. Zaude maps all remote output paths back to
local paths after downloading, so existing UI code receives the same event/result shapes as a local run.

Supported handlers today:
- `frame-to-frame` (FL2V first/last frame)
- `combat` (combat multi-LoRA/custom sampler graph)
- `upscale-esrgan`, `upscale-seedvr2`
- `lipsync` (LatentSync/MuseTalk)
- `krea2-generate` (Krea 2 image generation CLI on the worker)
- `refmods-build`, `refmods-location`
- `probe` (self-test packet; no GPU required)

Adding a handler is a small switch case in `zaude_task_worker.cjs` (and passing `onEvent` through),
then calling `tranklenaRunner.runNodeTask({ handler, request, outDir, previewDir, jobId, onEvent })`.
New connected machines only need the service + `zaude-core/electron` copy installed once; each job's
packet carries its own inputs and task data.

With the new client, AI Studio jobs route through Mannimmate packets, quick T2V through Mannimmate,
Multi-Shot renders through ZIDF, and FL2V / Combat / upscales / LipSync / Krea2 / RefMod building
through `zaude_task`. Local editing, Modal cloud jobs, the local 2070 worker, and local-only audio
tools remain on their explicit backends (they are not Tranklena GPU jobs).

## Periodic downloads (same as local runs)

- Agent exposes `GET /jobs/<id>/outputs` returning live files under the job output folder with
  size/mtime. Zaude calls it every ~8 seconds while a job runs; files are downloaded only after
  their size/mtime is stable on two polls, written atomically (`.part` + rename), and skipped at
  final collection when the local size already matches. This gives live take/output visibility for
  any packet kind.
- ZIDF also has a fallback live sync against older agents without `/outputs`: it fetches
  `<tier>/render_log.jsonl` and each `status:"ok"` take with SHA-256 verification while rendering.
  The active CheatSkill render uses this fallback because it started on the pre-v2 service; its
  completed takes appear in the local output folder as they finish.
- Previews continue through `/jobs/<id>/preview` (latest frame) and are written to Zaude's preview
  folder with the same `preview` events.
- On final completion every output is collected (existing same-size files skipped) and result paths
  are remapped to local paths. Pending jobs are journaled in `~/.config/zaude/remote-jobs.json`;
  `resumePending()` reconnects after restart and downloads results for jobs finished while away.

## Agent status / deployment

- Legacy active-job agent (still finishing the long CheatSkill render): port `8798`, root
  `E:\AI-Workspace\Zaude-Remote\data`, task `ZaudeRemoteRunner`.
- Protocol v2 agent (current default for new jobs, periodic outputs, capabilities, `zaude_task`):
  port `8799`, root `E:\AI-Workspace\Zaude-Remote\data-v2`, task `ZaudeRemoteRunnerV2`.
  Installed at `E:\AI-Workspace\Zaude-Remote\` with `config-v2.json`, `start_server_v2.bat`,
  `zaude-core/electron/` and the patched Mannimmate + ZIDF runtimes. Uses `zaude-voice` venv
  Python, Node 22 (`hermes\node\node.exe`), ffmpeg, and ComfyUI `127.0.0.1:8190`.
- Firewall rules `ZaudeRemoteRunner8798`/`8799` allow tailnet access on ports 8798/8799.
- Repo files: `remote/tranklena-runner/{server.py,zaude_task_worker.cjs,start_server.bat,start_server_v2.bat,config*.json,install_remote.ps1,mannimmate_overrides/}`.
