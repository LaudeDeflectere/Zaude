// Dedicated Update Window + top-bar update button with live download progress bar and clear error display.
// Checks also run every 6 hours in the desktop app (electron/main.cjs). Requires window.zaudeUpdate.

const api = window.zaudeUpdate || null;
const btn = document.getElementById('update-btn');
const dialog = document.getElementById('update-dialog');
const closeBtn = document.getElementById('update-dialog-close');
const curVerEl = document.getElementById('update-current-ver');
const latVerEl = document.getElementById('update-latest-ver');
const statusEl = document.getElementById('update-status-text');
const progressWrap = document.getElementById('update-progress-wrap');
const progressTrack = progressWrap ? progressWrap.querySelector('.upd-progress-track') : null;
const progressFill = document.getElementById('update-progress-fill');
const progressLabel = document.getElementById('update-progress-label');
const errorBox = document.getElementById('update-error-box');
const installBtn = document.getElementById('update-install-btn');
const checkBtn = document.getElementById('update-check-btn');
const openRelBtn = document.getElementById('update-open-release');

let state = null;

function fmtBytes(n) {
  const num = Number(n) || 0;
  if (num <= 0) return '0 MB';
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
}

function render() {
  const s = state || {};

  // Top-bar pill button
  if (btn) {
    if (!api) {
      btn.disabled = true;
      btn.title = 'Updates are available in the desktop app.';
    } else {
      btn.classList.toggle('update-ready', Boolean(s.available));
      btn.disabled = false;
      if (s.busy) {
        btn.textContent = typeof s.progress === 'number' && s.phase === 'downloading'
          ? `Updating ${s.progress}%`
          : (s.message || 'Updating…');
      } else if (s.available) {
        btn.textContent = `Update to ${s.latest}`;
      } else {
        btn.textContent = s.checkedAt && !s.error ? 'Up to date' : 'Check for updates';
      }
      btn.title = s.error ? `Update error: ${s.error}` : 'Open Zaude Updates window';
    }
  }

  // Dedicated Update modal window
  if (!dialog) return;
  if (curVerEl) curVerEl.textContent = s.current ? `v${s.current}` : '—';
  if (latVerEl) latVerEl.textContent = s.latest ? `v${s.latest}` : (s.busy && s.phase === 'checking' ? 'Checking…' : '—');

  if (statusEl) {
    if (!api) {
      statusEl.textContent = 'Automatic updates are only available in the Zaude desktop app.';
    } else if (s.busy) {
      statusEl.textContent = s.message || 'Working…';
    } else if (s.available) {
      statusEl.textContent = `Zaude v${s.latest} is ready to install (${s.assetName || 'desktop build'}). Save your project before restarting.`;
    } else if (s.error) {
      statusEl.textContent = 'Update did not complete. See error details below.';
    } else if (s.checkedAt) {
      statusEl.textContent = `You are on the newest version (v${s.current || ''}).`;
    } else {
      statusEl.textContent = 'Click "Check for Updates" to check GitHub for a newer version.';
    }
  }

  // Progress / loading bar
  if (progressWrap && progressFill) {
    const showBar = Boolean(s.busy);
    progressWrap.hidden = !showBar;
    if (showBar) {
      const hasPct = typeof s.progress === 'number' && Number.isFinite(s.progress);
      progressFill.classList.toggle('indeterminate', !hasPct);
      if (hasPct) {
        const pct = Math.max(0, Math.min(100, Math.round(s.progress)));
        progressFill.style.width = `${pct}%`;
        if (progressTrack) progressTrack.setAttribute('aria-valuenow', String(pct));
        if (progressLabel) {
          const sizeText = s.totalBytes > 0 ? ` · ${fmtBytes(s.loadedBytes)} / ${fmtBytes(s.totalBytes)}` : '';
          progressLabel.textContent = `${pct}%${sizeText}`;
        }
      } else {
        progressFill.style.width = '38%';
        if (progressTrack) progressTrack.removeAttribute('aria-valuenow');
        if (progressLabel) progressLabel.textContent = s.phase === 'checking' ? 'Contacting GitHub…' : (s.message || 'Working…');
      }
    }
  }

  // Prominent error alert box
  if (errorBox) {
    if (s.error) {
      errorBox.hidden = false;
      errorBox.textContent = `❌ Update failed:\n${s.error}`;
    } else {
      errorBox.hidden = true;
      errorBox.textContent = '';
    }
  }

  // Buttons inside the Update window
  if (installBtn) {
    installBtn.hidden = !s.available;
    installBtn.disabled = Boolean(s.busy);
    installBtn.textContent = s.busy && s.phase === 'downloading'
      ? `⏳ Downloading ${typeof s.progress === 'number' ? `${s.progress}%` : '…'}`
      : `⬇️ Download & Install v${s.latest || ''}`;
  }
  if (checkBtn) checkBtn.disabled = Boolean(s.busy) || !api;
  if (closeBtn) closeBtn.disabled = Boolean(s.busy && (s.phase === 'installing' || s.phase === 'restarting'));
}

function openUpdateWindow({ autoCheck = false } = {}) {
  if (dialog) dialog.hidden = false;
  render();
  if (autoCheck && api && (!state || (!state.busy && !state.available))) {
    api.check().then((s) => { state = s; render(); }).catch((err) => {
      state = { ...(state || {}), busy: false, error: err?.message || String(err) };
      render();
    });
  }
}

function closeUpdateWindow() {
  if (state && state.busy && (state.phase === 'installing' || state.phase === 'restarting')) return;
  if (dialog) dialog.hidden = true;
}

if (btn && api) {
  btn.addEventListener('click', () => openUpdateWindow({ autoCheck: true }));
  closeBtn?.addEventListener('click', closeUpdateWindow);
  dialog?.addEventListener('click', (e) => { if (e.target === dialog) closeUpdateWindow(); });
  checkBtn?.addEventListener('click', async () => {
    try {
      state = await api.check();
    } catch (err) {
      state = { ...(state || {}), busy: false, error: err?.message || String(err) };
    }
    render();
  });
  installBtn?.addEventListener('click', async () => {
    try {
      const result = await api.install();
      if (result && result.ok === false) {
        state = { ...(state || {}), busy: false, error: result.error || 'Update failed.' };
      }
    } catch (err) {
      state = { ...(state || {}), busy: false, error: err?.message || String(err) };
    }
    render();
  });
  openRelBtn?.addEventListener('click', () => {
    if (api.openReleasePage) api.openReleasePage();
  });
  api.onStatus((s) => {
    state = s;
    render();
  });
  api.status().then((s) => {
    state = s;
    render();
  });
} else {
  render();
}
