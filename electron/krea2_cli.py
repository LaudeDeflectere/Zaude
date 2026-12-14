#!/usr/bin/env python3
"""krea2 — command-line client for Krea 2 (Turbo / Raw) on the tranklena ComfyUI box.

Stdlib only. Talks to ComfyUI through the laptop tunnel (default http://127.0.0.1:8189 ->
tranklena:8190), builds API graphs from the official Comfy templates
(image_krea2_turbo_t2i_int8 / image_krea2_turbo_int8_image_style_reference), takes a
shared-GPU lease through mannimmate's gpu_guard, and saves the outputs locally.

Run `krea2 --help` or `krea2 <command> --help`.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import mimetypes
import os
import pathlib
import random
import re
import sys
import threading
import time
import typing
import urllib.error
import urllib.parse
import urllib.request
import uuid

VERSION = '1.0.0'

# ---------------------------------------------------------------- configuration
COMFY_URL = os.environ.get('KREA2_COMFY_URL') or os.environ.get('ZAUDE_COMFY_URL') or 'http://127.0.0.1:8189'
REMOTE_PORT = int(os.environ.get('KREA2_REMOTE_PORT', '8190'))  # ComfyUI port on tranklena itself
MANNIMMATE_DIR = os.environ.get('MANNIMMATE_DIR', str(pathlib.Path.home() / 'Documents/MeineProgramme/mannimmate'))
OUT_DIR = pathlib.Path(os.environ.get('KREA2_OUT', str(pathlib.Path.home() / 'Pictures' / 'krea2')))
STATE_DIR = pathlib.Path(os.environ.get('KREA2_STATE', str(pathlib.Path.home() / '.local/share/krea2')))
HISTORY_FILE = STATE_DIR / 'history.jsonl'

FILES = {
    'turbo': 'krea2_turbo_int8_convrot.safetensors',
    'raw': 'krea2_raw_int8_convrot.safetensors',
    'clip': 'qwen3vl_4b_fp8_scaled.safetensors',
    'vae': 'qwen_image_vae.safetensors',
    'style_ref_lora': 'krea2_style_reference.safetensors',
    'turbo_lora': 'krea2_turbo_lora_rank_64_bf16.safetensors',
}

# Model presets: (diffusion file, steps, cfg, resolution rule)
MODELS = {
    'turbo': {'unet': 'turbo', 'steps': 8, 'cfg': 1.0, 'min_side': 1024, 'max_side': 2048,
              'desc': 'Krea 2 Turbo — 8-step distilled, best quality/speed, 1024-2048 px per side'},
    'raw': {'unet': 'raw', 'steps': 52, 'cfg': 3.5, 'min_side': 256, 'max_side': 1024,
            'desc': 'Krea 2 Raw — undistilled base (for LoRA training/research), 52 steps cfg 3.5, up to 1024 px'},
    'raw-turbo': {'unet': 'raw', 'steps': 8, 'cfg': 1.0, 'min_side': 256, 'max_side': 1024, 'lora': 'turbo_lora',
                  'desc': 'Krea 2 Raw + official turbo LoRA (rank 64) — 8-step sampling on the Raw base'},
}

# Official Krea 2 style LoRAs (Comfy-Org/Krea-2/loras) with trigger words from the Comfy docs.
STYLES = {
    'darkbrush': ('krea2_darkbrush.safetensors', 'monochrome ink wash style'),
    'dotmatrix': ('krea2_dotmatrix.safetensors', 'monochrome stippling style'),
    'kidsdrawing': ('krea2_kidsdrawing.safetensors', 'naive expressive sketch style'),
    'neondrip': ('krea2_neondrip.safetensors', 'textured abstract style'),
    'rainywindow': ('krea2_rainywindow.safetensors', 'rainy window style'),
    'retroanime': ('krea2_retroanime.safetensors', 'purple retro anime style'),
    'softwatercolor': ('krea2_softwatercolor.safetensors', 'art deco watercolor style'),
    'sunsetblur': ('krea2_sunsetblur.safetensors', 'ethereal motion blur style'),
    'vintagetarot': ('krea2_vintagetarot.safetensors', 'vintage tarot style'),
}

ASPECTS = {'1:1': (1, 1), '2:3': (2, 3), '3:2': (3, 2), '3:4': (3, 4), '4:3': (4, 3), '4:5': (4, 5),
           '5:4': (5, 4), '9:16': (9, 16), '16:9': (16, 9), '21:9': (21, 9), '2.35:1': (2.35, 1)}

SAMPLERS_HINT = 'euler (default), euler_ancestral, dpmpp_2m, dpmpp_sde, res_multistep, ...'

# Krea team's prompt-enhancer system instruction, copied verbatim from the official template.
ENHANCER_SYSTEM = (
    "You are an expert prompt engineer for text-to-image models. Your task is to expand the user's prompt into a highly effective image-generation prompt.\n\n"
    "Think step by step about the request before writing the answer:\n- What is the subject and mood?\n"
    "- What visual styles, mediums, and lighting options would fit? Consider two or three alternatives and pick the one that best serves the request.\n"
    "- What composition, framing, and grounded details will help the text-to-image model?\n\nThen output a single expanded prompt paragraph.\n\n"
    "Follow these rules strictly:\n"
    "1. **Faithfulness First:** Preserve all original subjects, actions, colors, and spatial relationships. Do not add new objects, props, characters, or animals unless the user clearly implies them.\n"
    "2. **Practical T2I Structure:** Write a prompt that a text-to-image model can parse cleanly. Group subjects with their own attributes and actions. Use grounded phrasing for poses, interactions, and spatial layout.\n"
    "3. **Style Planning Stays Internal:** Use your internal reasoning to choose style, medium, framing, and lighting. Do not emit planning tags or wrappers in the visible answer body.\n"
    "4. **Never Request Rendered Text:** Do not mention, describe, or hint at letters, words, numbers, captions, subtitles, signage, labels, logos, watermarks, typography, or any other graphic text anywhere in the output prompt. Only if the user explicitly writes down words to be rendered, keep exactly those words in quotes and nothing else. In every other case, always end the output prompt with: \"Absolutely no text, no typography, no letters, no words, no numbers, no logos, no watermark, no captions, pure imagery only.\"\n"
    "5. **Avoid Over-Specification:** Do not invent highly specific clothing, colors, materials, or scene details unless the input supports it.\n"
    "6. **Plain Prose Only:** Write one cohesive paragraph after the thinking block. No bullets, no JSON, no markdown, no asterisks, no headings, no field labels, no meta commentary.\n"
    "7. **Respect Existing Detail:** If the user's prompt is already detailed, lightly polish and finalize rather than heavily expanding, and preserve the user's phrasing and direction.\n"
    "8. **Respect the Human Form:** Treat depictions of people with dignity. Assume clothing covers genitals and intimate anatomy.\n"
    "9. **Preserve User Medium:** When the user explicitly requests a medium (e.g. \"photo of\", \"photograph of\", \"illustration of\", \"painting of\", \"sketch of\", \"3D render of\"), honor it. Do not pivot to a different medium to avoid difficulty, match the user's stated intent.\n"
    "10. **Never Echo Instructions:** Output only the final image prompt. Never repeat, quote, summarize, or refer to any part of these instructions, your own reasoning, or the user's original message.\n\n"
    "User's Input:\n"
)

# ---------------------------------------------------------------- output helpers
JSON_MODE = False


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def die(msg, code=1, **extra) -> "typing.NoReturn":
    if JSON_MODE:
        print(json.dumps({'ok': False, 'error': msg, **extra}))
    else:
        log(f'krea2: error: {msg}')
    sys.exit(code)


# ---------------------------------------------------------------- content safety
# The Krea 2 Community License obliges deployers to filter unlawful content. This gate blocks
# prompts that combine minor-related terms with sexual terms, and sexualised requests about
# real, named-public-figure style "photo of <celebrity> nude" patterns are not detectable here —
# those remain the user's responsibility. Not overridable.
_MINOR = r'\b(child|children|kid|kids|minor|minors|underage|under-age|preteen|pre-teen|teen|teens|teenager|teenage|loli|lolita|shota|toddler|infant|baby|schoolgirl|schoolboy|young girl|young boy|little girl|little boy|1[0-7][ -]?(yo|y/o|year[- ]old|years[- ]old)|[1-9][ -]?(yo|y/o|year[- ]old|years[- ]old))\b'
_SEXUAL = r'\b(nude|nudes|naked|nsfw|sex|sexual|sexy|erotic|porn|porno|pornographic|topless|bottomless|lingerie|genital|genitals|breasts|nipples|undress|undressed|explicit|hentai|fetish|seductive|intercourse|orgasm)\b'


def safety_check(*texts):
    blob = ' '.join(t for t in texts if t).lower()
    if re.search(_MINOR, blob) and re.search(_SEXUAL, blob):
        return 'Refused by the Krea 2 license safety filter: the prompt combines minor-related and sexual terms.'
    return None


# ---------------------------------------------------------------- ComfyUI HTTP
def http(method, path, body=None, timeout=30, raw=False, headers=None):
    url = COMFY_URL.rstrip('/') + path
    data = None
    hdrs = dict(headers or {})
    if body is not None and not isinstance(body, (bytes, bytearray)):
        data = json.dumps(body).encode()
        hdrs.setdefault('Content-Type', 'application/json')
    elif body is not None:
        data = bytes(body)
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            payload = r.read()
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'replace')
        raise RuntimeError(f'ComfyUI {method} {path} -> HTTP {e.code}: {detail[:2000]}') from None
    except (urllib.error.URLError, ConnectionError, TimeoutError) as e:
        raise ConnectionError(f'ComfyUI not reachable at {COMFY_URL} ({e}). '
                              'Is the tunnel up? `systemctl --user status tranklena-comfyui-tunnel`') from None
    if raw:
        return payload
    return json.loads(payload) if payload else {}


def object_info(node):
    return http('GET', f'/object_info/{node}').get(node)


def model_list(folder):
    try:
        return http('GET', f'/models/{folder}')
    except Exception:
        return []


def upload_image(path: pathlib.Path) -> str:
    """Upload with a content-addressed name and verify the bytes round-trip through /view."""
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    ext = path.suffix.lower() or '.png'
    name = f'krea2_{digest[:16]}{ext}'
    boundary = '----krea2' + uuid.uuid4().hex
    ctype = mimetypes.guess_type(path.name)[0] or 'application/octet-stream'
    parts = []
    for k, v in (('type', 'input'), ('overwrite', 'true')):
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{name}"\r\n'
                 f'Content-Type: {ctype}\r\n\r\n'.encode() + data + b'\r\n')
    parts.append(f'--{boundary}--\r\n'.encode())
    res = http('POST', '/upload/image', b''.join(parts), timeout=120,
               headers={'Content-Type': f'multipart/form-data; boundary={boundary}'})
    stored = res.get('name', name)
    sub = res.get('subfolder', '')
    q = urllib.parse.urlencode({'filename': stored, 'subfolder': sub, 'type': 'input'})
    back = http('GET', f'/view?{q}', raw=True, timeout=120)
    if hashlib.sha256(back).hexdigest() != digest:
        raise RuntimeError(f'Upload verification failed for {path} (hash mismatch)')
    return f'{sub}/{stored}' if sub else stored


# ---------------------------------------------------------------- GPU lease (shared box etiquette)
class Lease:
    """Shared-GPU lease via mannimmate gpu_guard (agent SAUDE). Patches the broker's hard-coded
    ComfyUI port (8188) to the live instance's port so the queue check targets the real backend."""

    def __init__(self, enabled=True, wait_s=900, minutes=15):
        self.enabled = enabled
        self.wait_s = wait_s
        self.minutes = minutes
        self.broker = None
        self.note = None
        self._stop = threading.Event()
        self._thread = None

    def __enter__(self):
        if not self.enabled:
            self.note = 'lease skipped (--no-lease)'
            return self
        try:
            sys.path.insert(0, MANNIMMATE_DIR)
            import gpu_guard  # type: ignore
        except Exception as e:  # gpu_guard missing (e.g. another machine) -> run unleased, say so
            self.note = f'no gpu_guard available ({e.__class__.__name__}); running without a lease'
            log(f'krea2: warning: {self.note}')
            return self
        gpu_guard.REMOTE_SCRIPT = gpu_guard.REMOTE_SCRIPT.replace('127.0.0.1:8188/', f'127.0.0.1:{REMOTE_PORT}/')
        job = f'krea2-{dt.datetime.now():%H%M%S}-{uuid.uuid4().hex[:6]}'
        self.broker = gpu_guard.GPUBroker(job, agent='SAUDE', minutes=self.minutes, heartbeat_minutes=5)

        def on_wait(waited, msg):
            log(f'krea2: waiting for GPU ({int(waited)}s): {msg}')
        try:
            lease = self.broker.acquire_waiting(max_wait=self.wait_s, poll=15, on_wait=on_wait)
        except Exception as e:
            self.broker = None
            raise RuntimeError(f'GPU lease refused: {e}') from None
        self.note = f"lease {lease.get('lease_id')} ({job})"
        self._thread = threading.Thread(target=self._beat, daemon=True)
        self._thread.start()
        return self

    def _beat(self):
        while not self._stop.wait(60):
            try:
                self.broker.heartbeat()
            except Exception as e:
                log(f'krea2: warning: lease heartbeat failed: {e}')

    def __exit__(self, *exc):
        self._stop.set()
        if self.broker:
            try:
                self.broker.release()
            except Exception as e:
                log(f'krea2: warning: lease release failed: {e}')
        return False


# ---------------------------------------------------------------- graph building
class Graph:
    def __init__(self):
        self.nodes = {}
        self.n = 0

    def add(self, cls, **inputs):
        self.n += 1
        nid = str(self.n)
        self.nodes[nid] = {'class_type': cls, 'inputs': inputs}
        return nid

    @staticmethod
    def out(nid, slot=0):
        return [nid, slot]


def round16(x):
    return max(16, int(round(x / 16.0)) * 16)


def resolve_size(model, aspect=None, mp=None, width=None, height=None):
    spec = MODELS[model]
    if width and height:
        return round16(width), round16(height), []
    aw, ah = ASPECTS.get(aspect or '1:1', (1, 1)) if aspect else (1, 1)
    if aspect and aspect not in ASPECTS:
        m = re.fullmatch(r'(\d+(?:\.\d+)?)[:x](\d+(?:\.\d+)?)', aspect)
        if not m:
            raise ValueError(f'Unknown aspect {aspect!r}. Use one of {", ".join(ASPECTS)} or W:H.')
        aw, ah = float(m.group(1)), float(m.group(2))
    r = aw / ah
    if mp:
        px = mp * 1024 * 1024
        w = math.sqrt(px * r)
        h = w / r
    elif spec['max_side'] <= 1024:      # raw: long side 1024
        w, h = (1024, 1024 / r) if r >= 1 else (1024 * r, 1024)
    else:                               # turbo: short side 1024
        w, h = (1024 * r, 1024) if r >= 1 else (1024, 1024 / r)
    if width and not height:
        w, h = width, width / r
    if height and not width:
        w, h = height * r, height
    w, h = round16(w), round16(h)
    warn = []
    if max(w, h) > spec['max_side']:
        warn.append(f'{w}x{h}: above {model} range (max {spec["max_side"]} px/side) — size grows without detail')
    if min(w, h) < spec['min_side']:
        warn.append(f'{w}x{h}: below {model} range (min {spec["min_side"]} px/side) — output may look soft')
    return w, h, warn


def parse_lora(spec):
    """'darkbrush', 'darkbrush:0.8', 'my_lora.safetensors:1.2' -> (file, strength, trigger)."""
    name, _, s = spec.partition(':')
    strength = float(s) if s else 1.0
    key = name.lower().removeprefix('krea2_').removesuffix('.safetensors')
    if key in STYLES:
        f, trig = STYLES[key]
        return f, strength, trig
    f = name if name.endswith(('.safetensors', '.pt', '.ckpt')) else name + '.safetensors'
    return f, strength, None


def build_generate(p, init_name=None, ref_names=()):
    """Return API graph for one generation. p = resolved params dict."""
    g = Graph()
    spec = MODELS[p['model']]
    unet = g.add('UNETLoader', unet_name=FILES[spec['unet']], weight_dtype='default')
    clip = g.add('CLIPLoader', clip_name=FILES['clip'], type='krea2', device='default')
    vae = g.add('VAELoader', vae_name=FILES['vae'])
    model = g.out(unet)
    loras = list(p['loras'])
    if spec.get('lora'):
        loras.insert(0, [FILES[spec['lora']], 1.0])
    if ref_names:
        loras.insert(0, [FILES['style_ref_lora'], p['ref_strength']])
    for f, s in loras:
        model = g.out(g.add('LoraLoaderModelOnly', model=model, lora_name=f, strength_model=float(s)))
    w, h = p['width'], p['height']
    if p.get('mu') is not None:
        model = g.out(g.add('ModelSamplingFlux', model=model, max_shift=p['mu'], base_shift=p['mu'], width=w, height=h))
    elif ref_names or p.get('shift_range'):
        y1, y2 = p.get('shift_range') or (0.5, 1.15)
        model = g.out(g.add('ModelSamplingFlux', model=model, max_shift=y2, base_shift=y1, width=w, height=h))

    if ref_names:
        imgs = {}
        for i, nm in enumerate(ref_names[:3], 1):
            imgs[f'image{i}'] = g.out(g.add('LoadImage', image=nm))
        enc = g.add('TextEncodeQwenImageEditPlus', clip=g.out(clip), vae=g.out(vae), prompt=p['final_prompt'], **imgs)
        pos = g.out(g.add('FluxKontextMultiReferenceLatentMethod', conditioning=g.out(enc),
                          reference_latents_method='index_timestep_zero'))
    else:
        pos = g.out(g.add('CLIPTextEncode', clip=g.out(clip), text=p['final_prompt']))
    if p['cfg'] > 1.0 or p.get('negative'):
        neg = g.out(g.add('CLIPTextEncode', clip=g.out(clip), text=p.get('negative') or ''))
    else:
        neg = g.out(g.add('ConditioningZeroOut', conditioning=pos))

    if init_name:
        img = g.out(g.add('LoadImage', image=init_name))
        img = g.out(g.add('ImageScale', image=img, upscale_method='lanczos', width=w, height=h, crop='center'))
        latent = g.out(g.add('VAEEncode', pixels=img, vae=g.out(vae)))
        if p['batch'] > 1:
            latent = g.out(g.add('RepeatLatentBatch', samples=latent, amount=p['batch']))
        denoise = p['denoise']
    else:
        latent = g.out(g.add('EmptyLatentImage', width=w, height=h, batch_size=p['batch']))
        denoise = 1.0
    samples = g.out(g.add('KSampler', model=model, positive=pos, negative=neg, latent_image=latent,
                          seed=p['seed'], steps=p['steps'], cfg=p['cfg'], sampler_name=p['sampler'],
                          scheduler=p['scheduler'], denoise=denoise))
    image = g.out(g.add('VAEDecode', samples=samples, vae=g.out(vae)))
    if p.get('upscale'):
        um = g.add('UpscaleModelLoader', model_name=p['upscale'])
        image = g.out(g.add('ImageUpscaleWithModel', upscale_model=g.out(um), image=image))
    g.add('SaveImage', images=image, filename_prefix=f"krea2/{p['name']}")
    return g.nodes


def build_enhance(prompt, max_tokens=512, thinking=False, seed=0, temperature=0.7):
    g = Graph()
    clip = g.add('CLIPLoader', clip_name=FILES['clip'], type='krea2', device='default')
    # DynamicCombo inputs are sent flat in API format: the selector key plus "<combo>.<child>" keys.
    sampling: dict = {'sampling_mode': 'on'}
    for k, v in (('temperature', temperature), ('top_k', 64), ('top_p', 0.95), ('min_p', 0.05),
                 ('repetition_penalty', 1.05), ('seed', seed), ('presence_penalty', 0.0)):
        sampling[f'sampling_mode.{k}'] = v
    tg = g.add('TextGenerate', clip=g.out(clip), prompt=ENHANCER_SYSTEM + prompt, max_length=max_tokens,
               thinking=thinking, use_default_template=True, **sampling)
    text_id = g.add('PreviewAny', source=g.out(tg, 0))
    think_id = g.add('PreviewAny', source=g.out(tg, 1))
    return g.nodes, text_id, think_id


# ---------------------------------------------------------------- run + collect
def queue_and_wait(graph, label='job', timeout=1800):
    client = uuid.uuid4().hex
    res = http('POST', '/prompt', {'prompt': graph, 'client_id': client}, timeout=60)
    if res.get('node_errors'):
        raise RuntimeError(f'ComfyUI rejected the graph: {json.dumps(res["node_errors"])[:2000]}')
    pid = res['prompt_id']
    log(f'krea2: queued prompt {pid}')
    t0 = time.time()
    last = -1
    while True:
        h = http('GET', f'/history/{pid}', timeout=30)
        if pid in h:
            entry = h[pid]
            st = entry.get('status', {})
            if st.get('status_str') == 'error' or not st.get('completed', True):
                msgs = [m for m in st.get('messages', []) if m[0] in ('execution_error', 'execution_interrupted')]
                if msgs and msgs[-1][0] == 'execution_interrupted':
                    raise RuntimeError(f'{label} was interrupted (prompt {pid})')
                detail = msgs[-1][1] if msgs else st
                if isinstance(detail, dict):
                    detail = {k: detail.get(k) for k in ('node_type', 'exception_message') if k in detail} or detail
                raise RuntimeError(f'{label} failed in ComfyUI: {json.dumps(detail)[:1500]}')
            return pid, entry, time.time() - t0
        el = int(time.time() - t0)
        if el // 5 != last and not JSON_MODE:
            last = el // 5
            q = http('GET', '/queue', timeout=15)
            ahead = len(q.get('queue_pending', []))
            running = any(x[1] == pid for x in q.get('queue_running', []))
            log(f'krea2: {label} {"running" if running else "queued"} … {el}s' + (f' ({ahead} pending)' if ahead else ''))
        if time.time() - t0 > timeout:
            raise TimeoutError(f'{label} did not finish in {timeout}s (prompt {pid} may still be running)')
        time.sleep(1.0)


def collect_images(entry, dest: pathlib.Path):
    dest.mkdir(parents=True, exist_ok=True)
    saved = []
    for node_out in entry.get('outputs', {}).values():
        for im in node_out.get('images', []):
            if im.get('type') != 'output':
                continue
            q = urllib.parse.urlencode({'filename': im['filename'], 'subfolder': im.get('subfolder', ''), 'type': 'output'})
            data = http('GET', f'/view?{q}', raw=True, timeout=300)
            if not data.startswith(b'\x89PNG') or len(data) < 1000:
                raise RuntimeError(f'Downloaded output {im["filename"]} is not a valid PNG')
            target = dest / im['filename']
            target.write_bytes(data)
            saved.append(str(target))
    return saved


def collect_text(entry, node_id):
    t = entry.get('outputs', {}).get(node_id, {}).get('text')
    if isinstance(t, list):
        t = t[0] if t else ''
    return (t or '').strip()


def run_enhance(prompt, tokens, thinking, seed):
    graph, text_id, think_id = build_enhance(prompt, tokens, thinking, seed)
    pid, entry, secs = queue_and_wait(graph, 'prompt enhance', timeout=600)
    enhanced = collect_text(entry, text_id)
    thought = collect_text(entry, think_id)
    if not enhanced:
        raise RuntimeError('Prompt enhancer returned no text')
    return enhanced, thought, secs


# ---------------------------------------------------------------- commands
def resolve_params(a):
    model = a.model or 'turbo'
    if model not in MODELS:
        raise ValueError(f'Unknown model {model!r}; use {", ".join(MODELS)}')
    spec = MODELS[model]
    w, h, warn = resolve_size(model, a.aspect, a.mp, a.width, a.height)
    loras, triggers = [], []
    for s in (a.style or []) + (a.lora or []):
        f, st, trig = parse_lora(s)
        loras.append([f, st])
        if trig and not a.no_trigger:
            triggers.append(trig)
    seed = a.seed if a.seed is not None and a.seed >= 0 else random.randint(0, 2**48)
    name = a.name or dt.datetime.now().strftime('%Y%m%d-%H%M%S')
    name = re.sub(r'[^A-Za-z0-9._-]+', '_', name)[:80]
    if a.denoise is not None and not a.init:
        warn.append('--denoise only applies with --init; ignored')
    return {
        'prompt': a.prompt, 'model': model, 'width': w, 'height': h,
        'steps': a.steps or spec['steps'], 'cfg': spec['cfg'] if a.cfg is None else a.cfg,
        'sampler': a.sampler or 'euler', 'scheduler': a.scheduler or 'simple',
        'seed': seed, 'count': max(1, a.count or 1), 'batch': max(1, a.batch or 1),
        'loras': loras, 'triggers': triggers, 'negative': a.negative,
        'enhance': bool(a.enhance), 'think': bool(a.think), 'enhance_tokens': a.enhance_tokens or 512,
        'init': a.init, 'denoise': 0.6 if a.denoise is None else a.denoise,
        'style_ref': a.style_ref or [], 'ref_strength': 1.0 if a.ref_strength is None else a.ref_strength,
        'mu': a.mu, 'shift_range': tuple(a.shift_range) if a.shift_range else None,
        'upscale': a.upscale, 'name': name,
        'out': str(pathlib.Path(a.out).expanduser()) if a.out else str(OUT_DIR / dt.date.today().isoformat()),
    }, warn


def cmd_generate(a):
    if not a.prompt:
        die('a prompt is required')
    try:
        p, warns = resolve_params(a)
    except ValueError as e:
        die(str(e))
    for w in warns:
        log(f'krea2: warning: {w}')
    if len(p['style_ref']) > 3:
        die('at most 3 --style-ref images')
    if p['init'] and p['style_ref']:
        die('--init (img2img) and --style-ref cannot be combined')
    for f in [p['init'], *p['style_ref']]:
        if f and not pathlib.Path(f).expanduser().is_file():
            die(f'image not found: {f}')
    if p['model'] == 'raw' and p['style_ref']:
        log('krea2: warning: the style-reference LoRA was trained for Turbo; Raw results may differ')
    blocked = safety_check(p['prompt'])
    if blocked:
        die(blocked, code=3)

    if a.dry_run:
        p['final_prompt'] = ', '.join([p['prompt'], *p['triggers']])
        graph = build_generate(p, init_name='<init>' if p['init'] else None,
                               ref_names=['<ref>'] * len(p['style_ref']))
        print(json.dumps({'ok': True, 'dry_run': True, 'params': p, 'graph': graph}, indent=None if JSON_MODE else 2))
        return

    results = []
    t_all = time.time()
    with Lease(enabled=not a.no_lease, wait_s=a.wait) as lease:
        init_name = upload_image(pathlib.Path(p['init']).expanduser()) if p['init'] else None
        ref_names = [upload_image(pathlib.Path(r).expanduser()) for r in p['style_ref']]
        for i in range(p['count']):
            run = dict(p, seed=p['seed'] + i * max(1, p['batch']))
            base_prompt = run['prompt']
            thought = None
            if run['enhance']:
                enhanced, thought, es = run_enhance(base_prompt, run['enhance_tokens'], run['think'], run['seed'])
                log(f'krea2: enhanced prompt ({es:.1f}s): {enhanced[:300]}{"…" if len(enhanced) > 300 else ""}')
                blocked = safety_check(enhanced)
                if blocked:
                    die(blocked, code=3)
                base_prompt = enhanced
            run['final_prompt'] = ', '.join([base_prompt, *run['triggers']])
            if p['count'] > 1:
                run['name'] = f"{p['name']}_{i + 1:02d}"
            graph = build_generate(run, init_name, ref_names)
            pid, entry, secs = queue_and_wait(graph, f'image {i + 1}/{p["count"]}')
            files = collect_images(entry, pathlib.Path(run['out']))
            rec = {'prompt_id': pid, 'seconds': round(secs, 2), 'files': files, 'seed': run['seed'],
                   'final_prompt': run['final_prompt'], 'thinking': thought}
            for f in files:
                pathlib.Path(f).with_suffix('.json').write_text(json.dumps(
                    {'params': {k: v for k, v in run.items() if k != 'out'}, 'result': rec,
                     'model_files': FILES, 'tool': f'krea2 {VERSION}'}, indent=2))
            results.append(rec)
            if not JSON_MODE:
                for f in files:
                    print(f)
                log(f'krea2: done in {secs:.1f}s (seed {run["seed"]})')
        lease_note = lease.note
    record = {'time': dt.datetime.now().isoformat(timespec='seconds'), 'argv': vars(a).copy(), 'params': p,
              'results': results, 'lease': lease_note, 'total_seconds': round(time.time() - t_all, 2)}
    record['argv'].pop('func', None)
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    with HISTORY_FILE.open('a') as fh:
        fh.write(json.dumps(record) + '\n')
    if JSON_MODE:
        print(json.dumps({'ok': True, 'files': [f for r in results for f in r['files']], 'results': results,
                          'params': p, 'warnings': warns, 'lease': lease_note,
                          'total_seconds': record['total_seconds']}))


def cmd_enhance(a):
    blocked = safety_check(a.prompt)
    if blocked:
        die(blocked, code=3)
    seed = a.seed if a.seed is not None else random.randint(0, 2**31)
    with Lease(enabled=not a.no_lease, wait_s=a.wait):
        enhanced, thought, secs = run_enhance(a.prompt, a.tokens, a.think, seed)
    if JSON_MODE:
        print(json.dumps({'ok': True, 'prompt': a.prompt, 'enhanced': enhanced, 'thinking': thought or None,
                          'seconds': round(secs, 2), 'seed': seed}))
    else:
        if thought and a.think:
            log('--- thinking ---\n' + thought + '\n----------------')
        print(enhanced)


def cmd_styles(a):
    loras = set(model_list('loras'))
    rows = [{'style': k, 'file': f, 'trigger': t, 'installed': f in loras} for k, (f, t) in STYLES.items()]
    if JSON_MODE:
        print(json.dumps({'ok': True, 'styles': rows}))
        return
    print(f'{"STYLE":16} {"TRIGGER (auto-appended)":34} INSTALLED')
    for r in rows:
        print(f'{r["style"]:16} {r["trigger"]:34} {"yes" if r["installed"] else "NO"}')
    print('\nUse: krea2 gen "prompt" --style darkbrush[:strength]   (stack several; --no-trigger to skip trigger words)')


def cmd_loras(a):
    loras = [x for x in model_list('loras') if a.all or 'krea2' in x.lower()]
    if JSON_MODE:
        print(json.dumps({'ok': True, 'loras': loras}))
    else:
        print('\n'.join(loras) or '(none)')


def cmd_models(a):
    want = {'diffusion_models': [FILES['turbo'], FILES['raw']], 'text_encoders': [FILES['clip']],
            'vae': [FILES['vae']], 'loras': [FILES['style_ref_lora'], FILES['turbo_lora']] + [f for f, _ in STYLES.values()]}
    rows = []
    for folder, files in want.items():
        have = set(model_list(folder))
        rows += [{'folder': folder, 'file': f, 'installed': f in have} for f in files]
    presets = [{'model': k, **{kk: vv for kk, vv in v.items() if kk != 'unet'}, 'file': FILES[v['unet']],
                'installed': any(r['file'] == FILES[v['unet']] and r['installed'] for r in rows)} for k, v in MODELS.items()]
    if JSON_MODE:
        print(json.dumps({'ok': True, 'presets': presets, 'files': rows, 'upscalers': model_list('upscale_models')}))
        return
    print('MODEL PRESETS')
    for pr in presets:
        print(f'  {pr["model"]:10} {"ok " if pr["installed"] else "MISSING"}  {pr["desc"]}')
    print('\nFILES')
    for r in rows:
        print(f'  {"ok " if r["installed"] else "-- "} {r["folder"]:17} {r["file"]}')
    print('\nUPSCALERS (--upscale):', ', '.join(model_list('upscale_models')) or '(none)')
    print('ASPECTS (--aspect):', ', '.join(ASPECTS))


def cmd_doctor(a):
    checks = []

    def check(name, fn):
        try:
            detail = fn()
            checks.append({'check': name, 'ok': True, 'detail': detail})
        except Exception as e:
            checks.append({'check': name, 'ok': False, 'detail': str(e)})

    def stats():
        s = http('GET', '/system_stats', timeout=10)
        dev = (s.get('devices') or [{}])[0]
        return f"ComfyUI {s['system']['comfyui_version']} on {dev.get('name', '?')}, VRAM free {dev.get('vram_free', 0) / 2**30:.1f} GiB"
    check('backend', stats)

    def nodes():
        need = ['UNETLoader', 'CLIPLoader', 'VAELoader', 'LoraLoaderModelOnly', 'KSampler', 'TextGenerate',
                'TextEncodeQwenImageEditPlus', 'FluxKontextMultiReferenceLatentMethod', 'ModelSamplingFlux',
                'PreviewAny', 'ImageUpscaleWithModel', 'RepeatLatentBatch', 'ImageScale', 'VAEEncode']
        info = http('GET', '/object_info', timeout=60)
        miss = [n for n in need if n not in info]
        if miss:
            raise RuntimeError(f'missing node classes: {miss}')
        if 'krea2' not in info['CLIPLoader']['input']['required']['type'][0]:
            raise RuntimeError('CLIPLoader has no krea2 type (ComfyUI too old)')
        return f'{len(need)} node classes + CLIPLoader type krea2 present'
    check('nodes', nodes)

    def files():
        miss = []
        for folder, f in (('diffusion_models', FILES['turbo']), ('diffusion_models', FILES['raw']),
                          ('text_encoders', FILES['clip']), ('vae', FILES['vae']), ('loras', FILES['style_ref_lora'])):
            if f not in model_list(folder):
                miss.append(f)
        styles = sum(1 for f, _ in STYLES.values() if f in set(model_list('loras')))
        if miss:
            raise RuntimeError(f'missing: {miss} (style LoRAs present: {styles}/{len(STYLES)})')
        return f'all core files present, style LoRAs {styles}/{len(STYLES)}'
    check('models', files)

    def queue():
        q = http('GET', '/queue', timeout=10)
        return f"running {len(q['queue_running'])}, pending {len(q['queue_pending'])}"
    check('queue', queue)

    def broker():
        sys.path.insert(0, MANNIMMATE_DIR)
        import gpu_guard  # type: ignore
        st = gpu_guard.broker_call('status')
        c = st.get('controls', {})
        stops = [k for k in ('gpu_disabled', 'pause_all', 'agent_stopped') if c.get(k)]
        act = [f"{l.get('agent')}:{l.get('job')}" for l in st.get('active_leases', [])]
        if stops:
            raise RuntimeError(f'GPU stop flags set: {stops}')
        return f"no stop flags; active leases: {act or 'none'}; util {st.get('gpu', {}).get('util_pct')}%"
    if not a.no_lease:
        check('gpu broker', broker)
    ok = all(c['ok'] for c in checks)
    if JSON_MODE:
        print(json.dumps({'ok': ok, 'comfy_url': COMFY_URL, 'checks': checks, 'version': VERSION}))
    else:
        for c in checks:
            print(f'{"OK  " if c["ok"] else "FAIL"} {c["check"]:11} {c["detail"]}')
        print('\nready' if ok else '\nnot ready')
    sys.exit(0 if ok else 1)


def cmd_status(a):
    q = http('GET', '/queue', timeout=10)
    s = http('GET', '/system_stats', timeout=10)
    dev = (s.get('devices') or [{}])[0]
    out = {'ok': True, 'running': [x[1] for x in q['queue_running']], 'pending': [x[1] for x in q['queue_pending']],
           'vram_free_gib': round(dev.get('vram_free', 0) / 2**30, 2), 'vram_total_gib': round(dev.get('vram_total', 0) / 2**30, 2)}
    if JSON_MODE:
        print(json.dumps(out))
    else:
        print(f"queue: {len(out['running'])} running, {len(out['pending'])} pending; VRAM free {out['vram_free_gib']}/{out['vram_total_gib']} GiB")


def cmd_interrupt(a):
    """Interrupt only a prompt this CLI submitted (prompt_id), never someone else's job blindly."""
    q = http('GET', '/queue', timeout=10)
    running = [x[1] for x in q['queue_running']]
    pending = [x[1] for x in q['queue_pending']]
    if a.prompt_id in pending:
        http('POST', '/queue', {'delete': [a.prompt_id]})
        msg = f'removed pending prompt {a.prompt_id}'
    elif a.prompt_id in running:
        http('POST', '/interrupt', {'prompt_id': a.prompt_id})
        time.sleep(2)
        still = a.prompt_id in [x[1] for x in http('GET', '/queue')['queue_running']]
        msg = f'interrupt sent to {a.prompt_id}; still running: {still}'
    else:
        msg = f'prompt {a.prompt_id} is not queued or running'
    print(json.dumps({'ok': True, 'message': msg}) if JSON_MODE else msg)


def cmd_free(a):
    q = http('GET', '/queue', timeout=10)
    if q['queue_running'] or q['queue_pending']:
        die('ComfyUI is busy; not unloading models under another job')
    http('POST', '/free', {'unload_models': True, 'free_memory': True})
    time.sleep(3)
    cmd_status(a)


def load_history():
    if not HISTORY_FILE.exists():
        return []
    return [json.loads(l) for l in HISTORY_FILE.read_text().splitlines() if l.strip()]


def cmd_history(a):
    h = load_history()[-a.n:]
    if JSON_MODE:
        print(json.dumps({'ok': True, 'history': h}))
        return
    total = len(load_history())
    for i, r in enumerate(h, total - len(h) + 1):
        p = r['params']
        files = [f for x in r['results'] for f in x['files']]
        extras = ' '.join(x for x in [
            f"styles={'+'.join(pathlib.Path(l[0]).stem.removeprefix('krea2_') for l in p['loras'])}" if p['loras'] else '',
            'enhance' if p['enhance'] else '', 'img2img' if p['init'] else '',
            f"ref={len(p['style_ref'])}" if p['style_ref'] else ''] if x)
        print(f"#{i} {r['time']} {p['model']} {p['width']}x{p['height']} seed={p['seed']} {extras}\n   {p['prompt'][:100]}\n   -> {files[0] if files else '-'}{' (+%d)' % (len(files) - 1) if len(files) > 1 else ''}")


def cmd_rerun(a, parser):
    h = load_history()
    if not h:
        die('no history yet')
    idx = a.index if a.index is not None else len(h)
    if not 1 <= idx <= len(h):
        die(f'history index must be 1..{len(h)}')
    old = h[idx - 1]['argv']
    ns = parser.parse_args(['gen', old['prompt']])
    for k, v in old.items():
        setattr(ns, k, v)
    if not a.same_seed:
        ns.seed = None
    for k, v in vars(a).items():
        if k in ('index', 'same_seed', 'func', 'command', 'json') or v in (None, False, []):
            continue
        setattr(ns, k, v)
    cmd_generate(ns)


# ---------------------------------------------------------------- argparse
EPILOG = """examples:
  krea2 gen "a fox walking in the snow"
  krea2 gen "portrait of an old fisherman" --aspect 2:3 --mp 2.25 --seed 42
  krea2 gen "a lighthouse at dusk" --style softwatercolor --count 4
  krea2 gen "a cat astronaut" --enhance --think
  krea2 gen "a yeti reading a book" --style-ref ref.png
  krea2 gen "same scene at night" --init photo.png --denoise 0.55
  krea2 gen "a fox" --model raw --negative "blurry, low quality"
  krea2 doctor | styles | models | history | rerun 3 --seed 7
"""


def add_gen_args(sp, for_rerun=False):
    if not for_rerun:
        sp.add_argument('prompt', help='text prompt (natural language; long detailed prompts work best)')
    g = sp.add_argument_group('model & sampling')
    g.add_argument('-m', '--model', choices=list(MODELS), help='turbo (default) | raw | raw-turbo')
    g.add_argument('--steps', type=int, help='denoising steps (turbo 8, raw 52)')
    g.add_argument('--cfg', type=float, help='guidance (turbo 1.0 = off, raw 3.5)')
    g.add_argument('--sampler', help=f'sampler name: {SAMPLERS_HINT}')
    g.add_argument('--scheduler', help='scheduler: simple (default), normal, karras, beta, sgm_uniform, ...')
    g.add_argument('--mu', type=float, help='pin timestep shift mu (Krea recommends 1.15 for turbo)')
    g.add_argument('--shift-range', type=float, nargs=2, metavar=('Y1', 'Y2'),
                   help='resolution-derived shift: mu at min/max resolution (Krea default 0.5 1.15)')
    g.add_argument('-n', '--negative', help='negative prompt (used when cfg > 1, i.e. raw)')
    g.add_argument('-s', '--seed', type=int, help='seed (random if omitted; image i uses seed+i)')
    g = sp.add_argument_group('size')
    g.add_argument('-a', '--aspect', help=f'aspect ratio: {", ".join(ASPECTS)} or W:H (default 1:1)')
    g.add_argument('--mp', type=float, help='megapixels (e.g. 1.0, 2.25, 4.0). Default: short side 1024 (turbo)')
    g.add_argument('-W', '--width', type=int, help='exact width (rounded to 16)')
    g.add_argument('-H', '--height', type=int, help='exact height (rounded to 16)')
    g = sp.add_argument_group('styles & LoRAs')
    g.add_argument('--style', action='append', metavar='NAME[:STRENGTH]', help='official style LoRA (see `krea2 styles`); repeatable')
    g.add_argument('--lora', action='append', metavar='FILE[:STRENGTH]', help='any LoRA in the loras folder; repeatable')
    g.add_argument('--no-trigger', action='store_true', default=None, help='do not append style trigger words')
    g = sp.add_argument_group('prompt enhancer (Qwen3-VL, runs on the box)')
    g.add_argument('-e', '--enhance', action='store_true', default=None, help='expand the prompt with the Krea enhancer first')
    g.add_argument('--think', action='store_true', default=None, help='enhancer thinking mode (slower, more deliberate)')
    g.add_argument('--enhance-tokens', type=int, help='enhancer max tokens (default 512)')
    g = sp.add_argument_group('image inputs')
    g.add_argument('-i', '--init', metavar='IMAGE', help='img2img: start from this image')
    g.add_argument('-d', '--denoise', type=float, help='img2img strength 0..1 (default 0.6; lower keeps more of the image)')
    g.add_argument('-r', '--style-ref', action='append', metavar='IMAGE', help='style reference image (up to 3)')
    g.add_argument('--ref-strength', type=float, help='style-reference LoRA strength (default 1.0)')
    g = sp.add_argument_group('output')
    g.add_argument('-c', '--count', type=int, help='number of images (sequential seeds)')
    g.add_argument('-b', '--batch', type=int, help='images per run in one latent batch (more VRAM)')
    g.add_argument('--upscale', metavar='MODEL', help='upscale result with an upscale model (see `krea2 models`)')
    g.add_argument('-o', '--out', help=f'output folder (default {OUT_DIR}/<date>)')
    g.add_argument('--name', help='output filename prefix')
    g.add_argument('--dry-run', action='store_true', default=None, help='print the resolved params + API graph, do not run')
    g = sp.add_argument_group('shared GPU')
    g.add_argument('--no-lease', action='store_true', default=None, help='skip the tranklena GPU broker lease')
    g.add_argument('--wait', type=int, default=900, help='max seconds to wait for a busy GPU (default 900)')


def build_parser():
    ap = argparse.ArgumentParser(prog='krea2', description='Krea 2 image generation on the tranklena RTX 3090 (ComfyUI).',
                                 formatter_class=argparse.RawDescriptionHelpFormatter, epilog=EPILOG)
    ap.add_argument('--json', action='store_true', help='machine-readable JSON output (for Zaude/MCP)')
    ap.add_argument('--url', help=f'ComfyUI URL (default {COMFY_URL}; env KREA2_COMFY_URL)')
    ap.add_argument('--version', action='version', version=f'krea2 {VERSION}')
    sub = ap.add_subparsers(dest='command', metavar='COMMAND')

    sp = sub.add_parser('generate', aliases=['gen', 'g'], help='generate images', formatter_class=argparse.RawDescriptionHelpFormatter, epilog=EPILOG)
    add_gen_args(sp)
    sp.set_defaults(func=cmd_generate)

    sp = sub.add_parser('enhance', help='only run the prompt enhancer and print the expanded prompt')
    sp.add_argument('prompt')
    sp.add_argument('--think', action='store_true')
    sp.add_argument('--tokens', type=int, default=512)
    sp.add_argument('-s', '--seed', type=int)
    sp.add_argument('--no-lease', action='store_true')
    sp.add_argument('--wait', type=int, default=900)
    sp.set_defaults(func=cmd_enhance)

    sp = sub.add_parser('styles', help='list the official style LoRAs and trigger words')
    sp.set_defaults(func=cmd_styles)
    sp = sub.add_parser('loras', help='list LoRAs on the box (krea2 ones; --all for every LoRA)')
    sp.add_argument('--all', action='store_true')
    sp.set_defaults(func=cmd_loras)
    sp = sub.add_parser('models', help='model presets, installed files, upscalers, aspect ratios')
    sp.set_defaults(func=cmd_models)
    sp = sub.add_parser('doctor', help='check tunnel, ComfyUI, nodes, model files and GPU broker')
    sp.add_argument('--no-lease', action='store_true', help='skip the broker check')
    sp.set_defaults(func=cmd_doctor)
    sp = sub.add_parser('status', help='ComfyUI queue + VRAM')
    sp.set_defaults(func=cmd_status)
    sp = sub.add_parser('interrupt', help='cancel one of your prompts by prompt_id')
    sp.add_argument('prompt_id')
    sp.set_defaults(func=cmd_interrupt)
    sp = sub.add_parser('free', help='unload models from VRAM (only when the queue is empty)')
    sp.set_defaults(func=cmd_free)
    sp = sub.add_parser('history', help='show recent generations')
    sp.add_argument('-n', type=int, default=10)
    sp.set_defaults(func=cmd_history)
    sp = sub.add_parser('rerun', help='re-run a history entry (default: last) with optional overrides')
    sp.add_argument('index', type=int, nargs='?', help='history number from `krea2 history`')
    sp.add_argument('--same-seed', action='store_true', help='keep the original seed (default: new random seed)')
    sp.add_argument('--prompt', help='replace the prompt')
    add_gen_args(sp, for_rerun=True)
    sp.set_defaults(func='rerun')
    return ap


def main(argv=None):
    global JSON_MODE, COMFY_URL
    parser = build_parser()
    a = parser.parse_args(argv)
    JSON_MODE = a.json
    if a.url:
        COMFY_URL = a.url
    if not a.command:
        parser.print_help()
        return
    try:
        if a.func == 'rerun':
            cmd_rerun(a, parser)
        else:
            a.func(a)
    except KeyboardInterrupt:
        die('interrupted (the ComfyUI prompt may still finish on the box; see `krea2 status`)', code=130)
    except SystemExit:
        raise
    except Exception as e:
        die(str(e))


if __name__ == '__main__':
    main()
