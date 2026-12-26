import assert from 'node:assert/strict';

import { describe, it } from 'vitest';

import {
  MAX_CONTENT_BYTES,
  readMultiSlideContent,
  utf8Bytes,
} from '../../../src/handlers/slide-layers.js';
import {
  createSlidesHandlers,
  type SlidesReadMultiContentResult,
} from '../../../src/handlers/slides.js';
import { createUndoSteps } from '../../../src/undo-steps.js';

const dissolve = {
  style: 'DISSOLVE',
  curve: 'LINEAR',
  duration: 0.4,
  timing: { type: 'ON_CLICK' },
} as const;

function createMultiFixture(slideCount = 4) {
  let seq = 0;
  let gridReads = 0;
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
      x: 12,
      y: 24,
      width: 320,
      height: 64,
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
    getSlideGrid: () => {
      gridReads++;
      return rows.map(r => r.children);
    },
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
    getGridReads: () => gridReads,
    resetGridReads: () => {
      gridReads = 0;
    },
  };
}

describe('slides_read multi-slide contentIds', () => {
  it('scans deck once, omits deck summary fields, preserves order, and respects contentFields and compact', () => {
    const { api, slides, h, createLayer, getGridReads, resetGridReads } = createMultiFixture(4);
    const longVn = 'Tiếng Việt có dấu đầy đủ ă â đ ê ô ơ ư '.repeat(12);
    const t0 = createLayer('TEXT', longVn);
    t0.setPluginData('myFigwrightKey', 'vn_heading');
    slides[0]!.appendChild(t0 as unknown as SceneNode);

    const r2 = createLayer('RECTANGLE');
    r2.setPluginData('myFigwrightKey', 'card_bg');
    slides[2]!.appendChild(r2 as unknown as SceneNode);
    const t2 = createLayer('TEXT', 'Slide 2 copy');
    t2.setPluginData('myFigwrightKey', 'card_title');
    slides[2]!.appendChild(t2 as unknown as SceneNode);

    resetGridReads();
    const res: SlidesReadMultiContentResult = h.slides_read({
      contentIds: [slides[2]!.id, slides[1]!.id, slides[0]!.id],
      compact: true,
      contentFields: ['key', 'text'],
      operationId: 'missing-op',
    });

    assert.equal(getGridReads(), 1);
    assert.equal('items' in res, false);
    assert.equal('rows' in res, false);
    assert.equal('grids' in res, false);
    assert.equal('sections' in res, false);
    assert.equal('nextOffset' in res, false);
    assert.equal('nextSectionOffset' in res, false);
    assert.equal('content' in res, false);
    assert.equal(res.editorType, 'slides');
    assert.equal(res.pageId, 'p1');
    assert.equal(res.total, 4);
    assert.equal(res.contentVersion, 2);
    assert.equal(res.view, 'grid');
    assert.equal(res.focus, slides[0]!.id);
    assert.equal(res.nextContentCursor, null);
    assert.deepEqual(res.operation, { operationId: 'missing-op', status: 'unknown' });
    assert.deepEqual(
      res.contents.map(c => c.id),
      [slides[2]!.id, slides[1]!.id, slides[0]!.id],
    );
    assert.deepEqual(res.contents[0]!.layers, [
      { id: r2.id, key: 'card_bg', type: 'RECTANGLE' },
      { id: t2.id, key: 'card_title', type: 'TEXT', text: 'Slide 2 copy', length: 12 },
    ]);
    assert.deepEqual(res.contents[1]!.layers, []);
    assert.equal(res.contents[1]!.nextLayerOffset, null);
    assert.equal(res.contents[2]!.layers[0]!.text?.length, 240);
    assert.equal(res.contents[2]!.layers[0]!.length, longVn.length);

    api.getSlideGrid = () => [];
    const stale = h.slides_read({ contentIds: [slides[0]!.id] });
    assert.equal(stale.warning, 'STALE_GRID');
    assert.equal(stale.contents[0]!.layers[0]!.text?.length, longVn.length);
  });

  it('pages multi-slide long Vietnamese content within true 32768 UTF-8 byte budget without omissions or repeats', () => {
    const { slides, h, createLayer } = createMultiFixture(5);
    const vnBlock =
      'Nội dung trình bày bằng tiếng Việt có dấu, emoji 🚀 và ký tự đặc biệt: ăâđêôơư ĂÂĐÊÔƠƯ. '.repeat(
        10,
      );
    const expectedIds: { slideId: string; layerId: string }[] = [];
    for (let s = 0; s < slides.length; s++) {
      const count = s === 2 ? 0 : 12;
      for (let l = 0; l < count; l++) {
        const layer = createLayer('TEXT', `S${s}-L${l}: ${vnBlock}`);
        layer.setPluginData('myFigwrightKey', `k_${s}_${l}_${'x'.repeat(24)}`);
        slides[s]!.appendChild(layer as unknown as SceneNode);
        expectedIds.push({ slideId: slides[s]!.id, layerId: layer.id });
      }
    }

    const requestedIds = slides.map(s => s.id);
    const collected: { slideId: string; layerId: string }[] = [];
    const completedEmptySlides: string[] = [];
    let cursor: { slideIndex: number; layerOffset: number } | undefined;
    let pages = 0;

    while (true) {
      const page: SlidesReadMultiContentResult = h.slides_read({
        contentIds: requestedIds,
        ...(cursor ? { contentCursor: cursor } : {}),
      });
      pages++;
      const totalBytes = Buffer.byteLength(JSON.stringify(page), 'utf8');
      assert.equal(totalBytes, utf8Bytes(JSON.stringify(page)));
      assert.ok(totalBytes <= MAX_CONTENT_BYTES, `page ${pages} exceeded budget: ${totalBytes}`);
      assert.ok(page.contents.length >= 1);

      for (const slideContent of page.contents) {
        if (slideContent.total === 0) completedEmptySlides.push(slideContent.id);
        for (const layer of slideContent.layers) {
          collected.push({ slideId: slideContent.id, layerId: layer.id });
        }
      }

      if (page.nextContentCursor === null) break;
      cursor = page.nextContentCursor;
      assert.ok(pages < 100);
    }

    assert.ok(pages > 2);
    assert.deepEqual(completedEmptySlides, [slides[2]!.id]);
    assert.equal(collected.length, expectedIds.length);
    assert.deepEqual(collected, expectedIds);
  });

  it('stops cleanly before adding next slide when envelope + first layer exceeds 32768 bytes', () => {
    const { slides, h, createLayer } = createMultiFixture(2);
    const probe = h.slides_read({ contentIds: [slides[0]!.id, slides[1]!.id] });
    const emptyBytes = Buffer.byteLength(JSON.stringify(probe), 'utf8');
    assert.ok(emptyBytes < 1024);

    const fillText = 'A'.repeat(990);
    for (let i = 0; i < 29; i++) {
      const t = createLayer('TEXT', fillText);
      t.setPluginData('myFigwrightKey', 'pad_' + String(i).padStart(2, '0'));
      slides[0]!.appendChild(t as unknown as SceneNode);
    }
    const nextSlideFirst = createLayer('TEXT', 'B'.repeat(990));
    nextSlideFirst.setPluginData('myFigwrightKey', 'next_first');
    slides[1]!.appendChild(nextSlideFirst as unknown as SceneNode);

    const p1 = h.slides_read({ contentIds: [slides[0]!.id, slides[1]!.id] });
    assert.ok(Buffer.byteLength(JSON.stringify(p1), 'utf8') <= MAX_CONTENT_BYTES);
    assert.equal(p1.contents.length, 1);
    assert.equal(p1.contents[0]!.id, slides[0]!.id);
    assert.equal(p1.contents[0]!.layers.length, 29);
    assert.equal(p1.contents[0]!.nextLayerOffset, null);
    assert.deepEqual(p1.nextContentCursor, { slideIndex: 1, layerOffset: 0 });

    const p2 = h.slides_read({
      contentIds: [slides[0]!.id, slides[1]!.id],
      contentCursor: p1.nextContentCursor!,
    });
    assert.ok(Buffer.byteLength(JSON.stringify(p2), 'utf8') <= MAX_CONTENT_BYTES);
    assert.equal(p2.contents.length, 1);
    assert.equal(p2.contents[0]!.id, slides[1]!.id);
    assert.equal(p2.contents[0]!.layers.length, 1);
    assert.equal(p2.contents[0]!.nextLayerOffset, null);
    assert.equal(p2.nextContentCursor, null);
  });

  it('always includes first layer when contents is empty and first layer + envelope exceeds 32768 bytes', () => {
    const { slides, h, createLayer } = createMultiFixture(2);
    const l0 = createLayer('TEXT', 'C'.repeat(400));
    const l1 = createLayer('TEXT', 'D'.repeat(400));
    slides[0]!.appendChild(l0 as unknown as SceneNode);
    slides[0]!.appendChild(l1 as unknown as SceneNode);

    const packed = readMultiSlideContent(
      [
        { slide: slides[0]!, nodes: slides[0]!.children },
        { slide: slides[1]!, nodes: slides[1]!.children },
      ],
      undefined,
      MAX_CONTENT_BYTES - 50,
    );
    assert.equal(packed.contents.length, 1);
    assert.equal(packed.contents[0]!.layers.length, 1);
    assert.equal(packed.contents[0]!.layers[0]!.id, l0.id);
    assert.equal(packed.contents[0]!.nextLayerOffset, 1);
    assert.deepEqual(packed.nextContentCursor, { slideIndex: 0, layerOffset: 1 });

    const singleOverflow = h.slides_read({ contentIds: [slides[0]!.id] });
    assert.ok(Buffer.byteLength(JSON.stringify(singleOverflow), 'utf8') <= MAX_CONTENT_BYTES);
  });

  it('keeps single-slide contentId MAX_CONTENT_LAYERS=60 unchanged while packing >60 small layers in contentIds', () => {
    const { slides, h, createLayer } = createMultiFixture(1);
    for (let i = 0; i < 80; i++) {
      const r = createLayer('RECTANGLE');
      r.setPluginData('myFigwrightKey', 'r' + i);
      slides[0]!.appendChild(r as unknown as SceneNode);
    }

    const single = h.slides_read({ contentId: slides[0]!.id, contentFields: ['key'] });
    assert.equal(single.content?.layers.length, 60);
    assert.equal(single.content?.nextLayerOffset, 60);

    const multi = h.slides_read({ contentIds: [slides[0]!.id], contentFields: ['key'] });
    assert.equal(multi.contents[0]?.layers.length, 80);
    assert.equal(multi.contents[0]?.nextLayerOffset, null);
    assert.equal(multi.nextContentCursor, null);
  });

  it('rejects mixed, duplicate, unknown, invalid cursor, layerOffset, and wrong editor errors', () => {
    const { api, slides, h } = createMultiFixture(3);

    assert.throws(
      () => h.slides_read({ contentId: slides[0]!.id, contentIds: [slides[1]!.id] }),
      /MIXED_CONTENT_TARGETS/,
    );
    assert.throws(
      () => h.slides_read({ contentCursor: { slideIndex: 0, layerOffset: 0 } }),
      /INVALID_CONTENT_CURSOR/,
    );
    assert.throws(
      () => h.slides_read({ contentIds: [slides[0]!.id], layerOffset: 0 }),
      /INVALID_LAYER_OFFSET/,
    );
    assert.throws(() => h.slides_read({ contentIds: [] }), /INVALID_CONTENT_IDS/);
    assert.throws(
      () =>
        h.slides_read({
          contentIds: Array.from({ length: 26 }, (_, i) => '1:' + (i + 100)),
        }),
      /INVALID_CONTENT_IDS/,
    );
    assert.throws(() => h.slides_read({ contentIds: [123 as never] }), /INVALID_CONTENT_IDS/);
    assert.throws(() => h.slides_read({ contentIds: [''] }), /INVALID_CONTENT_IDS/);
    assert.throws(
      () => h.slides_read({ contentIds: [slides[0]!.id, slides[0]!.id] }),
      /DUPLICATE_SLIDE_ID/,
    );
    assert.throws(() => h.slides_read({ contentIds: [slides[0]!.id, '999:999'] }), /UNKNOWN_SLIDE/);
    for (const badCursor of [
      { slideIndex: 2, layerOffset: 0 },
      { slideIndex: -1, layerOffset: 0 },
      { slideIndex: 0, layerOffset: -1 },
      { slideIndex: 0.5, layerOffset: 0 },
      { slideIndex: 0, layerOffset: 0, extra: 1 },
      null,
      [],
    ]) {
      assert.throws(
        () =>
          h.slides_read({
            contentIds: [slides[0]!.id, slides[1]!.id],
            contentCursor: badCursor as never,
          }),
        /INVALID_CONTENT_CURSOR/,
      );
    }

    api.editorType = 'figma';
    assert.throws(() => h.slides_read({ contentIds: [slides[0]!.id] }), /WRONG_EDITOR/);
  });

  it('tracks contentSignatures for every slide in contentIds and keeps readCache keys distinct', async () => {
    const { slides, h, createLayer } = createMultiFixture(3);
    const t0 = createLayer('TEXT', 'A'.repeat(1000));
    t0.setPluginData('myFigwrightKey', 'k0');
    slides[0]!.appendChild(t0 as unknown as SceneNode);
    const t2 = createLayer('TEXT', 'Initial 2');
    t2.setPluginData('myFigwrightKey', 'k2');
    slides[2]!.appendChild(t2 as unknown as SceneNode);

    const r1 = h.slides_read({
      contentIds: [slides[0]!.id, slides[1]!.id, slides[2]!.id],
    });
    const rReversed = h.slides_read({
      contentIds: [slides[2]!.id, slides[1]!.id, slides[0]!.id],
    });
    assert.deepEqual(
      rReversed.contents.map(c => c.id),
      [slides[2]!.id, slides[1]!.id, slides[0]!.id],
    );

    const rCursor = h.slides_read({
      contentIds: [slides[0]!.id, slides[1]!.id, slides[2]!.id],
      contentCursor: { slideIndex: 2, layerOffset: 0 },
    });
    assert.deepEqual(
      rCursor.contents.map(c => c.id),
      [slides[2]!.id],
    );

    const rTransitions = h.slides_read({
      contentIds: [slides[0]!.id, slides[1]!.id],
      transitions: true,
    });
    slides[0]!.setSlideTransition({ ...slides[0]!.getSlideTransition(), curve: 'EASE_IN' });
    const rTransitionsHit = h.slides_read({
      contentIds: [slides[0]!.id, slides[1]!.id],
      transitions: true,
    });
    assert.equal(rTransitionsHit.revision, rTransitions.revision);

    t2.characters = 'Manual edit on slide 2';
    assert.throws(
      () =>
        h.slides_build({
          revision: r1.revision,
          operationId: 'stale-multi',
          slides: [
            {
              key: 'u',
              id: slides[2]!.id,
              slots: [{ key: 'k2', expected: 'Manual edit on slide 2', text: 'Next' }],
            },
          ],
        }),
      /STALE_REVISION/,
    );

    const rAfter = h.slides_read({
      contentIds: [slides[0]!.id, slides[1]!.id, slides[2]!.id],
    });
    assert.notEqual(rAfter.revision, r1.revision);
    assert.equal(rAfter.contents[2]!.layers[0]!.text, 'Manual edit on slide 2');

    const ok = (await h.slides_build({
      revision: rAfter.revision,
      operationId: 'fresh-multi',
      slides: [
        {
          key: 'u',
          id: slides[2]!.id,
          slots: [{ key: 'k2', expected: 'Manual edit on slide 2', text: 'Updated' }],
        },
      ],
    })) as { status: string };
    assert.equal(ok.status, 'verified');
  });

  it('respects combined budget when cached payload has large operationId result attached', async () => {
    const { slides, h, createLayer } = createMultiFixture(2);
    const fillText = 'Z'.repeat(980);
    for (let i = 0; i < 30; i++) {
      const t = createLayer('TEXT', fillText);
      t.setPluginData('myFigwrightKey', 'z_' + String(i).padStart(2, '0'));
      slides[0]!.appendChild(t as unknown as SceneNode);
    }

    const rev = h.slides_read({ compact: true }).revision;
    const opRes = await h.slides_edit({
      revision: rev,
      operationId: 'op-big-budget-' + 'x'.repeat(64),
      ops: [{ op: 'skip', id: slides[1]!.id, value: true }],
    });

    const cachedWithoutOp = h.slides_read({ contentIds: [slides[0]!.id] });
    assert.equal(cachedWithoutOp.contents[0]!.layers.length, 30);

    const withOp = h.slides_read({
      contentIds: [slides[0]!.id],
      operationId: 'op-big-budget-' + 'x'.repeat(64),
    });
    assert.deepEqual(withOp.operation, opRes);
    assert.ok(Buffer.byteLength(JSON.stringify(withOp), 'utf8') <= MAX_CONTENT_BYTES);
    assert.ok(withOp.contents[0]!.layers.length < 30);
    assert.ok(withOp.nextContentCursor !== null);
  });
});
