import assert from 'node:assert/strict';

import { it } from 'vitest';

import { createSlidesHandlers } from '../../src/handlers/slides.js';
import { createUndoSteps } from '../../src/undo-steps.js';

const dissolve = {
  style: 'DISSOLVE',
  curve: 'LINEAR',
  duration: 0.4,
  timing: { type: 'ON_CLICK' },
} as const;
export function fixture() {
  let seq = 0;
  const rows: SlideRowNode[] = [];
  const createSlideRow = () => {
    const children: SlideNode[] = [];
    const row = {
      type: 'SLIDE_ROW',
      id: 'r' + seq++,
      name: '',
      children,
      insertChild(i: number, s: SlideNode) {
        for (const r of rows) {
          const list = r.children as SlideNode[];
          if (list.includes(s)) list.splice(list.indexOf(s), 1);
        }
        children.splice(i, 0, s);
      },
      remove() {
        assert.equal(children.length, 0);
        rows.splice(rows.indexOf(row), 1);
      },
    } as unknown as SlideRowNode;
    rows.push(row);
    return row;
  };
  const createSlide = (r = 0, c = 0) => {
    let transition: SlideTransition = { ...dissolve, style: 'NONE' };
    const node = {
      type: 'SLIDE',
      name: 'slide',
      id: '1:' + seq++,
      children: [],
      isSkippedSlide: false,
      getSlideTransition: () => transition,
      setSlideTransition: (v: SlideTransition) => {
        transition = v;
      },
      clone() {
        const copy = createSlide();
        copy.setSlideTransition(transition);
        copy.isSkippedSlide = node.isSkippedSlide;
        return copy;
      },
      remove() {
        for (const row of rows) {
          const list = row.children as SlideNode[];
          if (list.includes(node)) list.splice(list.indexOf(node), 1);
        }
      },
    } as unknown as SlideNode;
    rows[r]!.insertChild(c, node);
    return node;
  };
  createSlideRow();
  const a = createSlide(),
    b = createSlide(0, 1);
  const api = {
    editorType: 'slides',
    mode: 'default',
    apiVersion: '1.0.0',
    root: { name: 'Scratch' },
    viewport: { slidesView: 'grid' },
    currentPage: {
      id: 'p',
      name: 'P',
      selection: [],
      children: [{ type: 'SLIDE_GRID', id: 'g', children: rows }],
      focusedSlide: a,
    },
    getSlideGrid: () => rows.map(r => r.children),
    createSlideRow,
    createSlide,
    undos: 0,
    commitUndo() {
      api.undos++;
    },
  };
  const sdk = api as unknown as typeof figma;
  const h = createSlidesHandlers(sdk, createUndoSteps(sdk));
  const read = (operationId?: string) => h.slides_read({ operationId, transitions: true });
  const base = { revision: read().revision, operationId: 'one' };
  const edit = (ops: unknown[]) =>
    h.slides_edit({ ...base, ops }) as Promise<{ status: string; created: { id: string }[] }>;
  return { a, b, api, rows, h, base, edit, read };
}

it('validates a whole plan and refuses stale, missing or repeated IDs', () => {
  const { a, b, api, base, h, edit, read } = fixture();
  assert.throws(
    () => edit([{ op: 'create' }, { op: 'move', row: 0, col: 0, id: 'x' }]),
    /UNKNOWN_SLIDE/,
  );
  assert.throws(() => edit([{ op: 'reorder', rows: [[a.id, a.id]] }]), /PERMUTATION/);
  assert.throws(() => h.slides_delete({ ...base, ids: [b.id, b.id], apply: true }), /DUPLICATE/);
  assert.throws(() => h.slides_edit({ ...base, ops: [{ op: 'create', col: -1 }] }));
  assert.equal(read().total, 2);
  assert.equal(api.undos, 0);
  api.getSlideGrid = () => [];
  assert.equal(read().warning, 'STALE_GRID');
  assert.throws(() => edit([{ op: 'create' }]), /STALE_GRID/);
  api.editorType = 'figma';
  assert.throws(() => edit([{ op: 'create' }]), /WRONG_EDITOR/);
});
it('blocks another session and a concurrent reorder', () => {
  const { rows, b, edit, base } = fixture();
  assert.throws(
    () => fixture().h.slides_edit({ ...base, ops: [{ op: 'create' }] }),
    /STALE_REVISION/,
  );
  rows[0]!.insertChild(0, b);
  assert.throws(() => edit([{ op: 'create' }]), /STALE_REVISION/);
});
it('replays an in-flight or lost response once and preserves the previous last transition', async () => {
  const { b, api, edit, read, base, h } = fixture();
  b.setSlideTransition(dissolve);
  const args = {
    ...base,
    revision: read().revision,
    ops: [
      { op: 'addRow', name: 'Next' },
      { op: 'create', key: 'new' },
      { op: 'skip', id: '$new', value: true },
      { op: 'duplicate', id: '$new' },
      { op: 'move', id: b.id, row: 1, col: 0 },
    ],
  };
  const first = h.slides_edit(args);
  assert.equal(h.slides_edit(args), first);
  assert.deepEqual(read('one').operation, { operationId: 'one', status: 'running' });
  assert.throws(() => h.slides_edit({ ...args, operationId: 'two' }), /WRITE_IN_PROGRESS/);
  assert.throws(() => edit([{ op: 'create' }]), /CONFLICT/);
  const result = await first;
  assert.deepEqual(await h.slides_edit(args), result);
  assert.deepEqual(read('one').operation, result);
  assert.equal(api.undos, 1);
  assert.deepEqual(read().rows, [1, 3]);
  assert.equal(read().items.filter(n => n.skipped).length, 2);
  assert.equal(read().sections[1]?.[1], 'Next');
  assert.deepEqual(b.getSlideTransition(), dissolve);
});
it('ignores an inactive NONE curve when a new slide follows the last one', async () => {
  const { b, edit } = fixture();
  const pending = edit([{ op: 'create' }]);
  b.setSlideTransition({ ...b.getSlideTransition(), curve: 'EASE_IN' });
  assert.equal((await pending).status, 'verified');
});
it('rolls back creations and positions if the next setter fails', async () => {
  const { a, b, edit, read } = fixture();
  a.setSlideTransition = () => {
    throw Error('denied');
  };
  const result = await edit([
    { op: 'create' },
    { op: 'move', id: b.id, row: 0, col: 0 },
    { op: 'transition', id: a.id, value: dissolve },
  ]);
  assert.equal(result.status, 'rolled-back');
  assert.deepEqual(
    read().items.map(i => i.id),
    [a.id, b.id],
  );
});
it('does not overwrite intervening changes after the host yields', async () => {
  const { edit, api, read } = fixture();
  const pending = edit([{ op: 'create' }]);
  api.createSlide();
  assert.equal((await pending).status, 'partial-residue');
  assert.equal(read().total, 4);
});
it('previews deletes and reports irreversible partial success', async () => {
  const { a, b, h, base, read } = fixture();
  const args = { ...base, ids: [a.id, b.id] };
  await h.slides_delete(args);
  assert.equal(read().total, 2);
  b.remove = () => {
    throw Error('denied');
  };
  const result = (await h.slides_delete({ ...args, apply: true })) as {
    deleted: string[];
    status: string;
  };
  assert.deepEqual(result.deleted, [a.id]);
  assert.equal(result.status, 'partial-residue');
  assert.deepEqual(
    read().items.map(i => i.id),
    [b.id],
  );
});
it('supports view, exact permutation, row names and transition readback', async () => {
  const { a, b, h, api, base, read, edit } = fixture();
  const ops = [
    { op: 'renameRow', row: 0, name: 'Intro' },
    { op: 'reorder', rows: [[b.id, a.id]] },
    { op: 'transition', id: a.id, value: dissolve },
  ];
  await h.slides_edit({ ...base, ops, preview: true });
  assert.equal(api.undos, 0);
  assert.equal((await edit(ops)).status, 'verified');
  assert.equal(read().items[0]?.id, b.id);
  assert.deepEqual(a.getSlideTransition(), dissolve);
  await h.slides_view({
    revision: read().revision,
    operationId: 'focus',
    mode: 'single-slide',
    id: b.id,
  });
  assert.equal(api.currentPage.focusedSlide, b);
  assert.equal(api.viewport.slidesView, 'single-slide');
});
it('handles empty decks and returns unknown after session loss', async () => {
  const { rows, read, h } = fixture();
  rows.splice(0);
  const deck = read('lost');
  assert.deepEqual(deck.operation, { operationId: 'lost', status: 'unknown' });
  await h.slides_edit({ revision: deck.revision, operationId: 'new', ops: [{ op: 'create' }] });
  assert.deepEqual(read().rows, [1]);
});
