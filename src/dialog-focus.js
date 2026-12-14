// The dialog modules own opening and closing. Keep keyboard focus in the same
// layer as pointer input, including a showcase or creator opened over AI Studio.
export function installDialogFocus() {
  const app = document.querySelector('.app');
  const chat = document.getElementById('aichat-float');
  const lastFocus = new Map();
  let active = null;

  document.addEventListener('focusin', ({ target }) => {
    lastFocus.set(target.closest('.modal'), target);
  });

  function sync() {
    const dialogs = [...document.querySelectorAll('body > .modal:not([hidden])')];
    const next = dialogs.at(-1) || null;
    if (active === next) return;
    active = next;
    app.inert = chat.inert = Boolean(active);
    for (const dialog of dialogs) dialog.inert = dialog !== active;
    if (active?.contains(document.activeElement)) return;
    const previous = lastFocus.get(active);
    if (previous?.isConnected && previous.getClientRects().length && !previous.disabled) {
      previous.focus({ preventScroll: true });
    } else {
      active?.querySelector('.modal-head button[id$="-close"]')?.focus({ preventScroll: true });
    }
  }

  const visibility = new MutationObserver(sync);
  function observe(dialog) {
    visibility.observe(dialog, { attributes: true, attributeFilter: ['hidden'] });
  }
  document.querySelectorAll('body > .modal').forEach(observe);
  new MutationObserver((changes) => {
    for (const change of changes) {
      for (const node of change.addedNodes) {
        if (node.matches?.('.modal')) observe(node);
      }
    }
    sync();
  }).observe(document.body, { childList: true });

  document.addEventListener('keydown', (event) => {
    if (!active || event.key !== 'Escape') return;
    const picker = document.querySelector('.ai-snap-picker:not([hidden])');
    const close = picker?.querySelector('[data-snap-close]') ||
      active.querySelector('.modal-head button[id$="-close"]');
    if (!close) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close.click();
  }, true);
}
