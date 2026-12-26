// Desktop shell for Zaude. Starts a tiny local server for the editor files and opens them in a window.
// A local server is used because browsers refuse ES module scripts loaded from file:// URLs.
const { app, BrowserWindow, shell, ipcMain, dialog, session } = require('electron');

// Identify Zaude as its own audio client in PipeWire/PulseAudio (avoids inheriting
// a stale/low saved stream volume for generic "Chromium" in WirePlumber).
app.setName('Zaude');
if (!process.env.PULSE_PROP) process.env.PULSE_PROP = 'application.name=Zaude';

// Enable hardware GPU rasterization and WebGL while capping the JS heap on 16 GB laptops.
// (Linux VA-API zero-copy decode and forced NVIDIA EGL/Vulkan X11 flags are omitted because
// hybrid Intel-display + NVIDIA-offload Wayland laptops fail to map windows or crash eglCreateImage;
// FFmpeg NVENC and local ComfyUI CUDA automatically run directly on the RTX GPU.)
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=1536');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const remote = require('./remote-analysis.cjs');
const media = require('./media.cjs');
const project = require('./project.cjs');
const waveform = require('./waveform.cjs');
const beats = require('./beats.cjs');
const zdFormat = require('./zd-format.cjs');
const touchpad = require('./touchpad.cjs');
const tipsStore = require('./tips.cjs');
const promptAdvancer = require('./prompt-advancer.cjs');
const shotComposer = require('./shot-composer.cjs');
const scriptParser = require('./script-parser.cjs');
const roomAcoustics = require('./room-acoustics.cjs');
const voiceSpace = require('./voice-space.cjs');
const lipsync = require('./lipsync.cjs');
const videoAnalyzer = require('./video-analyzer.cjs');
const videoOutpaint = require('./video-outpaint.cjs');
const qualityShowcase = require('./quality-showcase.cjs');
const projectScriptExport = require('./project-script-export.cjs');
const shotMemory = require('./shot-memory.cjs');
const shotCritic = require('./shot-critic.cjs');
const testingRunner = require('./testing-runner.cjs');
const combatMemory = require('./combat-memory.cjs');
const combatRunner = require('./combat-runner.cjs');
const combatAgent = require('./combat-agent.cjs');
const storyArchitect = require('./story-architect.cjs');
const agentFeedback = require('./agent-feedback.cjs');
const { createGpuSpooler } = require('./gpu-spooler.cjs');
const layeredMemory = require('./layered-memory.cjs');
const xvasynth = require('./xvasynth.cjs');
const audioTts = require('./audio-tts.cjs');
const castVoice = require('./cast-voice.cjs');
const music = require('./music.cjs');
const maskTool = require('./mask.cjs');
const krea2 = require('./krea2.cjs');
const multishot = require('./multishot.cjs');
const refmodPack = require('./refmod-pack.cjs');
const { createGenerationRecorder } = require('./generation-log.cjs');
const { prepareDialogueShot, startDialogueRender } = require('./dialogue-render.cjs');
const dialogueTranscriber = require('./dialogue-transcriber.cjs');
const { renderLightingReference } = require('./lighting-reference.cjs');
const agentOnboarding = require('./agent-onboarding.cjs');
const aiChat = require('./ai-chat.cjs');
const { createCircle } = require('./claude-circle.cjs');
const render = require('./render.cjs');
const choreo = require('./choreo.cjs');
const updater = require('./updater.cjs');
const { spawn } = require('node:child_process');
const mediaHandler = media.createMediaHandler(() => mediaRoots());
let serverPort = 0;
const bridgeToken = crypto.randomBytes(16).toString('hex');
const bridgeOnboarding = agentOnboarding.createOnboarding();
const pendingBridge = new Map(); // reqId -> { resolve, timer }
let activeChat = null;

const bridgeFile = () => path.join(app.getPath('userData'), 'bridge.json');
const tipsFile = () => path.join(app.getPath('userData'), 'ai-tips.json');
const promptDbFile = () => path.join(app.getPath('userData'), 'prompt-db.json');
const mcpServerPath = () => path.join(__dirname, 'mcp-server.cjs');

function broadcastTips() {
  const tips = tipsStore.loadTips(tipsFile());
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send('tips:updated', tips);
  }
  return tips;
}

function broadcastCombatEvent(payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send('combat:event', payload);
  }
}

function askRenderer(channel, payload, timeoutMs = 10000) {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (!win || win.webContents.isDestroyed()) {
    return Promise.resolve({ ok: false, error: 'No open Zaude editor window.' });
  }
  const reqId = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingBridge.delete(reqId);
      resolve({ ok: false, error: 'Zaude editor did not respond in time.' });
    }, timeoutMs);
    pendingBridge.set(reqId, { resolve, timer });
    win.webContents.send(channel, { reqId, payload });
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 2 * 1024 * 1024) reject(new Error('Body too large')); });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

async function handleApiRequest(req, res) {
  const sendJson = (status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  if (req.headers['x-zaude-token'] !== bridgeToken) {
    return sendJson(401, { ok: false, error: 'Unauthorized' });
  }
  const urlObj = new URL(req.url, 'http://127.0.0.1');
  const pathname = urlObj.pathname;
  // Older handlers below still use the pre-rename names; keep both working.
  const readBody = () => readJsonBody(req);
  try {
    if (req.method === 'GET' && pathname === '/api/agent/guide') {
      return sendJson(200, bridgeOnboarding.read());
    }
    if (req.method === 'POST' && pathname === '/api/agent/acknowledge') {
      const body = await readBody();
      const result = bridgeOnboarding.acknowledge(body);
      return sendJson(result.ok ? 200 : 403, result);
    }
    if (!bridgeOnboarding.allows(req.headers['x-zaude-agent-session'])) {
      return sendJson(403, agentOnboarding.required);
    }
    if (req.method === 'GET' && pathname === '/api/state') {
      return sendJson(200, await askRenderer('bridge:getState', {}));
    }
    if (req.method === 'POST' && pathname === '/api/tool') {
      const body = await readJsonBody(req);
      // analysing a song and labelling clips takes minutes the first time
      return sendJson(200, await askRenderer('bridge:execTool', body, body.tool === 'zaude_choreo_edit' ? 900000 : 14000));
    }
    if (req.method === 'GET' && pathname === '/api/tips') {
      return sendJson(200, { ok: true, tips: tipsStore.loadTips(tipsFile()) });
    }
    if (req.method === 'POST' && pathname === '/api/tips') {
      const body = await readJsonBody(req);
      const added = tipsStore.addTip(tipsFile(), body);
      if (added.ok) broadcastTips();
      return sendJson(added.ok ? 200 : 400, added);
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/tips/')) {
      const id = decodeURIComponent(pathname.slice('/api/tips/'.length));
      const resDel = tipsStore.removeTip(tipsFile(), id);
      broadcastTips();
      return sendJson(200, resDel);
    }
    if (req.method === 'GET' && pathname === '/api/combat/memory') {
      const mem = combatMemory.loadCombatMemory();
      return sendJson(200, { ok: true, memory: mem, promptBlock: combatMemory.formatCombatMemoryForPrompt() });
    }
    if (req.method === 'GET' && pathname === '/api/combat/presets') {
      const mem = combatMemory.loadCombatMemory();
      return sendJson(200, { ok: true, methods: mem.methods, loras: mem.loras });
    }
    if (req.method === 'GET' && pathname === '/api/story/questions') {
      let availableRefmods = [];
      try {
        const refDir = refmodsRoot();
        if (fs.existsSync(refDir)) availableRefmods = fs.readdirSync(refDir).filter((f) => !f.startsWith('.')).sort();
      } catch { /* ignore */ }
      return sendJson(200, storyArchitect.getContinuityQuestionnaire({ availableRefmods }));
    }
    if (req.method === 'POST' && pathname === '/api/story/validate') {
      const body = await readBody();
      let storyObj = body.story || body;
      if (body.storyPath && fs.existsSync(body.storyPath)) {
        storyObj = JSON.parse(fs.readFileSync(body.storyPath, 'utf8'));
      }
      return sendJson(200, storyArchitect.validateDetailedStory(storyObj));
    }
    if (req.method === 'POST' && pathname === '/api/story/compile') {
      const body = await readBody();
      let storyObj = body.story || body;
      if (body.storyPath && fs.existsSync(body.storyPath)) {
        storyObj = JSON.parse(fs.readFileSync(body.storyPath, 'utf8'));
      }
      const resCompile = await storyArchitect.compileStory(storyObj, { outputPath: body.outputPath || '' });
      return sendJson(resCompile.ok ? 200 : 400, resCompile);
    }
    if (req.method === 'POST' && pathname === '/api/story/queue') {
      const body = await readBody();
      if (typeof enqueueExternalShot !== 'function') {
        return sendJson(503, { ok: false, error: 'Zaude render queue is not initialized yet.' });
      }
      let rawMd = String(body.markdown || '');
      if (!rawMd && body.scriptPath) {
        if (!fs.existsSync(body.scriptPath)) {
          return sendJson(404, { ok: false, error: `Script file not found: ${body.scriptPath}` });
        }
        rawMd = fs.readFileSync(body.scriptPath, 'utf8');
      }
      if (!rawMd.trim()) return sendJson(400, { ok: false, error: 'Provide scriptPath or markdown to queue.' });
      const parsed = scriptParser.parseMultiShotScript(rawMd);
      if (!parsed.ok || !parsed.shots.length) {
        return sendJson(400, { ok: false, error: parsed.error || 'Could not parse script shots.' });
      }
      const wantedNums = Array.isArray(body.shotNumbers) && body.shotNumbers.length
        ? new Set(body.shotNumbers.map(Number))
        : null;
      const queued = [];
      let prev = null;
      for (const shot of parsed.shots) {
        if (wantedNums && !wantedNums.has(Number(shot.shotNumber))) continue;
        const reqObj = {
          backend: body.backend || (shot.engine === 'local' ? 'local' : (shot.engine === 'modal' ? 'modal' : 'remote')),
          mode: shot.mode || (shot.refmods.length ? 'refmod' : 'text-render'),
          refmodMode: shot.refmodMode || 'generate',
          prompt: shot.prompt,
          refmods: shot.refmods,
          locationRefMod: shot.locationRefMod || '',
          backgroundImage: shot.backgroundImage || '',
          seconds: shot.seconds || 5,
          quality: String(shot.resolution || 640),
          fps: shot.fps || 24,
          steps: shot.steps || undefined,
          aspect: shot.aspect || '16:9',
          seed: shot.seed ?? undefined,
          roomAcoustics: shot.roomAcoustics || '',
          shotNumber: shot.shotNumber,
          dryRun: Boolean(body.dryRun),
        };
        if (reqObj.refmodMode === 'continue' && prev && prev.shotNumber === shot.shotNumber - 1) {
          reqObj.continuationFrom = prev.id;
        }
        const storyKey = body.scriptPath ? path.basename(body.scriptPath) : `story_${Date.now()}`;
        const enq = (gpuSpooler && !body.bypassSpooler)
          ? gpuSpooler.enqueue(reqObj, { storyKey, shotNumber: shot.shotNumber })
          : enqueueExternalShot(reqObj);
        if (enq && enq.ok) {
          const jid = enq.jobId || enq.id;
          prev = { shotNumber: shot.shotNumber, id: jid };
          queued.push({
            shotNumber: shot.shotNumber,
            summary: shot.summary,
            id: jid,
            status: enq.status || 'queued',
            waitlistPosition: enq.waitlistPosition || enq.queuePos || null,
            refmods: shot.refmods.map((r) => r.name),
          });
        }
      }
      return sendJson(200, {
        ok: true,
        queuedCount: queued.length,
        totalShots: parsed.shots.length,
        gpuStatus: gpuSpooler ? gpuSpooler.getStatus() : null,
        queued,
      });
    }
    if (req.method === 'POST' && pathname === '/api/ai/generate') {
      const body = await readBody();
      if (typeof enqueueExternalShot !== 'function') {
        return sendJson(503, { ok: false, error: 'Zaude render queue is not initialized yet.' });
      }
      if (!body || !String(body.prompt || '').trim()) {
        return sendJson(400, { ok: false, error: 'Provide a prompt to generate.' });
      }
      if (gpuSpooler && !body.bypassSpooler) {
        return sendJson(200, gpuSpooler.enqueue(body, { storyKey: body.storyKey || '', shotNumber: body.shotNumber || null }));
      }
      return sendJson(200, enqueueExternalShot(body));
    }
    if (req.method === 'GET' && pathname === '/api/ai/queue') {
      return sendJson(200, {
        ok: true,
        active: activeJob ? { id: activeJob.id, backend: activeJob.backend || 'remote', estSec: activeJob.estSec || null, remainingEta: activeJob.remainingEta ?? null } : null,
        queuedCount: typeof getQueueSnapshot === 'function' ? getQueueSnapshot().length : 0,
        queue: typeof getQueueSnapshot === 'function' ? getQueueSnapshot() : [],
      });
    }
    if (req.method === 'POST' && pathname === '/api/ai/cancel') {
      const body = await readBody();
      if (typeof cancelExternalJob !== 'function') {
        return sendJson(503, { ok: false, error: 'Render queue not initialized.' });
      }
      return sendJson(200, cancelExternalJob(body && body.id ? String(body.id) : ''));
    }
    if (req.method === 'GET' && pathname === '/api/feedback') {
      const status = urlObj.searchParams.get('status') || 'all';
      return sendJson(200, agentFeedback.listFeedback({ status }));
    }
    if (req.method === 'POST' && pathname === '/api/feedback') {
      const body = await readBody();
      return sendJson(200, agentFeedback.addFeedback(body || {}));
    }
    if (req.method === 'GET' && pathname === '/api/memory/index') {
      return sendJson(200, layeredMemory.getMemoryIndex());
    }
    if (req.method === 'GET' && pathname === '/api/memory/category') {
      const cat = urlObj.searchParams.get('name') || '';
      return sendJson(200, layeredMemory.getMemoryCategory(cat));
    }
    if (req.method === 'POST' && pathname === '/api/memory/goal') {
      const body = await readBody();
      return sendJson(200, layeredMemory.getGoalGuide(body || {}));
    }
    if (req.method === 'GET' && pathname === '/api/gpu/status') {
      if (!gpuSpooler) return sendJson(503, { ok: false, error: 'GPU spooler not initialized.' });
      return sendJson(200, gpuSpooler.getStatus());
    }
    if (req.method === 'POST' && pathname === '/api/gpu/control') {
      const body = await readBody();
      if (!gpuSpooler) return sendJson(503, { ok: false, error: 'GPU spooler not initialized.' });
      const act = String((body && body.action) || '').toLowerCase();
      if (act === 'pause') return sendJson(200, gpuSpooler.pause());
      if (act === 'resume') return sendJson(200, gpuSpooler.resume({ forceNow: Boolean(body.forceNow) }));
      if (act === 'claim_user') return sendJson(200, gpuSpooler.claimGpuForUser(body.reason || 'User took over GPU'));
      if (act === 'release_user') return sendJson(200, gpuSpooler.releaseGpuFromUser({ startImmediately: Boolean(body.startImmediately) }));
      if (act === 'cancel_job') return sendJson(200, gpuSpooler.cancelJob(body.jobId || ''));
      if (act === 'retry_job') return sendJson(200, gpuSpooler.retryJob(body.jobId || ''));
      if (act === 'set_idle_minutes') return sendJson(200, gpuSpooler.setIdleMinutes(body.idleMinutes));
      return sendJson(400, { ok: false, error: `Unknown GPU control action: ${act}` });
    }
    if (req.method === 'GET' && pathname === '/api/latents') {
      const parsedUrl = new URL(req.url || '/api/latents', 'http://127.0.0.1');
      const query = String(parsedUrl.searchParams.get('query') || '').toLowerCase();
      const map = latentsLib.loadLatentNames ? latentsLib.loadLatentNames(latentNamesFile()) : {};
      const items = Object.entries(map || {}).map(([latentPath, label]) => ({
        path: latentPath,
        label: String(label || path.basename(latentPath)),
        exists: fs.existsSync(latentPath),
      })).filter((it) => !query || `${it.label} ${it.path}`.toLowerCase().includes(query));
      return sendJson(200, { ok: true, count: items.length, latents: items.slice(0, 60) });
    }
    return sendJson(404, { ok: false, error: 'Unknown API route' });
  } catch (err) {
    return sendJson(500, { ok: false, error: err.message || String(err) });
  }
}

const ROOT = path.join(__dirname, '..');
const ALLOWED = /^(index\.html|styles\.css|src\/.+\.(?:js|json)|assets\/.+\.(?:png|jpe?g|webp|gif|svg|mp4|webm))$/i;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/api/')) return handleApiRequest(req, res);
      if (req.url.startsWith('/media/')) return mediaHandler(req, res);
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
      if (rel.includes('..') || !ALLOWED.test(rel)) {
        res.writeHead(404);
        return res.end('Not found');
      }
      fs.readFile(path.join(ROOT, rel), (err, data) => {
        if (err) {
          res.writeHead(404);
          return res.end('Not found');
        }
        const ext = path.extname(rel).toLowerCase();
        res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// ---------- remote machines ----------
// Saved in the app's data folder as JSON. Each machine keeps its last analysis report,
// so the app knows its capabilities on the next start without connecting again.

const storeFile = () => path.join(app.getPath('userData'), 'remote-machines.json');

function loadMachines() {
  try {
    const data = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
    return Array.isArray(data.machines) ? data.machines : [];
  } catch {
    return [];
  }
}

function saveMachines(machines) {
  fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
  const tmp = storeFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, machines }, null, 2));
  fs.renameSync(tmp, storeFile());
}

function registerRemoteHandlers() {
  ipcMain.handle('remote:list', () => loadMachines());

  ipcMain.handle('remote:add', (_e, input) => {
    const checked = remote.validateMachineInput(input);
    if (!checked.ok) return checked;
    const machine = { id: crypto.randomUUID(), ...checked.value, report: null, analyzedAt: null, lastError: null };
    const machines = loadMachines();
    machines.push(machine);
    saveMachines(machines);
    return { ok: true, machine };
  });

  ipcMain.handle('remote:remove', (_e, id) => {
    const machines = loadMachines().filter((m) => m.id !== id);
    saveMachines(machines);
    return { ok: true, machines };
  });

  // Runs the analysis again. Used for the first analysis and for Reconfigure.
  ipcMain.handle('remote:analyze', async (_e, id) => {
    const machines = loadMachines();
    const machine = machines.find((m) => m.id === id);
    if (!machine) return { ok: false, error: 'That machine is no longer saved.' };
    const result = await remote.runAnalysis(machine);
    if (result.ok) {
      machine.report = result.report;
      machine.analyzedAt = new Date().toISOString();
      machine.lastError = null;
    } else {
      machine.lastError = { message: result.error, at: new Date().toISOString() };
    }
    saveMachines(machines);
    return { ok: result.ok, machine, error: result.ok ? null : result.error };
  });
}

async function createWindow() {
  const server = await startServer();
  const { port } = server.address();
  serverPort = port;
  try {
    fs.mkdirSync(path.dirname(bridgeFile()), { recursive: true });
    fs.writeFileSync(bridgeFile(), JSON.stringify({
      port,
      token: bridgeToken,
      pid: process.pid,
      mcpServerPath: mcpServerPath(),
      updatedAt: new Date().toISOString(),
    }, null, 2), { mode: 0o600 });
  } catch { /* ignore */ }

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    resizable: true,
    title: 'Zaude',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: '#121218',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  const localOrigin = `http://127.0.0.1:${port}`;
  const isLocalMediaOrigin = (origin) => typeof origin === 'string' && (origin === localOrigin || origin.startsWith(`${localOrigin}/`));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const reqOrigin = (details && (details.requestingUrl || details.securityOrigin)) || '';
    if ((permission === 'media' || permission === 'audioCapture') && (!reqOrigin || isLocalMediaOrigin(reqOrigin))) {
      return callback(true);
    }
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if ((permission === 'media' || permission === 'audioCapture') && (!requestingOrigin || isLocalMediaOrigin(requestingOrigin))) {
      return true;
    }
    return false;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => server.close());
  await win.loadURL(`http://127.0.0.1:${port}/`);
}

// ---------- AI: text to video ----------
// One render at a time, since the GPU runs one job. Progress goes to the window as "ai:job" events.
const audioRecording = require('./audio-recording.cjs');
const textToVideo = require('./text-to-video.cjs');
const mannimmate = require('./mannimmate.cjs');
const tranklenaRunner = require('./tranklena-runner.cjs');
const directGpu = require('./direct-gpu.cjs');
const shotRecipes = require('./shot-recipes.cjs');
const shotFinish = require('./shot-finish.cjs');

// Durable Tranklena job execution: upload the job and inputs to the runner on tranklena,
// let it execute there, and follow/download results. Falls back to the local CLI when the
// remote runner is not configured (or in tests).
function runMannimmateJob(opts) {
  if (tranklenaRunner.enabled()) return queueOrDirect(opts, () => tranklenaRunner.runMannimmateJob(opts), () => mannimmate['runJob'](opts));
  return mannimmate['runJob'](opts);
}
function runTextToVideoJob(opts) {
  if (tranklenaRunner.enabled()) return queueOrDirect(opts, () => tranklenaRunner.runTextToVideo(opts), () => textToVideo.runTextToVideo(opts));
  return textToVideo.runTextToVideo(opts);
}
// Through the queue on tranklena, or straight to ComfyUI while that queue is switched off.
function queueOrDirect(opts, viaRunner, direct) {
  return directGpu.route({ runnerUrls: tranklenaRunner.loadRunnerConfig().machines.map((m) => m.url), comfyUrl: require('./comfy-live.cjs').comfyBaseUrl(), viaRunner, direct, onEvent: opts.onEvent });
}
function remoteNodeEnabled() {
  return tranklenaRunner.enabled(['zaude_task', 'node', 'comfy']);
}
function runRemoteNodeTask(opts, direct) {
  const viaRunner = () => tranklenaRunner.runNodeTask({ ...opts, requirements: opts.requirements || ['zaude_task', 'node', 'comfy'] });
  return direct ? queueOrDirect(opts, viaRunner, direct) : viaRunner();
}
const refmodsLib = require('./refmods.cjs');
const frameToFrame = require('./frame-to-frame.cjs');
const localRunner = require('./local-runner.cjs');
const workerClient = require('./worker-client.cjs');
const workerRouter = require('./worker-router.cjs');
const workerRunner = require('./worker-runner.cjs');
const localProbe = require('./local-probe.cjs');
const modalRunner = require('./modal-runner.cjs');
const upscaleLib = require('./upscale.cjs');
const denoUpscaleLib = require('./deno-upscale.cjs');
const latentsLib = require('./latents.cjs');
const systemAdvisor = require('./system-advisor.cjs');
const os = require('node:os');

const refmodsRoot = () => path.join(ROOT, 'refmods');
const previewRoot = () => path.join(app.getPath('userData'), 'ai-previews');
const latentNamesFile = () => path.join(app.getPath('userData'), 'latent-names.json');
const pickedMediaDirs = new Set();
const multishotMediaDirs = new Set();
const mediaUrlFor = (filePath) => (filePath && serverPort
  ? `http://127.0.0.1:${serverPort}/media/${media.encodeMediaPath(filePath)}`
  : null);

const settingsFile = () => path.join(app.getPath('userData'), 'zaude-settings.json');
const workersFile = () => path.join(path.dirname(settingsFile()), 'workers.json');
const workerSettings = () => workerClient.loadWorkersConfig(workersFile());
const sanitizeWorker = (w) => ({
  id: w.id, name: w.name, gpu_label: w.gpu_label || '', url: w.url, enabled: w.enabled,
  priority: w.priority, kind: w.kind || 'h3-worker', token_file: w.token_file || '',
  token_set: Boolean(workerClient.resolveToken(w)), notes: w.notes || '',
});
const defaultMannimmateDir = () => path.join(os.homedir(), 'Documents', 'MeineProgramme', 'mannimmate');
const defaultOutDir = () => path.join(os.homedir(), 'Videos', 'Zaude');
const musicPython = () => {
  const relative = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python';
  const local = path.join(ROOT, '.venv-music', relative);
  const dataRoot = process.platform === 'win32' ? app.getPath('userData')
    : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'zaude');
  const installed = path.join(dataRoot, 'music-venv', relative);
  return [local, installed].find((candidate) => fs.existsSync(candidate)) || loadSettings().python;
};

function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {
    saved = {};
  }
  return {
    mannimmateDir: saved.mannimmateDir || defaultMannimmateDir(),
    python: saved.python || (process.platform === 'win32' ? 'python' : 'python3'),
    outDir: saved.outDir || defaultOutDir(),
    projectFolders: Array.isArray(saved.projectFolders) ? saved.projectFolders : [],
    importedMediaDirs: Array.isArray(saved.importedMediaDirs) ? saved.importedMediaDirs.filter((d) => typeof d === 'string') : [],
    modalEndpoint: String(saved.modalEndpoint || '').trim(),
    modalGpu: String(saved.modalGpu || 'auto').trim() || 'auto',
    modalToken: String(saved.modalToken || '').trim(),
  };
}

function saveSettings(next) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2));
}

let activeJob = null; // { id, cancel, estSec }
let enqueueExternalShot = null;
let getQueueSnapshot = null;
let cancelExternalJob = null;
let gpuSpooler = null;
const jobQueue = [];  // queued Mannimmate jobs: [{ id, input, settings, sender, estSec }]
const zdSessionDirs = new Set();

// Folders the editor may play media from: the Zaude output folder, Mannimmate's default output,
// RefMod preview folders, live AI previews, picked input image/video folders, opened project folders, and unpacked .zd sessions.
function mediaRoots() {
  const s = loadSettings();
  return [
    s.outDir,
    path.join(os.homedir(), 'Videos', 'Mannimmate'),
    refmodsRoot(),
    previewRoot(),
    ...pickedMediaDirs,
    ...multishotMediaDirs,
    ...projectFolders(),
    ...(s.importedMediaDirs || []),
    ...zdSessionDirs,
    krea2.defaultOutDir(),
    ...krea2PickedDirs,
    voiceSpaceCacheDir(),
  ];
}

// Processed Voice Space copies the timeline plays (see voice-space-proxy.cjs).
const { createVoiceConverter, levelVoice } = require('./voice-convert.cjs');
const { importVoice, copyCharacters, voiceTarget } = require('./characters.cjs');
const voiceConverter = createVoiceConverter();
app.on('will-quit', () => voiceConverter.stop());
const voiceSpaceCacheDir = () => path.join(app.getPath('userData'), 'voice-space-cache');
let voiceSpaceProxies = null;

// Folders of images the user picked as Krea 2 init/style references (so the panel can preview them).
const krea2PickedDirs = [];

function projectFolders() {
  return loadSettings().projectFolders || [];
}

function registerAiHandlers() {
  ipcMain.handle('music:download', async (_event, url) => {
    return music.download(url, path.join(loadSettings().outDir, 'music'));
  });
  ipcMain.handle('music:search', async (_event, query) => music.search(query));
  ipcMain.handle('music:checkSpotify', async (_event, input) => music.checkSpotify(input || {}));
  ipcMain.handle('music:pickLocalAudio', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const picked = await dialog.showOpenDialog(win, {
      title: 'Import Local Music File to Sync',
      properties: ['openFile'],
      filters: [{ name: 'Audio Files', extensions: ['wav', 'mp3', 'flac', 'm4a', 'ogg', 'aac', 'opus'] }],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, canceled: true };
    const chosen = picked.filePaths[0];
    pickedMediaDirs.add(path.dirname(chosen));
    const info = await project.probeFile(chosen);
    return { ok: true, path: chosen, name: path.basename(chosen), dur: info?.duration || 0 };
  });
  ipcMain.handle('music:openExternal', async (_event, url) => {
    if (!music.isAllowedMusicExternalUrl(url)) return { ok: false, error: 'Unsupported external music link.' };
    await shell.openExternal(url);
    return { ok: true };
  });
  ipcMain.handle('music:recognize', async (_event, videoPath, opts) => {
    if (!media.isAllowedMedia(videoPath, mediaRoots()) || project.kindOf(videoPath) !== 'video') {
      return { ok: false, error: 'Select a video from an open project first.' };
    }
    return music.recognize(videoPath, musicPython(), opts);
  });
  ipcMain.handle('music:align', async (_event, videoPath, audioPath, opts) => {
    if (!media.isAllowedMedia(videoPath, mediaRoots()) || !media.isAllowedMedia(audioPath, mediaRoots()) ||
        project.kindOf(videoPath) !== 'video' || project.kindOf(audioPath) !== 'audio') {
      return { ok: false, error: 'Select video and music files in Zaude first.' };
    }
    return music.align(videoPath, audioPath, musicPython(), opts);
  });
  const recordGeneration = createGenerationRecorder(path.join(app.getPath('userData'), 'generation-history.jsonl'));

  function beginGenerationRecord(jobId, request) {
    const started = Date.now();
    const recordedStart = recordGeneration({ event: 'start', jobId, request });
    return (result) => recordedStart.then(() => recordGeneration({
      event: 'end', jobId, request, result, durationMs: Date.now() - started,
    })).then(() => result);
  }

  function logJob(jobId, request, start) {
    const finish = beginGenerationRecord(jobId, request);
    let runner;
    try {
      runner = start();
    } catch {
      runner = {
        promise: Promise.resolve({ ok: false, error: 'The renderer could not start.' }),
        cancel() {},
      };
    }
    const promise = runner.promise.catch(() => ({ ok: false, error: 'The renderer failed unexpectedly.' })).then(finish);
    return { promise, cancel: () => runner.cancel() };
  }

  ipcMain.handle('ai:settings:get', () => loadSettings());

  ipcMain.handle('ai:settings:set', (_e, input) => {
    const current = loadSettings();
    const mannimmateDir = String((input && input.mannimmateDir) || '').trim() || current.mannimmateDir;
    const outDir = String((input && input.outDir) || '').trim() || current.outDir;
    const next = { ...current, mannimmateDir, outDir };
    saveSettings(next);
    return { ok: true, settings: next };
  });

  ipcMain.handle('ai:textToVideo:start', (event, input) => {
    if (activeJob) return { ok: false, error: 'A render is already running. Wait for it or cancel it.' };
    const checked = textToVideo.validateRequest(input);
    if (!checked.ok) return checked;

    const settings = loadSettings();
    const id = crypto.randomUUID();
    const send = (payload) => {
      if (!event.sender.isDestroyed()) event.sender.send('ai:job', { id, ...payload });
    };
    const request = { ...checked.value, mode: 'text-render', backend: 'remote', fps: 24 };
    const job = logJob(id, request, () => runTextToVideoJob({
      mannimmateDir: settings.mannimmateDir,
      python: settings.python,
      request,
      promptDir: path.join(app.getPath('userData'), 'ai-prompts'),
      outDir: settings.outDir,
      onEvent: send,
    }));
    activeJob = { id, cancel: job.cancel };
    job.promise.then((result) => {
      activeJob = null;
      if (result.ok) send({ type: 'done', path: result.path });
      else send({ type: result.cancelled ? 'cancelled' : 'error', message: result.error });
      pumpJobQueue();
    });
    return { ok: true, id };
  });

  function broadcastQueueStatus() {
    let cumEta = activeJob ? (activeJob.remainingEta ?? activeJob.estSec ?? 60) : 0;
    if (activeJob && activeJob.send) {
      activeJob.send({ type: 'queue', queuePos: 1, queueTotal: 1 + jobQueue.length, etaSec: cumEta });
    }
    jobQueue.forEach((item, idx) => {
      cumEta += item.estSec;
      item.send({
        type: 'queue',
        queuePos: idx + (activeJob ? 2 : 1),
        queueTotal: (activeJob ? 1 : 0) + jobQueue.length,
        etaSec: cumEta,
      });
    });
  }

  let lastCompletedShot = { id: '', latent: '', path: '', quality: '' };
  let pumpingQueue = false;

  async function pumpJobQueue() {
    if (activeJob || pumpingQueue || !jobQueue.length) return;
    pumpingQueue = true;
    const next = jobQueue.shift();
    const { id, mannimmateDir, settings, send, estSec, preparedDialogue, onDone } = next;
    voiceConverter.release();
    let settledDone = false;
    const notifyDone = (payload) => {
      if (settledDone) return;
      settledDone = true;
      if (typeof onDone === 'function') {
        try { onDone(payload); } catch { /* ignore */ }
      }
    };
    let input = next.input;
    let job = null;
    let finish;
    try {
    if (input.continuationFrom && !input.latent && !input.seedVideo && input.continuationFrom !== lastCompletedShot.id) {
      const msg = 'The preceding shot did not finish successfully. Render it before continuing.';
      send({ type: 'error', message: msg });
      notifyDone({ ok: false, error: msg });
      queueMicrotask(() => { pumpJobQueue(); broadcastQueueStatus(); });
      return;
    }
    // Auto-chain Multi-Shot `mode: continue` shots to the just-finished previous shot's latent / video!
    if (
      input && input.mode === 'refmod' && input.refmodMode === 'continue'
      && !input.latent && !input.seedVideo
      && (lastCompletedShot.latent || lastCompletedShot.path)
    ) {
      const sameRes = !lastCompletedShot.quality || String(input.quality || input.resolution || '640') === lastCompletedShot.quality;
      if (lastCompletedShot.latent && sameRes) {
        input = { ...input, latent: lastCompletedShot.latent };
      } else if (lastCompletedShot.path) {
        input = { ...input, seedVideo: lastCompletedShot.path };
      }
    }
    const useLocal = Boolean(input && input.backend === 'local');
    const useModal = Boolean(input && input.backend === 'modal');
    const useEsrgan = Boolean(input && input.mode === 'upscale-esrgan');
    const useSeedVR2 = Boolean(input && input.mode === 'upscale-seedvr2');
    const useRefmodUpscale = Boolean(input && input.mode === 'upscale-refmod');
    const useDenoUpscale = Boolean(input && input.mode === 'upscale-deno');
    const useRecipe = Boolean(input && input.mode === 'recipe');
    const useFinish = input && input.mode === 'upscale-h3image' ? 'redraw' : input && input.mode === 'lips' ? 'lips' : null;
    let useWorker = Boolean(input && input.backend === 'worker');
    const onEv = (ev) => {
      if (ev.etaSec && activeJob && activeJob.id === id) activeJob.remainingEta = ev.etaSec;
      const extra = input && input.replaceClipId ? { replaceClipId: input.replaceClipId } : {};
      if (ev.type === 'preview' && ev.previewPath) {
        pickedMediaDirs.add(path.dirname(ev.previewPath));
        send({ ...ev, ...extra, previewUrl: mediaUrlFor(ev.previewPath) });
      } else {
        send({ ...ev, ...extra });
      }
    };
    if (!preparedDialogue) finish = beginGenerationRecord(id, input);
    let workerJobSpec = null;
    const routeFail = async (message, fallbackReason) => {
      const result = { ok: false, error: message };
      if (finish) await finish(result);
      send({ type: 'error', message });
      notifyDone({ ok: false, error: message, fallback_reason: fallbackReason || '' });
      queueMicrotask(() => { pumpJobQueue(); broadcastQueueStatus(); });
    };
    if (!preparedDialogue && !useRecipe && !useFinish && !useEsrgan && !useSeedVR2 && !useRefmodUpscale && !useModal && !useLocal && !(activeJob && activeJob.backend === 'local')) {
      try {
        const cfg = workerSettings();
        if (useWorker) {
          let snapshot = null;
          let workerCfg = null;
          let evalResult = null;
          try {
            workerCfg = cfg.workers.find((w) => w.id === input.workerId) || cfg.workers.find((w) => w.enabled) || cfg.workers[0];
            snapshot = workerCfg ? await workerClient.getWorkerSnapshot(workerCfg) : null;
            evalResult = workerCfg
              ? workerRouter.evaluateWorkerRoute(input, snapshot ? { ...snapshot, ...workerCfg, gpu_label: workerCfg.gpu_label || snapshot.gpu_label } : null)
              : { ok: false, errors: [{ code: 'no_worker', message: 'No GPU worker is configured. Open GPU Management to add one.' }], notes: [] };
          } catch (error) {
            evalResult = { ok: false, errors: [{ code: 'worker_route_error', message: error.message || String(error) }], notes: [] };
          }
          if (!evalResult.ok) {
            const reason = evalResult.errors.map((e) => e.message).join(' | ');
            if (input.workerFallback) {
              onEv({ type: 'stdout', text: `Laptop worker cannot run this job: ${reason} — using Tranklena · Draft because explicit Fallback is enabled.` });
              onEv({ type: 'progress', label: 'Worker ineligible — explicit fallback to Tranklena · Draft' });
              input = { ...input, backend: 'remote', fallbackFromWorker: true, fallbackReason: reason };
              useWorker = false;
            } else {
              await routeFail(`Laptop worker cannot run this job: ${reason} Use Tranklena · Draft or enable "Fallback to Tranklena".`, reason);
              return;
            }
          } else {
            for (const note of evalResult.notes || []) onEv({ type: 'stdout', text: `worker route: ${note}` });
            workerJobSpec = {
              worker: { ...snapshot, ...workerCfg, gpu_label: workerCfg.gpu_label || snapshot.gpu_label },
              requirements: evalResult.requirements,
            };
            useWorker = true;
          }
        } else if ((input.backend === 'remote' || input.backend === 'tranklena' || !input.backend) && cfg.routing && cfg.routing.prefer_worker_for_preview && cfg.routing.auto_route_preview) {
          const candidates = cfg.workers.filter((w) => w.enabled);
          let logged = false;
          for (const w of candidates) {
            let snap = null;
            try { snap = await workerClient.getWorkerSnapshot(w); } catch { snap = null; }
            const decision = workerRouter.shouldAutoRoute(input, snap ? { ...snap, ...w, gpu_label: w.gpu_label || snap.gpu_label } : null, cfg.routing);
            if (decision.route) {
              workerJobSpec = {
                worker: { ...snap, ...w, gpu_label: w.gpu_label || (snap && snap.gpu_label) },
                requirements: decision.requirements,
              };
              input = { ...input, backend: 'worker', workerId: w.id, autoRouted: true };
              useWorker = true;
              onEv({ type: 'stdout', text: `Auto-routed low-res preview to ${w.name} (${w.gpu_label || 'worker'}): ${decision.reason}` });
              onEv({ type: 'progress', label: `Auto-routed preview to ${w.name}`, totalSteps: decision.requirements.steps });
              break;
            }
            if (!logged && w === candidates[0] && decision.reason) {
              logged = true;
              onEv({ type: 'stdout', text: `Preview stays on Tranklena: ${decision.reason}` });
            }
          }
        }
      } catch (error) {
        if (useWorker) {
          await routeFail(`Laptop worker routing failed: ${error.message || error}`);
          return;
        }
      }
    }
    const useFl2v = !useLocal && !useModal && !useWorker && !useEsrgan && !useSeedVR2 && !useRefmodUpscale && input && input.mode === 'refmod' && input.refmodMode !== 'continue' && (input.firstFrame || input.lastFrame);
    if (preparedDialogue) {
      const ttsPython = path.join(path.dirname(mannimmateDir), 'qwen3-tts', '.venv', 'bin', 'python');
      const python = process.env.ZAUDE_ASR_PYTHON || (fs.existsSync(ttsPython) ? ttsPython : settings.python);
      job = startDialogueRender({
        request: input,
        prepared: preparedDialogue,
        checkTranscriber: (options) => dialogueTranscriber.checkTranscriber({ python, ...options }),
        transcribe: (options) => dialogueTranscriber.transcribeDialogue({ python, language: null, ...options }),
        probeVideo: project.probeFile,
        render: (request, attempt) => logJob(`${id}-${attempt}`, request, () => runMannimmateJob({
          mannimmateDir,
          python: settings.python,
          request,
          promptDir: path.join(app.getPath('userData'), 'ai-prompts'),
          previewDir: previewRoot(),
          jobId: `${id}-${attempt}`,
          outDir: settings.outDir,
          onEvent: onEv,
        })),
        onProgress: (label) => onEv({ type: 'progress', label }),
        onInspection: (result, request, attempt) => recordGeneration({
          event: 'inspection', jobId: `${id}-${attempt}`, request, result,
        }),
      });
    } else if (useEsrgan) {
      const direct = () => upscaleLib.runEsrganUpscale({
          videoPath: input.video,
          outDir: settings.outDir,
          previewDir: previewRoot(),
          jobId: id,
          onEvent: onEv,
        });
      job = remoteNodeEnabled()
        ? runRemoteNodeTask({ handler: 'upscale-esrgan', request: { videoPath: input.video, modelName: input.modelName || '' }, outDir: settings.outDir, previewDir: previewRoot(), jobId: id, onEvent: onEv }, direct)
        : direct();
    } else if (useRecipe) {
      const direct = () => shotRecipes.run({ recipeFile: input.recipe, changes: input.changes, outDir: input.outDir, name: input.name, onEvent: onEv });
      job = directGpu.route({ runnerUrls: [], comfyUrl: require('./comfy-live.cjs').comfyBaseUrl(), viaRunner: direct, direct, onEvent: onEv });
    } else if (useFinish) {
      const direct = () => shotFinish[useFinish]({ ...input, onEvent: onEv });
      job = directGpu.route({ runnerUrls: [], comfyUrl: require('./comfy-live.cjs').comfyBaseUrl(), viaRunner: direct, direct, onEvent: onEv });
    } else if (useDenoUpscale) {
      const direct = () => denoUpscaleLib.runDenoStage2Upscale({
        videoPath: input.video,
        latentFile: input.latentFile || null,
        multiplier: Number(input.multiplier) || 1.2,
        stage2Steps: Number(input.stage2Steps) || denoUpscaleLib.DEFAULT_STAGE2_STEPS,
        totalSteps: Number(input.totalSteps) || denoUpscaleLib.DEFAULT_STAGE1_STEPS,
        keepOriginalAudio: input.keepOriginalAudio !== false,
        prompt: input.prompt || '',
        outDir: settings.outDir,
        previewDir: previewRoot(),
        jobId: id,
        onEvent: onEv,
      });
      // always straight to ComfyUI, but with a place on the shared card
      job = directGpu.route({ runnerUrls: [], comfyUrl: require('./comfy-live.cjs').comfyBaseUrl(), viaRunner: direct, direct, onEvent: onEv });
    } else if (useSeedVR2) {
      const direct = () => upscaleLib.runSeedVR2Upscale({
          videoPath: input.video,
          resolution: Number(input.quality) || 1080,
          outDir: settings.outDir,
          previewDir: previewRoot(),
          jobId: id,
          onEvent: onEv,
        });
      job = remoteNodeEnabled()
        ? runRemoteNodeTask({ handler: 'upscale-seedvr2', request: { videoPath: input.video, resolution: Number(input.quality) || 1080 }, outDir: settings.outDir, previewDir: previewRoot(), jobId: id, onEvent: onEv }, direct)
        : direct();
    } else if (useRefmodUpscale) {
      const meta = upscaleLib.readClipMeta(input.video);
      const startSec = Math.max(0, Number(input.start) || 0);
      const endSec = Math.max(startSec + 0.5, Number(input.end) || meta.duration || 5);
      const fallbackRef = !meta.refmods.length
        ? upscaleLib.extractFallbackRefFrame(input.video, previewRoot(), startSec + Math.min(1, (endSec - startSec) * 0.5))
        : '';
      const refineReq = {
        mode: 'auto',
        video: input.video,
        start: startSec,
        end: endSec,
        quality: String(input.quality || '640'),
        preset: 'normal',
        stylizeAction: meta.refmods.length ? 'both' : 'both',
        refmods: meta.refmods,
        refmod: meta.refmods[0] ? meta.refmods[0].file : '',
        refmodName: meta.refmods[0] ? meta.refmods[0].name : '',
        ref: fallbackRef,
        objectPrompt: upscaleLib.buildRefinePrompt(meta),
        backgroundMode: 'keep',
      };
      job = runMannimmateJob({
        mannimmateDir,
        python: settings.python,
        request: refineReq,
        promptDir: path.join(app.getPath('userData'), 'ai-prompts'),
        previewDir: previewRoot(),
        jobId: id,
        outDir: settings.outDir,
        onEvent: onEv,
      });
    } else if (useModal) {
      job = modalRunner.runModalVideo({
        endpointUrl: input.modalEndpoint || settings.modalEndpoint || '',
        tier: input.modalTier || 'balanced',
        token: input.modalToken || settings.modalToken || '',
        prompt: input.prompt || input.objectPrompt || '',
        firstFrame: input.firstFrame || '',
        lastFrame: input.lastFrame || '',
        refmods: input.refmods || [],
        seconds: input.seconds || 7,
        resolution: input.resolution || 640,
        aspect: input.aspect || '16:9',
        steps: input.steps || 6,
        seed: input.seed || 1001,
        outDir: settings.outDir,
        previewDir: previewRoot(),
        jobId: id,
        onEvent: onEv,
      });
    } else if (useWorker && workerJobSpec) {
      job = workerRunner.runWorkerJob({
        worker: workerJobSpec.worker,
        requirements: workerJobSpec.requirements,
        input,
        previewDir: previewRoot(),
        outDir: settings.outDir,
        jobId: id,
        onEvent: onEv,
      });
    } else if (useLocal) {
      job = localRunner.runLocalVideo({
        modelId: input.localModelId || '',
        prompt: input.prompt || input.objectPrompt || '',
        firstFrame: input.firstFrame || '',
        lastFrame: input.lastFrame || '',
        seconds: input.seconds || 4,
        resolution: input.resolution || 480,
        aspect: input.aspect || '16:9',
        steps: input.steps || 0,
        lora: input.localLora || '',
        loraStrength: input.localLoraStrength || 1.0,
        seed: input.seed || 1001,
        outDir: settings.outDir,
        previewDir: previewRoot(),
        jobId: id,
        onEvent: onEv,
      });
    } else if (useFl2v) {
      const direct = () => frameToFrame.runFrameToFrame({
          request: input,
          previewDir: previewRoot(),
          jobId: id,
          outDir: settings.outDir,
          onEvent: onEv,
        });
      job = remoteNodeEnabled()
        ? runRemoteNodeTask({ handler: 'frame-to-frame', request: input, outDir: settings.outDir, previewDir: previewRoot(), jobId: id, onEvent: onEv }, direct)
        : direct();
    } else {
      let effectiveInput = input;
      const isStylize = input && (input.mode === 'auto' || input.mode === 'stylize');
      const hasAnyPerformer = Boolean(
        (input && input.ref)
        || (input && input.refmod)
        || (input && Array.isArray(input.refmods) && input.refmods.length)
        || (input && input.backgroundRefmod)
      );
      if (isStylize && !hasAnyPerformer && input.video && fs.existsSync(input.video)) {
        // mannimmate_cli.py render always requires either --refmod or --ref (performer image).
        // For pure Background Change / Add Object without a RefMod, extract the opening frame of the
        // source clip so the original performer is preserved cleanly.
        const promptDir = path.join(app.getPath('userData'), 'ai-prompts');
        fs.mkdirSync(promptDir, { recursive: true });
        const autoRef = path.join(promptDir, `stylize_ref_${id}.png`);
        const tSec = Math.max(0, Number(input.start) || 0);
        const { spawnSync } = require('node:child_process');
        const ext = spawnSync('ffmpeg', ['-y', '-ss', String(tSec), '-i', input.video, '-frames:v', '1', '-q:v', '2', autoRef], {
          windowsHide: true,
          timeout: 15000,
        });
        if (ext.status === 0 && fs.existsSync(autoRef)) {
          effectiveInput = { ...effectiveInput, ref: autoRef };
        }
      }
      // Outpaint Aspect (Portrait <-> Landscape) & Virtual Camera Pullback (1-2 steps back)
      const outpaintAspect = String((effectiveInput && effectiveInput.outpaintAspect) || 'keep');
      const cameraPullback = effectiveInput && effectiveInput.cameraPullback != null ? Number(effectiveInput.cameraPullback) : 1.0;
      if (isStylize && effectiveInput.video && fs.existsSync(effectiveInput.video) && (outpaintAspect !== 'keep' || cameraPullback < 0.99)) {
        const workDir = path.join(app.getPath('userData'), 'ai-outpaint');
        const outpaintedPath = path.join(workDir, `outpaint_${id}.mp4`);
        onEv({ type: 'progress', progress: 0.06, label: `Preparing ${outpaintAspect !== 'keep' ? outpaintAspect + ' outpaint' : 'camera pullback'} plate…` });
        const opRes = await videoOutpaint.prepareOutpaintedVideo({
          videoPath: effectiveInput.video,
          targetAspect: outpaintAspect,
          pullback: cameraPullback,
          outPath: outpaintedPath,
        });
        if (opRes && opRes.ok && opRes.path) {
          effectiveInput = { ...effectiveInput, video: opRes.path };
        }
      }
      const useCombatMultiLora = Boolean(
        effectiveInput
        && (
          effectiveInput.combatMethod
          || (Array.isArray(effectiveInput.multiLoras) && effectiveInput.multiLoras.length > 0)
          || effectiveInput.sampler
          || effectiveInput.scheduler
        )
      );
      if (useCombatMultiLora) {
        const direct = () => combatRunner.runCombatJob({
            request: effectiveInput,
            outDir: settings.outDir,
            jobId: id,
            onEvent: onEv,
          });
        job = remoteNodeEnabled()
          ? runRemoteNodeTask({ handler: 'combat', request: effectiveInput, outDir: settings.outDir, previewDir: previewRoot(), jobId: id, onEvent: onEv }, direct)
          : direct();
      } else {
        job = runMannimmateJob({
          mannimmateDir,
          python: settings.python,
          request: effectiveInput,
          promptDir: path.join(app.getPath('userData'), 'ai-prompts'),
          previewDir: previewRoot(),
          jobId: id,
          outDir: settings.outDir,
          onEvent: onEv,
        });
      }
    }
    activeJob = { id, backend: (input && input.backend) || 'remote', cancel: job.cancel, send, estSec, remainingEta: estSec };
    broadcastQueueStatus();
    } catch {
      if (finish) await finish({ ok: false });
      send({ type: 'error', message: 'The renderer could not start.' });
      queueMicrotask(() => { pumpJobQueue(); broadcastQueueStatus(); });
      return;
    } finally {
      pumpingQueue = false;
    }
    if (!job) return;
    job.promise.catch(() => ({ ok: false, error: 'The render or dialogue verification failed unexpectedly.' }))
      .then(finish)
      .then(async (result) => {
      if (result.ok) {
        const clip = result.clip || (input.shotNumber && result.path ? await project.probeFile(result.path) : null);
        let latentLabel = null;
        if (result.latent) {
          latentLabel = latentsLib.formatLatentLabel({
            refmods: input && input.refmods ? input.refmods : [],
            prompt: input && input.prompt ? input.prompt : '',
            fallbackName: result.path ? path.basename(result.path) : result.latent,
          });
          latentsLib.saveLatentName(latentNamesFile(), result.latent, latentLabel);
        }
        if (result.path) pickedMediaDirs.add(path.dirname(result.path));
        const better = Boolean(input && input.replaceClipId && result.path && !result.dryRun && /^upscale-/.test(String(input.mode || '')));
        if (better) upscaleLib.keepSoundAndColour({ oldPath: input.video, newPath: result.path, fromLatent: input.mode === 'upscale-deno' });
        if (result.latent || result.path) {
          lastCompletedShot = {
            id,
            latent: result.latent || '',
            path: result.path || '',
            quality: String((input && (input.quality || input.resolution)) || ''),
          };
        }
        send({
          type: 'done',
          path: result.path,
          url: result.path ? mediaUrlFor(result.path) : null,
          replaceClipId: (input && input.replaceClipId) || null,
          srcOffset: better && input.mode === 'upscale-refmod' ? Math.max(0, Number(input.start) || 0) : 0, // the new file begins here in the old one
          recipe: result.recipe || null,
          fileDur: better || ['recipe', 'lips'].includes(input.mode) ? (await project.probeFile(result.path))?.duration || 0 : 0,
          latent: result.latent || null,
          latentLabel,
          dryRun: Boolean(result.dryRun),
          duration: result.workerMeta?.video?.duration_seconds || (result.dialogue ? clip?.videoDuration : clip?.duration),
          hasAudio: result.workerMeta ? true : clip?.hasAudio,
          worker: result.workerMeta || null,
          dialogue: result.dialogue,
          code: result.code,
        });
        notifyDone({ ok: true, path: result.path || null, latent: result.latent || null, dryRun: Boolean(result.dryRun) });
        // Non-blocking background Combat Auto-Audit against prompt
        if (result.path && !result.dryRun) {
          try {
            const cm = combatMemory.loadCombatMemory();
            if (cm.settings && cm.settings.autoAudit) {
              combatAgent.auditGeneration({
                clipPath: result.path,
                prompt: (input && input.prompt) || (result.meta && result.meta.prompt) || '',
                recipe: {
                  combatMethod: (input && input.combatMethod) || '',
                  moveId: (input && input.moveId) || '',
                  angle: (input && input.angle) || '',
                  direction: (input && input.direction) || '',
                },
                onEvent: broadcastCombatEvent,
              }).catch(() => {});
            }
          } catch { /* non-fatal */ }
        }
      } else {
        send({ type: result.cancelled ? 'cancelled' : 'error', replaceClipId: (input && input.replaceClipId) || null, message: result.error, code: result.code, dialogue: result.dialogue });
        notifyDone({ ok: false, cancelled: Boolean(result.cancelled), error: result.error || 'Render failed' });
      }
    }).catch(() => {
      send({ type: 'error', message: 'Failed to finalize the rendered shot.' });
      notifyDone({ ok: false, error: 'Failed to finalize the rendered shot.' });
    }).finally(() => {
      activeJob = null;
      pumpJobQueue();
      broadcastQueueStatus();
    });
  }

  ipcMain.handle('ai:textToVideo:cancel', (_e, id) => {
    if (activeJob && activeJob.id === id) {
      activeJob.cancel();
      return { ok: true };
    }
    const qIdx = jobQueue.findIndex((j) => j.id === id);
    if (qIdx >= 0) {
      const [removed] = jobQueue.splice(qIdx, 1);
      removed.send({ type: 'cancelled', message: 'Removed from queue.' });
      broadcastQueueStatus();
      return { ok: true };
    }
    return { ok: false, error: 'That render is not running or queued.' };
  });

  // ---------- Visual RefMod Library (<appRoot>/refmods/<slug>/) ----------
  ipcMain.handle('ai:refmods:list', async (_e, dirOverride) => {
    const settings = loadSettings();
    const mannimmateDir = String(dirOverride || '').trim() || settings.mannimmateDir;
    const optRes = await mannimmate.fetchOptions({ mannimmateDir, python: settings.python });
    const rawMods = optRes && optRes.data && Array.isArray(optRes.data.mods) ? optRes.data.mods : [];
    const entries = refmodsLib.syncRefMods(refmodsRoot(), rawMods).map((item) => ({
      ...item,
      headshotUrl: item.headshotPath ? mediaUrlFor(item.headshotPath) : null,
      walkUrl: item.walkPath ? mediaUrlFor(item.walkPath) : null,
      voiceUrl: item.voicePath ? mediaUrlFor(item.voicePath) : null,
    }));
    return {
      ok: true,
      refmodsDir: refmodsRoot(),
      refmods: entries,
      latentNames: latentsLib.loadLatentNames(latentNamesFile()),
      options: optRes && optRes.data ? optRes.data : null,
      optionsError: optRes && !optRes.ok ? optRes.error : null,
    };
  });

  ipcMain.handle('ai:refmods:setCategory', (_e, { slug, category } = {}) => {
    const res = refmodsLib.setRefModCategory(refmodsRoot(), { slug, category });
    if (!res.ok) return res;
    return {
      ok: true,
      entry: {
        ...res.entry,
        headshotUrl: res.entry.headshotPath ? mediaUrlFor(res.entry.headshotPath) : null,
        walkUrl: res.entry.walkPath ? mediaUrlFor(res.entry.walkPath) : null,
        voiceUrl: res.entry.voicePath ? mediaUrlFor(res.entry.voicePath) : null,
      },
    };
  });

  ipcMain.handle('ai:refmods:setFolder', (_e, { slug, folder } = {}) => {
    const res = refmodsLib.setRefModFolder(refmodsRoot(), { slug, folder });
    if (!res.ok) return res;
    return {
      ok: true,
      entry: {
        ...res.entry,
        headshotUrl: res.entry.headshotPath ? mediaUrlFor(res.entry.headshotPath) : null,
        walkUrl: res.entry.walkPath ? mediaUrlFor(res.entry.walkPath) : null,
        voiceUrl: res.entry.voicePath ? mediaUrlFor(res.entry.voicePath) : null,
      },
    };
  });

  ipcMain.handle('ai:refmods:delete', (_e, { slug } = {}) => {
    return refmodsLib.deleteRefMod(refmodsRoot(), { slug });
  });

  let activeTestAbort = null;

  ipcMain.handle('ai:memory:list', () => {
    return {
      ok: true,
      fingerprints: shotMemory.listFingerprints(ROOT, 200),
      rules: shotMemory.loadRules(ROOT),
      agents: shotMemory.loadAgentScores(ROOT),
      systemPromptBlock: shotMemory.formatRulesForSystemPrompt(ROOT, 40),
    };
  });

  ipcMain.handle('ai:memory:toggleRule', (_e, { ruleId, active } = {}) => {
    return shotMemory.toggleRule(ROOT, ruleId, active);
  });

  ipcMain.handle('ai:memory:deleteRule', (_e, { ruleId } = {}) => {
    return shotMemory.deleteRule(ROOT, ruleId);
  });

  ipcMain.handle('ai:memory:voteAgent', (_e, { agentId, agree } = {}) => {
    return { ok: true, agent: shotMemory.recordHumanVote(ROOT, { agentId, agree }) };
  });

  ipcMain.handle('ai:memory:setAgentDisabled', (_e, { agentId, disabled } = {}) => {
    return { ok: true, agent: shotMemory.setAgentDisabled(ROOT, agentId, disabled) };
  });

  ipcMain.handle('ai:memory:remake', (_e, { fingerprint } = {}) => {
    if (!fingerprint) return { ok: false, error: 'Missing fingerprint' };
    return { ok: true, request: shotMemory.remakeRequestFromFingerprint(fingerprint) };
  });

  ipcMain.handle('ai:testing:loadSalabin', () => {
    const p = path.join(ROOT, 'scripts', 'salabin_story_test.txt');
    if (!fs.existsSync(p)) return { ok: false, error: 'scripts/salabin_story_test.txt not found' };
    const text = fs.readFileSync(p, 'utf8');
    const parsed = scriptParser.parseMultiShotScript(text);
    return { ok: parsed.ok, filePath: p, text, parsed };
  });

  ipcMain.handle('ai:testing:cancel', () => {
    if (activeTestAbort) {
      activeTestAbort.abort();
      activeTestAbort = null;
    }
    return { ok: true };
  });

  ipcMain.handle('ai:testing:run', async (event, opts = {}) => {
    if (activeTestAbort) activeTestAbort.abort();
    const controller = new AbortController();
    activeTestAbort = controller;
    const manniDir = opts.mannimmateDir || loadAiSettings().mannimmateDir || defaultMannimmateDir();
    const outDir = path.join(ROOT, 'outputs', 'testing');
    fs.mkdirSync(outDir, { recursive: true });

    const renderShotFn = async (stageReq) => {
      const t0 = Date.now();
      const promptDir = path.join(outDir, 'prompts');
      const { promise } = runMannimmateJob({
        mannimmateDir: manniDir,
        request: stageReq,
        promptDir,
        outDir,
        onEvent: () => {},
      });
      const res = await promise;
      const renderSec = Math.round((Date.now() - t0) / 100) / 10;
      const videoPath = (res && (res.path || res.videoPath || res.outputPath)) || null;
      return (res && res.ok && videoPath && fs.existsSync(videoPath))
        ? { ok: true, videoPath, renderSec }
        : { ok: false, error: (res && res.error) || 'Render failed' };
    };

    try {
      const result = await testingRunner.runProgressiveTestBatch({
        appRoot: ROOT,
        shots: Array.isArray(opts.shots) ? opts.shots : [],
        criticMode: opts.criticMode || 'rotate',
        passThreshold: Number(opts.passThreshold || 7.5),
        maxRetries: Number(opts.maxRetries ?? 2),
        enableStage1: opts.enableStage1 !== false,
        enableStage2: opts.enableStage2 !== false,
        renderShotFn,
        onEvent: (ev) => {
          try {
            const payload = { ...ev };
            if (payload.sheetPath) payload.sheetUrl = mediaUrlFor(payload.sheetPath);
            event.sender.send('ai:testing:event', payload);
          } catch { /* window closed */ }
        },
        signal: controller.signal,
      });
      return result;
    } finally {
      if (activeTestAbort === controller) activeTestAbort = null;
    }
  });

  ipcMain.handle('ai:showcase:load', () => {
    return qualityShowcase.loadShowcaseManifest(ROOT, mediaUrlFor);
  });

  ipcMain.handle('ai:stylize:makeCharSheet', async (_e, { imagePath } = {}) => {
    if (!imagePath || !fs.existsSync(imagePath)) return { ok: false, error: 'Pick a valid portrait image first.' };
    const outDir = path.join(ROOT, 'outputs', 'charsheets');
    fs.mkdirSync(outDir, { recursive: true });
    const base = path.basename(imagePath, path.extname(imagePath)).replace(/[^a-zA-Z0-9_-]+/g, '_');
    const outPath = path.join(outDir, `${base}_charsheet_${Date.now()}.png`);
    // Build a clean 3-panel character reference sheet via ffmpeg (center portrait + crisp side crops) as immediate fallback,
    // and if Tranklena Qwen Image Edit / Codex CLI is available, upgrade it cleanly.
    const { spawnSync } = require('node:child_process');
    const ff = spawnSync('ffmpeg', [
      '-y', '-i', imagePath,
      '-filter_complex',
      '[0:v]scale=512:768:force_original_aspect_ratio=decrease,pad=512:768:(ow-iw)/2:(oh-ih)/2:color=#1e2028[p1];' +
      '[0:v]scale=512:768:force_original_aspect_ratio=increase,crop=512:768,hflip[p2];' +
      '[0:v]scale=768:768:force_original_aspect_ratio=increase,crop=512:512,scale=512:768:force_original_aspect_ratio=decrease,pad=512:768:(ow-iw)/2:(oh-ih)/2:color=#1e2028[p3];' +
      '[p1][p2][p3]hstack=inputs=3[out]',
      '-map', '[out]', '-frames:v', '1', outPath,
    ], { encoding: 'utf8' });
    if (ff.status !== 0 || !fs.existsSync(outPath)) {
      return { ok: false, error: `Could not assemble character sheet: ${(ff.stderr || '').slice(-200)}` };
    }
    return { ok: true, sheetPath: outPath, sheetUrl: mediaUrlFor(outPath) };
  });

  ipcMain.handle('ai:showcase:render', async (_e, { itemId, refmodFile } = {}) => {
    const manifest = qualityShowcase.loadShowcaseManifest(ROOT, mediaUrlFor);
    let targetItem = null;
    for (const g of manifest.groups) {
      const hit = g.items.find((i) => i.id === itemId);
      if (hit) { targetItem = hit; break; }
    }
    if (!targetItem) return { ok: false, error: `Unknown benchmark item: ${itemId}` };
    const mods = refmodsLib.listRefMods(refmodsRoot());
    const chosenRefmod = refmodFile || (mods.find((m) => /karlsten/i.test(m.file)) || mods[0] || {}).file || 'karlsten_malco';
    const manniDir = loadAiSettings().mannimmateDir || defaultMannimmateDir();
    const outDir = qualityShowcase.benchmarksDir(ROOT);
    fs.mkdirSync(outDir, { recursive: true });
    const t0 = Date.now();
    try {
      const cmd = mannimmate.buildCommand(manniDir, {
        mode: 'refmod',
        refmodMode: 'generate',
        refmod: chosenRefmod,
        prompt: qualityShowcase.MASTER_BENCHMARK_PROMPT,
        resolution: String(targetItem.resolution || '480'),
        fps: Number(targetItem.fps || 24),
        steps: Number(targetItem.steps || 6),
        seconds: Number(targetItem.seconds || 5),
        identityStrength: Number(targetItem.identityStrength ?? 1.0),
        voiceStrength: Number(targetItem.voiceStrength ?? 1.0),
        seed: 424242,
        outDir,
      });
      const res = await new Promise((resolve) => {
        const { spawn } = require('node:child_process');
        const child = spawn(cmd.exe, cmd.args, { cwd: cmd.cwd, env: { ...process.env, PYTHONUNBUFFERED: '1' } });
        let out = '';
        child.stdout.on('data', (d) => { out += d.toString(); });
        child.stderr.on('data', (d) => { out += d.toString(); });
        child.on('close', (code) => resolve({ code, out }));
        child.on('error', (err) => resolve({ code: 1, out: err.message }));
      });
      if (res.code !== 0) return { ok: false, error: res.out.slice(-400) };
      const match = res.out.match(/([/\w.\- ]+\.mp4)/g);
      const renderedPath = match ? match[match.length - 1].trim() : null;
      const destPath = path.join(outDir, `${itemId}.mp4`);
      if (renderedPath && fs.existsSync(renderedPath)) {
        fs.copyFileSync(renderedPath, destPath);
      }
      const renderSec = Math.round((Date.now() - t0) / 100) / 10;
      qualityShowcase.saveBenchmarkRecord(ROOT, itemId, { file: `${itemId}.mp4`, renderSec, refmod: chosenRefmod });
      return { ok: true, renderSec, manifest: qualityShowcase.loadShowcaseManifest(ROOT, mediaUrlFor) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('ai:refmods:pickFiles', async (event, kind = 'images') => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const isAudio = kind === 'audio';
    const isVideo = kind === 'videos';
    const picked = await dialog.showOpenDialog(win, {
      title: isAudio ? 'Pick Voice / Audio Reference' : (isVideo ? 'Pick Reference Videos' : 'Pick Reference Images (1–16)'),
      properties: isAudio ? ['openFile'] : ['openFile', 'multiSelections'],
      filters: isAudio
        ? [{ name: 'Audio Files', extensions: ['wav', 'mp3', 'ogg', 'flac', 'm4a'] }, { name: 'All Files', extensions: ['*'] }]
        : (isVideo
          ? [{ name: 'Video Files', extensions: ['mp4', 'mov', 'webm', 'mkv'] }, { name: 'All Files', extensions: ['*'] }]
          : [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }, { name: 'All Files', extensions: ['*'] }]),
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { ok: false, canceled: true, files: [] };
    const files = picked.filePaths.map((p) => {
      pickedMediaDirs.add(path.dirname(p));
      return { path: p, name: path.basename(p), url: mediaUrlFor(p) };
    });
    return { ok: true, files };
  });

  ipcMain.handle('ai:refmods:build', async (event, input = {}) => {
    const comfyLive = require('./comfy-live.cjs');
    const baseUrl = String((input && input.baseUrl) || '').trim() || comfyLive.comfyBaseUrl();
    const refmodsOpts = {
      ...input,
      refmodsRoot: refmodsRoot(),
      baseUrl,
      onEvent: (ev) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:refmodProgress', { ...ev, mode: 'build-refmod' });
      },
    };
    const res = remoteNodeEnabled()
      ? await runRemoteNodeTask({ handler: 'refmods-build', request: input, outDir: refmodsRoot(), previewDir: previewRoot(), onEvent: refmodsOpts.onEvent }).promise
      : await refmodsLib.buildRefModOnComfy(refmodsOpts);
    if (res && res.ok && res.entry) {
      res.entry = {
        ...res.entry,
        headshotUrl: res.entry.headshotPath ? mediaUrlFor(res.entry.headshotPath) : null,
        walkUrl: res.entry.walkPath ? mediaUrlFor(res.entry.walkPath) : null,
      };
    }
    return res;
  });

  // ---------- Batch RefMod Folder Workflow (Codex CLI / Antigravity) ----------
  const refmodBatchAgent = require('./refmod-batch-agent.cjs');

  ipcMain.handle('ai:refmods:batchPickFolder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const picked = await dialog.showOpenDialog(win, {
      title: 'Pick Character Batch Folder (contains character subfolders with sheet + description)',
      properties: ['openDirectory'],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) {
      return { ok: false, canceled: true };
    }
    const rootDir = picked.filePaths[0];
    pickedMediaDirs.add(rootDir);
    return refmodBatchAgent.scanBatchFolder(rootDir);
  });

  ipcMain.handle('ai:refmods:batchScan', (_e, { rootDir } = {}) => {
    return refmodBatchAgent.scanBatchFolder(rootDir);
  });

  ipcMain.handle('ai:refmods:batchPrepare', (_e, { rootDir, imagesPerCharacter = 20, agent = 'codex' } = {}) => {
    return refmodBatchAgent.prepareBatchPrompts({
      rootDir,
      appRoot: ROOT,
      imagesPerCharacter: Number(imagesPerCharacter) || 20,
      agent: agent === 'antigravity' ? 'antigravity' : 'codex',
    });
  });

  ipcMain.handle('ai:refmods:batchLaunchAgent', async (event, { rootDir, agent = 'codex', handoffPrompt = '' } = {}) => {
    const res = await refmodBatchAgent.launchImageAgent({
      rootDir,
      agent: agent === 'antigravity' ? 'antigravity' : 'codex',
      handoffPrompt,
      onEvent: (ev) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:refmodBatchProgress', ev);
      },
    });
    if (res && res.ok && res.promptText && agent === 'antigravity') {
      try {
        const { clipboard } = require('electron');
        clipboard.writeText(res.promptText);
      } catch { /* ignore */ }
    }
    return res;
  });

  ipcMain.handle('ai:refmods:batchBuildRefmods', async (event, { rootDir, voiceByCharacter = {}, folder = 'General', baseUrl = '' } = {}) => {
    const comfyLive = require('./comfy-live.cjs');
    const url = String(baseUrl || '').trim() || comfyLive.comfyBaseUrl();
    return refmodBatchAgent.buildRefModsFromBatch({
      rootDir,
      refmodsRoot: refmodsRoot(),
      baseUrl: url,
      voiceByCharacter,
      folder,
      onEvent: (ev) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:refmodBatchProgress', ev);
      },
    });
  });

  ipcMain.handle('ai:clipLatent', (_e, filePath) => {
    const found = latentsLib.findClipLatent(filePath);
    if (!found) return { ok: true, latent: null, label: null, quality: null };
    const names = latentsLib.loadLatentNames(latentNamesFile());
    return { ok: true, latent: found.latent, label: names[found.latent] || found.label, quality: found.quality || null };
  });

  // ---------- Local Hardware Analyzer, AI Web Research & 1-Click Model Installer ----------
  let activeResearch = null;
  let activeInstall = null;

  ipcMain.handle('advisor:analyze', (_e, opts) => {
    return systemAdvisor.analyzeSystem(opts || {});
  });

  ipcMain.handle('advisor:research', (event, { provider = 'auto', comfyDir } = {}) => {
    if (activeResearch) activeResearch.cancel();
    const report = systemAdvisor.analyzeSystem({ comfyDir });
    const send = (payload) => {
      if (!event.sender.isDestroyed()) event.sender.send('advisor:event', { scope: 'research', ...payload });
    };
    const job = systemAdvisor.runWebResearch({ provider, report, onChunk: send });
    activeResearch = job;
    job.promise.then((res) => {
      if (activeResearch === job) activeResearch = null;
      send({ type: 'done', ...res });
    });
    return { ok: true };
  });

  ipcMain.handle('advisor:cancelResearch', () => {
    if (activeResearch) { activeResearch.cancel(); activeResearch = null; }
    return { ok: true };
  });

  ipcMain.handle('advisor:install', (event, { modelId, comfyDir } = {}) => {
    if (activeInstall) return { ok: false, error: 'An installation is already running.' };
    const report = systemAdvisor.analyzeSystem({ comfyDir });
    const send = (payload) => {
      if (!event.sender.isDestroyed()) event.sender.send('advisor:event', { scope: 'install', modelId, ...payload });
    };
    const job = systemAdvisor.installModel({ modelId, comfyDir, gpu: report.gpu, onLog: send });
    activeInstall = job;
    job.promise.then((res) => {
      if (activeInstall === job) activeInstall = null;
      send({ type: 'finished', ...res });
    });
    return { ok: true };
  });

  ipcMain.handle('advisor:cancelInstall', () => {
    if (activeInstall) { activeInstall.cancel(); activeInstall = null; }
    return { ok: true };
  });

  // ---------- AI Prompt Advancer & Learning Prompt Database ----------
  let activePromptAdvance = null;

  ipcMain.handle('prompt:advance', (event, input = {}) => {
    if (activePromptAdvance) activePromptAdvance.cancel();
    const send = (payload) => {
      if (!event.sender.isDestroyed()) event.sender.send('prompt:event', payload);
    };
    const job = promptAdvancer.advancePrompt({
      draft: input.draft || '',
      mode: input.mode || 'text-render',
      context: input.context || {},
      answers: input.answers || [],
      masterIds: input.masterIds || [],
      provider: input.provider || 'auto',
      dbFilePath: promptDbFile(),
      onChunk: send,
    });
    activePromptAdvance = job;
    job.promise.then((res) => {
      if (activePromptAdvance === job) activePromptAdvance = null;
      send({ type: 'done', ...res });
    });
    return { ok: true };
  });

  ipcMain.handle('prompt:cancel', () => {
    if (activePromptAdvance) { activePromptAdvance.cancel(); activePromptAdvance = null; }
    return { ok: true };
  });

  ipcMain.handle('prompt:masters', () => ({
    ok: true,
    masters: promptAdvancer.loadMasterPrompts(),
    path: promptAdvancer.DEFAULT_MASTER_PROMPTS_PATH,
  }));
  ipcMain.handle('prompt:library', () => ({
    ...promptAdvancer.loadShotLibrary(),
    path: promptAdvancer.DEFAULT_SHOT_LIBRARY_PATH,
  }));
  ipcMain.handle('ai:pickScript', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const picked = await dialog.showOpenDialog(win, {
      title: 'Import Multi-Shot Script (.md or .txt)',
      properties: ['openFile'],
      filters: [
        { name: 'Markdown & Text Scripts', extensions: ['md', 'txt', 'markdown'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) {
      return { ok: false, canceled: true };
    }
    const filePath = picked.filePaths[0];
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = scriptParser.parseMultiShotScript(raw);
      return { ...parsed, filePath, fileName: path.basename(filePath), rawText: raw };
    } catch (e) {
      return { ok: false, error: e.message || 'Could not read script file.' };
    }
  });
  ipcMain.handle('ai:previewAdaptiveStory', (_e, story) => storyArchitect.compileStory(story, {autoSave:false}));
  ipcMain.handle('ai:parseScript', (_e, rawText) => scriptParser.parseMultiShotScript(rawText));
  ipcMain.handle('ai:script:buildAgentPrompt', (_e, input) => ({
    ok: true,
    prompt: scriptParser.buildMultiShotAgentPrompt(input || {}),
  }));

  // ---------- Pillar 1: Room Acoustics Presets & Continuous Room-Tone Bed ----------
  ipcMain.handle('audio:listRoomPresets', () => ({ ok: true, presets: roomAcoustics.listRoomPresets() }));
  // ---------- Voice Space: environment / distance / direction / facing for dry studio voice ----------
  ipcMain.handle('audio:listVoiceSpace', () => ({
    ok: true, environments: voiceSpace.listEnvironments(), fx: voiceSpace.listVoiceFx(), defaults: voiceSpace.DEFAULTS,
  }));
  ipcMain.handle('audio:previewVoiceSpace', async (_e, input = {}) => {
    const src = String(input.path || '');
    if (!src || !fs.existsSync(src)) return { ok: false, error: 'Clip media not found.' };
    const settings = loadSettings();
    const dir = path.join(settings.outDir || defaultOutDir(), 'voice-space-preview');
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) { // keep the preview folder small
      const fp = path.join(dir, f);
      try { if (Date.now() - fs.statSync(fp).mtimeMs > 10 * 60 * 1000) fs.unlinkSync(fp); } catch (_) { /* ignore */ }
    }
    const out = path.join(dir, `vs_${input.bypass ? 'orig' : 'proc'}_${Date.now()}.wav`);
    const startSec = Math.max(0, Number(input.srcIn) || 0);
    const durationSec = Math.max(0.5, Math.min(12, Number(input.dur) || 8));
    const params = input.bypass ? { env: 'dry', micClean: false, fx: 'none', distance: 1 } : (input.params || {});
    const res = await voiceSpace.renderVoiceSpace({ input: src, output: out, params, startSec, durationSec });
    if (res.ok && media.isAllowedMedia(out, mediaRoots())) {
      res.url = `http://127.0.0.1:${serverPort}/media/${media.encodeMediaPath(out)}`;
    }
    return res;
  });
  // Timeline playback of a clip with Voice Space on: render (or reuse) a processed copy of exactly
  // the clip's source range with the export's own graph, and hand back a playable URL.
  ipcMain.handle('audio:voiceSpaceProxy', async (_e, input = {}) => {
    const filePath = String(input.path || '');
    if (!filePath || !media.isAllowedMedia(filePath, mediaRoots())) return { ok: false, error: 'Not an allowed media file.' };
    if (!voiceSpaceProxies) voiceSpaceProxies = require('./voice-space-proxy.cjs').createProxyCache(voiceSpaceCacheDir());
    const res = await voiceSpaceProxies.get({ filePath, srcIn: Number(input.srcIn) || 0, dur: Number(input.dur) || 0, params: input.params || {} });
    if (res.ok) res.url = `http://127.0.0.1:${serverPort}/media/${media.encodeMediaPath(res.path)}`;
    return res;
  });
  ipcMain.handle('audio:generateRoomToneBed', async (_e, input = {}) => {
    const settings = loadSettings();
    const outDir = path.join(settings.outDir || defaultOutDir(), 'room-tone');
    const presetId = String(input.presetId || 'dim-bar').replace(/[^a-z0-9_-]/gi, '');
    const durationSec = Math.max(1, Number(input.durationSec) || 30);
    const outPath = path.join(outDir, `room_tone_${presetId}_${Date.now()}.ogg`);
    const res = await roomAcoustics.generateRoomToneBed({ presetId, durationSec, outPath });
    if (!res.ok) return res;
    return { ...res, name: path.basename(outPath), url: mediaUrlFor(outPath) };
  });

  // ---------- Pillar 2: 3D Set Camera Snapper & Coverage Angle Picker ----------
  ipcMain.handle('ai:saveSetSnapshot', (_e, input = {}) => {
    const dataUrl = String((input && input.dataUrl) || '');
    const m = dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return { ok: false, error: 'Invalid PNG snapshot data.' };
    const settings = loadSettings();
    const dir = path.join(settings.outDir || defaultOutDir(), 'set-snapshots');
    fs.mkdirSync(dir, { recursive: true });
    const slug = String((input && input.label) || 'angle').replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || 'angle';
    const fileName = `${slug}_${Date.now()}.png`;
    const filePath = path.join(dir, fileName);
    fs.writeFileSync(filePath, Buffer.from(m[1], 'base64'));
    return { ok: true, path: filePath, name: fileName, url: mediaUrlFor(filePath) };
  });

  ipcMain.handle('ai:listCoverageAngles', () => {
    const settings = loadSettings();
    const baseDir = settings.outDir || defaultOutDir();
    const angles = [];
    const scanDirs = [path.join(baseDir, 'set-snapshots')];
    try {
      for (const ent of fs.readdirSync(baseDir, { withFileTypes: true })) {
        if (ent.isDirectory() && /coverage|set|angle/i.test(ent.name)) {
          scanDirs.push(path.join(baseDir, ent.name));
        }
      }
    } catch { /* ignore */ }
    const seen = new Set();
    for (const dir of scanDirs) {
      if (seen.has(dir) || !fs.existsSync(dir)) continue;
      seen.add(dir);
      try {
        for (const f of fs.readdirSync(dir)) {
          if (!/\.(png|jpe?g|webp)$/i.test(f)) continue;
          const full = path.join(dir, f);
          const st = fs.statSync(full);
          if (!st.isFile()) continue;
          angles.push({ path: full, name: f, url: mediaUrlFor(full), mtime: st.mtimeMs });
        }
      } catch { /* ignore */ }
    }
    angles.sort((a, b) => b.mtime - a.mtime);
    return { ok: true, angles: angles.slice(0, 24) };
  });

  let lightingRenderActive = false;
  ipcMain.handle('ai:renderLightingReference', async (_e, definition) => {
    if (lightingRenderActive) return { ok: false, error: 'A lighting reference is already rendering.' };
    lightingRenderActive = true;
    try {
      const directory = path.join(loadSettings().outDir || defaultOutDir(), 'set-snapshots');
      const result = await renderLightingReference(definition, directory);
      return result.ok ? { ...result, url: mediaUrlFor(result.path) } : result;
    } finally {
      lightingRenderActive = false;
    }
  });

  ipcMain.handle('ai:buildLocationRefMod', async (event, input = {}) => {
    const comfyLive = require('./comfy-live.cjs');
    const baseUrl = String((input && input.baseUrl) || '').trim() || comfyLive.comfyBaseUrl();
    const locOpts = {
      name: String((input && input.name) || 'set_location'),
      imagePaths: Array.isArray(input && input.imagePaths) ? input.imagePaths : [],
      baseUrl,
      subfolder: String((input && input.subfolder) || 'locations'),
      onEvent: (ev) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:job', { ...ev, mode: 'location-refmod' });
      },
    };
    return remoteNodeEnabled()
      ? await runRemoteNodeTask({ handler: 'refmods-location', request: locOpts, outDir: path.join(app.getPath('userData'), 'refmod-sets'), previewDir: previewRoot(), onEvent: locOpts.onEvent }).promise
      : refmodsLib.buildLocationRefModOnComfy(locOpts);
  });

  // ---------- Pillar 3: Reusable Lip-Sync (LatentSync / MuseTalk on Tranklena) ----------
  ipcMain.handle('ai:pickAudioFile', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const picked = await dialog.showOpenDialog(win, {
      title: 'Pick Dialogue Audio for Lip-Sync (.wav, .mp3, .ogg)',
      properties: ['openFile'],
      filters: [
        { name: 'Audio Files', extensions: ['wav', 'mp3', 'ogg', 'flac', 'm4a'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { ok: false, canceled: true };
    return { ok: true, path: picked.filePaths[0], name: path.basename(picked.filePaths[0]) };
  });

  ipcMain.handle('ai:lipSyncClip', async (event, input = {}) => {
    const settings = loadSettings();
    const outDir = settings.outDir || defaultOutDir();
    const previewDir = path.join(app.getPath('userData'), 'ai-previews');
    const workDir = path.join(app.getPath('userData'), 'ai-lipsync-work');
    fs.mkdirSync(workDir, { recursive: true });
    const jobTag = `ls-${Date.now().toString(36)}`;

    // Pre-bake manual Time Warp (speed) + timeline trim on the video clip if needed
    let effectiveVideo = input.videoPath;
    const vSpeed = Number(input.videoSpeed) || 1;
    const vSrcIn = Number(input.videoSrcIn) || 0;
    const vDur = Number(input.videoDur) || 0;
    if (effectiveVideo && (Math.abs(vSpeed - 1) > 0.005 || vSrcIn > 0.01 || vDur > 0)) {
      const warpedPath = path.join(workDir, `${jobTag}_warped.mp4`);
      const w = await lipsync.prepareTimeWarpedClip({
        videoPath: effectiveVideo,
        srcIn: vSrcIn,
        dur: vDur,
        speed: vSpeed,
        outPath: warpedPath,
      });
      if (!w.ok) return { ok: false, error: `Could not prepare time-warped clip: ${w.error}` };
      effectiveVideo = warpedPath;
    }

    // Pre-trim the audio clip to its exact timeline range if trimmed
    let effectiveAudio = input.audioPath;
    const aSrcIn = Number(input.audioSrcIn) || 0;
    const aDur = Number(input.audioDur) || 0;
    if (effectiveAudio && (aSrcIn > 0.01 || aDur > 0)) {
      const trimmedAudio = path.join(workDir, `${jobTag}_audio.wav`);
      const t = await lipsync.prepareTrimmedAudio({
        audioPath: effectiveAudio,
        srcIn: aSrcIn,
        dur: aDur,
        outPath: trimmedAudio,
      });
      if (!t.ok) return { ok: false, error: `Could not prepare trimmed audio: ${t.error}` };
      effectiveAudio = trimmedAudio;
    }

    const lipsyncOpts = {
      videoPath: effectiveVideo,
      audioPath: effectiveAudio,
      loopMode: input.loopMode || 'ping-pong',
      roomPreset: input.roomPreset || 'none',
      roomIntensity: input.roomIntensity != null ? input.roomIntensity : 1.0,
      speakerBbox: input.speakerBbox || null,
      outDir,
      previewDir,
      jobId: jobTag,
      onEvent: (ev) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:job', { ...ev, mode: 'lipsync' });
      },
    };
    const job = remoteNodeEnabled()
      ? runRemoteNodeTask({ handler: 'lipsync', request: lipsyncOpts, outDir, previewDir, jobId: jobTag, onEvent: lipsyncOpts.onEvent })
      : lipsync.runLipSyncJob(lipsyncOpts);
    const res = await job.promise;
    if (!res || !res.ok) return res;
    pickedMediaDirs.add(path.dirname(res.output));
    const dur = await lipsync.probeDuration(res.output);
    return { ...res, name: path.basename(res.output), url: mediaUrlFor(res.output), dur };
  });

  // Qwen3 character voices (Episode 1 cast) on the Tranklena voice server.
  ipcMain.handle('voice:qwenCast', () => castVoice.qwenCast());
  ipcMain.handle('voice:qwenSpeak', async (_e, input = {}) => {
    const res = await castVoice.qwenSpeak(input || {});
    if (!res || !res.ok) return res;
    const takes = res.takes.map((t) => {
      pickedMediaDirs.add(path.dirname(t.local));
      return { ...t, url: mediaUrlFor(t.local), name: path.basename(t.local) };
    });
    return { ...res, takes };
  });

  // Audio-First Studio: cadence-controlled TTS with auto-duration (no manual seconds!) at 360p · 6fps · 4 steps -> 48 kHz WAV
  ipcMain.handle('ai:audio:estimateCadence', (_e, text = '') => ({
    ok: true,
    estimate: audioTts.estimateSpeechDuration(text),
    agentPrompt: audioTts.TTS_CADENCE_AGENT_PROMPT,
  }));

  ipcMain.handle('ai:audio:generateVoice', async (event, input = {}) => {
    const settings = loadSettings();
    const mannimmateDir = settings.mannimmateDir;
    const outDir = path.join(settings.outDir || defaultOutDir(), 'voice_audio');
    fs.mkdirSync(outDir, { recursive: true });
    const dialogue = String(input.dialogue || '').trim();
    if (!dialogue) return { ok: false, error: 'Enter the dialogue line you want to generate.' };
    const delivery = String(input.delivery || '').trim();
    const refmodFile = String(input.refmod || '').trim();
    const refmodName = String(input.refmodName || 'Speaker').trim();
    const built = audioTts.buildCadenceVoicePrompt({ text: dialogue, refmodName, delivery });
    if (built.estimate.overLimit) {
      return { ok: false, error: 'This take exceeds 15 seconds. Split it at a dialogue boundary.' };
    }
    const seconds = built.seconds;

    const req = {
      mode: refmodFile ? 'refmod' : 'text-render',
      prompt: built.prompt,
      seconds,
      quality: '360',
      resolution: 360,
      steps: 4,
      fps: 6, // 6 fps = 4x fewer video frames while keeping full-rate 48 kHz audio!
      refmods: refmodFile ? [{ file: refmodFile, name: refmodName, identityStrength: 0.7, voiceStrength: 1.0 }] : [],
    };
    const jobId = `voice-${Date.now().toString(36)}`;
    const job = runMannimmateJob({
      mannimmateDir,
      python: settings.python,
      request: req,
      promptDir: path.join(app.getPath('userData'), 'ai-prompts'),
      previewDir: previewRoot(),
      jobId,
      outDir,
      onEvent: (ev) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:job', { ...ev, mode: 'voice-audio' });
      },
    });
    const res = await job.promise;
    if (!res || !res.ok || !res.path) {
      return { ok: false, error: (res && res.error) || 'Voice generation failed.' };
    }
    const slug = refmodsLib.slugForRefMod(refmodName || 'voice').slice(0, 20);
    const wavPath = path.join(outDir, `${slug}_${Date.now().toString(36)}.wav`);
    const { spawnSync } = require('node:child_process');
    const ext = spawnSync('ffmpeg', [
      '-hide_banner', '-y', '-i', res.path,
      '-vn', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
      wavPath,
    ], { windowsHide: true, timeout: 30000 });
    if (ext.status !== 0 || !fs.existsSync(wavPath)) {
      return { ok: false, error: 'Generated video had no extractable audio track.' };
    }
    pickedMediaDirs.add(outDir);
    const dur = await lipsync.probeDuration(wavPath);
    if (!dur) return { ok: false, error: 'Could not measure the generated voice track.' };
    return { ok: true, path: wavPath, url: mediaUrlFor(wavPath), name: path.basename(wavPath), dur };
  });

  // Voice Changer: transform a recorded/picked user voice clip into a Character RefMod's voice
  ipcMain.handle('ai:audio:voiceChange', async (event, input = {}) => {
    const settings = loadSettings();
    const mannimmateDir = settings.mannimmateDir;
    const outDir = path.join(settings.outDir || defaultOutDir(), 'voice_audio');
    fs.mkdirSync(outDir, { recursive: true });
    const sourceAudio = String(input.sourceAudioPath || '').trim();
    const refmodFile = String(input.refmod || '').trim();
    const refmodName = String(input.refmodName || 'Character').trim();
    const transcript = String(input.transcript || '').trim();
    if (!sourceAudio || !fs.existsSync(sourceAudio)) {
      return { ok: false, error: 'Record your voice or pick an audio file first.' };
    }
    if (!refmodFile) {
      return { ok: false, error: 'Pick a target Character RefMod voice.' };
    }
    const srcDur = await lipsync.probeDuration(sourceAudio);
    const seconds = Math.max(2, Math.min(15, Math.ceil(srcDur || 4)));
    const spokenPart = transcript
      ? `0.2s–${(seconds - 0.2).toFixed(1)}s: ${refmodName} speaks matching the exact pacing, emotion, and cadence of the user's delivery: <d>[English] ${transcript}</d>`
      : `0.2s–${(seconds - 0.2).toFixed(1)}s: ${refmodName} speaks naturally in their signature character voice with expressive cadence.`;

    const prompt = [
      `Close-up quiet studio portrait of ${refmodName} speaking into a close studio microphone in a dry treated booth.`,
      spokenPart,
      'overall_soundscape: Crystal-clear dry studio voice matching the character RefMod timbre, zero music, zero echo.',
      'non_diegetic_music: None.',
    ].join('\n');

    const jobId = `vc-${Date.now().toString(36)}`;
    const job = runMannimmateJob({
      mannimmateDir,
      python: settings.python,
      request: {
        mode: 'refmod',
        prompt,
        seconds,
        quality: '360',
        resolution: 360,
        steps: 4,
        fps: 6,
        refmods: [{ file: refmodFile, name: refmodName, identityStrength: 0.65, voiceStrength: 1.0 }],
      },
      promptDir: path.join(app.getPath('userData'), 'ai-prompts'),
      previewDir: previewRoot(),
      jobId,
      outDir,
      onEvent: (ev) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:job', { ...ev, mode: 'voice-change' });
      },
    });
    const res = await job.promise;
    if (!res || !res.ok || !res.path) {
      return { ok: false, error: (res && res.error) || 'Voice conversion failed.' };
    }
    const slug = refmodsLib.slugForRefMod(refmodName || 'vc').slice(0, 20);
    const wavPath = path.join(outDir, `vc_${slug}_${Date.now().toString(36)}.wav`);
    const { spawnSync } = require('node:child_process');
    const ext = spawnSync('ffmpeg', [
      '-hide_banner', '-y', '-i', res.path,
      '-vn', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
      wavPath,
    ], { windowsHide: true, timeout: 30000 });
    if (ext.status !== 0 || !fs.existsSync(wavPath)) {
      return { ok: false, error: 'Could not extract converted voice WAV.' };
    }
    pickedMediaDirs.add(outDir);
    const dur = await lipsync.probeDuration(wavPath);
    return { ok: true, path: wavPath, url: mediaUrlFor(wavPath), name: path.basename(wavPath), dur: dur || seconds };
  });

  // Save a microphone recording (webm/ogg bytes from renderer MediaRecorder) as 48 kHz WAV
  ipcMain.handle('ai:audio:saveRecording', async (_e, { bytes, name = 'mic_recording' } = {}) => {
    const settings = loadSettings();
    const outDir = path.join(settings.outDir || defaultOutDir(), 'voice_audio');
    const saved = audioRecording.saveMicRecordingToWav({ bytes, name, outDir });
    if (!saved.ok) return saved;
    pickedMediaDirs.add(outDir);
    const dur = await lipsync.probeDuration(saved.path);
    return { ok: true, path: saved.path, url: mediaUrlFor(saved.path), name: saved.name, dur };
  });

  // ---------- voice lines: recordings and their character voices live in <project>/voices ----------
  const dubDir = (folder) => path.join(folder && (projectFolders().includes(folder) || zdSessionDirs.has(folder)) ? folder : (loadSettings().outDir || defaultOutDir()), folder ? 'voices' : 'voice_audio');
  ipcMain.handle('dub:saveTake', async (_e, { bytes, name = 'line', folder = '' } = {}) => {
    const saved = audioRecording.saveMicRecordingToWav({ bytes, name, outDir: dubDir(folder) });
    if (!saved.ok) return saved;
    const level = levelVoice(saved.path);
    if (level.silent) return { ok: false, error: 'The recording is silent. Is the right microphone chosen?' };
    pickedMediaDirs.add(path.dirname(saved.path));
    return { ok: true, path: saved.path, dur: await lipsync.probeDuration(saved.path) };
  });
  ipcMain.handle('dub:warm', () => { voiceConverter.warm(); });
  // Which characters have a voice sample that can really be read?
  ipcMain.handle('dub:voices', (_e, cast) => (Array.isArray(cast) ? cast : []).filter((c) => c && c.voice && fs.existsSync(c.voice)).map((c) => c.id));
  // A voice for a character: any sound or video file; 3 to 30 seconds of clean speech are copied into the project.
  ipcMain.handle('dub:importVoice', async (event, { id = 'voice', folder = '' } = {}) => {
    const picked = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: 'Voice of the character (about 15 seconds of clean speech)', properties: ['openFile'], filters: [{ name: 'Sound or video', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'opus', 'aac', 'webm', 'mp4', 'mov', 'mkv'] }, { name: 'All files', extensions: ['*'] }] });
    if (picked.canceled || !picked.filePaths.length) return { ok: false, cancelled: true };
    return importVoice(picked.filePaths[0], path.join(dubDir(folder), 'cast'), id);
  });
  // The characters of another project: their voices and pictures are copied, so both projects stay independent.
  ipcMain.handle('dub:importCharacters', async (event, { folder = '' } = {}) => {
    const picked = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: 'Project folder to take the characters from', properties: ['openDirectory'] });
    if (picked.canceled || !picked.filePaths.length) return { ok: false, cancelled: true };
    return copyCharacters(picked.filePaths[0], path.join(dubDir(folder), 'cast'));
  });
  ipcMain.handle('dub:listen', () => { voiceConverter.listen(); });
  ipcMain.handle('dub:transcribe', async (_e, { bytes } = {}) => {
    const saved = audioRecording.saveMicRecordingToWav({ bytes, name: 'question', outDir: path.join(app.getPath('temp'), 'zaude-questions') });
    if (!saved.ok) return saved;
    try { return await voiceConverter.transcribe(saved.path); } finally { try { fs.unlinkSync(saved.path); } catch { /* gone */ } }
  });
  ipcMain.handle('dub:convert', async (_e, { source, voice, voiceName = 'voice', melody = true, test = false } = {}) => {
    for (const f of [source, voice]) if (!media.isAllowedMedia(f, mediaRoots()) || !fs.existsSync(f)) return { ok: false, error: `File not found: ${path.basename(String(f || ''))}` };
    const clean = String(voiceName).replace(/[^a-z0-9_-]+/gi, '_').slice(0, 24) || 'voice';
    const voiceWav = path.join(os.tmpdir(), `zaude_voice_${process.pid}_${clean}.wav`);
    const cut = require('node:child_process').spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', voice, '-vn', '-t', '14', '-ac', '1', '-ar', '44100', voiceWav], { timeout: 20000, windowsHide: true });
    if (cut.status !== 0) return { ok: false, error: 'The voice sample could not be read.' };
    const res = await voiceConverter.convert({ source, voice: voiceWav, target: voiceTarget(source, voice, clean, test), melody });
    try { fs.unlinkSync(voiceWav); } catch { /* ignore */ }
    if (res.ok) levelVoice(res.path);
    return res;
  });

  // Motion Recast Pre-Process Pass: extract keyframes + detect Character A/B & action summary
  ipcMain.handle('ai:recast:analyze', async (_e, input = {}) => {
    const outDir = path.join(app.getPath('userData'), 'ai-recast');
    const res = await videoAnalyzer.analyzeVideoMotion({
      videoPath: input.videoPath,
      start: input.start,
      end: input.end,
      outDir,
    });
    if (!res || !res.ok) return res;
    pickedMediaDirs.add(outDir);
    return {
      ...res,
      heroUrl: res.heroPath ? mediaUrlFor(res.heroPath) : null,
      stripUrl: res.stripPath ? mediaUrlFor(res.stripPath) : null,
    };
  });

  ipcMain.handle('ai:recast:build', (_e, input = {}) => videoAnalyzer.buildRecastRequest(input));
  ipcMain.handle('prompt:db:list', () => ({ ok: true, examples: promptAdvancer.loadPromptDb(promptDbFile()) }));
  ipcMain.handle('prompt:db:save', (_e, input) => promptAdvancer.saveExample(promptDbFile(), input || {}));
  ipcMain.handle('prompt:db:rate', (_e, input) => promptAdvancer.rateExample(promptDbFile(), input || {}));
  ipcMain.handle('prompt:db:remove', (_e, id) => promptAdvancer.removeExample(promptDbFile(), id));

  // ---------- Shot Composer: cohesive framing/depth/blocking/lighting prompts ----------
  ipcMain.handle('composition:list', () => ({
    ok: true,
    compositions: shotComposer.listCompositions(),
    styles: Object.values(shotComposer.STYLE_ANCHORS).map((a) => ({ id: a.id, label: a.label, tags: a.tags })),
  }));
  ipcMain.handle('composition:compose', (_e, input) => shotComposer.composeShot(input || {}));
  ipcMain.handle('composition:plan', (_e, input) => shotComposer.planSequence(input || {}));
  ipcMain.handle('composition:validate', (_e, input = {}) => shotComposer.validateCompositionPrompt(input.prompt || '', input));
  ipcMain.handle('composition:remember', (_e, input = {}) => shotComposer.rememberTestedPrompt({
    ...input,
    dbFilePath: promptDbFile(),
    rulesFile: path.join(ROOT, 'memory', 'rules.json'),
  }));

  // ---------- Modal.com Serverless Cloud GPU Final-Pass Backend ----------
  let activeModalDeploy = null;

  ipcMain.handle('modal:status', async () => {
    const settings = loadSettings();
    const status = await modalRunner.checkModalStatus({
      endpointUrl: settings.modalEndpoint,
      token: settings.modalToken,
    });
    return { ...status, savedGpu: settings.modalGpu || 'auto' };
  });

  ipcMain.handle('modal:usage', () => modalRunner.getModalUsage());

  ipcMain.handle('modal:stopAll', async () => {
    const settings = loadSettings();
    // 1. Cancel active Modal deploy if running
    if (activeModalDeploy) {
      try { activeModalDeploy.cancel(); } catch { /* ignore */ }
      activeModalDeploy = null;
    }
    // 2. Cancel active job if it's running on Modal, and remove all queued Modal jobs
    let cancelledJobs = 0;
    if (activeJob && activeJob.backend === 'modal') {
      try { activeJob.cancel(); } catch { /* ignore */ }
      cancelledJobs += 1;
    }
    for (let i = jobQueue.length - 1; i >= 0; i--) {
      if (jobQueue[i].input && jobQueue[i].input.backend === 'modal') {
        const [removed] = jobQueue.splice(i, 1);
        removed.send({ type: 'cancelled', message: 'Stopped via Modal Stop All.' });
        cancelledJobs += 1;
      }
    }
    broadcastQueueStatus();
    // 3. Interrupt Modal ComfyUI and terminate all running Modal containers
    const res = await modalRunner.stopAllModal({
      endpointUrl: settings.modalEndpoint,
      token: settings.modalToken,
    });
    const freshUsage = await modalRunner.getModalUsage({ fresh: true });
    return { ...res, cancelledJobs, usage: freshUsage };
  });

  ipcMain.handle('modal:saveConfig', (_e, input = {}) => {
    const current = loadSettings();
    const next = {
      ...current,
      modalEndpoint: typeof input.endpointUrl === 'string' ? input.endpointUrl.trim() : current.modalEndpoint,
      modalGpu: typeof input.gpu === 'string' && input.gpu.trim() ? input.gpu.trim() : current.modalGpu,
      modalToken: typeof input.token === 'string' ? input.token.trim() : current.modalToken,
    };
    saveSettings(next);
    return { ok: true, modalEndpoint: next.modalEndpoint, modalGpu: next.modalGpu };
  });

  ipcMain.handle('modal:plan', async (_e, { request = {}, useAi = false, provider = 'auto' } = {}) => {
    if (!useAi) return modalRunner.recommendModalPlan(request);
    const { promise } = modalRunner.askAiForModalPlan({ request, provider });
    return promise;
  });

  ipcMain.handle('modal:estimate', (_e, opts = {}) => modalRunner.estimateModalCost(opts));

  ipcMain.handle('modal:deploy', (event, { gpu = 'L40S' } = {}) => {
    if (activeModalDeploy) return { ok: false, error: 'A Modal deploy is already running.' };
    const send = (payload) => {
      if (!event.sender.isDestroyed()) event.sender.send('modal:event', payload);
    };
    const job = modalRunner.deployModalServer({ gpu, onLog: send });
    activeModalDeploy = job;
    job.promise.then((res) => {
      if (activeModalDeploy === job) activeModalDeploy = null;
      if (res && res.ok && res.endpointUrl) {
        const cur = loadSettings();
        saveSettings({ ...cur, modalEndpoint: res.endpointUrl, modalGpu: res.gpu || cur.modalGpu });
      }
      send({ type: 'finished', ...res });
    });
    return { ok: true };
  });

  ipcMain.handle('ai:refmods:add', (_e, input) => {
    const entry = refmodsLib.createRefModFolder(refmodsRoot(), input || {});
    return {
      ok: true,
      entry: {
        ...entry,
        headshotUrl: entry.headshotPath ? mediaUrlFor(entry.headshotPath) : null,
        walkUrl: entry.walkPath ? mediaUrlFor(entry.walkPath) : null,
      },
    };
  });

  let activeRefmodPreview = null; // { slug, cancel }
  const refmodPreviewQueue = [];  // [{ mod, mannimmateDir, settings, sender }]

  function broadcastRefmodQueue(sender) {
    const queuedSlugs = [
      ...(activeRefmodPreview ? [activeRefmodPreview.slug] : []),
      ...refmodPreviewQueue.map((x) => x.mod.slug),
    ];
    if (sender && !sender.isDestroyed()) {
      sender.send('ai:refmodProgress', {
        type: 'queue',
        activeSlug: activeRefmodPreview ? activeRefmodPreview.slug : null,
        queuedSlugs,
        remaining: queuedSlugs.length,
      });
    }
  }

  function pumpRefmodPreviewQueue() {
    if (activeRefmodPreview || !refmodPreviewQueue.length) return;
    const item = refmodPreviewQueue.shift();
    const { mod, mannimmateDir, settings, sender } = item;
    const send = (payload) => {
      if (sender && !sender.isDestroyed()) sender.send('ai:refmodProgress', { slug: mod.slug, ...payload });
    };
    const job = refmodsLib.generateRefModAssets({
      refmodsRoot: refmodsRoot(),
      mannimmateDir,
      python: settings.python,
      mod,
      onEvent: send,
    });
    activeRefmodPreview = { slug: mod.slug, cancel: job.cancel, sender };
    send({ type: 'start', label: `Generating preview for ${mod.firstName || mod.slug}…` });
    broadcastRefmodQueue(sender);

    job.promise.then((res) => {
      activeRefmodPreview = null;
      if (res && res.ok && res.entry) {
        send({
          type: 'done',
          entry: {
            ...res.entry,
            headshotUrl: res.entry.headshotPath ? mediaUrlFor(res.entry.headshotPath) : null,
            walkUrl: res.entry.walkPath ? mediaUrlFor(res.entry.walkPath) : null,
          },
        });
      } else {
        send({ type: 'error', error: (res && res.error) || 'Preview failed' });
      }
      broadcastRefmodQueue(sender);
      pumpRefmodPreviewQueue();
    });
  }

  ipcMain.handle('ai:refmods:generatePreview', async (event, input) => {
    const settings = loadSettings();
    const mannimmateDir = String((input && input.mannimmateDir) || '').trim() || settings.mannimmateDir;
    const mod = input && input.mod;
    if (!mod || !mod.file) return { ok: false, error: 'No RefMod specified.' };
    const slug = mod.slug || refmodsLib.slugForRefMod(mod.file);
    const already = (activeRefmodPreview && activeRefmodPreview.slug === slug)
      || refmodPreviewQueue.some((x) => x.mod.slug === slug);
    if (!already) {
      refmodPreviewQueue.push({ mod: { ...mod, slug }, mannimmateDir, settings, sender: event.sender });
      broadcastRefmodQueue(event.sender);
      pumpRefmodPreviewQueue();
    }
    return { ok: true, queued: 1 };
  });

  ipcMain.handle('ai:refmods:generateMissing', (event, input) => {
    const settings = loadSettings();
    const mannimmateDir = String((input && input.mannimmateDir) || '').trim() || settings.mannimmateDir;
    const mods = Array.isArray(input && input.mods) ? input.mods : [];
    let added = 0;
    for (const mod of mods) {
      if (!mod || !mod.file) continue;
      if (mod.hasHeadshot && mod.hasWalk) continue;
      const slug = mod.slug || refmodsLib.slugForRefMod(mod.file);
      const already = (activeRefmodPreview && activeRefmodPreview.slug === slug)
        || refmodPreviewQueue.some((x) => x.mod.slug === slug);
      if (already) continue;
      refmodPreviewQueue.push({ mod: { ...mod, slug }, mannimmateDir, settings, sender: event.sender });
      added++;
    }
    broadcastRefmodQueue(event.sender);
    pumpRefmodPreviewQueue();
    return { ok: true, queued: added, total: (activeRefmodPreview ? 1 : 0) + refmodPreviewQueue.length };
  });

  ipcMain.handle('ai:refmods:cancelQueue', (event) => {
    refmodPreviewQueue.length = 0;
    if (activeRefmodPreview) {
      activeRefmodPreview.cancel();
    }
    broadcastRefmodQueue(event.sender);
    return { ok: true };
  });

  // ---------- Unified Mannimmate AI Studio (Text->Video, RefMod, Auto, Coverage) ----------
  ipcMain.handle('ai:mannimmate:options', async (_e, dirOverride) => {
    const settings = loadSettings();
    const mannimmateDir = String(dirOverride || '').trim() || settings.mannimmateDir;
    return mannimmate.fetchOptions({ mannimmateDir, python: settings.python });
  });

  ipcMain.handle('ai:local:info', () => localRunner.detectLocalSetup());

  ipcMain.handle('ai:tranklena:check', () => require('./tranklena-check.cjs').checkConnection());

  // ---------- Remote GPU workers (MiniMax H3 laptop worker + GPU Management) ----------
  async function workerSnapshotById(workerId = '', { requireEnabled = false } = {}) {
    const cfg = workerSettings();
    let worker = workerId
      ? cfg.workers.find((w) => w.id === workerId)
      : (cfg.workers.find((w) => w.enabled) || cfg.workers[0]);
    if (requireEnabled && worker && !worker.enabled) worker = null;
    if (!worker) return { cfg, worker: null, snapshot: null };
    const snapshot = await workerClient.getWorkerSnapshot(worker);
    return { cfg, worker, snapshot };
  }

  ipcMain.handle('worker:list', async () => {
    const cfg = workerSettings();
    const [local, snapshots, tranklena] = await Promise.all([
      localProbe.localDevice({ activeJob }),
      Promise.all(cfg.workers.map((w) => workerClient.getWorkerSnapshot(w))),
      localProbe.probeTranklena(),
    ]);
    return {
      ok: true,
      routing: cfg.routing,
      local,
      workers: snapshots.map((s) => ({ ...s, config: sanitizeWorker(cfg.workers.find((w) => w.id === s.id) || s) })),
      tranklena,
      config_file: workersFile(),
      active_job: activeJob ? { id: activeJob.id, backend: activeJob.backend || 'remote', est_sec: activeJob.estSec || null, remaining_eta: activeJob.remainingEta ?? null } : null,
    };
  });

  ipcMain.handle('worker:config:get', () => {
    const cfg = workerSettings();
    return { ok: true, routing: cfg.routing, workers: cfg.workers.map(sanitizeWorker), config_file: workersFile() };
  });

  ipcMain.handle('worker:config:update', async (_e, { id, patch } = {}) => {
    const cfg = workerSettings();
    const existing = cfg.workers.find((w) => w.id === id);
    if (!existing) return { ok: false, error: `Unknown worker: ${id}` };
    const nextPatch = patch && typeof patch === 'object' ? patch : {};
    if (nextPatch.url !== undefined && !workerClient.isValidWorkerUrl(String(nextPatch.url).trim())) {
      return { ok: false, error: 'Worker URL must be http:// or https://.' };
    }
    const merged = workerClient.normalizeWorker({
      ...existing,
      ...nextPatch,
      id: existing.id,
      priority: nextPatch.priority !== undefined ? nextPatch.priority : existing.priority,
      enabled: nextPatch.enabled !== undefined ? Boolean(nextPatch.enabled) : existing.enabled,
    });
    const saved = workerClient.updateWorkersConfig(workersFile(), (current) => ({
      ...current,
      workers: current.workers.map((w) => (w.id === id ? merged : w)),
    }));
    let control = null;
    try {
      if (nextPatch.enabled !== undefined) {
        control = await workerClient.controlWorker(merged, merged.enabled ? 'enable' : 'disable');
      } else if (nextPatch.priority !== undefined) {
        control = await workerClient.controlWorker(merged, 'set_priority', { priority: merged.priority });
      }
    } catch (error) {
      control = { ok: false, warning: `Worker config saved, but live control failed: ${error.message || error}` };
    }
    workerClient.clearCapabilitiesCache();
    return { ok: true, routing: saved.routing, workers: saved.workers.map(sanitizeWorker), control };
  });

  ipcMain.handle('worker:config:add', async (_e, input = {}) => {
    const cfg = workerSettings();
    const name = String(input.name || '').trim();
    const url = String(input.url || '').trim().replace(/\/+$/, '');
    if (!name) return { ok: false, error: 'Worker name is required.' };
    if (!workerClient.isValidWorkerUrl(url)) return { ok: false, error: 'Worker URL must start with http:// or https://.' };
    if (!String(input.token || '').trim() && !String(input.token_file || '').trim()) {
      return { ok: false, error: 'Provide a worker token or a token_file path.' };
    }
    const baseId = String(input.id || name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || `worker-${Date.now().toString(36)}`;
    let workerId = baseId;
    let n = 2;
    while (cfg.workers.some((w) => w.id === workerId)) workerId = `${baseId}-${n++}`;
    const worker = workerClient.normalizeWorker({
      id: workerId, name, url, gpu_label: input.gpu_label || '',
      token_file: input.token_file || '', token: input.token || '',
      enabled: input.enabled !== false, priority: input.priority ?? 50,
      kind: 'h3-worker', notes: input.notes || '',
    });
    const saved = workerClient.updateWorkersConfig(workersFile(), (current) => ({ ...current, workers: [...current.workers, worker] }));
    const added = saved.workers.find((w) => w.id === workerId);
    return { ok: true, worker: added ? sanitizeWorker(added) : null, workers: saved.workers.map(sanitizeWorker) };
  });

  ipcMain.handle('worker:config:remove', (_e, { id } = {}) => {
    const saved = workerClient.updateWorkersConfig(workersFile(), (current) => ({ ...current, workers: current.workers.filter((w) => w.id !== id) }));
    workerClient.clearCapabilitiesCache();
    return { ok: true, workers: saved.workers.map(sanitizeWorker) };
  });

  ipcMain.handle('worker:routing:set', (_e, patch = {}) => {
    const allowed = ['prefer_worker_for_preview', 'auto_route_preview', 'auto_max_resolution', 'auto_max_seconds'];
    const saved = workerClient.updateWorkersConfig(workersFile(), (current) => {
      const routing = { ...current.routing };
      for (const key of allowed) {
        if (patch[key] === undefined) continue;
        if (key === 'auto_max_resolution') routing[key] = Math.max(320, Math.min(720, Math.round(Number(patch[key]) || 320)));
        else if (key === 'auto_max_seconds') routing[key] = Math.max(1, Math.min(15, Number(patch[key]) || 4));
        else routing[key] = Boolean(patch[key]);
      }
      return { ...current, routing };
    });
    return { ok: true, routing: saved.routing };
  });

  ipcMain.handle('worker:test', async (_e, { id } = {}) => {
    const { worker } = await workerSnapshotById(id);
    if (!worker) return { ok: false, error: 'Worker not configured.' };
    return workerClient.testWorker(worker);
  });

  ipcMain.handle('worker:route', async (_e, input = {}) => {
    const { worker, snapshot } = await workerSnapshotById(input && input.workerId);
    if (!worker) {
      return { ok: false, evaluation: { ok: false, errors: [{ code: 'no_worker', message: 'No GPU worker configured. Add one in GPU Management.' }], notes: [], fallback_available: true, fallback_backend: 'remote' } };
    }
    const snapshotForRoute = snapshot ? { ...snapshot, ...worker, gpu_label: worker.gpu_label || snapshot.gpu_label } : null;
    const evaluation = workerRouter.evaluateWorkerRoute(input, snapshotForRoute);
    return { ok: evaluation.ok, evaluation, worker: sanitizeWorker(worker) };
  });

  ipcMain.handle('ai:mannimmate:doctor', async (_e, dirOverride) => {
    const settings = loadSettings();
    const mannimmateDir = String(dirOverride || '').trim() || settings.mannimmateDir;
    return mannimmate.runDoctor({ mannimmateDir, python: settings.python });
  });

  ipcMain.handle('ai:extractFrame', async (_e, { filePath, timeSec, tag }) => {
    if (typeof filePath !== 'string' || !media.isAllowedMedia(filePath, mediaRoots())) {
      return { ok: false, error: 'Not an allowed video file.' };
    }
    const safeTag = String(tag || 'frame').replace(/[^a-zA-Z0-9_-]/g, '');
    const outPng = path.join(previewRoot(), `${safeTag}_${Date.now()}_${Math.floor(Math.random() * 1000)}.png`);
    const res = await frameToFrame.extractFrameAt(filePath, timeSec, outPng);
    if (!res.ok) return res;
    pickedMediaDirs.add(path.dirname(res.path));
    return { ok: true, path: res.path, url: mediaUrlFor(res.path) };
  });

  // Trims a shortened timeline clip to its exact [startSec, endSec] range so FrameContinue
  // continues from the visible timeline cut rather than the cut-off tail of the full file.
  ipcMain.handle('ai:trimSeedClip', async (_e, { filePath, startSec = 0, endSec = 0 }) => {
    if (typeof filePath !== 'string' || !media.isAllowedMedia(filePath, mediaRoots())) {
      return { ok: false, error: 'Not an allowed video file.' };
    }
    const s = Math.max(0, Number(startSec) || 0);
    const e = Math.max(s + 0.25, Number(endSec) || 0);
    fs.mkdirSync(previewRoot(), { recursive: true });
    const outMp4 = path.join(previewRoot(), `seed_trimmed_${Date.now()}_${Math.floor(Math.random() * 1000)}.mp4`);
    const { spawnSync } = require('node:child_process');
    const r = spawnSync('ffmpeg', [
      '-y', '-ss', s.toFixed(3), '-to', e.toFixed(3), '-i', filePath,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
      outMp4,
    ], { encoding: 'utf8', timeout: 45000, windowsHide: true });
    if (r.status !== 0 || !fs.existsSync(outMp4)) {
      return { ok: false, error: (r.stderr || '').slice(-200) || 'Failed to trim seed clip.' };
    }
    pickedMediaDirs.add(path.dirname(outMp4));
    return { ok: true, path: outMp4 };
  });

  ipcMain.handle('ai:mannimmate:pickFile', async (event, kind) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const filters = kind === 'video'
      ? [{ name: 'Videos', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v'] }]
      : [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }];
    const res = await dialog.showOpenDialog(win, {
      title: kind === 'video' ? 'Choose source video' : 'Choose reference image',
      properties: ['openFile'],
      filters,
    });
    if (res.canceled || !res.filePaths.length) return null;
    const chosen = res.filePaths[0];
    pickedMediaDirs.add(path.dirname(chosen));
    return { path: chosen, url: mediaUrlFor(chosen) };
  });

  ipcMain.handle('ai:mannimmate:start', (event, input = {}) => {
    if (!input || typeof input !== 'object') return { ok: false, error: 'A generation request is required.' };
    const preparedDialogue = input.dialogueCheck ? prepareDialogueShot(input) : null;
    if (preparedDialogue && !preparedDialogue.ok) return preparedDialogue;
    const settings = loadSettings();
    const mannimmateDir = String((input && input.mannimmateDir) || '').trim() || settings.mannimmateDir;
    if (mannimmateDir !== settings.mannimmateDir) {
      saveSettings({ ...settings, mannimmateDir });
    }
    const id = crypto.randomUUID();
    const shotNumber = Number.isSafeInteger(input.shotNumber) && input.shotNumber > 0 ? input.shotNumber : null;
    const send = (payload) => {
      if (!event.sender.isDestroyed()) event.sender.send('ai:job', { id, shotNumber, ...payload });
    };
    const estimatedRequest = preparedDialogue?.timing ? { ...input, seconds: preparedDialogue.timing.seconds } : input;
    const estSec = input && input.backend === 'worker'
      ? workerRouter.estimateWorkerSeconds(estimatedRequest)
      : mannimmate.estimateJobSeconds(estimatedRequest);
    const queuePos = (activeJob ? 1 : 0) + jobQueue.length + 1;
    jobQueue.push({ id, input, mannimmateDir, settings, send, estSec, preparedDialogue });
    if (shotNumber) send({ type: 'scriptQueued' });
    pumpJobQueue();
    broadcastQueueStatus();
    return { ok: true, id, queuePos, etaSec: estSec };
  });

  enqueueExternalShot = (input, opts = {}) => {
    const settings = loadSettings();
    const mannimmateDir = String((input && input.mannimmateDir) || '').trim() || settings.mannimmateDir;
    const id = (opts && opts.id) || crypto.randomUUID();
    const onDone = (opts && typeof opts.onDone === 'function') ? opts.onDone : null;
    const shotNumber = Number.isSafeInteger(input.shotNumber) && input.shotNumber > 0 ? input.shotNumber : null;
    const send = (payload) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.webContents.isDestroyed()) win.webContents.send('ai:job', { id, shotNumber, ...payload });
      }
    };
    const estSec = mannimmate.estimateJobSeconds(input);
    const queuePos = (activeJob ? 1 : 0) + jobQueue.length + 1;
    jobQueue.push({ id, input, mannimmateDir, settings, send, estSec, onDone });
    if (shotNumber) send({ type: 'scriptQueued' });
    pumpJobQueue();
    broadcastQueueStatus();
    return { ok: true, id, queuePos, etaSec: estSec };
  };

  getQueueSnapshot = () => jobQueue.map((j, idx) => ({
    id: j.id,
    queuePos: idx + (activeJob ? 2 : 1),
    estSec: j.estSec,
    shotNumber: (j.input && j.input.shotNumber) || null,
    mode: (j.input && j.input.mode) || '',
    prompt: String((j.input && j.input.prompt) || '').slice(0, 120),
  }));

  cancelExternalJob = (id) => {
    if (!id && activeJob) {
      activeJob.cancel();
      return { ok: true, cancelledId: activeJob.id };
    }
    if (activeJob && activeJob.id === id) {
      activeJob.cancel();
      return { ok: true, cancelledId: id };
    }
    const idx = jobQueue.findIndex((j) => j.id === id);
    if (idx >= 0) {
      const [removed] = jobQueue.splice(idx, 1);
      if (removed && removed.send) removed.send({ type: 'cancelled', message: 'Removed from queue' });
      if (removed && typeof removed.onDone === 'function') {
        try { removed.onDone({ ok: false, cancelled: true, error: 'Removed from queue' }); } catch { /* ignore */ }
      }
      broadcastQueueStatus();
      return { ok: true, cancelledId: id };
    }
    return { ok: false, error: 'Job not found in active or queued renders.' };
  };

  // Printer-style GPU Waitlist & Auto-Idle Spooler (monitors Tranklena GPU every 30s;
  // auto-starts waitlisted shots after 10 min of GPU idle, preempts & resumes on user takeover)
  const probeTranklenaGpu = () => new Promise((resolve) => {
    const child = spawn('ssh', [
      '-o', 'ConnectTimeout=5', '-o', 'BatchMode=yes', 'tranklena',
      'nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits',
    ], { windowsHide: true });
    let out = '';
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolve({ ok: false, utilPct: 100 }); }, 8000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.on('error', () => { clearTimeout(t); resolve({ ok: false, utilPct: 100 }); });
    child.on('close', (code) => {
      clearTimeout(t);
      if (code !== 0) return resolve({ ok: false, utilPct: 100 });
      const parts = out.trim().split(/\r?\n/)[0]?.split(',').map((s) => Number(s.trim())) || [];
      if (parts.length < 3 || !Number.isFinite(parts[0])) return resolve({ ok: false, utilPct: 100 });
      resolve({ ok: true, utilPct: parts[0], vramUsedMb: parts[1], vramTotalMb: parts[2], externalBusy: false });
    });
  });

  gpuSpooler = createGpuSpooler({
    idleMinutes: 10,
    idleUtilPct: 5,
    pollIntervalMs: 15_000,
    probeGpu: probeTranklenaGpu,
    executeJob: (spJob) => {
      let resolveJob;
      const promise = new Promise((resolve) => { resolveJob = resolve; });
      const enq = enqueueExternalShot(spJob.request, {
        id: spJob.id,
        onDone: (res) => resolveJob(res || { ok: false, error: 'Shot finished without output' }),
      });
      const id = (enq && enq.id) || spJob.id;
      return {
        promise,
        cancel: () => { if (id) cancelExternalJob(id); },
      };
    },
    onEvent: (ev) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.webContents.isDestroyed()) win.webContents.send('gpu:spooler', ev);
      }
    },
  });
  gpuSpooler.startMonitor();

  // Pick up any offline-queued stories written to <userData>/pending-queue.json while Zaude was closed
  setTimeout(() => {
    try {
      const pendingFile = path.join(app.getPath('userData'), 'pending-queue.json');
      if (!fs.existsSync(pendingFile)) return;
      const items = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
      fs.unlinkSync(pendingFile);
      if (!Array.isArray(items) || !items.length) return;
      for (const item of items) {
        let rawMd = String(item.markdown || '');
        if (!rawMd && item.scriptPath && fs.existsSync(item.scriptPath)) {
          rawMd = fs.readFileSync(item.scriptPath, 'utf8');
        }
        if (!rawMd.trim()) continue;
        const parsed = scriptParser.parseMultiShotScript(rawMd);
        if (!parsed.ok || !parsed.shots.length) continue;
        const wantedNums = Array.isArray(item.shotNumbers) && item.shotNumbers.length
          ? new Set(item.shotNumbers.map(Number)) : null;
        let prev = null;
        for (const shot of parsed.shots) {
          if (wantedNums && !wantedNums.has(Number(shot.shotNumber))) continue;
          const reqObj = {
            backend: item.backend || (shot.engine === 'local' ? 'local' : (shot.engine === 'modal' ? 'modal' : 'remote')),
            mode: shot.mode || (shot.refmods.length ? 'refmod' : 'text-render'),
            refmodMode: shot.refmodMode || 'generate',
            prompt: shot.prompt,
            refmods: shot.refmods,
            locationRefMod: shot.locationRefMod || '',
            backgroundImage: shot.backgroundImage || '',
            seconds: shot.seconds || 5,
            quality: String(shot.resolution || 640),
            fps: shot.fps || 24,
            steps: shot.steps || undefined,
            aspect: shot.aspect || '16:9',
            seed: shot.seed ?? undefined,
            roomAcoustics: shot.roomAcoustics || '',
            shotNumber: shot.shotNumber,
            dryRun: Boolean(item.dryRun),
          };
          if (reqObj.refmodMode === 'continue' && prev && prev.shotNumber === shot.shotNumber - 1) {
            reqObj.continuationFrom = prev.id;
          }
          const enq = enqueueExternalShot(reqObj);
          if (enq && enq.ok) prev = { shotNumber: shot.shotNumber, id: enq.id };
        }
      }
    } catch { /* non-fatal */ }
  }, 4000);

  // Queue 1 or more selected timeline clips for Upscale & Face-Fix (RefMod 2nd Pass or Fast RealESRGAN 2×).
  ipcMain.handle('ai:upscaleCapabilities', () => upscaleLib.checkUpscaleCapabilities());

  // DENO Two-Stage MiniMax H3 latent upscale + refinement IPC handlers.
  ipcMain.handle('ai:denoCapabilities', () => denoUpscaleLib.checkDenoCapabilities());
  ipcMain.handle('ai:denoInspectTake', (_e, filePath) => {
    const take = denoUpscaleLib.resolveTakeLatent(filePath);
    const settings = loadSettings();
    const cache = settings.outDir ? denoUpscaleLib.loadDenoCache(settings.outDir) : { entries: {} };
    const cachedEntry = take.stage1CacheKey ? cache.entries[take.stage1CacheKey] || null : null;
    const previews = denoUpscaleLib.ALLOWED_MULTIPLIERS.map((m) => ({
      multiplier: m,
      ...denoUpscaleLib.computeUpscaledDimensions(take.width || 576, take.height || 320, m),
      vram: denoUpscaleLib.estimateDenoVram({
        width: take.width || 576,
        height: take.height || 320,
        seconds: take.duration || 5,
        fps: take.fps || 24,
        multiplier: m,
      }),
    }));
    return { ok: true, take, cachedEntry, previews, allowedMultipliers: denoUpscaleLib.ALLOWED_MULTIPLIERS };
  });
  ipcMain.handle('ai:denoUpscaleTake', (event, payload = {}) => {
    const settings = loadSettings();
    const mannimmateDir = settings.mannimmateDir;
    const videoPath = String(payload.path || payload.video || '').trim();
    if (!videoPath || !fs.existsSync(videoPath)) {
      return { ok: false, error: 'Source video take not found on disk.' };
    }
    const take = denoUpscaleLib.resolveTakeLatent(videoPath);
    if (!take.hasLatent && payload.reuseLatent !== false) {
      return { ok: false, error: take.reason || 'This take has no saved first-stage latent (.h3latent.safetensors).' };
    }
    const multiplier = Number(payload.multiplier) || 1.2;
    const stage2Steps = Math.max(1, Math.min(7, Math.round(Number(payload.stage2Steps) || denoUpscaleLib.DEFAULT_STAGE2_STEPS)));
    const keepOriginalAudio = payload.keepOriginalAudio !== false;
    const id = crypto.randomUUID();
    const send = (p) => {
      if (!event.sender.isDestroyed()) event.sender.send('ai:job', { id, ...p });
    };
    const input = {
      mode: 'upscale-deno',
      video: videoPath,
      latentFile: take.latentFile,
      multiplier,
      stage2Steps,
      totalSteps: denoUpscaleLib.DEFAULT_STAGE1_STEPS,
      keepOriginalAudio,
      prompt: String(payload.prompt || take.prompt || ''),
      // Without replaceClipId the original take stays on the timeline for comparison.
      replaceClipId: payload.replaceClipId || undefined,
    };
    const estSec = multiplier >= 1.8 ? 140 : 85;
    const queuePos = (activeJob ? 1 : 0) + jobQueue.length + 1;
    jobQueue.push({ id, input, mannimmateDir, settings, send, estSec });
    pumpJobQueue();
    broadcastQueueStatus();
    return { ok: true, id, queuePos, etaSec: estSec, multiplier, stage2Steps, keepOriginalAudio };
  });

  const isRecipe = (f) => typeof f === 'string' && /\.json$/i.test(f) && mediaRoots().some((p) => { const r = path.relative(path.resolve(p), path.resolve(f)); return r && !r.startsWith('..') && !path.isAbsolute(r); }) && fs.existsSync(f);
  // Makes a shot again from its recipe, with other words, another seed or another length.
  ipcMain.handle('ai:recipe:read', (_e, file) => {
    try { if (!isRecipe(file)) throw new Error('This recipe does not belong to the open project.'); return { ok: true, prompt: shotRecipes.promptOf(file), seconds: shotRecipes.read(file).frames / 24 }; } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('ai:recipe:run', (event, { recipe, changes = {}, name = 'shot', replaceClipId } = {}) => {
    try {
      if (!isRecipe(recipe)) throw new Error('This recipe does not belong to the open project.');
      shotRecipes.change(shotRecipes.read(recipe), changes); // wrong wishes are told at once, not after waiting
    } catch (e) { return { ok: false, error: e.message }; }
    const settings = loadSettings(); const id = crypto.randomUUID();
    const send = (p) => { if (!event.sender.isDestroyed()) event.sender.send('ai:job', { id, ...p }); };
    const queuePos = (activeJob ? 1 : 0) + jobQueue.length + 1;
    jobQueue.push({ id, input: { mode: 'recipe', recipe, changes, name, replaceClipId, prompt: changes.prompt || '', outDir: path.join(path.dirname(path.dirname(recipe)), 'shots') }, mannimmateDir: settings.mannimmateDir, settings, send, estSec: 75 });
    pumpJobQueue(); broadcastQueueStatus();
    return { ok: true, id, queuePos };
  });

  // Finishing a shot with H3: "redraw" = drawn again by H3 Image, "lips" = the mouth follows the new voice. look: only count the drawings.
  ipcMain.handle('ai:finishShot', async (event, { kind, clipId, path: video, srcIn = 0, dur, fileDur, name, folder, voices = [], words = '', box = null, look = false } = {}) => {
    const good = (f) => typeof f === 'string' && media.isAllowedMedia(f, mediaRoots()) && fs.existsSync(f);
    if (!['redraw', 'lips'].includes(kind) || !good(video) || !(dur > 0) || !(fileDur > 0)) return { ok: false, error: 'This shot has no usable video file.' };
    const shot = { video, srcIn: Number(srcIn) || 0, dur: Number(dur), fileDur: Number(fileDur) };
    try {
      if (look) return { ok: true, ...(await shotFinish.countDrawings(shot)) };
      if (kind === 'lips') { shotFinish.boxOf(box, 864, 480); if (!voices.length || !voices.every((v) => good(v.path))) throw new Error('There is no new voice on this shot yet.'); }
    } catch (e) { return { ok: false, error: e.message }; }
    const settings = loadSettings(); const id = crypto.randomUUID(); const send = (p) => { if (!event.sender.isDestroyed()) event.sender.send('ai:job', { id, ...p }); };
    const home = folder && (projectFolders().includes(folder) || zdSessionDirs.has(folder)) ? path.join(folder, 'shots') : settings.outDir; const queuePos = (activeJob ? 1 : 0) + jobQueue.length + 1;
    jobQueue.push({ id, input: { ...shot, mode: kind === 'lips' ? 'lips' : 'upscale-h3image', voices, words: String(words || ''), box, name: String(name || 'shot'), outDir: home, replaceClipId: clipId, prompt: '' }, mannimmateDir: settings.mannimmateDir, settings, send, estSec: kind === 'lips' ? 100 : 500 });
    pumpJobQueue(); broadcastQueueStatus(); return { ok: true, id, queuePos };
  });

  ipcMain.handle('ai:upscaleClips', (event, { clips = [], method = 'refmod-refine', quality = '640' } = {}) => {
    const settings = loadSettings();
    const mannimmateDir = settings.mannimmateDir;
    const valid = (Array.isArray(clips) ? clips : []).filter((c) => c && c.clipId && c.path && fs.existsSync(c.path));
    if (!valid.length) return { ok: false, error: 'No valid video clips selected to upscale.' };
    const mode = method === 'esrgan-2x' ? 'upscale-esrgan' : (method === 'seedvr2-1080p' ? 'upscale-seedvr2' : 'upscale-refmod');
    const jobs = [];
    for (const c of valid) {
      const id = crypto.randomUUID();
      const send = (payload) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:job', { id, ...payload });
      };
      const input = {
        mode,
        video: c.path,
        start: Number(c.start) || 0,
        end: Number(c.end) || 0,
        quality: String(quality || '640'),
        replaceClipId: c.clipId,
      };
      const estSec = method === 'esrgan-2x' ? 25 : 240;
      const queuePos = (activeJob ? 1 : 0) + jobQueue.length + 1;
      jobQueue.push({ id, input, mannimmateDir, settings, send, estSec });
      jobs.push({ id, clipId: c.clipId, queuePos, etaSec: estSec });
    }
    pumpJobQueue();
    broadcastQueueStatus();
    return { ok: true, jobs };
  });

  // Gives the editor a URL it can play. Only files inside the output folders are allowed.
  ipcMain.handle('ai:mediaUrl', (_e, filePath) => {
    if (!media.isAllowedMedia(filePath, mediaRoots())) return { ok: false, error: 'Not a playable file in the output folders.' };
    return { ok: true, url: `http://127.0.0.1:${serverPort}/media/${media.encodeMediaPath(filePath)}` };
  });

  // ---------- project folders ----------
  ipcMain.handle('project:pickFolder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Choose a project folder' });
    if (result.canceled || !result.filePaths.length) return null;
    const folder = result.filePaths[0];
    const current = loadSettings();
    if (!current.projectFolders.includes(folder)) {
      saveSettings({ ...current, projectFolders: [...current.projectFolders, folder] });
    }
    return folder;
  });

  // A fresh project: an empty folder with its own characters, voices and settings.
  ipcMain.handle('project:new', async (event) => {
    const base = path.join(app.getPath('videos'), 'Zaude Projects');
    fs.mkdirSync(base, { recursive: true });
    const picked = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), { title: 'Name of the new project', defaultPath: path.join(base, 'New project'), buttonLabel: 'Create project', properties: ['createDirectory'] });
    if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true };
    const folder = picked.filePath;
    if (fs.existsSync(folder) && (!fs.statSync(folder).isDirectory() || fs.readdirSync(folder).length)) return { ok: false, error: 'There is already something with this name. Please choose another name.' };
    fs.mkdirSync(path.join(folder, 'voices', 'cast'), { recursive: true });
    const current = loadSettings();
    if (!current.projectFolders.includes(folder)) saveSettings({ ...current, projectFolders: [...current.projectFolders, folder] });
    return project.saveProject(folder, { version: 1, name: path.basename(folder), clips: [], cast: [], refmods: [] }, projectFolders()).ok ? { ok: true, folder } : { ok: false, error: 'The project could not be written.' };
  });

  ipcMain.handle('project:scan', async (_e, folder) => {
    if (typeof folder !== 'string' || !folder) return { ok: false, error: 'No folder given.' };
    return project.scanFolder(folder);
  });

  ipcMain.handle('project:load', (_e, folder) => {
    if (typeof folder !== 'string' || !folder) return { ok: false, error: 'No folder given.' };
    return project.loadProject(folder);
  });

  ipcMain.handle('project:save', (_e, folder, data) => {
    if (typeof folder !== 'string' || !folder) return { ok: false, error: 'No folder given.' };
    return project.saveProject(folder, data, [...projectFolders(), ...zdSessionDirs]); // an opened .zd is kept in its unpacked folder
  });

  // Files dragged in from the file manager: remember their folders (so they still play after a
  // restart) and probe each one. Returns { ok, media: [{ path, name, kind, duration, hasVideo, hasAudio, width, height }], skipped }.
  ipcMain.handle('project:importPaths', async (_e, paths) => {
    const list = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && path.isAbsolute(p)).slice(0, 200);
    const out = [];
    const skipped = [];
    const dirs = new Set();
    for (const p of list) {
      let st = null;
      try { st = fs.statSync(p); } catch { st = null; }
      // Dropped folder: scrape it and all of its subfolders for videos, audio and images.
      if (st && st.isDirectory()) {
        const scan = await project.scanFolder(p);
        if (scan.ok && scan.media.length) {
          out.push(...scan.media);
          dirs.add(p);
        } else {
          skipped.push(path.basename(p));
        }
        continue;
      }
      const kind = project.kindOf(p);
      if (!st || !st.isFile() || !kind) { skipped.push(path.basename(p)); continue; }
      const info = await project.probeFile(p);
      dirs.add(path.dirname(p));
      out.push({
        path: p,
        name: path.basename(p),
        kind,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
        duration: kind === 'image' ? 5 : (info ? info.duration : null),
        hasVideo: kind === 'audio' ? false : (info ? info.hasVideo : true),
        hasAudio: kind === 'image' ? false : (info ? info.hasAudio : kind === 'audio'),
        width: info ? info.width : null,
        height: info ? info.height : null,
      });
    }
    if (dirs.size) {
      for (const d of dirs) pickedMediaDirs.add(d);
      const current = loadSettings();
      const merged = [...new Set([...(current.importedMediaDirs || []), ...dirs])].slice(-200);
      saveSettings({ ...current, importedMediaDirs: merged });
    }
    return { ok: true, media: out, skipped };
  });

  // Read-only stream check for files the editor can already play: { hasAudio, hasVideo, duration } or null.
  ipcMain.handle('project:probe', async (_e, filePath) => {
    if (typeof filePath !== 'string' || !media.isAllowedMedia(filePath, mediaRoots())) return null;
    const info = await project.probeFile(filePath);
    return info ? { hasAudio: info.hasAudio, hasVideo: info.hasVideo, duration: info.duration } : null;
  });

  ipcMain.handle('project:waveform', async (_e, filePath) => {
    if (typeof filePath !== 'string' || !media.isAllowedMedia(filePath, mediaRoots())) {
      return { ok: false, error: 'Not an allowed media file.' };
    }
    return waveform.extractWaveform(filePath);
  });

  // Choreo Edit: analyse the song and clips and return a cut plan. The editor places it on the timeline.
  let choreoBusy = false;
  ipcMain.handle('choreo:build', async (event, input) => {
    if (choreoBusy) return { ok: false, error: 'A Choreo Edit is already being built.' };
    const { musicPath, clipPaths, duration, start, lead, delayMs, useAi } = input || {};
    const clipsIn = Array.isArray(clipPaths) ? clipPaths.filter((p) => typeof p === 'string') : [];
    if (typeof musicPath !== 'string' || ![musicPath, ...clipsIn].every((p) => media.isAllowedMedia(p, mediaRoots()))) {
      return { ok: false, error: 'Add the song and clips to the Bin first.' };
    }
    choreoBusy = true;
    try {
      return await choreo.build({ musicPath, clipPaths: clipsIn, duration, start, lead, delayMs, useAi }, {
        python: musicPython(),
        cacheDir: path.join(app.getPath('userData'), 'choreo-cache'),
        onProgress: (p) => { if (!event.sender.isDestroyed()) event.sender.send('choreo:progress', p); },
      });
    } catch (e) {
      return { ok: false, error: e.message };
    } finally {
      choreoBusy = false;
    }
  });

  ipcMain.handle('project:detectBeats', async (_e, filePath, opts) => {
    if (typeof filePath !== 'string' || !media.isAllowedMedia(filePath, mediaRoots())) {
      return { ok: false, error: 'Not an allowed media file.' };
    }
    const beatsPerBar = opts && Number(opts.beatsPerBar) >= 2 && Number(opts.beatsPerBar) <= 8
      ? Math.round(Number(opts.beatsPerBar))
      : 4;
    return beats.detectBeats(filePath, { beatsPerBar });
  });

  ipcMain.handle('project:exportScript', async (event, projectState) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const scriptText = projectScriptExport.exportProjectToScript(projectState || {});
    const res = await dialog.showSaveDialog(win, {
      title: 'Export Timeline as Reproducible AI Script (.txt)',
      defaultPath: path.join(ROOT, 'zaude_project_script.txt'),
      filters: [{ name: 'Zaude Script', extensions: ['txt', 'md'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(res.filePath, scriptText, 'utf8');
    return { ok: true, filePath: res.filePath, bytes: Buffer.byteLength(scriptText, 'utf8') };
  });

  ipcMain.handle('project:saveZd', async (event, input) => {
    if (!input || typeof input !== 'object') return { ok: false, error: 'Nothing to save.' };
    const win = BrowserWindow.fromWebContents(event.sender);
    let targetPath = typeof input.filePath === 'string' && input.filePath.trim() ? input.filePath.trim() : null;
    if (!targetPath || input.saveAs) {
      const safeName = String(input.name || 'Untitled').replace(/[^A-Za-z0-9 _.-]/g, '_').trim() || 'Untitled';
      const defaultPath = targetPath || path.join(os.homedir(), 'Videos', `${safeName}.zd`);
      const res = await dialog.showSaveDialog(win, {
        title: 'Save Zaude Project (.zd)',
        defaultPath,
        filters: [{ name: 'Zaude Project (*.zd)', extensions: ['zd'] }],
      });
      if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
      targetPath = res.filePath.toLowerCase().endsWith('.zd') ? res.filePath : res.filePath + '.zd';
    }
    const sendProgress = (p) => { if (!event.sender.isDestroyed()) event.sender.send('zd:progress', p); };
    const readNotes = (folder) => { try { return fs.readFileSync(path.join(folder, 'zaude-notes.md'), 'utf8'); } catch { return ''; } };
    const saved = await zdFormat.writeZdFile(targetPath, {
      name: input.name || path.basename(targetPath, '.zd'),
      format: input.format,
      resolution: input.resolution,
      clips: input.clips,
      media: input.media,
      set3d: input.set3d,
      tracks: input.tracks,
      beats: input.beats,
      cast: input.cast,
      projectRefmods: input.projectRefmods,
      circle: input.circle,
      notes: readNotes(input.projectFolder),
    }, sendProgress);
    if (saved.ok && zdSessionDirs.has(input.projectFolder)) zdFormat.markSession(input.projectFolder, saved.filePath);
    return saved;
  });

  ipcMain.handle('project:openZd', async (event, maybePath) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    let targetPath = typeof maybePath === 'string' && maybePath.trim() ? maybePath.trim() : null;
    if (!targetPath) {
      const res = await dialog.showOpenDialog(win, {
        title: 'Open Zaude Project (.zd)',
        properties: ['openFile'],
        filters: [{ name: 'Zaude Project (*.zd)', extensions: ['zd'] }],
      });
      if (res.canceled || !res.filePaths.length) return { ok: false, cancelled: true };
      targetPath = res.filePaths[0];
    }
    const extractRoot = path.join(app.getPath('userData'), 'zd-sessions');
    const sendProgress = (p) => { if (!event.sender.isDestroyed()) event.sender.send('zd:progress', p); };
    sendProgress({ phase: 'open', done: 0, total: 0, bytes: 0, totalBytes: 0, file: path.basename(targetPath) });
    const opened = await zdFormat.readZdFile(targetPath, extractRoot, sendProgress);
    if (opened.ok && opened.sessionDir) {
      zdSessionDirs.add(opened.sessionDir);
    }
    return opened;
  });

  // ---------- render the timeline to an MP4 (NVIDIA encoder when available) ----------
  // A project's caption file must be a plain file name inside the project folder.
  function captionsPath(folder, name) {
    if (!name || typeof name !== 'string' || /[\\/]/.test(name) || !/\.(ass|srt)$/i.test(name)) return null;
    const p = path.join(folder, name);
    return fs.existsSync(p) ? p : null;
  }

  ipcMain.handle('render:start', async (event, input) => {
    if (!input || !Array.isArray(input.clips)) return { ok: false, error: 'No timeline to render.' };
    const folders = projectFolders();
    const folder = input.folder && folders.includes(input.folder) ? input.folder : loadSettings().outDir;
    fs.mkdirSync(folder, { recursive: true });
    const safeName = String(input.name || 'zaude').replace(/[^A-Za-z0-9 _.-]/g, '_').slice(0, 60) || 'zaude';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const ext = String(input.format || 'MP4').toUpperCase() === 'MOV' ? 'mov' : 'mp4';
    const output = path.join(folder, `${safeName}-${stamp}.${ext}`);
    const sender = event.sender;
    renderRunning = true;
    try {
      const renderRes = await render.renderTimeline({
        clips: input.clips,
        resolution: input.resolution,
        width: input.width,
        height: input.height,
        fps: input.fps,
        quality: input.quality,
        rangeStart: input.rangeStart,
        rangeEnd: input.rangeEnd,
        subtitles: captionsPath(folder, input.captions),
        output,
        onProgress: (p) => { if (!sender.isDestroyed()) sender.send('render:progress', p); },
      });
      if (renderRes && renderRes.ok) {
        // Non-blocking background Export-Triggered Positive Feedback Loop
        combatAgent.onProjectExported({
          exportPath: output,
          clips: input.clips,
          rangeStart: input.rangeStart,
          rangeEnd: input.rangeEnd,
          onEvent: broadcastCombatEvent,
        }).catch(() => {});
      }
      return renderRes;
    } finally {
      renderRunning = false;
    }
  });

  // ---------- Combat & Combat Memory IPC ----------
  ipcMain.handle('combat:memory:get', () => {
    const memory = combatMemory.loadCombatMemory();
    return {
      ok: true,
      memory,
      agents: combatAgent.detectCombatAgents(),
      promptBlock: combatMemory.formatCombatMemoryForPrompt(),
    };
  });

  ipcMain.handle('combat:memory:saveSettings', (_e, patch) => {
    const memory = combatMemory.updateSettings(patch || {});
    broadcastCombatEvent({ type: 'memory_updated', memory });
    return { ok: true, memory };
  });

  ipcMain.handle('combat:move:upsert', (_e, move) => {
    const res = combatMemory.upsertMove(move || {});
    broadcastCombatEvent({ type: 'memory_updated', memory: res.memory });
    return { ok: true, move: res.move, memory: res.memory };
  });

  ipcMain.handle('combat:move:delete', (_e, moveId) => {
    const memory = combatMemory.deleteMove(moveId);
    broadcastCombatEvent({ type: 'memory_updated', memory });
    return { ok: true, memory };
  });

  ipcMain.handle('combat:agents:list', () => ({
    ok: true,
    agents: combatAgent.detectCombatAgents(),
  }));

  ipcMain.handle('combat:audit:run', async (_e, input) => {
    if (!input || !input.clipPath) return { ok: false, error: 'No clipPath provided' };
    return combatAgent.auditGeneration({
      clipPath: input.clipPath,
      prompt: input.prompt || '',
      recipe: input.recipe || {},
      preferredAgent: input.preferredAgent || null,
      onEvent: broadcastCombatEvent,
    });
  });

  ipcMain.handle('combat:discover:run', async (_e, input) => {
    if (!input || !input.videoPath) return { ok: false, error: 'No reference video provided' };
    const settings = loadSettings();
    return combatAgent.discoverMoveFromVideo({
      videoPath: input.videoPath,
      targetName: input.targetName || '',
      refmods: Array.isArray(input.refmods) ? input.refmods : [],
      autoRenderAngles: Boolean(input.autoRenderAngles),
      methodId: input.methodId || 'm2_denomix_8step_wushu',
      outDir: settings.outDir,
      onEvent: broadcastCombatEvent,
    });
  });

  ipcMain.handle('combat:pickVideo', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Choose Reference Combat Video (~30s)',
      properties: ['openFile'],
      filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'mkv', 'webm'] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true };
    return { ok: true, path: res.filePaths[0] };
  });

  // ---------- Krea 2 image generation (tranklena ComfyUI via krea2_cli.py) ----------
  const krea2Jobs = new Map();
  const krea2OutDir = () => path.join(loadSettings().outDir, 'images', 'krea2');
  const withUrls = (res) => {
    if (res && Array.isArray(res.files)) res.items = res.files.map((f) => ({ path: f, name: path.basename(f), url: mediaUrlFor(f) }));
    return res;
  };
  ipcMain.handle('krea2:info', () => krea2.info());
  ipcMain.handle('krea2:doctor', () => krea2.doctor());
  ipcMain.handle('krea2:status', () => krea2.status());
  ipcMain.handle('krea2:enhance', (_e, input) => krea2.enhance(input || {}));
  ipcMain.handle('krea2:history', async (_e, n) => {
    const res = await krea2.history(n || 30);
    if (res && Array.isArray(res.history)) {
      for (const h of res.history) {
        for (const r of h.results || []) r.items = (r.files || []).filter((f) => fs.existsSync(f)).map((f) => ({ path: f, name: path.basename(f), url: mediaUrlFor(f) }));
      }
    }
    return res;
  });
  ipcMain.handle('krea2:pickImage', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Choose an image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true };
    const p = res.filePaths[0];
    const dir = path.dirname(p);
    if (!krea2PickedDirs.includes(dir)) krea2PickedDirs.push(dir);
    return { ok: true, path: p, name: path.basename(p), url: mediaUrlFor(p) };
  });
  ipcMain.handle('krea2:generate', async (event, input) => {
    const sender = event.sender;
    const jobId = `k2-${Date.now().toString(36)}`;
    const options = { ...(input || {}), outDir: (input && input.outDir) || krea2OutDir() };
    const progress = (p) => { if (!sender.isDestroyed()) sender.send('krea2:progress', { jobId, ...p }); };
    const job = remoteNodeEnabled()
      ? runRemoteNodeTask({
          handler: 'krea2-generate', options, outDir: options.outDir, previewDir: previewRoot(), jobId,
          requirements: ['zaude_task', 'node', 'comfy'],
          onEvent: (ev) => {
            if (ev && ev.type === 'progress') progress({ message: ev.label || ev.message || 'Krea 2 working…', progress: ev.progress });
            else if (ev && ev.type === 'stdout' && /Krea|krea|prompt|queued/i.test(ev.text || '')) progress({ message: ev.text });
          },
        })
      : krea2.generate(options, { onProgress: progress });
    krea2Jobs.set(jobId, job);
    if (!sender.isDestroyed()) sender.send('krea2:progress', { jobId, message: 'Starting…' });
    try {
      const res = withUrls(await job.promise);
      return { ...res, jobId };
    } finally {
      krea2Jobs.delete(jobId);
    }
  });
  ipcMain.handle('krea2:cancel', () => {
    for (const job of krea2Jobs.values()) job.cancel();
    return { ok: true, cancelled: krea2Jobs.size };
  });

  // ---------- AI subject cutout / masking ----------
  ipcMain.handle('mask:info', () => maskTool.getMaskCapabilities());

  // ---------- xVASynth Voice Profile & Mic Voice Cloning ----------
  ipcMain.handle('xva:getSettings', () => ({ ok: true, settings: xvasynth.loadSettings(app.getPath('userData')) }));
  ipcMain.handle('xva:saveSettings', (_e, patch) => ({ ok: true, settings: xvasynth.saveSettings(patch || {}, app.getPath('userData')) }));
  ipcMain.handle('xva:pickInstallDir', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win, { title: 'Select xVASynth Folder (or models folder)', properties: ['openDirectory'] });
    if (res.canceled || !res.filePaths?.length) return { ok: false, canceled: true };
    const settings = xvasynth.saveSettings({ installDir: res.filePaths[0] }, app.getPath('userData'));
    return { ok: true, path: res.filePaths[0], settings };
  });
  ipcMain.handle('xva:testConnection', (_e, serverUrl) => {
    const cfg = xvasynth.loadSettings(app.getPath('userData'));
    return xvasynth.testConnection(serverUrl || cfg.serverUrl);
  });
  ipcMain.handle('xva:listCharacters', async () => {
    const res = await xvasynth.listCharacters(xvasynth.loadSettings(app.getPath('userData')));
    if (res && res.ok && Array.isArray(res.characters)) {
      res.characters = res.characters.map((c) => {
        if (!c) return c;
        const extra = {};
        if (c.audioPath && fs.existsSync(c.audioPath)) {
          pickedMediaDirs.add(path.dirname(c.audioPath));
          extra.voiceUrl = mediaUrlFor(c.audioPath);
        }
        if (c.imagePath && fs.existsSync(c.imagePath)) {
          pickedMediaDirs.add(path.dirname(c.imagePath));
          extra.imageUrl = mediaUrlFor(c.imagePath);
        }
        return Object.keys(extra).length ? { ...c, ...extra } : c;
      });
    }
    return res;
  });
  ipcMain.handle('xva:pickVoiceWav', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win, {
      title: 'Pick Character Voice Sample (.wav)',
      properties: ['openFile'],
      filters: [{ name: 'Audio Files', extensions: ['wav', 'mp3', 'flac', 'ogg', 'm4a'] }],
    });
    if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
    const p = res.filePaths[0];
    pickedMediaDirs.add(path.dirname(p));
    return { ok: true, path: p, name: path.basename(p), url: mediaUrlFor(p) };
  });
  ipcMain.handle('xva:pickVoiceImage', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win, {
      title: 'Pick Character Face Picture',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
    const p = res.filePaths[0];
    pickedMediaDirs.add(path.dirname(p));
    return { ok: true, path: p, name: path.basename(p), url: mediaUrlFor(p) };
  });
  ipcMain.handle('xva:createCustomVoice', (_e, { name, game, audioPath, imagePath, pitchShift } = {}) => {
    const settings = loadSettings();
    const res = xvasynth.createCustomVoice({
      name,
      game,
      audioPath,
      imagePath,
      pitchShift,
      outDir: settings.outDir || defaultOutDir(),
      configDir: app.getPath('userData'),
    });
    if (res && res.ok && res.character) {
      if (res.character.audioPath) {
        pickedMediaDirs.add(path.dirname(res.character.audioPath));
        res.character.voiceUrl = mediaUrlFor(res.character.audioPath);
      }
      if (res.character.imagePath) {
        pickedMediaDirs.add(path.dirname(res.character.imagePath));
        res.character.imageUrl = mediaUrlFor(res.character.imagePath);
      }
    }
    return res;
  });
  ipcMain.handle('xva:cloneFromMic', (_e, { name, game, audioPath } = {}) => {
    const settings = loadSettings();
    const res = xvasynth.cloneVoiceFromMic({ name, game, audioPath, outDir: settings.outDir || defaultOutDir(), configDir: app.getPath('userData') });
    if (res && res.ok && res.character?.audioPath) pickedMediaDirs.add(path.dirname(res.character.audioPath));
    return res;
  });
  ipcMain.handle('xva:deleteClonedVoice', (_e, id) => xvasynth.deleteClonedVoice(id, app.getPath('userData')));
  ipcMain.handle('xva:convertAudio', async (_e, { audioPath, character, transcript } = {}) => {
    const appSettings = loadSettings();
    // Use Qwen3-TTS zero-shot voice cloning whenever the character has a reference .wav file!
    const refAudioPath = character && (character.audioPath || character.voicePath || (character.isClone ? character.modelPath : ''));
    if (refAudioPath && fs.existsSync(refAudioPath)) {
      const qRes = await castVoice.qwenCloneConvert({
        refAudioPath,
        sourceAudioPath: audioPath,
        text: transcript || '',
        characterName: character.name || 'Character',
        pitchShift: Number(character.pitchShift) || 0,
        outDir: path.join(appSettings.outDir || defaultOutDir(), 'voice_audio'),
      });
      if (!qRes || !qRes.ok) return qRes || { ok: false, error: 'Qwen3-TTS conversion failed.' };
      pickedMediaDirs.add(path.dirname(qRes.path));
      const info = await project.probeFile(qRes.path);
      return { ...qRes, url: mediaUrlFor(qRes.path), dur: (info && info.duration) || qRes.dur || 0 };
    }

    const xvaCfg = xvasynth.loadSettings(app.getPath('userData'));
    const res = await xvasynth.convertAudioProfile({
      audioPath,
      character,
      transcript,
      settings: xvaCfg,
      outDir: appSettings.outDir || defaultOutDir(),
    });
    if (!res || !res.ok) return res;
    pickedMediaDirs.add(path.dirname(res.path));
    const info = await project.probeFile(res.path);
    return { ...res, url: mediaUrlFor(res.path), dur: info?.duration || 0 };
  });

  ipcMain.handle('mask:cutout', async (event, input) => {
    if (!input || !input.inputPath) return { ok: false, error: 'No clip file provided.' };
    const sender = event.sender;
    const outDir = path.join(loadSettings().outDir, 'masks');
    fs.mkdirSync(outDir, { recursive: true });
    const res = await maskTool.cutoutSubject({
      inputPath: input.inputPath,
      outputDir: outDir,
      model: input.model || 'birefnet-general',
      feather: input.feather,
      erode: input.erode,
      onProgress: (p) => { if (!sender.isDestroyed()) sender.send('mask:progress', p); },
    });
    return res;
  });

  ipcMain.handle('ai:reveal', (_e, filePath) => {
    if (typeof filePath !== 'string' || !fs.existsSync(filePath)) return { ok: false, error: 'File not found.' };
    shell.showItemInFolder(filePath);
    return { ok: true };
  });
}

// ---------- updates ----------
// Checks the newest GitHub release shortly after start and then every 6 hours. Nothing is installed
// without the user's OK: the Update button asks first, downloads the build, then the app restarts on it.
const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;
let renderRunning = false;
let update = {
  busy: false,
  phase: 'idle', // idle | checking | downloading | installing | restarting
  message: '',
  progress: null, // 0..100 or null (indeterminate)
  loadedBytes: 0,
  totalBytes: 0,
  available: false,
  latest: null,
  tag: null,
  assetName: null,
  assetUrl: null,
  assetSize: 0,
  releaseUrl: `https://github.com/${updater.REPO}/releases/latest`,
  checkedAt: null,
  error: null,
};

function currentInstallTarget() {
  return updater.installTarget(process.platform, process.env, {
    isPackaged: app.isPackaged,
    execPath: process.execPath,
  });
}

function isWindowsPortable() {
  return process.platform === 'win32' && Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
}

function updateStatus() {
  return {
    ...update,
    current: app.getVersion(),
    canInstall: Boolean(currentInstallTarget()),
  };
}

function broadcastUpdate() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send('update:status', updateStatus());
  }
}

async function checkForUpdate() {
  if (update.busy) return updateStatus();
  update = { ...update, busy: true, phase: 'checking', message: 'Checking GitHub for updates…', progress: null, loadedBytes: 0, totalBytes: 0, error: null };
  broadcastUpdate();
  const release = await updater.fetchLatestRelease();
  const checkedAt = new Date().toISOString();
  if (!release.ok) {
    update = { ...update, busy: false, phase: 'idle', message: '', progress: null, available: false, error: release.error, checkedAt };
  } else {
    const asset = updater.pickAsset(release.assets, process.platform, { isPortable: isWindowsPortable() });
    const newer = updater.isNewer(release.version, app.getVersion());
    const error = newer && !asset ? 'A newer version exists on GitHub, but no build for this OS is attached yet.' : null;
    update = {
      ...update,
      busy: false,
      phase: 'idle',
      message: '',
      progress: null,
      available: newer && Boolean(asset),
      latest: release.version,
      tag: release.tag,
      assetName: asset ? asset.name : null,
      assetUrl: asset ? asset.url : null,
      assetSize: asset ? (Number(asset.size) || 0) : 0,
      releaseUrl: `https://github.com/${updater.REPO}/releases/tag/${release.tag}`,
      error,
      checkedAt,
    };
  }
  broadcastUpdate();
  return updateStatus();
}

async function installUpdate() {
  if (update.busy) return { ok: false, error: 'Wait for the current update step to finish.' };
  if (!update.available || !update.tag || !update.assetName || !update.assetUrl) {
    const err = 'No update is ready. Click "Check for Updates" first.';
    update = { ...update, error: err };
    broadcastUpdate();
    return { ok: false, error: err };
  }
  const target = currentInstallTarget();
  if (!target) {
    const err = 'This copy is running from source code, so it cannot self-replace. Run "git pull" or download the installer from GitHub.';
    update = { ...update, error: err };
    broadcastUpdate();
    return { ok: false, error: err };
  }
  if (activeJob || renderRunning) {
    const err = 'A render or AI job is currently running. Wait for it to finish, then update.';
    update = { ...update, error: err };
    broadcastUpdate();
    return { ok: false, error: err };
  }

  update = {
    ...update,
    busy: true,
    phase: 'downloading',
    message: `Downloading Zaude ${update.latest}…`,
    progress: 0,
    loadedBytes: 0,
    totalBytes: update.assetSize || 0,
    error: null,
  };
  broadcastUpdate();
  try {
    const dir = path.join(app.getPath('temp'), 'zaude-update');
    const file = await updater.downloadBuild({
      asset: { name: update.assetName, url: update.assetUrl, size: update.assetSize },
      platform: process.platform,
      dir,
      onProgress: ({ loaded, total, percent }) => {
        const mb = (n) => `${(n / (1024 * 1024)).toFixed(1)} MB`;
        const detail = total > 0 ? `${percent}% (${mb(loaded)} / ${mb(total)})` : mb(loaded);
        update = {
          ...update,
          busy: true,
          phase: 'downloading',
          progress: percent,
          loadedBytes: loaded,
          totalBytes: total,
          message: `Downloading Zaude ${update.latest} — ${detail}`,
        };
        broadcastUpdate();
      },
    });
    update = { ...update, busy: true, phase: 'installing', progress: 100, message: 'Preparing installer & restarting Zaude…' };
    broadcastUpdate();

    const logFile = path.join(app.getPath('userData'), 'update.log');
    const args = { pid: process.pid, newFile: file, target, logFile };
    let scriptPath;
    let child;
    fs.mkdirSync(dir, { recursive: true });
    if (process.platform === 'win32') {
      const isInstaller = /-setup\.exe$/i.test(path.basename(file));
      scriptPath = path.join(dir, 'zaude-update.ps1');
      fs.writeFileSync(scriptPath, updater.windowsScript({ ...args, isInstaller }));
      const psBin = process.env.SystemRoot
        ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : 'powershell.exe';
      child = spawn(psBin, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      scriptPath = path.join(dir, 'zaude-update.sh');
      fs.writeFileSync(scriptPath, updater.linuxScript(args), { mode: 0o755 });
      child = spawn('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' });
    }
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', resolve);
    });
    child.unref();
    update = { ...update, busy: true, phase: 'restarting', progress: 100, message: 'Restarting Zaude to finish update…' };
    broadcastUpdate();
    setTimeout(() => app.quit(), 350);
    return { ok: true };
  } catch (err) {
    update = { ...update, busy: false, phase: 'idle', progress: null, message: '', error: err.message || String(err) };
    broadcastUpdate();
    return { ok: false, error: update.error };
  }
}

function registerUpdateHandlers() {
  ipcMain.handle('update:status', () => updateStatus());
  ipcMain.handle('update:check', () => checkForUpdate());
  ipcMain.handle('update:install', () => installUpdate());
  ipcMain.handle('update:openReleasePage', async () => {
    const targetUrl = update.releaseUrl || `https://github.com/${updater.REPO}/releases/latest`;
    await shell.openExternal(targetUrl);
    return { ok: true, url: targetUrl };
  });
}

let touchpadWatcher = null;

function startTouchpad() {
  touchpadWatcher = touchpad.startTouchpadWatcher((deltaAngle) => {
    const win = BrowserWindow.getFocusedWindow();
    if (win && !win.webContents.isDestroyed()) {
      win.webContents.send('touchpad:rotate', { deltaAngle });
    }
  });
  ipcMain.handle('touchpad:status', () => ({
    available: Boolean(touchpadWatcher && touchpadWatcher.available),
    device: touchpadWatcher ? touchpadWatcher.device || null : null,
    reason: touchpadWatcher ? touchpadWatcher.reason || null : null,
  }));
}

function registerAgentHandlers() {
  ipcMain.on('bridge:reply', (_e, { reqId, result }) => {
    const entry = pendingBridge.get(reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingBridge.delete(reqId);
    entry.resolve(result);
  });

  ipcMain.handle('agent:info', () => ({
    ...aiChat.detectProviders(),
    mcpServerPath: mcpServerPath(),
    bridgePort: serverPort,
    nodePath: process.execPath,
  }));

  ipcMain.handle('agent:chat', async (_e, input) => {
    if (activeChat) return { ok: false, error: 'An AI request is already running. Wait or click Cancel.' };
    const job = aiChat.runAiChat({
      provider: input && input.provider,
      userMessage: String((input && input.message) || '').trim(),
      state: input && input.state,
      history: input && input.history,
      mcpServerPath: mcpServerPath(),
      cwd: (input && input.projectFolder) || ROOT,
    });
    activeChat = job;
    try {
      return await job.promise;
    } finally {
      activeChat = null;
    }
  });

  // ---------- the Claude circle ----------
  let circleWindow = null;
  const circle = createCircle({ bridgeFile: bridgeFile(), mcpServer: mcpServerPath(), onEvent: (ev) => { if (circleWindow && !circleWindow.isDestroyed()) circleWindow.send('circle:event', ev); } });
  app.on('will-quit', () => circle.stop());
  ipcMain.handle('circle:say', (event, input) => { circleWindow = event.sender; return circle.say(input || {}); });
  ipcMain.handle('circle:stop', () => { circle.stop(); });
  ipcMain.handle('circle:forget', () => { circle.forget(); });

  ipcMain.handle('agent:cancel', () => {
    if (activeChat) { activeChat.cancel(); return { ok: true }; }
    return { ok: false };
  });

  ipcMain.handle('tips:list', () => tipsStore.loadTips(tipsFile()));
  ipcMain.handle('tips:add', (_e, input) => {
    const res = tipsStore.addTip(tipsFile(), input);
    if (res.ok) broadcastTips();
    return res;
  });
  ipcMain.handle('tips:remove', (_e, id) => {
    const res = tipsStore.removeTip(tipsFile(), id);
    broadcastTips();
    return res;
  });
}

// Multi-Shot (ZIDF): pick a .zidf, inspect it, render every shot + assemble via timing_engine/zidf.
function registerMultishotHandlers() {
  const comfyLive = require('./comfy-live.cjs');
  ipcMain.handle('multishot:defaults', () => ({
    comfyUrl: require('./comfy-live.cjs').comfyBaseUrl(),
    videosDir: app.getPath('videos'),
    outRoot: path.join(app.getPath('videos'), 'Zaude Multi-Shot'),
    refmodsDir: refmodsRoot(),
  }));
  ipcMain.handle('multishot:pick', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose a ZIDF episode definition (.zidf)',
      properties: ['openFile'],
      filters: [
        { name: 'ZIDF definition', extensions: ['zidf', 'zdif'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { ok: false, canceled: true };
    return { ok: true, path: picked.filePaths[0], name: path.basename(picked.filePaths[0]) };
  });
  ipcMain.handle('multishot:pickOutDir', async (event, startDir) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose where Multi-Shot writes the render',
      defaultPath: typeof startDir === 'string' && startDir ? startDir : app.getPath('videos'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { ok: false, canceled: true };
    return { ok: true, path: picked.filePaths[0] };
  });
  ipcMain.handle('multishot:inspect', (_e, filePath) => multishot.inspect(filePath, { python: loadSettings().python }));
  ipcMain.handle('multishot:check', (_e, input = {}) => multishot.check({ ...(input || {}), python: loadSettings().python }));
  ipcMain.handle('multishot:start', (event, input = {}) => {
    const opts = { ...(input || {}), python: loadSettings().python };
    if (opts.outDir) { try { multishotMediaDirs.add(path.resolve(String(opts.outDir))); } catch { /* ignore */ } }
    return multishot.start(opts, (ev) => {
      if (!event.sender.isDestroyed()) event.sender.send('multishot:event', ev);
    });
  });
  ipcMain.handle('multishot:cancel', () => multishot.cancel());
  ipcMain.handle('multishot:status', () => multishot.status());
  ipcMain.handle('multishot:storyboardList', async (_e, input = {}) => {
    const file = String((input && input.file) || '').trim();
    const outDir = String((input && input.outDir) || '').trim();
    const res = await multishot.storyboardList(file, outDir, { python: loadSettings().python });
    if (res && res.ok) {
      try { if (outDir) multishotMediaDirs.add(path.resolve(outDir)); } catch { /* ignore */ }
      try { if (res.storyboardDir) multishotMediaDirs.add(path.resolve(res.storyboardDir)); } catch { /* ignore */ }
      if (Array.isArray(res.frames)) {
        res.frames = res.frames.map((f) => ({
          ...f,
          frameUrl: f.framePath ? mediaUrlFor(f.framePath) : null,
          clipUrl: f.clipPath ? mediaUrlFor(f.clipPath) : null,
        }));
      }
      if (res.contactSheetPath) res.contactSheetUrl = mediaUrlFor(res.contactSheetPath);
    }
    return res;
  });
  ipcMain.handle('multishot:refmodLibrary', () => {
    try {
      const entries = refmodsLib.syncRefMods(refmodsRoot(), []).map((item) => ({
        slug: item.slug, name: item.name || item.firstName || item.slug, firstName: item.firstName,
        fileName: item.file, category: item.category, folder: item.folder,
        headshotUrl: item.headshotPath ? mediaUrlFor(item.headshotPath) : null,
      }));
      return { ok: true, refmodsDir: refmodsRoot(), refmods: entries };
    } catch (e) {
      return { ok: false, error: e.message || String(e), refmods: [] };
    }
  });
  ipcMain.handle('multishot:resolveRefmod', async (_e, input = {}) => {
    const name = String((input && (input.name || input.path)) || '').trim();
    if (!name) return { ok: false, error: 'Choose a RefMod pack name or file.' };
    return refmodPack.resolveRefmodPack(name, {
      cacheDir: path.join(app.getPath('userData'), 'refmod-cache'),
      allowRemote: input && input.allowRemote !== false,
    });
  });
  ipcMain.handle('multishot:pickRefMod', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose a RefMod identity pack (.safetensors)',
      properties: ['openFile'],
      filters: [
        { name: 'RefMod identity pack', extensions: ['safetensors'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { ok: false, canceled: true };
    const p = picked.filePaths[0];
    return { ok: true, path: p, name: path.basename(p), stem: refmodPack.packStem(p) };
  });
  ipcMain.handle('multishot:pickRefImage', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose a character reference image',
      properties: ['openFile'],
      filters: [
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { ok: false, canceled: true };
    const p = picked.filePaths[0];
    return { ok: true, path: p, name: path.basename(p) };
  });
  ipcMain.handle('multishot:pickRecastOut', async (event, input = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const src = String((input && input.file) || '').trim();
    const dir = src ? path.dirname(src) : app.getPath('documents');
    const stem = src ? path.basename(src).replace(/\.(zidf|zdif)$/i, '') : 'episode';
    const picked = await dialog.showSaveDialog(win, {
      title: 'Save recast ZIDF as a new file',
      defaultPath: path.join(dir, `${stem}_recast.zidf`),
      filters: [{ name: 'ZIDF definition', extensions: ['zidf'] }, { name: 'All Files', extensions: ['*'] }],
    });
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    let out = picked.filePath;
    if (!/\.(zidf|zdif)$/i.test(out)) out += '.zidf';
    return { ok: true, path: out, name: path.basename(out) };
  });
  ipcMain.handle('multishot:recast', async (_e, input = {}) => {
    const file = String((input && input.file) || '').trim();
    const out = String((input && input.out) || '').trim();
    const edits = Array.isArray(input && input.edits) ? input.edits.map((e) => ({ ...(e || {}) })) : [];
    if (!file) return { ok: false, error: 'No .zidf file selected.' };
    if (!out) return { ok: false, error: 'No output path selected for the recast file.' };
    if (!edits.length) return { ok: false, error: 'No character changes to apply.' };
    const cacheDir = path.join(app.getPath('userData'), 'refmod-cache');
    for (const ed of edits) {
      if ((ed.refmodName || ed.refmodLibrary) && !ed.refmod_file && !ed.refmod_pack && !ed.refmod) {
        const name = ed.refmodName || ed.refmodLibrary;
        const resolved = await refmodPack.resolveRefmodPack(name, { cacheDir });
        if (!resolved.ok) return { ok: false, error: `${ed.character || 'character'}: ${resolved.error}` };
        ed.refmod_file = resolved.path;
        ed._resolved_refmod_source = resolved.source;
      } else if (ed.refmod_file && !fs.existsSync(ed.refmod_file)) {
        return { ok: false, error: `${ed.character || 'character'}: RefMod file not found: ${ed.refmod_file}` };
      }
      if (ed.ref_image && !fs.existsSync(ed.ref_image)) {
        return { ok: false, error: `${ed.character || 'character'}: reference image not found: ${ed.ref_image}` };
      }
    }
    const res = await multishot.recast({ file, out, edits }, { python: loadSettings().python });
    return res;
  });
  ipcMain.handle('multishot:reveal', (_e, filePath) => {
    if (typeof filePath !== 'string' || !fs.existsSync(filePath)) return { ok: false, error: 'File not found.' };
    shell.showItemInFolder(filePath);
    return { ok: true };
  });
  ipcMain.handle('multishot:open', async (_e, filePath) => {
    if (typeof filePath !== 'string' || !fs.existsSync(filePath)) return { ok: false, error: 'File not found.' };
    const err = await shell.openPath(filePath);
    return err ? { ok: false, error: err } : { ok: true };
  });
}

registerRemoteHandlers();
registerAiHandlers();
registerMultishotHandlers();
registerUpdateHandlers();
registerAgentHandlers();
app.whenReady().then(async () => {
  startTouchpad();
  await createWindow();
  setTimeout(() => {
    try { tranklenaRunner.resumePending({ log: (m) => console.log('[remote-runner]', m) }); } catch { /* non-fatal */ }
  }, 2500);
  setTimeout(() => checkForUpdate(), 15000).unref();
  setInterval(() => checkForUpdate(), UPDATE_EVERY_MS).unref();
});
app.on('window-all-closed', () => {
  if (touchpadWatcher) touchpadWatcher.stop();
  try { fs.unlinkSync(bridgeFile()); } catch { /* ignore */ }
  app.quit();
});

ipcMain.handle('episode:review', (_, args) => require('./episode-review.cjs').readReview(args));
