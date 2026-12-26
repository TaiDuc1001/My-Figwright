import assert from 'node:assert/strict';

import { it } from 'vitest';

import { tableInk } from '../../src/handlers/slide-layers.js';
import { createSlidesHandlers } from '../../src/handlers/slides.js';

function setup() {
  let seq = 0,
    loaded = 0,
    undos = 0;
  const row = { id: 'r', name: 'Intro', type: 'SLIDE_ROW', children: [] as SlideNode[] };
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
        list.splice(
          list.findIndex(c => c.id === n.id),
          1,
        );
      },
    };
    return n;
  };
  const cloneTree = (src: any, parent: any = null) => {
    const copy = layer(src.type);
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
    const k = src.getPluginData('myFigwrightKey');
    if (k) copy.setPluginData('myFigwrightKey', k);
    for (const ch of src.children ?? [])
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
        const copy = Object.assign(cloneTree(slide), {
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
    loadFontAsync: async () => {
      loaded++;
    },
  };
  const handlers = createSlidesHandlers(api as unknown as typeof figma, fn => args => {
    undos++;
    return fn(args);
  });
  const read = (contentId?: string) => handlers.slides_read({ contentId });
  const build = (slides: unknown[], options = {}) =>
    handlers.slides_build({
      operationId: 'op' + ++seq,
      revision: read().revision,
      slides,
      ...options,
    }) as Promise<{
      status: string;
      reason?: string;
      fonts: number;
      slides?: { key: string; id: string; layers: [string, string][] }[];
    }>;
  return { api, read, build, row, counts: () => ({ loaded, undos }) };
}

const title = { type: 'text', key: 'title', text: 'Initial', x: 10, y: 20 };
it('builds from an empty deck, loads fonts once and targets only one slide', async () => {
  const { build, read, counts, row } = setup();
  const slides = [
    { key: 'a', layers: [title] },
    { key: 'b', layers: [title] },
  ];
  assert.equal((await build(slides, { preview: true })).fonts, 1);
  assert.deepEqual(counts(), { loaded: 0, undos: 0 });
  assert.equal((await build(slides)).status, 'verified');
  assert.deepEqual(counts(), { loaded: 1, undos: 1 });
  const [a, b] = row.children;
  const first = read(a!.id).content!;
  assert.deepEqual(first.layers[0]?.box, [10, 20, 100, 100]);
  const slot = { key: 'title', expected: 'Initial', text: 'Changed' };
  assert.equal((await build([{ key: 'update', id: b!.id, slots: [slot] }])).status, 'verified');
  assert.deepEqual(read(a!.id).content, first);
  assert.equal(read(b!.id).content!.layers[0]?.text, 'Changed');
  assert.throws(() => build([{ key: 'again', id: b!.id, slots: [slot] }]), /TEXT_CONFLICT/);
});
it('validates later layers before creating anything', () => {
  const { build, counts, row } = setup();
  for (const layer of [
    { ...title, parent: 'absent' },
    { ...title, runs: [{ start: 1, end: 50 }] },
    { type: 'table', key: 't', cells: [['a'], ['b', 'c']] },
    { type: 'media', key: 'm', asset: 'missing' },
    { ...title, rotation: 90 },
  ]) {
    assert.throws(() => build([{ key: 'ok' }, { key: 'bad', layers: [layer] }]));
  }
  assert.equal(row.children.length, 0);
  assert.deepEqual(counts(), { loaded: 0, undos: 0 });
});
it('does not overwrite text edited while waiting for fonts', async () => {
  const { api, build, row } = setup();
  await build([{ key: 'a', layers: [title] }]);
  const a = row.children[0]!;
  api.loadFontAsync = async () => {
    (a.children[0] as TextNode).characters = 'User edit';
  };
  const result = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(result.status, 'rejected');
  assert.equal((a.children[0] as TextNode).characters, 'User edit');
});
it('reverts a slot and removes new nodes after a factory fails', async () => {
  const { api, build, row, read } = setup();
  await build([{ key: 'a', layers: [title] }]);
  const a = row.children[0]!;
  const before = read(a.id).content;
  api.createRectangle = () => {
    throw Error('unavailable');
  };
  const result = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
    { key: 'b', layers: [title, { key: 'box', type: 'rect' }] },
  ]);
  assert.equal(result.status, 'rolled-back');
  assert.equal(row.children.length, 1);
  assert.deepEqual(read(a.id).content, before);
});
it('rejects missing fonts before writing and refuses external SVG content', async () => {
  const { api, build, row } = setup();
  api.loadFontAsync = async () => {
    throw Error('absent');
  };
  assert.equal((await build([{ key: 'a', layers: [title] }])).status, 'rejected');
  assert.throws(
    () =>
      build([{ key: 'b' }], {
        assets: [
          { key: 'logo', type: 'svg', svg: '<svg><image href="https://example.com"/></svg>' },
        ],
      }),
    /UNSUPPORTED_SVG/,
  );
  assert.equal(row.children.length, 0);
});
it('selects readable table text per cell background', () => {
  assert.equal(tableInk('#FFFFFF', '#F3F6FE'), '#000000');
  assert.equal(tableInk('#101E32', '#152031'), '#FFFFFF');
  assert.equal(tableInk('#FFFFFF', '#152031'), '#152031');
});
it('exports editable Design data, reports skipped objects and rebuilds without an image', async () => {
  const { api, build, row } = setup();
  const frame = {
    type: 'FRAME',
    id: 'f',
    parent: { type: 'PAGE' },
    visible: true,
    opacity: 1,
    x: 100,
    y: 50,
    width: 400,
    height: 300,
    rotation: 0,
    fills: [],
    effects: [],
    strokes: [],
    clipsContent: true,
    layoutMode: 'NONE',
  };
  const rect = {
    ...frame,
    type: 'RECTANGLE',
    id: 'box',
    x: 20,
    y: 10,
    width: 60,
    height: 50,
    fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }],
  };
  const source = {
    editorType: 'figma',
    getNodeByIdAsync: async () => ({ ...frame, children: [rect, { type: 'INSTANCE', id: 'i' }] }),
  };
  const h = createSlidesHandlers(source as unknown as typeof figma, fn => fn);
  const result = await h.slides_source({ frameId: 'f' });
  assert.deepEqual(result.unsupported, ['i INSTANCE']);
  assert.equal(result.slide.layers[1]?.type, 'rect');
  assert.equal((await build([result.slide])).status, 'verified');
  assert.equal(row.children[0]?.children[0]?.type, 'FRAME');
  assert.equal(api.editorType, 'slides');
});
it('rejects concurrent restyling and missing fonts during font loading without mutating', async () => {
  const { api, build, row } = setup();
  await build([{ key: 'a', layers: [title] }]);
  const a = row.children[0]!;
  const node = a.children[0] as unknown as {
    characters: string;
    fills: Paint[];
    fontSize: number;
    hasMissingFont: boolean;
    getStyledTextSegments: () => unknown[];
  };
  api.loadFontAsync = async () => {
    node.fills = [{ type: 'SOLID', color: { r: 0.9, g: 0.1, b: 0.1 } }];
  };
  const fillConflict = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(fillConflict.status, 'rejected');
  assert.equal(fillConflict.reason, 'SLOT_STYLE_CHANGED');
  assert.equal(node.characters, 'Initial');

  api.loadFontAsync = async () => {
    node.fontSize = 48;
  };
  const sizeConflict = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(sizeConflict.status, 'rejected');
  assert.equal(sizeConflict.reason, 'SLOT_STYLE_CHANGED');
  assert.equal(node.characters, 'Initial');

  api.loadFontAsync = async () => {
    node.getStyledTextSegments = () => [{ characters: 'Ini' }, { characters: 'tial' }];
  };
  const mixedConflict = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(mixedConflict.status, 'rejected');
  assert.equal(mixedConflict.reason, 'MIXED_SLOT_STYLE');
  assert.equal(node.characters, 'Initial');
  node.getStyledTextSegments = () => [{}];

  api.loadFontAsync = async () => {
    node.hasMissingFont = true;
  };
  const missingConflict = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(missingConflict.status, 'rejected');
  assert.equal(missingConflict.reason, 'MISSING_FONT');
  assert.equal(node.characters, 'Initial');
});
it('rejects concurrent locking of a slot, ancestor frame, or slide before mutations', async () => {
  const { api, build, row } = setup();
  await build([
    {
      key: 'a',
      layers: [
        { type: 'frame', key: 'card' },
        { ...title, parent: 'card' },
      ],
    },
  ]);
  const a = row.children[0]!;
  const card = a.children[0] as FrameNode;
  const node = card.children[0] as TextNode;

  api.loadFontAsync = async () => {
    node.locked = true;
  };
  const slotLocked = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(slotLocked.status, 'rejected');
  assert.equal(slotLocked.reason, 'LOCKED_SLOT');
  assert.equal(node.characters, 'Initial');
  node.locked = false;

  api.loadFontAsync = async () => {
    card.locked = true;
  };
  const frameLocked = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(frameLocked.status, 'rejected');
  assert.equal(frameLocked.reason, 'LOCKED_SLOT');
  assert.equal(node.characters, 'Initial');
  card.locked = false;

  api.loadFontAsync = async () => {
    a.locked = true;
  };
  const slideLocked = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(slideLocked.status, 'rejected');
  assert.equal(slideLocked.reason, 'LOCKED_SLIDE');
  assert.equal(node.characters, 'Initial');
});
it('rejects reparenting, target replacement and slide removal during font loading', async () => {
  const { api, build, row } = setup();
  await build([
    {
      key: 'a',
      layers: [
        { type: 'frame', key: 'card' },
        { type: 'frame', key: 'other' },
        { ...title, parent: 'card' },
      ],
    },
  ]);
  const a = row.children[0]!;
  const card = a.children[0] as FrameNode;
  const other = a.children[1] as FrameNode;
  const node = card.children[0] as TextNode;

  api.loadFontAsync = async () => {
    other.appendChild(node);
  };
  const reparented = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(reparented.status, 'rejected');
  assert.equal(reparented.reason, 'REPARENTED_SLOT');
  assert.equal(node.characters, 'Initial');

  api.loadFontAsync = async () => {
    node.remove();
    const replacement = api.createText() as unknown as TextNode;
    replacement.name = 'title';
    replacement.setPluginData('myFigwrightKey', 'title');
    replacement.characters = 'Initial';
    replacement.fontName = { family: 'Inter', style: 'Regular' };
    replacement.fontSize = 32;
    other.appendChild(replacement);
  };
  const staleIdentity = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(staleIdentity.status, 'rejected');
  assert.equal(staleIdentity.reason, 'STALE_TARGET');

  api.loadFontAsync = async () => {
    row.children.splice(0, 1);
  };
  const movedSlide = await build([
    { key: 'a', id: a.id, slots: [{ key: 'title', expected: 'Initial', text: 'New' }] },
  ]);
  assert.equal(movedSlide.status, 'rejected');
  assert.equal(movedSlide.reason, 'STALE_TARGET');
});
it('maps template clone slots accurately and preserves user overrides', async () => {
  const { build, read, row } = setup();
  await build([
    {
      key: 'tpl',
      background: '#101E32',
      layers: [
        { type: 'frame', key: 'card', x: 40, y: 60, w: 500, h: 300 },
        {
          type: 'text',
          parent: 'card',
          key: 'heading',
          text: 'Template Title',
          x: 24,
          y: 16,
          size: 40,
          fill: '#F3F6FE',
        },
        {
          type: 'text',
          parent: 'card',
          key: 'caption',
          text: 'Keep Me',
          x: 24,
          y: 90,
          size: 20,
          fill: '#9FB3C8',
        },
      ],
    },
  ]);
  const tpl = row.children[0]!;
  const card = tpl.children[0] as FrameNode;
  const heading = card.children[0] as TextNode;
  heading.x = 77;
  heading.y = 33;
  heading.fontSize = 54;
  const caption = card.children[1] as TextNode;
  caption.x = 88;
  const cloned = await build([
    {
      key: 'copy',
      templateId: tpl.id,
      slots: [{ key: heading.id, text: 'Updated Clone Title' }],
    },
  ]);
  assert.equal(cloned.status, 'verified');
  assert.equal(row.children.length, 2);
  const copy = row.children[1]!;
  const copyCard = copy.children[0] as FrameNode;
  const copyHeading = copyCard.children[0] as TextNode;
  const copyCaption = copyCard.children[1] as TextNode;
  assert.equal(copyHeading.characters, 'Updated Clone Title');
  assert.equal(copyHeading.x, 77);
  assert.equal(copyHeading.y, 33);
  assert.equal(copyHeading.fontSize, 54);
  assert.equal(copyCaption.characters, 'Keep Me');
  assert.equal(copyCaption.x, 88);
  assert.equal(heading.characters, 'Template Title');
  assert.equal(
    read(copy.id).content?.layers.find(l => l.key === 'heading')?.text,
    'Updated Clone Title',
  );
});
