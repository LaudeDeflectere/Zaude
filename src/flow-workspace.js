// Human-operated handoff only. The caller supplies the original script and selected parsed shot.
// This module never starts generation or changes the source story/shot.
export function createFlowWorkspace({ root, story, shot, copy, exportBundle, openFlow, importResult } = {}) {
  if (!root?.ownerDocument) throw new TypeError('A DOM root is required');
  const doc = root.ownerDocument;
  // Parsed shots are JSON data; snapshot now so later editor changes cannot alter the handoff.
  const savedShot = shot == null ? null : JSON.parse(JSON.stringify(shot));
  const savedStory = typeof story === 'string' ? story : null;
  const missing = [];
  if (savedStory === null || !savedStory.trim()) missing.push('Original script');
  if (!savedShot || typeof savedShot !== 'object' || Array.isArray(savedShot)) missing.push('Selected shot');
  if (typeof savedShot?.prompt !== 'string' || !savedShot.prompt.trim()) missing.push('Shot prompt');
  const bundle = () => ({ story: savedStory, shot: savedShot === null ? null : JSON.parse(JSON.stringify(savedShot)) });
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = missing.length ? `Missing: ${missing.join(', ')}. Supply these from the script editor; nothing has been inferred.` : 'Ready for manual handoff. Review references and settings in Flow.';
  const heading = doc.createElement('strong'); heading.textContent = 'Flow — manual workspace';
  const prompt = doc.createElement('textarea'); prompt.readOnly = true; prompt.value = typeof savedShot?.prompt === 'string' ? savedShot.prompt : '';
  prompt.setAttribute('aria-label', 'Exact shot prompt');
  const note = doc.createElement('p'); note.textContent = 'Manual only: open https://labs.google/fx/tools/flow in your browser and upload references yourself. The copied prompt is the original MiniMax prompt, not a Flow-specific compilation: <Subject N> slots are not bound in Flow; replace them with actual uploaded ingredient names. Export downloads the entire original script and only this parsed shot, without assets. Use Media Bin to import a result.';
  root.append(heading, note, prompt, status);
  async function run(label, action) {
    try { const result = await action(); if (result?.ok === false && !result.canceled) throw new Error(result.error || 'Action failed.'); status.textContent = result?.canceled ? 'Canceled.' : label; return !result?.canceled; }
    catch (error) { status.textContent = error?.message || String(error); return false; }
  }
  const copyPrompt = async () => {
    if (!prompt.value.trim()) throw new Error('Shot prompt is missing.');
    const fn = copy || globalThis.navigator?.clipboard?.writeText?.bind(globalThis.navigator.clipboard);
    if (!fn) throw new Error('Clipboard is unavailable.');
    await fn(prompt.value);
  };
  function button(label, fn) { const el = doc.createElement('button'); el.type = 'button'; el.textContent = label; el.addEventListener('click', () => run(`${label} completed.`, fn)); root.append(el); }
  button('Copy prompt', copyPrompt);
  button('Export handoff', async () => {
    if (!exportBundle) throw new Error('Export is unavailable; connect an export handler.');
    return exportBundle(bundle());
  });
  if (openFlow) button('Open Flow', async () => {
    if (!openFlow) throw new Error('Open Flow in your browser manually; no approved external opener is connected.');
    return openFlow();
  });
  if (importResult) button('Import result', async () => {
    if (!importResult) throw new Error('Import is unavailable; use the existing Media Bin import.');
    return importResult();
  });
  return { bundle, missing: [...missing], copyPrompt };
}

// Invoke only from an explicit export click: the script may contain private material.
export function downloadFlowBundle(bundle, { document: doc = globalThis.document, URL: url = globalThis.URL, Blob: BlobType = globalThis.Blob } = {}) {
  const objectUrl = url.createObjectURL(new BlobType([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
  try {
    const link = doc.createElement('a');
    link.href = objectUrl;
    link.download = 'zaude-flow-handoff.json';
    link.click();
  } finally {
    setTimeout(() => url.revokeObjectURL(objectUrl), 1000);
  }
}
