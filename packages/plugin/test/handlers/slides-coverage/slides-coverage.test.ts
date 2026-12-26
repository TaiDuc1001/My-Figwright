import assert from 'node:assert/strict';

import { ErrorCode } from '@figwright/shared';
import { describe, it } from 'vitest';

import { createToolCall } from '../../../protocol/bridge.js';
import { editorLimitation, withEditorContext } from '../../../protocol/editor-context.js';
import { dispatchSandboxMessage, markWriteHandler } from '../../../src/dispatcher.js';
import { planSlideExport } from '../../../src/handlers/slide-export-order.js';
import { createSlidesAuditHandler } from '../../../src/handlers/slides-audit.js';
import { transitionKey } from '../../../src/handlers/slides-read.js';
import { createSlidesHandlers, type SlidesReadFullResult } from '../../../src/handlers/slides.js';
import { createUndoSteps } from '../../../src/undo-steps.js';

const dissolve: SlideTransition = {
  style: 'DISSOLVE',
  curve: 'LINEAR',
  duration: 0.4,
  timing: { type: 'ON_CLICK' },
};

const makeTextLayer = (id: string, key: string, text: string, x = 80, y = 80) => {
  let pluginKey = key;
  let characters = text;
  return {
    id,
    name: key,
    type: 'TEXT',
    children: [] as SceneNode[],
    parent: null as SceneNode | null,
    x,
    y,
    width: 300,
    height: 48,
    visible: true,
    opacity: 1,
    rotation: 0,
    layoutMode: 'NONE',
    removed: false,
    locked: false,
    fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0.1, g: 0.1, b: 0.1 } }],
    strokes: [],
    effects: [],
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
    fontSize: 20,
    get characters() {
      return characters;
    },
    set characters(v: string) {
      characters = v;
    },
    getPluginData: () => pluginKey,
    setPluginData: (_: string, v: string) => {
      pluginKey = v;
    },
    getStyledTextSegments: () => [{}],
    resize(w: number, h: number) {
      this.width = w;
      this.height = h;
    },
    remove() {
      this.removed = true;
    },
  };
};

function createDeckFixture(options?: {
  editorType?: string;
  rowSpecs?: { name: string; slides: { skipped?: boolean; empty?: boolean }[] }[];
}) {
  let seq = 0;
  const rows: SlideRowNode[] = [];
  const createSlideRow = (name = '') => {
    const children: SlideNode[] = [];
    const row = {
      type: 'SLIDE_ROW',
      id: 'r' + ++seq,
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
  const createSlide = (r = 0, c?: number, opts?: { skipped?: boolean; empty?: boolean }) => {
    let transition: SlideTransition = { ...dissolve, style: 'NONE' };
    let removed = false;
    const id = 's' + ++seq;
    const slideChildren: SceneNode[] = [];
    const node = {
      type: 'SLIDE',
      id,
      name: 'Slide ' + id,
      width: 1920,
      height: 1080,
      x: 0,
      y: 0,
      visible: true,
      opacity: 1,
      rotation: 0,
      locked: false,
      get removed() {
        return removed;
      },
      fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 1, g: 1, b: 1 } }],
      strokes: [],
      effects: [],
      children: slideChildren,
      parent: null as SlideRowNode | null,
      isSkippedSlide: opts?.skipped ?? false,
      getSlideTransition: () => transition,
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
          const idx = list.indexOf(node as unknown as SlideNode);
          if (idx >= 0) list.splice(idx, 1);
        }
      },
    } as unknown as SlideNode;
    if (!opts?.empty) {
      node.appendChild(makeTextLayer('t-' + id, 'title', 'Title ' + id) as unknown as SceneNode);
    }
    const target = rows[r] ?? createSlideRow('');
    target.insertChild(c ?? target.children.length, node);
    return node;
  };
  const specs = options?.rowSpecs ?? [
    { name: 'Intro', slides: [{}, {}] },
    { name: 'Body', slides: [{ skipped: true }, {}] },
  ];
  const allSlides: SlideNode[] = [];
  for (const spec of specs) {
    const rowIdx = rows.length;
    createSlideRow(spec.name);
    for (const s of spec.slides) {
      allSlides.push(createSlide(rowIdx, undefined, s));
    }
  }
  const api = {
    editorType: options?.editorType ?? 'slides',
    mode: 'default',
    apiVersion: '1.0.0',
    root: { name: 'Deck' },
    viewport: { slidesView: 'grid' },
    currentPage: {
      id: 'p1',
      name: 'Page 1',
      selection: [],
      children: [{ type: 'SLIDE_GRID', id: 'g1', children: rows }],
      focusedSlide: allSlides[0] ?? null,
    },
    getSlideGrid: () => rows.map(r => r.children),
    getCanvasGrid: () => rows.map(r => r.children),
    createSlideRow: () => createSlideRow(''),
    createSlide: (r = 0, c?: number) => createSlide(r, c),
    createFrame: () => ({ type: 'FRAME' }),
    createText: () => makeTextLayer('t' + ++seq, 'text', ''),
    createRectangle: () => ({ type: 'RECTANGLE' }),
    loadFontAsync: async () => {},
    commitUndo() {},
  };
  const sdk = api as unknown as typeof figma;
  const handlers = createSlidesHandlers(sdk, createUndoSteps(sdk));
  const audit = createSlidesAuditHandler(sdk);
  return { api, sdk, rows, allSlides, handlers, audit };
}

describe('transition normalization and stale revision', () => {
  it('normalizes curve to null when style is NONE while distinguishing active styles and timing', () => {
    const noneLinear = transitionKey({
      style: 'NONE',
      curve: 'LINEAR',
      duration: 0.4,
      timing: { type: 'ON_CLICK' },
    });
    const noneBouncy = transitionKey({
      style: 'NONE',
      curve: 'BOUNCY',
      duration: 0.4,
      timing: { type: 'ON_CLICK' },
    });
    assert.equal(noneLinear, noneBouncy);

    const activeLinear = transitionKey({ ...dissolve, curve: 'LINEAR' });
    const activeEaseIn = transitionKey({ ...dissolve, curve: 'EASE_IN' });
    assert.notEqual(activeLinear, activeEaseIn);
    assert.notEqual(noneLinear, activeLinear);

    const delayed = transitionKey({
      ...dissolve,
      timing: { type: 'AFTER_DELAY', delay: 2 },
    });
    assert.notEqual(activeLinear, delayed);
  });

  it('refreshes raw NONE transition detail on cache hit and rejects active transition drift with STALE_REVISION', async () => {
    const { allSlides, handlers } = createDeckFixture({
      rowSpecs: [{ name: 'Main', slides: [{}, {}, {}] }],
    });
    const first = handlers.slides_read({ offset: 1, limit: 2, transitions: true });
    assert.equal(first.items.length, 2);
    assert.equal(first.items[0]?.transition?.style, 'NONE');
    assert.equal(first.items[0]?.transition?.curve, 'LINEAR');

    allSlides[1]!.setSlideTransition({ ...dissolve, style: 'NONE', curve: 'EASE_OUT' });
    const cached = handlers.slides_read({ offset: 1, limit: 2, transitions: true });
    assert.equal(cached.revision, first.revision);
    assert.equal(cached.items[0]?.transition?.style, 'NONE');
    assert.equal(cached.items[0]?.transition?.curve, 'EASE_OUT');

    const editOk = (await handlers.slides_edit({
      revision: cached.revision,
      operationId: 'none-curve-ok',
      ops: [{ op: 'skip', id: allSlides[0]!.id, value: true }],
    })) as { status: string; revision: string };
    assert.equal(editOk.status, 'verified');

    const beforeActive = handlers.slides_read({ transitions: true });
    allSlides[2]!.setSlideTransition({ ...dissolve, style: 'SMART_ANIMATE', curve: 'QUICK' });

    assert.throws(
      () =>
        handlers.slides_edit({
          revision: beforeActive.revision,
          operationId: 'active-drift-edit',
          ops: [{ op: 'skip', id: allSlides[0]!.id, value: true }],
        }),
      /STALE_REVISION/,
    );
    assert.throws(
      () =>
        handlers.slides_build({
          revision: beforeActive.revision,
          operationId: 'active-drift-build',
          slides: [{ key: 'new-slide' }],
        }),
      /STALE_REVISION/,
    );

    const afterActive = handlers.slides_read({ offset: 1, limit: 2, transitions: true });
    assert.notEqual(afterActive.revision, beforeActive.revision);
    assert.equal(afterActive.items[1]?.transition?.style, 'SMART_ANIMATE');
    assert.equal(afterActive.items[1]?.transition?.curve, 'QUICK');
  });
});

describe('pagination invariants across slides_read, slides_audit, and planSlideExport', () => {
  it('paginates slides_read items, sections, and content layers without gaps or duplicates', () => {
    const rowSpecs = Array.from({ length: 105 }, (_, i) => ({
      name: 'Row ' + i,
      slides: i < 5 ? [{}, { skipped: i % 2 === 0 }] : [],
    }));
    const { allSlides, handlers } = createDeckFixture({ rowSpecs });

    const seenIds: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page: SlidesReadFullResult = handlers.slides_read({ offset, limit: 3 });
      assert.equal(page.total, 10);
      for (const item of page.items) seenIds.push(item.id);
      offset = page.nextOffset;
    }
    assert.deepEqual(
      seenIds,
      allSlides.map(s => s.id),
    );

    const sec0 = handlers.slides_read({ sectionOffset: 0 });
    assert.equal(sec0.sections?.length, 100);
    assert.equal(sec0.nextSectionOffset, 100);
    const sec1 = handlers.slides_read({ sectionOffset: sec0.nextSectionOffset });
    assert.equal(sec1.sections?.length, 5);
    assert.equal(sec1.nextSectionOffset, undefined);

    const compact = handlers.slides_read({ compact: true, sectionOffset: 0 });
    assert.equal('sections' in compact, false);
    assert.equal('nextSectionOffset' in compact, false);

    const target = allSlides[0]!;
    for (let i = 0; i < 65; i++) {
      target.appendChild(makeTextLayer('extra-' + i, 'k' + i, 'Line ' + i) as unknown as SceneNode);
    }
    const layerIds: string[] = [];
    let layerOffset: number | null = 0;
    while (layerOffset !== null) {
      const res: SlidesReadFullResult = handlers.slides_read({ contentId: target.id, layerOffset });
      assert.equal(res.content?.total, 66);
      for (const layer of res.content?.layers ?? []) layerIds.push(layer.id);
      layerOffset = res.content?.nextLayerOffset ?? null;
    }
    assert.equal(layerIds.length, 66);
    assert.equal(new Set(layerIds).size, 66);
  });

  it('paginates slides_audit across eligible slides and advances past capped slides', () => {
    const { allSlides, audit } = createDeckFixture({
      rowSpecs: [
        { name: 'R0', slides: [{ empty: true }, { skipped: true, empty: true }, { empty: true }] },
        { name: 'R1', slides: [{}, { empty: true }, { empty: true }] },
      ],
    });

    const auditedIds: string[] = [];
    let offset: number | null = 0;
    let totalScanned = 0;
    while (offset !== null) {
      const page = audit({ offset, limit: 2, checks: ['empty'] });
      assert.equal(page.total, 5);
      totalScanned += page.scanned;
      for (const issue of page.issues) auditedIds.push(issue.slideId);
      offset = page.nextOffset;
    }
    assert.equal(totalScanned, 5);
    assert.deepEqual(auditedIds, [
      allSlides[0]!.id,
      allSlides[2]!.id,
      allSlides[4]!.id,
      allSlides[5]!.id,
    ]);

    const withSkipped = audit({ includeSkipped: true, limit: 10, checks: ['empty'] });
    assert.equal(withSkipped.total, 6);
    assert.equal(withSkipped.scanned, 6);
    assert.equal(withSkipped.nextOffset, null);
    assert.ok(withSkipped.issues.some(i => i.slideId === allSlides[1]!.id));
  });

  it('keeps planSlideExport and slides_read exportOrder aligned even when coordinate caches are stale', () => {
    const { api, sdk, allSlides, handlers } = createDeckFixture({
      rowSpecs: [
        { name: 'R0', slides: [{ skipped: true }, {}, {}] },
        { name: 'R1', slides: [] },
        { name: 'R2', slides: [{}, { skipped: true }, {}] },
      ],
    });

    api.getSlideGrid = () => [];
    api.getCanvasGrid = () => [];

    const expectedIncluded = allSlides.filter(s => !s.isSkippedSlide).map(s => s.id);
    const collectedFromRead: string[] = [];
    const collectedDirect: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const readRes: SlidesReadFullResult = handlers.slides_read({
        offset,
        limit: 2,
        exportOrder: true,
      });
      const directRes = planSlideExport(sdk, offset, 2);
      assert.equal(readRes.warning, 'STALE_GRID');
      assert.deepEqual(readRes.exportPlan, directRes);
      assert.equal(directRes.skipped, 2);
      assert.equal(directRes.total, expectedIncluded.length);
      collectedFromRead.push(...(readRes.exportPlan?.ids ?? []));
      collectedDirect.push(...directRes.ids);
      offset = directRes.nextOffset;
    }
    assert.deepEqual(collectedFromRead, expectedIncluded);
    assert.deepEqual(collectedDirect, expectedIncluded);
  });
});

describe('editor safety across figma, figjam, dev, and slides', () => {
  it.each(['figma', 'figjam', 'dev'] as const)(
    'rejects Slides read, write, audit, and export tools with WRONG_EDITOR in %s',
    editorType => {
      const { sdk, allSlides, handlers, audit } = createDeckFixture({ editorType });
      const targetId = allSlides[0]!.id;

      assert.throws(() => handlers.slides_read({}), /WRONG_EDITOR/);
      assert.throws(() => audit({}), /WRONG_EDITOR/);
      assert.throws(() => planSlideExport(sdk), /WRONG_EDITOR/);
      assert.throws(
        () =>
          handlers.slides_build({
            revision: 'r1',
            operationId: 'op-build',
            slides: [{ key: 's1' }],
          }),
        /WRONG_EDITOR/,
      );
      assert.throws(
        () =>
          handlers.slides_edit({
            revision: 'r1',
            operationId: 'op-edit',
            ops: [{ op: 'skip', id: targetId, value: true }],
          }),
        /WRONG_EDITOR/,
      );
      assert.throws(
        () =>
          handlers.slides_delete({
            revision: 'r1',
            operationId: 'op-del',
            ids: [targetId],
          }),
        /WRONG_EDITOR/,
      );
      assert.throws(
        () =>
          handlers.slides_view({
            revision: 'r1',
            operationId: 'op-view',
            mode: 'grid',
          }),
        /WRONG_EDITOR/,
      );
    },
  );

  it.each(['slides', 'figjam', 'dev'] as const)(
    'rejects slides_source with OPEN_DESIGN_SOURCE in %s',
    async editorType => {
      const { handlers } = createDeckFixture({ editorType });
      await assert.rejects(() => handlers.slides_source({ frameId: 'f1' }), /OPEN_DESIGN_SOURCE/);
    },
  );

  it('blocks non-Slides write handlers in slides via dispatcher while permitting Slides writes and reads', async () => {
    const { handlers } = createDeckFixture({ editorType: 'slides' });
    const sandboxHandlers = {
      ...handlers,
      create_frame: markWriteHandler(() => ({ id: 'f1' })),
    };

    const blocked = await dispatchSandboxMessage({
      raw: createToolCall({ id: 'call-1', method: 'create_frame' }),
      handlers: sandboxHandlers,
      editorType: 'slides',
    });
    assert.equal(blocked.kind, 'reply');
    if (blocked.kind === 'reply' && blocked.reply.kind === 'tool-error') {
      assert.equal(blocked.reply.code, ErrorCode.Internal);
      assert.match(blocked.reply.message, /This tool is read-only in Slides/);
    } else {
      assert.fail('Expected tool-error reply for create_frame in slides');
    }

    const allowedRead = await dispatchSandboxMessage({
      raw: createToolCall({ id: 'call-2', method: 'slides_read', params: { compact: true } }),
      handlers: sandboxHandlers,
      editorType: 'slides',
    });
    assert.equal(allowedRead.kind, 'reply');
    assert.equal(allowedRead.reply.kind, 'tool-result');

    const rev = handlers.slides_read({ compact: true }).revision;
    const allowedWrite = await dispatchSandboxMessage({
      raw: createToolCall({
        id: 'call-3',
        method: 'slides_view',
        params: { revision: rev, operationId: 'view-ok', mode: 'grid' },
      }),
      handlers: sandboxHandlers,
      editorType: 'slides',
    });
    assert.equal(allowedWrite.kind, 'reply');
    assert.equal(allowedWrite.reply.kind, 'tool-result');
  });

  it('appends slides editorLimitation only when refusal pattern matches in editor-context', () => {
    const note = editorLimitation('slides');
    assert.ok(note && note.includes('slides_read'));
    assert.match(
      withEditorContext(new Error('createTable is not a function'), 'slides', true),
      /editor: slides/,
    );
    assert.equal(withEditorContext(new Error('STALE_REVISION'), 'slides', true), 'STALE_REVISION');
  });
});
