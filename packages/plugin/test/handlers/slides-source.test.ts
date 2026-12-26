import assert from 'node:assert/strict';

import { SlideBuildSchema } from '@figwright/shared';
import { it } from 'vitest';

import { createSlidesSourceHandler } from '../../src/handlers/slides-source.js';

const baseFrame = (overrides: Record<string, unknown> = {}) => ({
  type: 'FRAME',
  id: 'f1',
  parent: { type: 'PAGE' },
  visible: true,
  opacity: 1,
  x: 100,
  y: 50,
  width: 800,
  height: 600,
  rotation: 0,
  isMask: false,
  fills: [],
  effects: [],
  strokes: [],
  clipsContent: true,
  layoutMode: 'NONE',
  children: [],
  ...overrides,
});

it('rejects non-design editors and non-top-level frames', async () => {
  const slidesHandler = createSlidesSourceHandler({
    editorType: 'slides',
  } as unknown as typeof figma);
  await assert.rejects(() => slidesHandler({ frameId: 'f1' }), /OPEN_DESIGN_SOURCE/);

  const nestedHandler = createSlidesSourceHandler({
    editorType: 'figma',
    getNodeByIdAsync: async () => baseFrame({ parent: { type: 'FRAME' } }),
  } as unknown as typeof figma);
  await assert.rejects(() => nestedHandler({ frameId: 'f1' }), /EXPECTED_TOP_LEVEL_FRAME/);
});

it('transfers auto-layout frames, strokes, drop shadows, groups and approximates gradients', async () => {
  const card = baseFrame({
    id: 'card',
    parent: { type: 'FRAME' },
    x: 40,
    y: 30,
    width: 400,
    height: 220,
    layoutMode: 'VERTICAL',
    itemSpacing: 16,
    paddingTop: 20,
    paddingRight: 20,
    paddingBottom: 20,
    paddingLeft: 20,
    cornerRadius: 12,
    layoutWrap: 'WRAP',
    clipsContent: false,
    fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0.1, g: 0.2, b: 0.3 } }],
    strokes: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0.5, g: 0.6, b: 0.7 } }],
    strokeWeight: 2,
    strokeAlign: 'INSIDE',
    effects: [
      {
        type: 'DROP_SHADOW',
        visible: true,
        color: { r: 0, g: 0, b: 0, a: 0.25 },
        offset: { x: 0, y: 8 },
        radius: 16,
        spread: 4,
      },
      { type: 'LAYER_BLUR', visible: true, radius: 6 },
    ],
    children: [
      {
        type: 'GROUP',
        id: 'grp',
        visible: true,
        opacity: 0.9,
        x: 50,
        y: 60,
        width: 120,
        height: 40,
        rotation: 0,
        isMask: false,
        effects: [],
        children: [
          {
            type: 'RECTANGLE',
            id: 'badge',
            visible: true,
            opacity: 1,
            x: 62,
            y: 68,
            width: 80,
            height: 24,
            rotation: 0,
            isMask: false,
            cornerRadius: 6,
            fills: [
              {
                type: 'GRADIENT_LINEAR',
                visible: true,
                opacity: 1,
                gradientStops: [{ position: 0, color: { r: 0.2, g: 0.4, b: 0.8, a: 1 } }],
              },
            ],
            strokes: [],
            effects: [],
          },
        ],
      },
    ],
  });

  const handler = createSlidesSourceHandler({
    editorType: 'figma',
    getNodeByIdAsync: async () => baseFrame({ children: [card] }),
  } as unknown as typeof figma);
  const res = await handler({ frameId: 'f1' });
  SlideBuildSchema.parse({ operationId: 'chk', revision: 'chk', slides: [res.slide] });
  assert.equal(res.geometry, 'mixed');
  assert.deepEqual(res.unsupported, []);

  const cardLayer = res.slide.layers[1] as Extract<
    (typeof res.slide.layers)[number],
    { type: 'frame' }
  >;
  assert.equal(cardLayer.type, 'frame');
  assert.equal(cardLayer.layout, 'VERTICAL');
  assert.equal(cardLayer.gap, 16);
  assert.equal(cardLayer.padding, 20);
  assert.equal(cardLayer.radius, 12);
  assert.equal(cardLayer.stroke, '#8099b3');
  assert.equal(cardLayer.weight, 2);
  assert.deepEqual(cardLayer.shadow, { color: '#000000', blur: 16, x: 0, y: 8, alpha: 0.25 });

  const groupLayer = res.slide.layers[2]!;
  assert.equal(groupLayer.type, 'frame');
  assert.equal(groupLayer.x, 50);
  assert.equal(groupLayer.y, 60);

  const badgeLayer = res.slide.layers[3]!;
  assert.equal(badgeLayer.type, 'rect');
  assert.equal(badgeLayer.parent, groupLayer.key);
  assert.equal(badgeLayer.x, 12);
  assert.equal(badgeLayer.y, 8);
  assert.equal(badgeLayer.fill, '#3366cc');

  assert.ok(res.omitted.includes('card LAYER_BLUR effect'));
  assert.ok(res.omitted.includes('card shadow spread'));
  assert.ok(res.omitted.includes('card strokeAlign=INSIDE'));
  assert.ok(res.omitted.includes('card layoutWrap=WRAP'));
  assert.ok(res.omitted.includes('card clipsContent=false'));
  assert.ok(res.approximated.includes('grp group -> frame'));
  assert.ok(res.approximated.includes('badge GRADIENT_LINEAR -> solid stop'));
});

it('preserves supported rich text runs and list formatting while reporting omitted properties', async () => {
  const interReg = { family: 'Inter', style: 'Regular' };
  const interBold = { family: 'Inter', style: 'Bold' };
  const ink = [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0.1, g: 0.1, b: 0.1 } }];
  const accent = [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0.2, g: 0.5, b: 0.9 } }];
  const richText = {
    type: 'TEXT',
    id: 't1',
    visible: true,
    opacity: 1,
    x: 20,
    y: 20,
    width: 500,
    height: 120,
    rotation: 0,
    isMask: false,
    characters: 'First bullet item\nSecond bullet item',
    fontName: Symbol('mixed'),
    fontSize: Symbol('mixed'),
    fills: Symbol('mixed'),
    strokes: [],
    effects: [],
    textAlignHorizontal: 'JUSTIFIED',
    textAlignVertical: 'CENTER',
    lineHeight: { unit: 'PIXELS', value: 28 },
    letterSpacing: { unit: 'PERCENT', value: 2 },
    getStyledTextSegments: () => [
      {
        start: 0,
        end: 5,
        fontName: interBold,
        fontSize: 28,
        fills: accent,
        textDecoration: 'UNDERLINE',
        textCase: 'UPPER',
        hyperlink: { type: 'URL', value: 'https://example.com' },
        listOptions: { type: 'UNORDERED' },
      },
      {
        start: 5,
        end: 36,
        fontName: interReg,
        fontSize: 24,
        fills: ink,
        textDecoration: 'NONE',
        textCase: 'ORIGINAL',
        hyperlink: null,
        listOptions: { type: 'UNORDERED' },
      },
    ],
  };

  const handler = createSlidesSourceHandler({
    editorType: 'figma',
    getNodeByIdAsync: async () => baseFrame({ children: [richText] }),
  } as unknown as typeof figma);
  const res = await handler({ frameId: 'f1' });
  SlideBuildSchema.parse({ operationId: 'chk', revision: 'chk', slides: [res.slide] });
  const textLayer = res.slide.layers[1] as Extract<
    (typeof res.slide.layers)[number],
    { type: 'text' }
  >;
  assert.equal(textLayer.type, 'text');
  assert.equal(textLayer.align, 'LEFT');
  assert.equal(textLayer.list, 'UNORDERED');
  assert.deepEqual(textLayer.font, interReg);
  assert.equal(textLayer.size, 24);
  assert.equal(textLayer.fill, '#1a1a1a');
  assert.deepEqual(textLayer.runs, [
    { start: 0, end: 5, font: interBold, size: 28, fill: '#3380e6' },
  ]);
  assert.ok(res.approximated.includes('t1 textAlignHorizontal=JUSTIFIED -> LEFT'));
  assert.ok(res.omitted.includes('t1 textAlignVertical=CENTER'));
  assert.ok(res.omitted.includes('t1 lineHeight'));
  assert.ok(res.omitted.includes('t1 letterSpacing'));
  assert.ok(res.omitted.includes('t1 textDecoration=UNDERLINE'));
  assert.ok(res.omitted.includes('t1 textCase=UPPER'));
  assert.ok(res.omitted.includes('t1 hyperlink'));
});

it('never rasterizes or flattens interactive and unsupported objects', async () => {
  let calledForbidden = false;
  const guard = () => {
    calledForbidden = true;
    throw Error('MUST_NOT_RASTERIZE_OR_FLATTEN');
  };
  const interactive = (type: string, id: string) => ({
    type,
    id,
    visible: true,
    opacity: 1,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
    isMask: false,
    exportAsync: guard,
    children: [{ type: 'TEXT', id: id + '_child' }],
  });
  const handler = createSlidesSourceHandler({
    editorType: 'figma',
    flatten: guard,
    getNodeByIdAsync: async () =>
      baseFrame({
        exportAsync: guard,
        children: [
          interactive('INSTANCE', 'inst1'),
          interactive('WIDGET', 'wid1'),
          interactive('EMBED', 'emb1'),
          interactive('TABLE', 'tbl1'),
          {
            type: 'RECTANGLE',
            id: 'rot1',
            visible: true,
            rotation: 15,
            x: 0,
            y: 0,
            width: 10,
            height: 10,
          },
          {
            type: 'RECTANGLE',
            id: 'hid1',
            visible: false,
            rotation: 0,
            x: 0,
            y: 0,
            width: 10,
            height: 10,
          },
        ],
      }),
  } as unknown as typeof figma);
  const res = await handler({ frameId: 'f1' });
  assert.equal(calledForbidden, false);
  assert.equal(res.slide.layers.length, 1);
  assert.deepEqual(res.unsupported, [
    'inst1 INSTANCE',
    'wid1 WIDGET',
    'emb1 EMBED',
    'tbl1 TABLE',
    'rot1 rotation',
    'hid1 hidden',
  ]);
});

it('enforces strict layer count and serialized payload size limits', async () => {
  const many = Array.from({ length: 201 }, (_, i) => ({
    type: 'RECTANGLE',
    id: 'r' + i,
    visible: true,
    opacity: 1,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    rotation: 0,
    isMask: false,
    fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 1, g: 0, b: 0 } }],
    strokes: [],
    effects: [],
  }));
  const overCount = createSlidesSourceHandler({
    editorType: 'figma',
    getNodeByIdAsync: async () => baseFrame({ children: many }),
  } as unknown as typeof figma);
  await assert.rejects(() => overCount({ frameId: 'f1' }), /SOURCE_LAYER_LIMIT/);

  const hugeVectors = Array.from({ length: 6 }, (_, i) => ({
    type: 'VECTOR',
    id: 'v' + i,
    visible: true,
    opacity: 1,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
    isMask: false,
    fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0, g: 0, b: 0 } }],
    strokes: [],
    effects: [],
    vectorPaths: [{ windingRule: 'NONZERO', data: 'M 0 0 ' + 'L 1 1 '.repeat(3500) }],
  }));
  const overSize = createSlidesSourceHandler({
    editorType: 'figma',
    getNodeByIdAsync: async () => baseFrame({ children: hugeVectors }),
  } as unknown as typeof figma);
  await assert.rejects(() => overSize({ frameId: 'f1' }), /SOURCE_TOO_LARGE/);
});
