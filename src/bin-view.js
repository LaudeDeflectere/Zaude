const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function value(item, field) {
  if (field === 'pixels') return item.width > 0 && item.height > 0 ? item.width * item.height : null;
  return item[field];
}

export function binItems(media, kind, order) {
  const items = media.filter(item => kind === 'all' || item.kind === kind);
  const [field, direction] = order.split(':');
  const sign = direction === 'desc' ? -1 : 1;
  return items.sort((a, b) => {
    const byName = names.compare(a.name, b.name);
    if (field === 'name') return sign * byName;
    const x = value(a, field), y = value(b, field);
    // Older projects may lack metadata. Keep unknown values last in either direction.
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return Number(Number.isFinite(y)) - Number(Number.isFinite(x)) || byName;
    }
    return sign * (x - y) || byName;
  });
}

export function binDetail(item, order) {
  const field = order.split(':')[0];
  if (field === 'name') return '';
  const n = value(item, field);
  if (!Number.isFinite(n)) return '—';
  if (field === 'mtimeMs') return new Date(n).toLocaleDateString();
  if (field === 'pixels') return item.width + ' × ' + item.height;
  const i = Math.min(4, Math.floor(Math.log(Math.max(n, 1)) / Math.log(1024)));
  return (n / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i];
}
