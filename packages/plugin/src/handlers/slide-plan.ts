import type { SlideArgs } from '@figwright/shared';

export function planSlides(initial: string[][], args: SlideArgs) {
  const rows = initial.map(r => r.slice());
  const known = new Set(rows.flat());
  const additions: { id: string; source?: string; row: number }[] = [];
  const names = new Map<number, string>();
  const skip = new Map<string, boolean>();
  const transitions = new Map<string, SlideTransition>();
  const requireId = (id: string) => {
    if (!known.has(id)) throw Error('UNKNOWN_SLIDE ' + id);
  };
  const at = (index: number) => {
    if (!rows[index]) throw Error('UNKNOWN_ROW');
    return rows[index]!;
  };
  const insert = (id: string, row: number, col?: number) => {
    const target = at(row);
    if (col !== undefined && col > target.length) throw Error('INVALID_COLUMN');
    target.splice(col ?? target.length, 0, id);
  };
  if ('ops' in args)
    for (const op of args.ops) {
      if ('id' in op) requireId(op.id);
      switch (op.op) {
        case 'addRow':
          if (op.name) names.set(rows.length, op.name);
          rows.push([]);
          break;
        case 'renameRow':
          at(op.row);
          names.set(op.row, op.name);
          break;
        case 'create':
        case 'duplicate': {
          const id = '$' + (op.key ?? additions.length);
          if (known.has(id)) throw Error('DUPLICATE_KEY');
          if (!rows.length) rows.push([]);
          const row = op.row ?? rows.length - 1;
          insert(id, row, op.col);
          known.add(id);
          if (op.op === 'duplicate') {
            additions.push({ id, row, source: op.id });
            if (skip.has(op.id)) skip.set(id, skip.get(op.id)!);
            if (transitions.has(op.id)) transitions.set(id, transitions.get(op.id)!);
          } else additions.push({ id, row });
          break;
        }
        case 'move': {
          const from = rows.find(r => r.includes(op.id))!;
          from.splice(from.indexOf(op.id), 1);
          insert(op.id, op.row, op.col);
          break;
        }
        case 'reorder': {
          const ids = op.rows.flat();
          if (
            rows.length !== op.rows.length ||
            ids.length !== known.size ||
            new Set(ids).size !== known.size
          )
            throw Error('INVALID_PERMUTATION');
          ids.forEach(requireId);
          rows.splice(0, rows.length, ...op.rows.map(r => r.slice()));
          break;
        }
        case 'skip':
          skip.set(op.id, op.value);
          break;
        case 'transition':
          transitions.set(op.id, op.value);
          break;
      }
    }
  else if ('ids' in args) {
    if (new Set(args.ids).size !== args.ids.length) throw Error('DUPLICATE_ID');
    args.ids.forEach(requireId);
    for (const row of rows) row.splice(0, row.length, ...row.filter(id => !args.ids.includes(id)));
  } else if (args.id) {
    requireId(args.id);
    if (args.mode !== 'single-slide') throw Error('FOCUS_REQUIRES_SINGLE_SLIDE');
  }
  return { rows, additions, names, skip, transitions };
}
