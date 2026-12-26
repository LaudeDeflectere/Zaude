// The frame around the mouth, drawn with the mouse on the picture in the viewer. Numbers from 0 to 1 of the shot's own picture.
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
// Where the shot lies inside the viewer: fitted in completely, with bars where the shapes differ
export function pictureIn(width, height, shotWidth, shotHeight) {
  const k = Math.min(width / (shotWidth || 16), height / (shotHeight || 9)); const w = (shotWidth || 16) * k; const h = (shotHeight || 9) * k; return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}
export function frameFrom(a, b, pic) {
  const x0 = clamp((Math.min(a.x, b.x) - pic.x) / pic.w); const x1 = clamp((Math.max(a.x, b.x) - pic.x) / pic.w); const y0 = clamp((Math.min(a.y, b.y) - pic.y) / pic.h); const y1 = clamp((Math.max(a.y, b.y) - pic.y) / pic.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function mouthFrame({ start = null, onChange = () => {} } = {}) {
  const view = document.querySelector('.viewer-frame'); if (!view) return null;
  const layer = document.createElement('div'); layer.className = 'mouth-layer'; layer.innerHTML = '<div class="mouth-box" hidden></div>'; view.append(layer);
  const mark = layer.firstElementChild; let box = start; let from = null;
  const pic = () => { const v = [...view.querySelectorAll('video')].find((x) => x.videoWidth && !x.hidden); return pictureIn(layer.clientWidth, layer.clientHeight, v && v.videoWidth, v && v.videoHeight); };
  const draw = () => { mark.hidden = !box; if (!box) return; const p = pic(); Object.assign(mark.style, { left: `${p.x + box.x * p.w}px`, top: `${p.y + box.y * p.h}px`, width: `${box.w * p.w}px`, height: `${box.h * p.h}px` }); };
  const point = (e) => { const r = layer.getBoundingClientRect(); return { x: ((e.clientX - r.left) * layer.clientWidth) / r.width, y: ((e.clientY - r.top) * layer.clientHeight) / r.height }; };
  layer.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); from = point(e); layer.setPointerCapture(e.pointerId); });
  layer.addEventListener('pointermove', (e) => { if (!from) return; e.stopPropagation(); box = frameFrom(from, point(e), pic()); draw(); });
  layer.addEventListener('pointerup', (e) => { e.stopPropagation(); if (!from) return; from = null; if (!box || box.w < 0.02 || box.h < 0.02) box = null; draw(); onChange(box); });
  const size = new ResizeObserver(draw); size.observe(layer); draw();
  return { box: () => box, remove: () => { size.disconnect(); layer.remove(); } };
}
