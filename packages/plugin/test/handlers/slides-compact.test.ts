import assert from 'node:assert/strict';

import { it } from 'vitest';

import { createSlidesReadHandler } from '../../src/handlers/slides-read.js';
import { createSlidesHandlers, type SlidesReadFullResult } from '../../src/handlers/slides.js';
import { createUndoSteps } from '../../src/undo-steps.js';

const dissolve = {
  style: 'DISSOLVE',
  curve: 'LINEAR',
  duration: 0.4,
  timing: { type: 'ON_CLICK' },
} as const;

function createFixture(slideCount = 3) {
  let seq = 0;
  let transitionReads = 0;
  const rows: SlideRowNode[] = [];
  const createLayer = (type: 'TEXT' | 'RECTANGLE' | 'FRAME', initialText = '') => {
    let key = '';
    let chars = initialText;
    const node = {
      id: 'n' + ++seq,
      name: type.toLowerCase() + seq,
      type,
      children: [] as SceneNode[],
      parent: null as SceneNode | null,
      x: 10,
      y: 20,
      width: 300,
      height: 80,
      layoutMode: 'NONE',
      removed: false,
      locked: false,
      visible: true,
      opacity: 1,
      fills: [] as Paint[],
      hasMissingFont: false,
      textDecoration: 'NONE',
      textCase: 'ORIGINAL',
      lineHeight: { unit: 'AUTO' },
      letterSpacing: { unit: 'PERCENT', value: 0 },
      textStyleId: '',
      fillStyleId: '',
      hyperlink: null,
      textAlignHorizontal: 'LEFT',
      textAlignVertical: 'TOP',
      textAutoResize: 'NONE',
      fontName: { family: 'Inter', style: 'Regular' },
      fontSize: 24,
      get characters() {
        return chars;
      },
      set characters(v: string) {
        chars = v;
      },
      getPluginData: () => key,
      setPluginData: (_: string, v: string) => {
        key = v;
      },
      getStyledTextSegments: () => [{}],
      resize(w: number, h: number) {
        node.width = w;
        node.height = h;
      },
      appendChild(child: SceneNode) {
        Object.assign(child, { parent: node });
        node.children.push(child);
      },
      remove() {
        node.removed = true;
        if (node.parent && 'children' in node.parent) {
          const list = node.parent.children as SceneNode[];
          const idx = list.indexOf(node as unknown as SceneNode);
          if (idx >= 0) list.splice(idx, 1);
        }
      },
    };
    return node;
  };
  const createSlideRow = (name = '') => {
    const children: SlideNode[] = [];
    const row = {
      type: 'SLIDE_ROW',
      id: 'r' + seq++,
      name,
      children,
      insertChild(i: number, s: SlideNode) {
        for (const r of rows) {
          const list = r.children as SlideNode[];
          if (list.includes(s)) list.splice(list.indexOf(s), 1);
        }
        Object.assign(s, { parent: row });
        children.splice(i, 0, s);
      },
      appendChild(s: SlideNode) {
        row.insertChild(children.length, s);
      },
      remove() {
        rows.splice(rows.indexOf(row), 1);
      },
    } as unknown as SlideRowNode;
    rows.push(row);
    return row;
  };
  const createSlide = (r = 0, c?: number) => {
    let transition: SlideTransition = { ...dissolve, style: 'NONE' };
    let removed = false;
    const slideChildren: SceneNode[] = [];
    const id = '1:' + ++seq;
    const node = {
      type: 'SLIDE',
      name: 'Slide ' + id,
      id,
      width: 1920,
      height: 1080,
      children: slideChildren,
      parent: null as SlideRowNode | null,
      get removed() {
        return removed;
      },
      locked: false,
      fills: [] as Paint[],
      isSkippedSlide: false,
      getSlideTransition: () => {
        transitionReads++;
        return transition;
      },
      setSlideTransition: (v: SlideTransition) => {
        transition = v;
      },
      appendChild(child: SceneNode) {
        Object.assign(child, { parent: node });
        slideChildren.push(child);
      },
      clone() {
        const copy = createSlide();
        copy.setSlideTransition(transition);
        copy.isSkippedSlide = node.isSkippedSlide;
        return copy;
      },
      remove() {
        removed = true;
        for (const row of rows) {
          const list = row.children as SlideNode[];
          if (list.includes(node as unknown as SlideNode)) {
            list.splice(list.indexOf(node as unknown as SlideNode), 1);
          }
        }
      },
    } as unknown as SlideNode;
    const targetRow = rows[r]!;
    targetRow.insertChild(c ?? targetRow.children.length, node);
    return node;
  };
  createSlideRow('Section 0');
  const slides: SlideNode[] = [];
  for (let i = 0; i < slideCount; i++) slides.push(createSlide(0));
  const api = {
    editorType: 'slides',
    mode: 'default',
    apiVersion: '1.0.0',
    root: { name: 'Deck' },
    viewport: { slidesView: 'grid' },
    currentPage: {
      id: 'p1',
      name: 'Page 1',
      selection: [],
      children: [{ type: 'SLIDE_GRID', id: 'g1', children: rows }],
      focusedSlide: slides[0] ?? null,
    },
    getSlideGrid: () => rows.map(r => r.children),
    createSlideRow: () => createSlideRow(''),
    createSlide,
    createFrame: () => createLayer('FRAME'),
    createText: () => createLayer('TEXT'),
    createRectangle: () => createLayer('RECTANGLE'),
    loadFontAsync: async () => {},
    commitUndo() {},
  };
  const sdk = api as unknown as typeof figma;
  const h = createSlidesHandlers(sdk, createUndoSteps(sdk));
  return {
    api,
    rows,
    slides,
    h,
    createLayer,
    createSlideRow,
    createSlide,
    getTransitionReads: () => transitionReads,
    resetTransitionReads: () => {
      transitionReads = 0;
    },
  };
}

it('preserves default slides_read shape with item names and sections', () => {
  const { slides, h, createLayer } = createFixture(2);
  slides[1]!.isSkippedSlide = true;
  const text = createLayer('TEXT', 'Hello world');
  text.setPluginData('myFigwrightKey', 'heading');
  slides[0]!.appendChild(text as unknown as SceneNode);
  const res = h.slides_read({ contentId: slides[0]!.id });
  assert.equal(res.editorType, 'slides');
  assert.equal(res.pageId, 'p1');
  assert.deepEqual(res.rows, [2]);
  assert.equal(res.total, 2);
  assert.equal(res.nextOffset, null);
  assert.equal(res.contentVersion, 2);
  assert.deepEqual(res.sections, [['r0', 'Section 0']]);
  assert.equal(res.items[0]?.name, slides[0]!.name);
  assert.equal(res.items[1]?.skipped, true);
  assert.deepEqual(res.content?.layers[0], {
    id: text.id,
    key: 'heading',
    type: 'TEXT',
    parent: slides[0]!.id,
    box: [10, 20, 300, 80],
    text: 'Hello world',
    length: 11,
  });
});

it('compact mode omits sections and item names while retaining metadata, warning, transitions and operation', async () => {
  const { api, slides, h, getTransitionReads, resetTransitionReads } = createFixture(5);
  slides[1]!.isSkippedSlide = true;
  slides[1]!.setSlideTransition(dissolve);
  const first = h.slides_read({ compact: true, offset: 1, limit: 2 });
  assert.equal(getTransitionReads(), 5);
  assert.equal('transition' in first.items[0]!, false);
  assert.equal('sections' in first, false);
  assert.equal('nextSectionOffset' in first, false);
  assert.equal(first.total, 5);
  assert.equal(first.nextOffset, 3);
  assert.deepEqual(first.rows, [5]);
  assert.equal(first.editorType, 'slides');
  assert.equal(first.pageId, 'p1');
  assert.equal(first.contentVersion, 2);
  assert.equal(first.view, 'grid');
  assert.equal(first.focus, slides[0]!.id);
  assert.ok(first.revision.length > 0);
  assert.deepEqual(first.items, [
    { id: slides[1]!.id, row: 0, col: 1, skipped: true },
    { id: slides[2]!.id, row: 0, col: 2 },
  ]);
  for (const item of first.items) assert.equal('name' in item, false);

  resetTransitionReads();
  const withTransitions = h.slides_read({
    compact: true,
    offset: 1,
    limit: 2,
    transitions: true,
  });
  assert.equal(getTransitionReads(), 5);
  assert.deepEqual(withTransitions.items[0]?.transition, dissolve);
  assert.equal('name' in withTransitions.items[0]!, false);

  api.getSlideGrid = () => [];
  const stale = h.slides_read({ compact: true });
  assert.equal(stale.warning, 'STALE_GRID');
  assert.equal('sections' in stale, false);

  api.getSlideGrid = () => api.currentPage.children[0]!.children.map(r => r.children);
  const opRes = await h.slides_edit({
    revision: h.slides_read({ compact: true }).revision,
    operationId: 'op-compact',
    ops: [{ op: 'skip', id: slides[0]!.id, value: true }],
  });
  const withOp = h.slides_read({ compact: true, operationId: 'op-compact' });
  assert.deepEqual(withOp.operation, opRes);
  assert.deepEqual(h.slides_read({ compact: true, operationId: 'missing' }).operation, {
    operationId: 'missing',
    status: 'unknown',
  });
});

it('filters contentFields and rejects invalid contentFields', () => {
  const { slides, h, createLayer } = createFixture(1);
  const rect = createLayer('RECTANGLE');
  rect.setPluginData('myFigwrightKey', 'bg');
  const text = createLayer('TEXT', 'Body copy');
  text.setPluginData('myFigwrightKey', 'body');
  slides[0]!.appendChild(rect as unknown as SceneNode);
  slides[0]!.appendChild(text as unknown as SceneNode);

  const keyText = h.slides_read({
    contentId: slides[0]!.id,
    contentFields: ['key', 'text'],
  });
  assert.deepEqual(keyText.content?.layers, [
    { id: rect.id, key: 'bg', type: 'RECTANGLE' },
    { id: text.id, key: 'body', type: 'TEXT', text: 'Body copy', length: 9 },
  ]);

  const boxParent = h.slides_read({
    contentId: slides[0]!.id,
    contentFields: ['box', 'parent'],
  });
  assert.deepEqual(boxParent.content?.layers, [
    { id: rect.id, type: 'RECTANGLE', parent: slides[0]!.id, box: [10, 20, 300, 80] },
    { id: text.id, type: 'TEXT', parent: slides[0]!.id, box: [10, 20, 300, 80] },
  ]);

  for (const bad of [[], ['unknown'], ['key', 'invalid'], 'key', [123]]) {
    assert.throws(
      () => h.slides_read({ contentId: slides[0]!.id, contentFields: bad as never }),
      /INVALID_CONTENT_FIELDS/,
    );
  }
});

it('caps text length and byte output with accurate nextLayerOffset continuation', () => {
  const { slides, h, createLayer } = createFixture(1);
  const slide = slides[0]!;
  const longText = 'A'.repeat(1500);
  const t1 = createLayer('TEXT', longText);
  t1.setPluginData('myFigwrightKey', 't1');
  slide.appendChild(t1 as unknown as SceneNode);

  const defaultRead = h.slides_read({ contentId: slide.id });
  assert.equal(defaultRead.content?.layers[0]?.text?.length, 1000);
  assert.equal(defaultRead.content?.layers[0]?.length, 1500);

  const compactRead = h.slides_read({ compact: true, contentId: slide.id });
  assert.equal(compactRead.content?.layers[0]?.text?.length, 240);
  assert.equal(compactRead.content?.layers[0]?.length, 1500);

  const { slides: bigSlides, h: hBig, createLayer: makeBigLayer } = createFixture(1);
  const bigSlide = bigSlides[0]!;
  for (let i = 0; i < 60; i++) {
    const t = makeBigLayer('TEXT', 'V'.repeat(950));
    t.setPluginData('myFigwrightKey', 'item_' + i + '_' + 'k'.repeat(60));
    bigSlide.appendChild(t as unknown as SceneNode);
  }
  const collected: string[] = [];
  let layerOffset: number | null = 0;
  let pages = 0;
  while (layerOffset !== null) {
    const contentPage: SlidesReadFullResult = hBig.slides_read({
      contentId: bigSlide.id,
      layerOffset,
    });
    const bytes = Buffer.byteLength(JSON.stringify(contentPage.content), 'utf8');
    assert.ok(bytes <= 32768);
    assert.ok((contentPage.content?.layers.length ?? 0) >= 1);
    for (const l of contentPage.content!.layers) collected.push(l.id);
    layerOffset = contentPage.content!.nextLayerOffset;
    pages++;
  }
  assert.ok(pages > 1);
  assert.equal(collected.length, 60);
  assert.deepEqual(
    collected,
    bigSlide.children.map(n => n.id),
  );

  const { slides: hugeSlides, h: hHuge, createLayer: makeHugeLayer } = createFixture(1);
  const hugeNode = makeHugeLayer('TEXT', 'H'.repeat(1000));
  hugeNode.setPluginData('myFigwrightKey', 'x'.repeat(128));
  hugeSlides[0]!.appendChild(hugeNode as unknown as SceneNode);
  const single = hHuge.slides_read({ contentId: hugeSlides[0]!.id, layerOffset: 0 });
  assert.equal(single.content?.layers.length, 1);
  assert.equal(single.content?.nextLayerOffset, null);
});

it('detects manual mutations, invalidates cache on writes/page change, and never caches write validation', async () => {
  const { api, rows, slides, h, createLayer } = createFixture(2);
  const text = createLayer('TEXT', 'Initial text');
  text.setPluginData('myFigwrightKey', 'title');
  slides[0]!.appendChild(text as unknown as SceneNode);

  const r1 = h.slides_read({ contentId: slides[0]!.id });
  const r1Again = h.slides_read({ contentId: slides[0]!.id });
  assert.equal(r1Again.revision, r1.revision);
  assert.deepEqual(r1Again.content, r1.content);

  slides[0]!.name = 'Manual Rename';
  const r2 = h.slides_read({});
  assert.notEqual(r2.revision, r1.revision);
  assert.equal(r2.items[0]?.name, 'Manual Rename');

  slides[1]!.isSkippedSlide = true;
  const r3 = h.slides_read({ compact: true });
  assert.notEqual(r3.revision, r2.revision);
  assert.equal(r3.items[1]?.skipped, true);

  rows[0]!.insertChild(0, slides[1]!);
  const r4 = h.slides_read({ compact: true });
  assert.notEqual(r4.revision, r3.revision);
  assert.equal(r4.items[0]?.id, slides[1]!.id);

  text.characters = 'Manual Text Edit';
  const r5 = h.slides_read({ contentId: slides[0]!.id });
  assert.notEqual(r5.revision, r4.revision);
  assert.equal(r5.content?.layers[0]?.text, 'Manual Text Edit');

  assert.throws(
    () =>
      h.slides_build({
        revision: r4.revision,
        operationId: 'stale-manual',
        slides: [
          {
            key: 'u',
            id: slides[0]!.id,
            slots: [{ key: 'title', expected: 'Manual Text Edit', text: 'New' }],
          },
        ],
      }),
    /STALE_REVISION/,
  );

  api.viewport.slidesView = 'single-slide';
  api.currentPage.focusedSlide = slides[1]!;
  const r6 = h.slides_read({ contentId: slides[0]!.id });
  assert.equal(r6.view, 'single-slide');
  assert.equal(r6.focus, slides[1]!.id);

  api.currentPage.id = 'p2';
  const r7 = h.slides_read({ compact: true });
  assert.notEqual(r7.revision, r6.revision);
  assert.equal(r7.pageId, 'p2');

  const viewRes = (await h.slides_view({
    revision: r7.revision,
    operationId: 'view-1',
    mode: 'grid',
  })) as { status: string; revision: string };
  assert.equal(viewRes.status, 'verified');
  assert.notEqual(viewRes.revision, r7.revision);
  assert.equal(h.slides_read({ compact: true }).view, 'grid');

  const delRev = h.slides_read({ compact: true }).revision;
  const delRes = (await h.slides_delete({
    revision: delRev,
    operationId: 'del-1',
    ids: [slides[1]!.id],
    apply: true,
  })) as { status: string; revision: string };
  assert.equal(delRes.status, 'verified');
  assert.equal(h.slides_read({ compact: true }).total, 1);
});

it('preserves busy lock and operationId replay', async () => {
  const { slides, h } = createFixture(2);
  const rev = h.slides_read({ compact: true }).revision;
  const args = {
    revision: rev,
    operationId: 'replay-op',
    ops: [{ op: 'skip', id: slides[0]!.id, value: true }],
  };
  const pending = h.slides_edit(args);
  assert.equal(h.slides_edit(args), pending);
  assert.deepEqual(h.slides_read({ compact: true, operationId: 'replay-op' }).operation, {
    operationId: 'replay-op',
    status: 'running',
  });
  assert.throws(
    () =>
      h.slides_edit({
        revision: rev,
        operationId: 'other-op',
        ops: [{ op: 'skip', id: slides[1]!.id, value: true }],
      }),
    /WRITE_IN_PROGRESS/,
  );
  assert.throws(
    () =>
      h.slides_edit({
        revision: rev,
        operationId: 'replay-op',
        ops: [{ op: 'skip', id: slides[1]!.id, value: true }],
      }),
    /OPERATION_ID_CONFLICT/,
  );
  const done = await pending;
  assert.deepEqual(await h.slides_edit(args), done);
  assert.deepEqual(h.slides_read({ compact: true, operationId: 'replay-op' }).operation, done);
});

it('blocks stale transition writes after external transition changes on current and off-page slides', async () => {
  const { slides, h, getTransitionReads, resetTransitionReads } = createFixture(1);
  const readOne = h.slides_read({ transitions: true });
  slides[0]!.setSlideTransition({ ...dissolve, duration: 0.7 });
  assert.throws(
    () =>
      h.slides_edit({
        revision: readOne.revision,
        operationId: 'stale-tr-single',
        ops: [{ op: 'transition', id: slides[0]!.id, value: { ...dissolve, duration: 0.2 } }],
      }),
    /STALE_REVISION/,
  );
  assert.equal(slides[0]!.getSlideTransition().duration, 0.7);

  const { slides: multi, h: hMulti } = createFixture(4);
  const compactPage = hMulti.slides_read({ compact: true, offset: 0, limit: 1 });
  multi[3]!.setSlideTransition({ ...dissolve, duration: 0.7 });
  assert.throws(
    () =>
      hMulti.slides_edit({
        revision: compactPage.revision,
        operationId: 'stale-tr-offpage',
        ops: [{ op: 'transition', id: multi[3]!.id, value: { ...dissolve, duration: 0.2 } }],
      }),
    /STALE_REVISION/,
  );
  assert.equal(multi[3]!.getSlideTransition().duration, 0.7);

  const refreshed = hMulti.slides_read({ compact: true, offset: 0, limit: 1 });
  assert.notEqual(refreshed.revision, compactPage.revision);
  const editOk = (await hMulti.slides_edit({
    revision: refreshed.revision,
    operationId: 'fresh-tr-offpage',
    ops: [{ op: 'transition', id: multi[3]!.id, value: { ...dissolve, duration: 0.2 } }],
  })) as { status: string };
  assert.equal(editOk.status, 'verified');
  assert.equal(multi[3]!.getSlideTransition().duration, 0.2);

  resetTransitionReads();
  await h.slides_edit({
    revision: h.slides_read({ compact: true }).revision,
    operationId: 'preview-no-dup',
    preview: true,
    ops: [{ op: 'skip', id: slides[0]!.id, value: true }],
  });
  assert.equal(getTransitionReads(), 2);
});

it('preserves inactive NONE curve normalization and refreshes raw transitions on cache hits', async () => {
  const { slides, h } = createFixture(2);
  const first = h.slides_read({ transitions: true });
  assert.equal(first.items[0]?.transition?.style, 'NONE');
  assert.equal(first.items[0]?.transition?.curve, 'LINEAR');

  slides[0]!.setSlideTransition({ ...slides[0]!.getSlideTransition(), curve: 'EASE_IN' });
  const hit = h.slides_read({ transitions: true });
  assert.equal(hit.revision, first.revision);
  assert.equal(hit.items[0]?.transition?.style, 'NONE');
  assert.equal(hit.items[0]?.transition?.curve, 'EASE_IN');

  const ok = (await h.slides_edit({
    revision: hit.revision,
    operationId: 'none-curve-edit',
    ops: [{ op: 'skip', id: slides[1]!.id, value: true }],
  })) as { status: string };
  assert.equal(ok.status, 'verified');
});

it('keeps standalone P0 reader tolerant of mocks lacking getSlideTransition', () => {
  const row = {
    type: 'SLIDE_ROW',
    id: 'r0',
    name: 'Section 0',
    children: [
      {
        type: 'SLIDE',
        id: '1:1',
        name: 'No transition method',
        children: [],
        isSkippedSlide: false,
      },
    ],
  };
  const mockApi = {
    editorType: 'slides',
    currentPage: {
      id: 'p0',
      children: [{ type: 'SLIDE_GRID', id: 'g0', children: [row] }],
    },
    getSlideGrid: () => [row.children],
  } as unknown as typeof figma;
  const readP0 = createSlidesReadHandler(mockApi);
  const summary = readP0({});
  assert.equal(summary.total, 1);
  assert.equal(summary.items[0]?.id, '1:1');
  assert.deepEqual(summary.grids, { getSlideGrid: 'matched' });
});
