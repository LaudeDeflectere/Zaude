// DENO Two-Stage MiniMax H3 Upscale / Refine modal UI for Zaude.
// Reuses saved first-stage `.h3latent.safetensors` latents without re-running Stage 1.
// Preserves the original take so users can compare original vs upscaled takes side by side.

const MULTIPLIERS = [1.2, 1.4, 1.6, 1.8, 2.0];

function alignDim(v, align = 32) {
  return Math.max(align, Math.round(Number(v) / align) * align);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// replace: the better picture takes the place of the old one in this clip (all cuts stay); otherwise it becomes a clip of its own
export async function openDenoUpscaleModal({ clip, actions, replace = false }) {
  if (!clip || !clip.path) return;
  if (!window.zaudeAI || !window.zaudeAI.denoInspectTake || !window.zaudeAI.denoUpscaleTake) {
    if (actions && actions.log) actions.log('DENO Upscale IPC is not available in this build.');
    return;
  }

  const existing = document.getElementById('deno-upscale-modal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'deno-upscale-modal';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(10,12,18,0.72);display:flex;align-items:center;justify-content:center;padding:16px;';

  const card = document.createElement('div');
  card.style.cssText = 'width:460px;max-width:95vw;background:#181b24;color:#eef1f7;border:1px solid #2e3447;border-radius:10px;padding:18px;box-shadow:0 20px 60px rgba(0,0,0,0.55);font-family:inherit;font-size:13px;';
  card.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
    <h3 style="margin:0;font-size:15px;">DENO Two-Stage · Upscale / Refine</h3>
    <button type="button" data-close style="background:transparent;border:none;color:#9aa3b8;font-size:18px;cursor:pointer;">×</button>
  </div>
  <div style="color:#9aa3b8;font-size:12px;">Inspecting take &amp; saved first-stage latent…</div>`;
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  const close = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay || e.target.closest('[data-close]')) close(); });

  let info;
  try {
    info = await window.zaudeAI.denoInspectTake(clip.path);
  } catch (err) {
    card.innerHTML += `<p style="color:#ff7b7b;">Failed to inspect take: ${esc(err.message || err)}</p>`;
    return;
  }

  const take = (info && info.take) || {};
  const previews = (info && info.previews) || [];
  const hasLatent = Boolean(take.hasLatent);
  const w0 = take.width || 576;
  const h0 = take.height || 320;

  let selectedMult = 1.2;

  const multButtonsHtml = MULTIPLIERS.map((m) => (
    `<button type="button" data-mult="${m}" style="flex:1;padding:6px 4px;border-radius:6px;border:1px solid ${m === selectedMult ? '#5b8cff' : '#31384c'};background:${m === selectedMult ? '#263864' : '#202431'};color:#eef1f7;cursor:pointer;font-weight:600;">${m}×</button>`
  )).join('');

  card.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <h3 style="margin:0;font-size:15px;">DENO Two-Stage · Upscale / Refine</h3>
      <button type="button" data-close style="background:transparent;border:none;color:#9aa3b8;font-size:18px;cursor:pointer;">×</button>
    </div>
    <div style="background:#11141c;border:1px solid #262c3d;border-radius:6px;padding:10px;margin-bottom:12px;font-size:12px;line-height:1.5;">
      <div><b>Take:</b> ${esc(clip.name || clip.path)}</div>
      <div><b>Source:</b> ${w0}×${h0} · ${(take.duration || 0).toFixed(2)}s · ${take.fps || 24} fps</div>
      <div><b>First-stage latent:</b> ${hasLatent
        ? `<span style="color:#63e6a0;">Available</span> <code style="color:#c8d0e4;font-size:11px;">${esc(take.latentFile)}</code>`
        : `<span style="color:#ffb366;">Not found</span> — exported MP4 only`}</div>
    </div>
    ${!hasLatent ? `<div style="background:#332215;border:1px solid #754a24;border-radius:6px;padding:8px 10px;margin-bottom:12px;font-size:12px;color:#ffd4a8;">
      ${esc(take.reason || 'No saved first-stage latent sidecar found. Use Fast 2× Upscale (SPAN/RealESRGAN) or RefMod Face-Fix V2V for plain MP4 clips.')}
    </div>` : ''}
    <div style="margin-bottom:10px;">
      <label style="display:block;font-size:12px;color:#b8c0d4;margin-bottom:5px;">Upscale multiplier</label>
      <div style="display:flex;gap:6px;" data-mult-group>${multButtonsHtml}</div>
    </div>
    <div style="display:flex;gap:12px;margin-bottom:10px;align-items:center;">
      <label style="flex:1;font-size:12px;color:#b8c0d4;">Stage-2 refinement steps
        <input id="deno-s2-steps" type="number" min="1" max="7" value="2" style="width:64px;margin-left:8px;padding:4px 6px;border-radius:4px;border:1px solid #31384c;background:#11141c;color:#eef1f7;">
      </label>
      <span style="font-size:11px;color:#8e98b0;">Default: 2 (DENO 8+2)</span>
    </div>
    <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;font-size:12px;">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
        <input id="deno-keep-audio" type="checkbox" checked> Keep original audio (Stage-1 preserved audio latent)
      </label>
      <label style="display:flex;align-items:center;gap:8px;cursor:${hasLatent ? 'pointer' : 'not-allowed'};opacity:${hasLatent ? '1' : '0.55'};">
        <input id="deno-reuse-latent" type="checkbox" ${hasLatent ? 'checked' : 'disabled'}> Reuse saved first-stage latent (skip Stage 1)
      </label>
    </div>
    <div id="deno-preview-box" style="background:#11141c;border:1px solid #262c3d;border-radius:6px;padding:10px;margin-bottom:14px;font-size:12px;"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
      <span style="font-size:11px;color:#8e98b0;">${replace ? 'The new picture comes into this shot, your cuts stay. The old file is kept.' : 'Saved as a separate take; original preserved.'}</span>
      <div style="display:flex;gap:8px;">
        <button type="button" data-close style="padding:7px 12px;border-radius:6px;border:1px solid #31384c;background:#202431;color:#eef1f7;cursor:pointer;">Cancel</button>
        <button type="button" id="deno-run-btn" ${hasLatent ? '' : 'disabled'} style="padding:7px 14px;border-radius:6px;border:none;background:${hasLatent ? '#4b7bff' : '#2e3447'};color:#fff;font-weight:600;cursor:${hasLatent ? 'pointer' : 'not-allowed'};">Upscale / Refine</button>
      </div>
    </div>
  `;

  const previewBox = card.querySelector('#deno-preview-box');
  const updatePreview = () => {
    const p = previews.find((x) => Number(x.multiplier) === Number(selectedMult));
    const outW = p ? p.outputWidth : alignDim(w0 * selectedMult);
    const outH = p ? p.outputHeight : alignDim(h0 * selectedMult);
    const vram = p && p.vram ? p.vram : { estimatedGb: 0, budgetGb: 24, warning: null };
    previewBox.innerHTML = `
      <div><b>Estimated output:</b> ${w0}×${h0} → <span style="color:#8cb3ff;">${outW}×${outH}</span> <span style="color:#8e98b0;">(32-px aligned)</span></div>
      <div><b>Estimated peak VRAM:</b> ${vram.estimatedGb ? `~${vram.estimatedGb} GB / ${vram.budgetGb} GB` : 'unknown'}
        ${vram.warning ? `<span style="color:#ffb366;"> · ${esc(vram.warning)}</span>` : `<span style="color:#63e6a0;"> · fits RTX 3090</span>`}
      </div>
    `;
  };
  updatePreview();

  card.querySelectorAll('[data-mult]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedMult = Number(btn.dataset.mult);
      card.querySelectorAll('[data-mult]').forEach((b) => {
        const active = Number(b.dataset.mult) === selectedMult;
        b.style.borderColor = active ? '#5b8cff' : '#31384c';
        b.style.background = active ? '#263864' : '#202431';
      });
      updatePreview();
    });
  });

  const runBtn = card.querySelector('#deno-run-btn');
  if (runBtn && hasLatent) {
    runBtn.addEventListener('click', async () => {
      const stage2Steps = Math.max(1, Math.min(7, Number(card.querySelector('#deno-s2-steps').value) || 2));
      const keepOriginalAudio = Boolean(card.querySelector('#deno-keep-audio').checked);
      const reuseLatent = Boolean(card.querySelector('#deno-reuse-latent').checked);
      runBtn.disabled = true;
      runBtn.textContent = 'Queueing…';
      const res = await window.zaudeAI.denoUpscaleTake({
        path: clip.path,
        multiplier: selectedMult,
        stage2Steps,
        keepOriginalAudio,
        reuseLatent,
        replaceClipId: replace ? clip.id : undefined,
      });
      if (res && res.ok) {
        if (actions && actions.log) {
          actions.log(`Queued DENO ${selectedMult}× (${stage2Steps}-step refine, latent reused) — original take preserved.`);
        }
        if (actions && actions.generationEvent) {
          actions.generationEvent({
            type: 'start',
            id: res.id,
            replaceClipId: replace ? clip.id : undefined,
            seconds: take.duration || clip.srcDur || clip.dur,
            queuePos: res.queuePos,
            progress: 0.05,
            label: `Queued #${res.queuePos}: DENO ${selectedMult}× (${stage2Steps}-step refine)…`,
          });
        }
        close();
      } else {
        runBtn.disabled = false;
        runBtn.textContent = 'Upscale / Refine';
        if (actions && actions.log) actions.log(`DENO upscale rejected: ${(res && res.error) || 'unknown error'}`);
      }
    });
  }
}
