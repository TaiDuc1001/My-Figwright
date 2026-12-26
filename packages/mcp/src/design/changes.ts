import { randomUUID, createHash } from 'node:crypto';

import type { Args, Op } from './guard.js';
import { flatten, brief } from './layout.js';

type Snapshot = { scope: string; root: string; items: Map<string, string>; at: number };
function keys(n: Args) {
  const { children, ...props } = n;
  return createHash('sha256')
    .update(JSON.stringify([props, children?.map((c: Args) => c.id)]))
    .digest('hex');
}
export const methods = {
  x: 'set_position',
  y: 'set_position',
  name: 'rename_node',
  opacity: 'set_opacity',
  visible: 'set_visible',
  characters: 'set_text',
};
export class Snapshots {
  entries = new Map<string, Snapshot>();
  baseline(token: string, scope: string, id: string) {
    const s = this.entries.get(token);
    if (!s || s.scope !== scope || s.root !== id || Date.now() - s.at > 900000)
      throw Error('Snapshot missing, expired or on another frame/file. Run design_changes again.');
    return s;
  }
  record(root: Args, scope: string, previous?: string, limit = 60) {
    const old = previous ? this.baseline(previous, scope, root.id) : null;
    const nodes = flatten(root);
    if (nodes.length > 10000 || nodes.some(n => n.truncated))
      throw Error('Use a smaller, complete subtree for a snapshot.');
    const items = new Map(nodes.map(n => [n.id, keys(n)]));
    const token = randomUUID();
    if (this.entries.size >= 16) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(token, { scope, root: root.id, items, at: Date.now() });
    const removed = old ? [...old.items.keys()].filter(k => !items.has(k)) : [];
    const added = nodes.filter(n => !old?.items.has(n.id)),
      changed = nodes.filter(n => old?.items.has(n.id) && items.get(n.id) !== old.items.get(n.id));
    return {
      token,
      total: items.size,
      counts: { added: added.length, changed: changed.length, removed: removed.length },
      added: added.slice(0, limit).map(brief),
      changed: changed.slice(0, limit).map(brief),
      removed: removed.slice(0, limit),
    };
  }
  plan(root: Args, scope: string, token: string, updates: Args[]) {
    const s = this.baseline(token, scope, root.id);
    const nodes = flatten(root),
      map = new Map(nodes.map(n => [n.id, n]));
    if (s.items.size !== nodes.length || nodes.some(n => keys(n) !== s.items.get(n.id)))
      throw Error('Live frame changed. Review design_changes before applying a patch.');
    if (!Array.isArray(updates) || !updates.length || updates.length > 200)
      throw Error('Expected 1–200 updates.');
    const seen = new Set<string>(),
      ops: Op[] = [];
    let skipped = 0;
    for (const u of updates) {
      const n = map.get(u.nodeId);
      if (!n || seen.has(n.id) || n.locked)
        throw Error('Unknown, duplicate or locked target: ' + u.nodeId);
      seen.add(n.id);
      const params = new Map<string, Args>();
      for (const [k, v] of Object.entries(u)) {
        if (k === 'nodeId') continue;
        if (k === 'fillHex') {
          const fill = n.fills?.[0];
          if (
            n.fills?.length !== 1 ||
            fill?.type !== 'SOLID' ||
            !fill.color ||
            fill.boundVariables ||
            n.fillStyleId ||
            n.boundVariables?.fills ||
            (n.type === 'TEXT' && n.styledTextSegments?.length)
          )
            throw Error('Use native set_fills after checking paint style, bindings and text runs.');
          const channel = (i: number) => parseInt(v.slice(i, i + 2), 16) / 255;
          const r = channel(1),
            g = channel(3),
            b = channel(5);
          if (
            Math.abs(r - fill.color.r) < 1e-6 &&
            Math.abs(g - fill.color.g) < 1e-6 &&
            Math.abs(b - fill.color.b) < 1e-6
          ) {
            skipped++;
            continue;
          }
          params.set('set_fills', {
            nodeId: n.id,
            fills: [
              {
                type: 'SOLID',
                color: { r, g, b },
                visible: fill.visible ?? true,
                opacity: fill.opacity ?? 1,
              },
            ],
          });
          continue;
        }
        if (!Object.hasOwn(methods, k)) throw Error('Unsupported patch field ' + k);
        const tool = methods[k as keyof typeof methods];
        if (
          k === 'visible'
            ? typeof v !== 'boolean'
            : ['characters', 'name'].includes(k)
              ? typeof v !== 'string'
              : !Number.isFinite(v)
        )
          throw Error('Wrong value type for ' + k);
        if (k === 'opacity' && (v < 0 || v > 1)) throw Error('Expected opacity 0–1');
        if (k === 'characters' && n.type !== 'TEXT') throw Error('characters requires TEXT');
        if (v === n[k]) {
          skipped++;
          continue;
        }
        params.set(tool, { ...params.get(tool), nodeId: n.id, [k]: v });
      }
      for (const [tool, p] of params) ops.push({ tool, params: p });
    }
    return { ops, skipped };
  }
}
