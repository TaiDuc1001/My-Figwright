import assert from 'node:assert/strict';

import { expandSlideLayouts, SlideBuildSchema, type BuildArgs } from '@figwright/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { prepareBuild } from '../../../src/handlers/slides-build.js';
import { createSlidesHandlers } from '../../../src/handlers/slides.js';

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
    handlers.slides_build(args) as Promise<{
      status: string;
      revision: string;
      slides?: { key: string; id: string; layers: [string, string][] }[];
      nextOffset?: number | null;
      chunk?: {
        offset: number;
        count: number;
        nextOffset: number | null;
        estimatedNodes: number;
        serializedBytes: number;
      };
      metrics?: {
        elapsedMs: number;
        serializedBytes: number;
        estimatedNodes: number;
      };
      fonts?: number;
      layers?: number;
    }>;
  return { api, handlers, read, callBuild, row, loadedFonts, decodedAssets, undos: () => undos };
}

describe('SlideBuildSchema $defs and layout expansion', () => {
  it('emits $defs.SlideBuildLayer once and references it from both layouts and slides', () => {
    const json = z.toJSONSchema(SlideBuildSchema, {
      io: 'input',
      target: 'draft-2020-12',
    }) as unknown as {
      $defs?: Record<string, unknown>;
      properties: {
        layouts: {
          additionalProperties: {
            properties: {
              layers: { items: unknown };
            };
          };
        };
        slides: {
          items: {
            properties: {
              layers: { items: unknown };
            };
          };
        };
      };
    };
    expect(Object.keys(json.$defs ?? {})).toEqual(['SlideBuildLayer']);
    expect(json.properties.layouts.additionalProperties.properties.layers.items).toEqual({
      $ref: '#/$defs/SlideBuildLayer',
    });
    expect(json.properties.slides.items.properties.layers.items).toEqual({
      $ref: '#/$defs/SlideBuildLayer',
    });
    expect(JSON.stringify(json).length).toBeLessThan(15000);
  });

  it('expands extends chains in parent-before-child order, applies textOverrides without mutation, and appends slide layers', async () => {
    const { callBuild, read, row } = setup();
    const input: BuildArgs = {
      revision: read().revision,
      operationId: 'layout-chain-1',
      layouts: {
        base: {
          layers: [
            { type: 'frame', key: 'card', x: 20, y: 20, w: 400, h: 200 },
            { type: 'text', key: 'title', parent: 'card', text: 'Default Title' },
          ],
        },
        twoCol: {
          extends: 'base',
          layers: [
            { type: 'text', key: 'subtitle', parent: 'card', text: 'Default Sub' },
            { type: 'rect', key: 'divider', x: 20, y: 240, w: 400, h: 4 },
          ],
        },
      },
      slides: [
        {
          key: 's1',
          layout: 'twoCol',
          textOverrides: { title: 'Custom Title' },
          layers: [{ type: 'text', key: 'badge', parent: 'card', text: 'New' }],
        },
        {
          key: 's2',
          layout: 'twoCol',
        },
      ],
    };
    const snapshotBefore = structuredClone(input);
    const expanded = expandSlideLayouts(input);
    assert.deepEqual(input, snapshotBefore);
    assert.equal('layouts' in expanded, false);
    assert.deepEqual(
      expanded.slides[0]!.layers!.map(l => l.key),
      ['card', 'title', 'subtitle', 'divider', 'badge'],
    );
    assert.equal((expanded.slides[0]!.layers![1] as { text: string }).text, 'Custom Title');
    assert.equal((expanded.slides[1]!.layers![1] as { text: string }).text, 'Default Title');

    const res = await callBuild(input as unknown as Record<string, unknown>);
    assert.equal(res.status, 'verified');
    assert.equal(row.children.length, 2);
    assert.deepEqual(
      res.slides![0]!.layers.map(([k]) => k),
      ['card', 'title', 'subtitle', 'divider', 'badge'],
    );
    const s1 = read(row.children[0]!.id).content!;
    const s2 = read(row.children[1]!.id).content!;
    assert.deepEqual(
      s1.layers.map(l => l.key),
      ['card', 'title', 'subtitle', 'badge', 'divider'],
    );
    assert.equal(s1.layers[1]?.text, 'Custom Title');
    assert.equal(s1.layers[3]?.parent, s1.layers[0]?.id);
    assert.equal(s2.layers[1]?.text, 'Default Title');
  });

  it('validates layout limits, missing layout, cycles, overrides, duplicates, and expanded payload at schema and prepareBuild boundaries', () => {
    const { api, read, row } = setup();
    const rev = read().revision;
    const deck = {
      signature: rev,
      nodes: new Map(),
      rows: [row as unknown as SlideRowNode],
      stale: false,
      order: [[]],
    };
    const expectRejected = (args: unknown, pattern: RegExp) => {
      const parsed = SlideBuildSchema.safeParse(args);
      assert.equal(parsed.success, false);
      assert.match(parsed.error.issues.map(i => i.message).join(' | '), pattern);
      assert.throws(() => expandSlideLayouts(args as BuildArgs), pattern);
      assert.throws(
        () => prepareBuild(api as unknown as typeof figma, deck, args as BuildArgs),
        pattern,
      );
    };

    const tooManyLayouts = Object.fromEntries(
      Array.from({ length: 33 }, (_, i) => [`l${i}`, { layers: [] }]),
    );
    expectRejected(
      {
        revision: rev,
        operationId: 'op-limit',
        layouts: tooManyLayouts,
        slides: [{ key: 's1' }],
      },
      /LAYOUT_LIMIT/,
    );

    expectRejected(
      {
        revision: rev,
        operationId: 'op-no-layout',
        slides: [{ key: 's1', textOverrides: { a: 'b' } }],
      },
      /INVALID_TEXT_OVERRIDES/,
    );

    expectRejected(
      {
        revision: rev,
        operationId: 'op-unknown-slide-layout',
        layouts: { base: { layers: [] } },
        slides: [{ key: 's1', layout: 'missing' }],
      },
      /UNKNOWN_LAYOUT/,
    );

    expectRejected(
      {
        revision: rev,
        operationId: 'op-unknown-extends',
        layouts: { child: { extends: 'missing', layers: [] } },
        slides: [{ key: 's1' }],
      },
      /UNKNOWN_LAYOUT/,
    );

    expectRejected(
      {
        revision: rev,
        operationId: 'op-cycle',
        layouts: {
          a: { extends: 'b', layers: [] },
          b: { extends: 'a', layers: [] },
        },
        slides: [{ key: 's1' }],
      },
      /LAYOUT_CYCLE/,
    );

    expectRejected(
      {
        revision: rev,
        operationId: 'op-self-cycle',
        layouts: { a: { extends: 'a', layers: [] } },
        slides: [{ key: 's1' }],
      },
      /LAYOUT_CYCLE/,
    );

    expectRejected(
      {
        revision: rev,
        operationId: 'op-dup-inherit',
        layouts: {
          p: { layers: [{ type: 'rect', key: 'bg' }] },
          c: { extends: 'p', layers: [{ type: 'rect', key: 'bg' }] },
        },
        slides: [{ key: 's1', layout: 'c' }],
      },
      /DUPLICATE_LAYER/,
    );

    expectRejected(
      {
        revision: rev,
        operationId: 'op-dup-slide-layer',
        layouts: { p: { layers: [{ type: 'rect', key: 'bg' }] } },
        slides: [{ key: 's1', layout: 'p', layers: [{ type: 'rect', key: 'bg' }] }],
      },
      /DUPLICATE_LAYER/,
    );

    expectRejected(
      {
        revision: rev,
        operationId: 'op-unknown-override',
        layouts: { p: { layers: [{ type: 'text', key: 'title', text: 'hi' }] } },
        slides: [
          {
            key: 's1',
            layout: 'p',
            textOverrides: { ownText: 'nope' },
            layers: [{ type: 'text', key: 'ownText', text: 'x' }],
          },
        ],
      },
      /UNKNOWN_OVERRIDE_KEY/,
    );

    expectRejected(
      {
        revision: rev,
        operationId: 'op-non-text-override',
        layouts: { p: { layers: [{ type: 'rect', key: 'box' }] } },
        slides: [{ key: 's1', layout: 'p', textOverrides: { box: 'nope' } }],
      },
      /INVALID_OVERRIDE_TARGET/,
    );

    const hundredA = Array.from({ length: 120 }, (_, i) => ({
      type: 'rect' as const,
      key: `a${i}`,
    }));
    const hundredB = Array.from({ length: 90 }, (_, i) => ({
      type: 'rect' as const,
      key: `b${i}`,
    }));
    expectRejected(
      {
        revision: rev,
        operationId: 'op-layer-limit',
        layouts: { p: { layers: hundredA } },
        slides: [{ key: 's1', layout: 'p', layers: hundredB }],
      },
      /LAYER_LIMIT/,
    );

    const bigText = 'x'.repeat(11000);
    const bigLayoutLayers = Array.from({ length: 10 }, (_, i) => ({
      type: 'text' as const,
      key: `t${i}`,
      text: bigText,
    }));
    expectRejected(
      {
        revision: rev,
        operationId: 'op-expanded-payload',
        chunked: true,
        layouts: { heavy: { layers: bigLayoutLayers } },
        slides: Array.from({ length: 45 }, (_, i) => ({ key: `s${i}`, layout: 'heavy' })),
      },
      /PAYLOAD_TOO_LARGE/,
    );
  });

  it('computes INVALID_RANGE, EMPTY_LIST, DUPLICATE_LAYER vs templateId, BUILD_LIMIT, and chunk bytes on expanded specs', async () => {
    const { callBuild, read, row, decodedAssets, loadedFonts, undos } = setup();

    const tplRes = await callBuild({
      revision: read().revision,
      operationId: 'seed-tpl',
      slides: [{ key: 'tpl', layers: [{ type: 'text', key: 'heading', text: 'Tpl' }] }],
    });
    const tplId = row.children[0]!.id;

    assert.throws(
      () =>
        callBuild({
          revision: tplRes.revision,
          operationId: 'dup-vs-tpl',
          layouts: { l: { layers: [{ type: 'rect', key: 'heading' }] } },
          slides: [{ key: 'c1', templateId: tplId, layout: 'l' }],
        }),
      /DUPLICATE_LAYER heading/,
    );

    assert.throws(
      () =>
        callBuild({
          revision: tplRes.revision,
          operationId: 'bad-range-override',
          layouts: {
            l: {
              layers: [
                {
                  type: 'text',
                  key: 't',
                  text: 'Long enough text',
                  runs: [{ start: 0, end: 10, size: 24 }],
                },
              ],
            },
          },
          slides: [{ key: 's1', layout: 'l', textOverrides: { t: 'Short' } }],
        }),
      /INVALID_RANGE/,
    );

    assert.throws(
      () =>
        callBuild({
          revision: tplRes.revision,
          operationId: 'empty-list-override',
          layouts: {
            l: {
              layers: [{ type: 'text', key: 't', text: 'Item 1', list: 'UNORDERED' }],
            },
          },
          slides: [{ key: 's1', layout: 'l', textOverrides: { t: '' } }],
        }),
      /EMPTY_LIST/,
    );

    const manyLayers = Array.from({ length: 20 }, (_, i) => ({
      type: 'rect',
      key: `r${i}`,
    }));
    assert.throws(
      () =>
        callBuild({
          revision: tplRes.revision,
          operationId: 'build-limit-expanded',
          layouts: { dense: { layers: manyLayers } },
          slides: Array.from({ length: 26 }, (_, i) => ({ key: `s${i}`, layout: 'dense' })),
        }),
      /BUILD_LIMIT/,
    );

    decodedAssets.length = 0;
    loadedFonts.length = 0;
    const layoutDef = {
      layers: [
        {
          type: 'text' as const,
          key: 'h',
          text: 'Default',
          font: { family: 'LayoutFont', style: 'Bold' },
        },
        { type: 'media' as const, key: 'img', asset: 'logo' },
      ],
    };
    const assets = [{ key: 'logo', type: 'image' as const, data: 'QUJD' }];
    const chunkReq = {
      revision: tplRes.revision,
      operationId: 'chunk-layout-preview',
      chunked: true,
      preview: true,
      maxChunkSlides: 1,
      assets,
      layouts: { card: layoutDef },
      slides: [
        { key: 's0', layout: 'card', textOverrides: { h: 'One' } },
        { key: 's1', layout: 'card', textOverrides: { h: 'Two' } },
      ],
    };
    const expandedFirstSlide = expandSlideLayouts(chunkReq as unknown as BuildArgs).slides[0]!;
    const expectedBytes =
      JSON.stringify([expandedFirstSlide]).length + JSON.stringify(assets[0]).length;

    const preview = await callBuild(chunkReq);
    assert.equal(preview.status, 'preview');
    assert.equal(preview.layers, 2);
    assert.equal(preview.fonts, 1);
    assert.equal(preview.chunk?.estimatedNodes, 2);
    assert.equal(preview.chunk?.serializedBytes, expectedBytes);
    assert.equal(decodedAssets.length, 0);
    assert.equal(loadedFonts.length, 0);

    const buildReq = { ...chunkReq, preview: false, operationId: 'chunk-layout-run' };
    const built = await callBuild(buildReq);
    assert.equal(built.status, 'verified');
    assert.equal(built.nextOffset, 1);
    assert.equal(built.metrics?.serializedBytes, expectedBytes);
    assert.deepEqual(decodedAssets, ['QUJD']);
    assert.deepEqual(loadedFonts, ['LayoutFont:Bold']);

    const replay = await callBuild(buildReq);
    assert.deepEqual(replay, built);
    assert.equal(undos(), 2);

    assert.throws(
      () =>
        callBuild({
          ...buildReq,
          slides: [
            { key: 's0', layout: 'card', textOverrides: { h: 'Changed' } },
            { key: 's1', layout: 'card', textOverrides: { h: 'Two' } },
          ],
        }),
      /OPERATION_ID_CONFLICT/,
    );
  });
});
