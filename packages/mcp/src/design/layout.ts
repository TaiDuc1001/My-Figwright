import type { Args } from './guard.js';
export const round = (v: number) => Math.round(v * 100) / 100;
export const rect = (n: Args) => [n.x, n.y, n.width, n.height].map(round);
export const brief = (n: Args) => ({
  id: n.id,
  name: n.name,
  type: n.type,
  parentId: n.parentId,
  bounds: rect(n),
  ...(n.rotation ? { rotation: n.rotation } : {}),
  ...(n.visible === false ? { hidden: true } : {}),
  ...(n.truncated ? { truncated: true } : {}),
});
export function flatten(n: Args, visibleOnly = false): Args[] {
  const stack = [n],
    out: Args[] = [];
  while (stack.length) {
    const x = stack.pop()!;
    if (visibleOnly && x.visible === false) continue;
    out.push(x);
    if (Array.isArray(x.children))
      for (let i = x.children.length - 1; i >= 0; i--) stack.push(x.children[i]);
  }
  return out;
}
function hex(c: Args) {
  return (
    '#' +
    [c.r, c.g, c.b]
      .map(v =>
        Math.round(255 * v)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
      .toUpperCase()
  );
}
function solid(n: Args) {
  const fills = n.fills?.filter((p: Args) => p.visible !== false);
  const p = fills?.length === 1 ? fills[0] : null;
  if (p?.type === 'SOLID' && (p.opacity ?? 1) === 1 && (n.opacity ?? 1) === 1) return p.color;
}
const line = (n: Args) =>
  ['CONNECTOR', 'LINE'].includes(n.type) ||
  (n.type === 'VECTOR' && Math.min(n.width, n.height) < 3);
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
function luminance(c: Args) {
  return 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
}
export function inventory(root: Args, fonts: boolean) {
  const counts = new Map<string, number>();
  for (const n of flatten(root, true)) {
    const put = (s: string) => counts.set(s, (counts.get(s) ?? 0) + 1);
    if (fonts) {
      if (n.type === 'TEXT')
        put([n.fontName?.family ?? 'mixed', n.fontName?.style, n.fontSize].join(' '));
    } else
      for (const k of ['fills', 'strokes'])
        for (const paint of Array.isArray(n[k]) ? n[k] : []) {
          if (paint.visible !== false && paint.type === 'SOLID' && paint.color)
            put(k + ' ' + hex(paint.color) + ' @' + round(paint.opacity ?? 1));
        }
  }
  return [...counts].toSorted((a, b) => b[1] - a[1]);
}
export function audit(root: Args, checks: string[], limit: number) {
  const issues: Args[] = [];
  let comparisons = 0,
    skippedRotated = 0;
  const add = (check: string, ids: string[], value?: number) => {
    if (checks.includes(check) && issues.length < limit) issues.push({ check, ids, value });
  };
  for (const p of flatten(root, true)) {
    if (!p.children?.length || issues.length >= limit) continue;
    const kids: Args[] = p.children.filter((n: Args) => n.visible !== false && n.opacity !== 0);
    const a = kids.filter(n => !n.rotation && rect(n).every(Number.isFinite));
    skippedRotated += kids.length - a.length;
    const bg = solid(p);
    for (const n of a) {
      // Groups and their children share the enclosing coordinate system.
      if (
        ['FRAME', 'COMPONENT', 'INSTANCE'].includes(p.type) &&
        (n.x < -0.5 ||
          n.y < -0.5 ||
          n.x + n.width > p.width + 0.5 ||
          n.y + n.height > p.height + 0.5)
      )
        add('overflow', [p.id, n.id]);
      if (n.type === 'TEXT' && bg && solid(n)) {
        const l = luminance(bg),
          r = luminance(solid(n));
        const ratio = (Math.max(l, r) + 0.05) / (Math.min(l, r) + 0.05);
        if (ratio < 4.5) add('contrast', [p.id, n.id], round(ratio));
      }
    }
    if (!checks.some(c => ['overlap', 'connectors', 'spacing', 'alignment'].includes(c))) continue;
    for (let i = 0; i < a.length && issues.length < limit && comparisons < 150000; i++)
      for (let j = i + 1; j < a.length && issues.length < limit && comparisons < 150000; j++) {
        comparisons++;
        const b = a[i]!,
          c = a[j]!;
        const dx =
          Math.min(b.x + Math.max(b.width, 1), c.x + Math.max(c.width, 1)) - Math.max(b.x, c.x);
        const dy =
          Math.min(b.y + Math.max(b.height, 1), c.y + Math.max(c.height, 1)) - Math.max(b.y, c.y);
        const ids = [b.id, c.id];

        if (dx > 0 && dy > 0) {
          if ((line(b) && c.type === 'TEXT') || (line(c) && b.type === 'TEXT'))
            add('connectors', ids);
          else if (dx > 0.5 && dy > 0.5) add('overlap', ids, round(dx * dy));
        } else if ((dx > 0 || dy > 0) && b.type === c.type) {
          const gap = -Math.min(dx, dy);
          if (gap < 2) add('spacing', ids, round(gap));
          const diff = dx > 0 ? Math.abs(b.x - c.x) : Math.abs(b.y - c.y);
          if (diff > 0.25 && diff < 2) add('alignment', ids, round(diff));
        }
      }
  }
  return {
    issues,
    skippedRotated,
    limited: issues.length === limit || comparisons >= 150000,
    note: 'Heuristic, visible unrotated siblings. Values: overlap px², spacing/alignment px, contrast ratio vs direct solid parent. Verify intentional overlaps, paths and backgrounds visually.',
  };
}
