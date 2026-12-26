import assert from 'node:assert/strict';

import { SlideBuildSchema, type BuildArgs } from '@figwright/shared';
import { it } from 'vitest';

import { prepareBuild } from '../../src/handlers/slides-build.js';
import { createSlidesHandlers } from '../../src/handlers/slides.js';

type ChunkOutcome = {
  operationId: string;
  revision: string;
  status: string;
  reason?: string;
  fonts?: number;
  slides?: { key: string; id: string; layers: [string, string][] }[];
  nextOffset?: number | null;
  progress?: {
    offset: number;
    count: number;
    endOffset: number;
    total: number;
    remaining: number;
    reachedEnd: boolean;
    verifiedRange: [number, number];
    priorOffsetStatus: 'start' | 'unverified-client-offset';
  };
  metrics?: {
    elapsedMs: number;
    serializedBytes: number;
    estimatedNodes: number;
    metricScope: {
      scope: 'chunk';
      estimatedNodes: string;
      serializedBytes: string;
      elapsedMs: string;
    };
  };
  adaptiveHint?: string;
  chunk?: {
    offset: number;
    count: number;
    nextOffset: number | null;
    estimatedNodes: number;
    serializedBytes: number;
    metricScope: {
      scope: 'chunk';
      estimatedNodes: string;
      serializedBytes: string;
    };
  };
};

function setup() {
  let seq = 0;
  let undos = 0;
  const loadedFonts: string[] = [];
  const decodedAssets: string[] = [];
  const row = {
    id: 'r0',
    name: 'Deck',
    type: 'SLIDE_ROW',
    children: [] as SlideNode[],
    appendChild(slide: SlideNode) {
      const idx = row.children.indexOf(slide);
      if (idx >= 0) row.children.splice(idx, 1);
      row.children.push(slide);
    },
  };
  const layer = (type: string) => {
    let key = '';
    const n = {
      id: String(++seq),
      name: 'layer',
      type,
      children: [] as SceneNode[],
      parent: null as SceneNode | null,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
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
      getPluginData: () => key,
      setPluginData: (_: string, v: string) => {
        key = v;
      },
      getStyledTextSegments: () => [{}],
      resize(w: number, h: number) {
        n.width = w;
        n.height = h;
      },
      appendChild(child: SceneNode) {
        if (child.parent && 'children' in child.parent) {
          const siblings = child.parent.children as SceneNode[];
          const idx = siblings.indexOf(child);
          if (idx >= 0) siblings.splice(idx, 1);
        }
        Object.assign(child, { parent: n });
        n.children.push(child);
      },
      remove() {
        n.removed = true;
        const list =
          n.parent && 'children' in n.parent
            ? (n.parent.children as SceneNode[])
            : (row.children as SceneNode[]);
        const idx = list.findIndex(c => c.id === n.id);
        if (idx >= 0) list.splice(idx, 1);
      },
    };
    return n;
  };
  const cloneTree = (
    src: Record<string, unknown>,
    parent: unknown = null,
  ): Record<string, unknown> => {
    const copy = layer(String(src.type));
    Object.assign(copy, {
      name: src.name,
      x: src.x,
      y: src.y,
      width: src.width,
      height: src.height,
      layoutMode: src.layoutMode,
      locked: src.locked,
      visible: src.visible,
      opacity: src.opacity,
      fills: structuredClone(src.fills),
      fontName: src.fontName ? structuredClone(src.fontName) : undefined,
      fontSize: src.fontSize,
      characters: src.characters,
      hasMissingFont: src.hasMissingFont,
      textDecoration: src.textDecoration,
      textCase: src.textCase,
      lineHeight: structuredClone(src.lineHeight),
      letterSpacing: structuredClone(src.letterSpacing),
      textStyleId: src.textStyleId,
      fillStyleId: src.fillStyleId,
      hyperlink: src.hyperlink,
      textAlignHorizontal: src.textAlignHorizontal,
      textAlignVertical: src.textAlignVertical,
      textAutoResize: src.textAutoResize,
      parent,
    });
    const k = (src as { getPluginData: (k: string) => string }).getPluginData('myFigwrightKey');
    if (k) copy.setPluginData('myFigwrightKey', k);
    for (const ch of (src.children as Record<string, unknown>[] | undefined) ?? [])
      copy.children.push(cloneTree(ch, copy) as unknown as SceneNode);
    return copy;
  };
  const createSlide = () => {
    const slide = Object.assign(layer('SLIDE'), {
      isSkippedSlide: false,
      getSlideTransition: () => ({
        style: 'NONE',
        duration: 0,
        curve: 'LINEAR',
        timing: { type: 'ON_CLICK' },
      }),
      clone() {
        const copy = Object.assign(cloneTree(slide as unknown as Record<string, unknown>), {
          isSkippedSlide: slide.isSkippedSlide,
          getSlideTransition: slide.getSlideTransition,
          clone: slide.clone,
        }) as unknown as SlideNode;
        row.children.push(copy);
        return copy;
      },
    }) as unknown as SlideNode;
    row.children.push(slide);
    return slide;
  };
  const api = {
    editorType: 'slides',
    currentPage: { id: 'p', children: [{ type: 'SLIDE_GRID', id: 'g', children: [row] }] },
    viewport: { slidesView: 'grid' },
    getSlideGrid: () => [row.children],
    createSlide,
    createFrame: () => layer('FRAME'),
    createText: () => layer('TEXT'),
    createRectangle: () => layer('RECTANGLE'),
    base64Decode: (data: string) => {
      decodedAssets.push(data);
      return new Uint8Array([137, 80, 78, 71]);
    },
    createImage: (bytes: Uint8Array) => ({
      hash: 'img-' + bytes.length + '-' + decodedAssets.length,
    }),
    loadFontAsync: async (font: FontName) => {
      loadedFonts.push(font.family + ':' + font.style);
    },
  };
  const handlers = createSlidesHandlers(api as unknown as typeof figma, fn => args => {
    undos++;
    return fn(args);
  });
  const read = (contentId?: string) => handlers.slides_read({ contentId });
  const callBuild = (args: Record<string, unknown>) =>
    handlers.slides_build(args) as Promise<ChunkOutcome>;
  return { api, handlers, read, callBuild, row, loadedFonts, decodedAssets, undos: () => undos };
}

const makeSlides = (n: number, prefix = 's'): Record<string, unknown>[] =>
  Array.from({ length: n }, (_, i) => ({
    key: prefix + i,
    layers: [{ type: 'text', key: 'title_' + i, text: 'Slide ' + i, x: 10, y: 20 }],
  }));

it('rejects >32 slides in default mode and preserves exact P2 shapes', async () => {
  const { callBuild, read, undos, row } = setup();
  const rev = read().revision;
  assert.throws(
    () => callBuild({ operationId: 'too-many', revision: rev, slides: makeSlides(33) }),
    /BUILD_LIMIT/,
  );
  assert.throws(
    () => callBuild({ operationId: 'bad-offset', revision: rev, slides: makeSlides(2), offset: 2 }),
    /INVALID_OFFSET/,
  );

  const preview = await callBuild({
    operationId: 'p2-preview',
    revision: rev,
    preview: true,
    slides: makeSlides(2),
  });
  assert.deepEqual(preview, {
    status: 'preview',
    operationId: 'p2-preview',
    slides: 2,
    layers: 2,
    fonts: 1,
  });

  const built = await callBuild({
    operationId: 'p2-build',
    revision: rev,
    slides: makeSlides(2),
  });
  assert.equal(built.status, 'verified');
  assert.equal(built.slides?.length, 2);
  assert.equal('nextOffset' in built, false);
  assert.equal('progress' in built, false);
  assert.equal('metrics' in built, false);
  assert.equal('adaptiveHint' in built, false);
  assert.equal(undos(), 1);
  assert.equal(row.children.length, 2);
});

it('rejects offset and chunk-only options when chunked is false or absent across schema and direct plugin calls', () => {
  const { api, callBuild, read, row, undos } = setup();
  const rev = read().revision;
  const three = makeSlides(3);

  for (const args of [
    { operationId: 'o1', revision: rev, preview: true, offset: 2, slides: three },
    { operationId: 'o2', revision: rev, offset: 2, slides: three },
    { operationId: 'o3', revision: rev, chunked: false, offset: 0, slides: three },
    { operationId: 'o4', revision: rev, maxChunkSlides: 2, slides: three },
    { operationId: 'o5', revision: rev, maxChunkNodes: 10, slides: three },
    { operationId: 'o6', revision: rev, maxChunkBytes: 4096, slides: three },
    { operationId: 'o7', revision: rev, chunked: false, maxChunkNodes: 10, slides: three },
  ]) {
    const parsed = SlideBuildSchema.safeParse(args);
    assert.equal(parsed.success, false);
    assert.throws(() => callBuild(args), /INVALID_OFFSET|INVALID_CHUNK_OPTION/);
    assert.throws(
      () =>
        prepareBuild(
          api as unknown as typeof figma,
          {
            signature: rev,
            nodes: new Map(),
            rows: [row as unknown as SlideRowNode],
            stale: false,
            order: [[]],
          },
          args as unknown as BuildArgs,
        ),
      /INVALID_OFFSET|INVALID_CHUNK_OPTION/,
    );
  }
  assert.equal(undos(), 0);
  assert.equal(row.children.length, 0);
});

for (const total of [10, 50, 100]) {
  it(`builds ${total} slides in bounded chunks with progress, undo groups and exact order`, async () => {
    const { callBuild, read, row, undos } = setup();
    const slides = makeSlides(total);
    let rev = read().revision;
    let offset = 0;
    let chunks = 0;
    let opSeq = 0;
    while (true) {
      const res = await callBuild({
        operationId: `chunk-${total}-${++opSeq}`,
        revision: rev,
        chunked: true,
        offset,
        maxChunkSlides: 16,
        maxChunkNodes: 20,
        slides,
      });
      chunks++;
      assert.equal(res.status, 'verified');
      assert.equal(res.progress?.offset, offset);
      assert.equal(res.progress?.total, total);
      assert.ok(res.progress && res.progress.count >= 1);
      assert.equal(res.progress?.endOffset, offset + res.progress!.count);
      assert.equal(res.progress?.remaining, total - res.progress!.endOffset);
      assert.deepEqual(res.progress?.verifiedRange, [offset, res.progress!.endOffset]);
      assert.equal(
        res.progress?.priorOffsetStatus,
        offset === 0 ? 'start' : 'unverified-client-offset',
      );
      assert.equal('completed' in (res.progress ?? {}), false);
      assert.ok(res.metrics && res.metrics.elapsedMs >= 0);
      assert.ok(res.metrics && res.metrics.serializedBytes > 0);
      assert.equal(res.metrics?.estimatedNodes, res.progress?.count);
      assert.equal(res.metrics?.metricScope.scope, 'chunk');
      assert.ok(res.adaptiveHint && res.adaptiveHint.includes('maxChunkSlides'));
      assert.notEqual(res.revision, rev);
      rev = res.revision;
      if (res.nextOffset === null) {
        assert.equal(res.progress?.reachedEnd, true);
        assert.equal(res.progress?.endOffset, total);
        break;
      }
      assert.equal(res.progress?.reachedEnd, false);
      assert.equal(res.nextOffset, res.progress?.endOffset);
      offset = res.nextOffset;
    }
    assert.equal(undos(), chunks);
    assert.equal(row.children.length, total);
    for (let i = 0; i < total; i++) {
      const content = read(row.children[i]!.id).content!;
      assert.equal(content.layers[0]?.key, 'title_' + i);
      assert.equal(content.layers[0]?.text, 'Slide ' + i);
    }
  });
}

it('supports chunked preview, adaptive bounds, per-chunk font/asset loading and continuation edits', async () => {
  const { callBuild, read, row, loadedFonts, decodedAssets, undos } = setup();
  const baseSlides = [
    {
      key: 'init',
      layers: [
        {
          type: 'text',
          key: 'heading',
          text: 'Old Heading',
          font: { family: 'FontA', style: 'Regular' },
        },
      ],
    },
  ];
  const initRes = await callBuild({
    operationId: 'init',
    revision: read().revision,
    slides: baseSlides,
  });
  const firstId = row.children[0]!.id;

  loadedFonts.length = 0;
  decodedAssets.length = 0;

  const fullDeck = [
    {
      key: 'editFirst',
      id: firstId,
      slots: [{ key: 'heading', expected: 'Old Heading', text: 'New Heading' }],
      layers: [
        { type: 'text', key: 'sub', text: 'Sub', font: { family: 'FontA', style: 'Bold' } },
        { type: 'media', key: 'imgA', asset: 'a1' },
      ],
    },
    {
      key: 'second',
      layers: [
        { type: 'text', key: 'b', text: 'B', font: { family: 'FontB', style: 'Regular' } },
        { type: 'media', key: 'imgB', asset: 'a2' },
      ],
    },
    {
      key: 'third',
      layers: [{ type: 'text', key: 'c', text: 'C', font: { family: 'FontC', style: 'Regular' } }],
    },
  ];
  const assets = [
    { key: 'a1', type: 'image', data: 'QUJD' },
    { key: 'a2', type: 'image', data: 'REVG' },
  ];

  const preview = await callBuild({
    operationId: 'chk-preview',
    revision: initRes.revision,
    chunked: true,
    preview: true,
    maxChunkSlides: 1,
    slides: fullDeck,
    assets,
  });
  assert.equal(preview.status, 'preview');
  assert.deepEqual(preview.chunk, {
    offset: 0,
    count: 1,
    nextOffset: 1,
    estimatedNodes: 3,
    serializedBytes: JSON.stringify([fullDeck[0]]).length + JSON.stringify(assets[0]).length,
    metricScope: {
      scope: 'chunk',
      estimatedNodes:
        'planned layers + slots + template clones and descendants in this chunk (excludes untouched layers on in-place id edits)',
      serializedBytes:
        'utf8 JSON bytes of chunk slide specs plus each unique referenced asset once per chunk',
    },
  });
  assert.equal(loadedFonts.length, 0);
  assert.equal(decodedAssets.length, 0);
  assert.equal(undos(), 1);

  const c1 = await callBuild({
    operationId: 'chk-1',
    revision: initRes.revision,
    chunked: true,
    offset: 0,
    maxChunkSlides: 1,
    slides: fullDeck,
    assets,
  });
  assert.equal(c1.status, 'verified');
  assert.equal(c1.nextOffset, 1);
  assert.deepEqual(loadedFonts, ['FontA:Regular', 'FontA:Bold']);
  assert.deepEqual(decodedAssets, ['QUJD']);

  loadedFonts.length = 0;
  decodedAssets.length = 0;
  const c2 = await callBuild({
    operationId: 'chk-2',
    revision: c1.revision,
    chunked: true,
    offset: 1,
    maxChunkBytes: 1024,
    maxChunkNodes: 2,
    slides: fullDeck,
    assets,
  });
  assert.equal(c2.status, 'verified');
  assert.equal(c2.nextOffset, 2);
  assert.deepEqual(loadedFonts, ['FontB:Regular']);
  assert.deepEqual(decodedAssets, ['REVG']);

  const oversizedSingle = [
    {
      type: 'table',
      key: 'big_table',
      cells: Array.from({ length: 16 }, () => Array.from({ length: 16 }, () => 'x')),
    },
  ];
  assert.throws(
    () =>
      callBuild({
        operationId: 'too-big-slide',
        revision: c2.revision,
        chunked: true,
        slides: [{ key: 'big', layers: oversizedSingle }],
      }),
    /BUILD_LIMIT/,
  );

  const singleOverMaxChunkNodes = Array.from({ length: 5 }, (_, i) => ({
    type: 'rect',
    key: 'n' + i,
  }));
  assert.throws(
    () =>
      callBuild({
        operationId: 'single-over-chunk-nodes',
        revision: c2.revision,
        chunked: true,
        maxChunkNodes: 2,
        slides: [{ key: 'five', layers: singleOverMaxChunkNodes }, { key: 'after' }],
      }),
    /BUILD_LIMIT.*maxChunkNodes=2/,
  );
  assert.equal(row.children.length, 2);
  assert.equal(undos(), 3);
});

it('fails closed on oversize first item by nodes or bytes without writes and continues after raising bounds', async () => {
  const { callBuild, read, row, loadedFonts, undos } = setup();
  const sixNodeFirst = {
    key: 'six',
    layers: Array.from({ length: 6 }, (_, i) => ({
      type: 'text',
      key: 't' + i,
      text: 'Node ' + i,
    })),
  };
  const rev0 = read().revision;
  assert.throws(
    () =>
      callBuild({
        operationId: 'first-over-nodes-preview',
        revision: rev0,
        chunked: true,
        preview: true,
        maxChunkNodes: 1,
        slides: [sixNodeFirst, ...makeSlides(3)],
      }),
    /BUILD_LIMIT.*requires 6 estimated nodes.*maxChunkNodes=1/,
  );
  assert.throws(
    () =>
      callBuild({
        operationId: 'first-over-nodes-write',
        revision: rev0,
        chunked: true,
        maxChunkNodes: 1,
        slides: [sixNodeFirst, ...makeSlides(3)],
      }),
    /BUILD_LIMIT.*maxChunkNodes=1/,
  );
  const largeTextSlide = {
    key: 'big_bytes',
    layers: [{ type: 'text', key: 'big_t', text: 'a'.repeat(1500) }],
  };
  assert.throws(
    () =>
      callBuild({
        operationId: 'first-over-bytes',
        revision: rev0,
        chunked: true,
        preview: true,
        maxChunkBytes: 1024,
        slides: [largeTextSlide],
      }),
    /BUILD_LIMIT.*maxChunkBytes=1024/,
  );
  assert.equal(loadedFonts.length, 0);
  assert.equal(undos(), 0);
  assert.equal(row.children.length, 0);

  const mixedSlides = [
    { key: 'small0', layers: [{ type: 'text', key: 'a0', text: 'ok' }] },
    sixNodeFirst,
    { key: 'small2', layers: [{ type: 'text', key: 'a2', text: 'end' }] },
  ];
  const step1 = await callBuild({
    operationId: 'cont-1',
    revision: rev0,
    chunked: true,
    offset: 0,
    maxChunkNodes: 1,
    slides: mixedSlides,
  });
  assert.equal(step1.status, 'verified');
  assert.equal(step1.nextOffset, 1);
  assert.equal(row.children.length, 1);

  assert.throws(
    () =>
      callBuild({
        operationId: 'cont-2-blocked',
        revision: step1.revision,
        chunked: true,
        offset: step1.nextOffset!,
        maxChunkNodes: 1,
        slides: mixedSlides,
      }),
    /BUILD_LIMIT.*offset 1.*maxChunkNodes=1/,
  );
  assert.equal(row.children.length, 1);
  assert.equal(undos(), 1);

  const step2 = await callBuild({
    operationId: 'cont-2-ok',
    revision: step1.revision,
    chunked: true,
    offset: step1.nextOffset!,
    maxChunkNodes: 7,
    slides: mixedSlides,
  });
  assert.equal(step2.status, 'verified');
  assert.equal(step2.nextOffset, null);
  assert.equal(step2.progress?.count, 2);
  assert.equal(step2.progress?.priorOffsetStatus, 'unverified-client-offset');
  assert.equal(row.children.length, 3);
  assert.equal(undos(), 2);
});

it('accounts for template descendant duplication cost in hard and chunk limits', async () => {
  const { callBuild, read, row, undos } = setup();
  const tplLayers = [
    { type: 'frame', key: 'wrap' },
    ...Array.from({ length: 14 }, (_, i) => ({
      type: 'rect',
      key: 'r' + i,
      parent: 'wrap',
    })),
  ];
  const seeded = await callBuild({
    operationId: 'seed-heavy-tpl',
    revision: read().revision,
    slides: [{ key: 'tpl', layers: tplLayers }],
  });
  const tplId = row.children[0]!.id;

  assert.throws(
    () =>
      callBuild({
        operationId: 'tpl-over-chunk',
        revision: seeded.revision,
        chunked: true,
        preview: true,
        maxChunkNodes: 10,
        slides: [{ key: 'clone0', templateId: tplId }],
      }),
    /BUILD_LIMIT.*16 estimated nodes.*template clone and descendants.*maxChunkNodes=10/,
  );

  const thirtyTwoClones = Array.from({ length: 32 }, (_, i) => ({
    key: 'nc_' + i,
    templateId: tplId,
  }));
  assert.throws(
    () =>
      callBuild({
        operationId: 'tpl-nonchunked-hard-limit',
        revision: seeded.revision,
        slides: thirtyTwoClones,
      }),
    /BUILD_LIMIT/,
  );
  assert.equal(row.children.length, 1);
  assert.equal(undos(), 1);

  const threeClones = Array.from({ length: 3 }, (_, i) => ({
    key: 'c_' + i,
    templateId: tplId,
  }));
  const chunk1 = await callBuild({
    operationId: 'tpl-c1',
    revision: seeded.revision,
    chunked: true,
    offset: 0,
    maxChunkNodes: 35,
    slides: threeClones,
  });
  assert.equal(chunk1.status, 'verified');
  assert.equal(chunk1.progress?.count, 2);
  assert.equal(chunk1.metrics?.estimatedNodes, 32);
  assert.equal(chunk1.nextOffset, 2);

  const chunk2 = await callBuild({
    operationId: 'tpl-c2',
    revision: chunk1.revision,
    chunked: true,
    offset: chunk1.nextOffset!,
    maxChunkNodes: 35,
    slides: threeClones,
  });
  assert.equal(chunk2.status, 'verified');
  assert.equal(chunk2.progress?.count, 1);
  assert.equal(chunk2.metrics?.estimatedNodes, 16);
  assert.equal(chunk2.nextOffset, null);
  assert.equal(row.children.length, 4);
});

it('counts referenced asset bytes once per chunk group and rejects oversize assets', async () => {
  const { callBuild, read, row, decodedAssets, undos } = setup();
  const rev0 = read().revision;
  const assets = [
    { key: 'a1', type: 'image', data: 'A'.repeat(800) },
    { key: 'a2', type: 'image', data: 'B'.repeat(800) },
    { key: 'huge', type: 'image', data: 'C'.repeat(1500) },
  ];

  assert.throws(
    () =>
      callBuild({
        operationId: 'oversize-asset',
        revision: rev0,
        chunked: true,
        maxChunkBytes: 1024,
        slides: [{ key: 's_huge', layers: [{ type: 'media', key: 'm', asset: 'huge' }] }],
        assets,
      }),
    /BUILD_LIMIT.*referenced assets.*maxChunkBytes=1024/,
  );
  assert.equal(decodedAssets.length, 0);
  assert.equal(undos(), 0);

  const deck = [
    { key: 's0', layers: [{ type: 'media', key: 'm0', asset: 'a1' }] },
    { key: 's1', layers: [{ type: 'media', key: 'm1', asset: 'a1' }] },
    { key: 's2', layers: [{ type: 'media', key: 'm2', asset: 'a2' }] },
  ];
  const p = await callBuild({
    operationId: 'asset-preview',
    revision: rev0,
    chunked: true,
    preview: true,
    maxChunkBytes: 1200,
    slides: deck,
    assets,
  });
  assert.equal(p.chunk?.count, 2);
  assert.equal(p.chunk?.nextOffset, 2);
  assert.equal(
    p.chunk?.serializedBytes,
    JSON.stringify([deck[0], deck[1]]).length + JSON.stringify(assets[0]).length,
  );

  const b1 = await callBuild({
    operationId: 'asset-b1',
    revision: rev0,
    chunked: true,
    offset: 0,
    maxChunkBytes: 1200,
    slides: deck,
    assets,
  });
  assert.equal(b1.status, 'verified');
  assert.equal(b1.nextOffset, 2);
  assert.equal(decodedAssets.length, 1);

  const b2 = await callBuild({
    operationId: 'asset-b2',
    revision: b1.revision,
    chunked: true,
    offset: b1.nextOffset!,
    maxChunkBytes: 1200,
    slides: deck,
    assets,
  });
  assert.equal(b2.status, 'verified');
  assert.equal(b2.nextOffset, null);
  assert.equal(decodedAssets.length, 2);
  assert.equal(row.children.length, 3);
});

it('does not mislabel an arbitrary client offset as verified prior progress', async () => {
  const { callBuild, read, row } = setup();
  const slides = makeSlides(5);
  const res = await callBuild({
    operationId: 'arbitrary-offset',
    revision: read().revision,
    chunked: true,
    offset: 3,
    maxChunkSlides: 2,
    slides,
  });
  assert.equal(res.status, 'verified');
  assert.equal(res.nextOffset, null);
  assert.deepEqual(res.progress, {
    offset: 3,
    count: 2,
    endOffset: 5,
    total: 5,
    remaining: 0,
    reachedEnd: true,
    verifiedRange: [3, 5],
    priorOffsetStatus: 'unverified-client-offset',
  });
  assert.equal('completed' in (res.progress ?? {}), false);
  assert.match(
    res.adaptiveHint ?? '',
    /Prior indices before offset were not verified by this call/,
  );
  assert.equal(row.children.length, 2);
});

it('enforces operationId replay, conflict and stale revision safety without implicit retry', async () => {
  const { callBuild, read, undos, row } = setup();
  const slides = makeSlides(6);
  const rev0 = read().revision;
  const req1 = {
    operationId: 'chunk-op-1',
    revision: rev0,
    chunked: true,
    offset: 0,
    maxChunkSlides: 3,
    slides,
  };
  const first = await callBuild(req1);
  const replay = await callBuild(req1);
  assert.deepEqual(replay, first);
  assert.equal(undos(), 1);
  assert.equal(row.children.length, 3);

  assert.throws(
    () =>
      callBuild({
        ...req1,
        offset: 3,
      }),
    /OPERATION_ID_CONFLICT/,
  );
  assert.throws(
    () =>
      callBuild({
        operationId: 'chunk-op-2',
        revision: rev0,
        chunked: true,
        offset: 3,
        maxChunkSlides: 3,
        slides,
      }),
    /STALE_REVISION/,
  );
  assert.equal(row.children.length, 3);

  const second = await callBuild({
    operationId: 'chunk-op-2',
    revision: first.revision,
    chunked: true,
    offset: first.nextOffset!,
    maxChunkSlides: 3,
    slides,
  });
  assert.equal(second.status, 'verified');
  assert.equal(second.nextOffset, null);
  assert.equal(undos(), 2);
  assert.equal(row.children.length, 6);
});

it('rolls back chunk 2 cleanly on boundary failure leaving chunk 1 intact', async () => {
  const { api, callBuild, read, row, undos } = setup();
  const slides = [
    ...makeSlides(3, 'c1_'),
    { key: 'c2_0', layers: [{ type: 'text', key: 'ok', text: 'OK' }] },
    { key: 'c2_1', layers: [{ type: 'rect', key: 'boom' }] },
  ];
  const c1 = await callBuild({
    operationId: 'c1',
    revision: read().revision,
    chunked: true,
    offset: 0,
    maxChunkSlides: 3,
    slides,
  });
  assert.equal(c1.status, 'verified');
  assert.equal(c1.nextOffset, 3);
  assert.equal(row.children.length, 3);
  const sigAfterC1 = read().items.map(i => i.id);

  api.createRectangle = () => {
    throw Error('factory_fail');
  };
  const c2 = await callBuild({
    operationId: 'c2',
    revision: c1.revision,
    chunked: true,
    offset: c1.nextOffset!,
    maxChunkSlides: 3,
    slides,
  });
  assert.equal(c2.status, 'rolled-back');
  assert.equal('nextOffset' in c2, false);
  assert.equal('progress' in c2, false);
  assert.equal(row.children.length, 3);
  assert.deepEqual(
    read().items.map(i => i.id),
    sigAfterC1,
  );
  assert.equal(undos(), 2);
});

it('preflights cross-target, template and later-chunk errors across 100 slides before any writes', async () => {
  const { callBuild, read, row, undos } = setup();
  const tplRes = await callBuild({
    operationId: 'seed-tpl',
    revision: read().revision,
    slides: [{ key: 'tpl', layers: [{ type: 'text', key: 'title', text: 'Base' }] }],
  });
  const tplId = row.children[0]!.id;

  const dupTargetSlides = makeSlides(100);
  dupTargetSlides[0] = {
    key: 's0',
    id: tplId,
    slots: [{ key: 'title', expected: 'Base', text: 'A' }],
  };
  dupTargetSlides[59] = {
    key: 's59',
    id: tplId,
    slots: [{ key: 'title', expected: 'Base', text: 'B' }],
  };
  assert.throws(
    () =>
      callBuild({
        operationId: 'dup-target',
        revision: tplRes.revision,
        chunked: true,
        slides: dupTargetSlides,
      }),
    /DUPLICATE_TARGET/,
  );

  const dupKeySlides = makeSlides(100);
  dupKeySlides[59] = { key: 's0', layers: [] };
  assert.throws(
    () =>
      callBuild({
        operationId: 'dup-key',
        revision: tplRes.revision,
        chunked: true,
        slides: dupKeySlides,
      }),
    /DUPLICATE_TARGET/,
  );

  const tplConflictSlides = makeSlides(100);
  tplConflictSlides[0] = {
    key: 'edit0',
    id: tplId,
    slots: [{ key: 'title', expected: 'Base', text: 'X' }],
  };
  tplConflictSlides[59] = { key: 'clone59', templateId: tplId };
  assert.throws(
    () =>
      callBuild({
        operationId: 'tpl-conflict',
        revision: tplRes.revision,
        chunked: true,
        slides: tplConflictSlides,
      }),
    /TEMPLATE_IS_EDIT_TARGET/,
  );

  const badLaterLayerSlides = makeSlides(100);
  badLaterLayerSlides[80] = {
    key: 'bad80',
    layers: [{ type: 'text', key: 'bad', text: 'x', parent: 'missing_frame' }],
  };
  assert.throws(
    () =>
      callBuild({
        operationId: 'bad-later',
        revision: tplRes.revision,
        chunked: true,
        slides: badLaterLayerSlides,
      }),
    /UNKNOWN_PARENT/,
  );

  assert.equal(undos(), 1);
  assert.equal(row.children.length, 1);
  assert.equal(read(tplId).content?.layers[0]?.text, 'Base');
});
