import type { BuildArgs, SlideLayer } from '@figwright/shared';

import { placeResolvedNode } from './place.js';

export const regular = { family: 'Inter', style: 'Regular' };
export const rgb = (hex: string) => ({
  r: parseInt(hex.slice(1, 3), 16) / 255,
  g: parseInt(hex.slice(3, 5), 16) / 255,
  b: parseInt(hex.slice(5), 16) / 255,
});
export const solid = (hex: string): SolidPaint => ({ type: 'SOLID', color: rgb(hex) });
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
function luminance(hex: string) {
  const { r, g, b } = rgb(hex);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}
export function tableInk(background: string, preferred: string) {
  const base = luminance(background) + 0.05;
  const value = luminance(preferred) + 0.05;
  if (Math.max(base, value) / Math.min(base, value) >= 4.5) return preferred;
  return base / 0.05 > 1.05 / base ? '#000000' : '#FFFFFF';
}
export type Assets = Map<string, { type: 'svg' | 'image' | 'video' | 'gif'; value: string }>;
type Theme = BuildArgs['theme'];
type Parent = SlideNode | FrameNode;
export function renderLayer(
  api: typeof figma,
  parent: Parent,
  l: SlideLayer,
  theme: Theme,
  assets: Assets,
  created: SceneNode[],
): SceneNode {
  const attach = <T extends SceneNode>(container: Parent, node: T): T => {
    created.push(node);
    placeResolvedNode(container, node, 'slides_build');
    return node;
  };
  const asset = l.type === 'media' ? assets.get(l.asset) : undefined;
  if (asset?.type === 'gif') {
    const media = attach(
      parent,
      (api as typeof api & { createGif: (hash: string) => MediaNode }).createGif(asset.value),
    );
    media.name = l.key;
    media.setPluginData('myFigwrightKey', l.key);
    if (l.w || l.h) media.resize(l.w ?? media.width, l.h ?? media.height);
    if (parent.type === 'SLIDE' || parent.layoutMode === 'NONE') {
      media.x = l.x ?? 0;
      media.y = l.y ?? 0;
    }
    return media;
  }
  const node = attach(
    parent,
    l.type === 'text'
      ? api.createText()
      : l.type === 'ellipse'
        ? api.createEllipse()
        : l.type === 'frame' || l.type === 'table'
          ? api.createFrame()
          : l.type === 'vector'
            ? api.createVector()
            : asset?.type === 'svg'
              ? api.createNodeFromSvg(asset.value)
              : api.createRectangle(),
  );
  const ink = theme?.ink ?? '#152031';
  if (l.type === 'text' && node.type === 'TEXT') {
    node.fontName = l.font ?? theme?.font ?? regular;
    node.fontSize = l.size ?? theme?.size ?? 32;
    node.characters = l.text;
    node.textAlignHorizontal = l.align ?? 'LEFT';
    node.fills = [solid(l.fill ?? ink)];
    if (l.list) node.setRangeListOptions(0, l.text.length, { type: l.list });
    for (const run of l.runs ?? []) {
      if (run.font) node.setRangeFontName(run.start, run.end, run.font);
      if (run.size) node.setRangeFontSize(run.start, run.end, run.size);
      if (run.fill) node.setRangeFills(run.start, run.end, [solid(run.fill)]);
    }
    if (l.w || l.h) {
      node.textAutoResize = 'NONE';
      node.resize(l.w ?? Math.max(1, node.width), l.h ?? Math.max(1, node.height));
      if (!l.h) node.textAutoResize = 'HEIGHT';
    }
  } else {
    if (l.type === 'vector' && node.type === 'VECTOR')
      node.vectorPaths = [{ windingRule: 'NONZERO', data: l.path }];
    if (l.type === 'vector' && !l.stroke) node.strokes = [];
    if (asset && l.type === 'media') {
      const scaleMode = l.fit ?? 'FIT';
      if (asset.type === 'image')
        node.fills = [{ type: 'IMAGE', scaleMode, imageHash: asset.value }];
      if (asset.type === 'video')
        node.fills = [{ type: 'VIDEO', scaleMode, videoHash: asset.value }];
    } else
      node.fills = l.fill
        ? [solid(l.fill)]
        : l.type === 'frame' || l.type === 'table'
          ? []
          : [solid(theme?.accent ?? '#4361EE')];
    if ('stroke' in l && l.stroke) {
      node.strokes = [solid(l.stroke)];
      node.strokeWeight = l.weight ?? 1;
    }
    if ('radius' in l && l.radius !== undefined && 'cornerRadius' in node)
      node.cornerRadius = l.radius;
    if (l.w || l.h) node.resize(l.w ?? Math.max(1, node.width), l.h ?? Math.max(1, node.height));
    if (l.type === 'frame' && node.type === 'FRAME' && l.layout) {
      node.layoutMode = l.layout;
      node.itemSpacing = l.gap ?? 0;
      node.paddingTop = node.paddingBottom = node.paddingLeft = node.paddingRight = l.padding ?? 0;
      node.primaryAxisSizingMode = (l.layout === 'HORIZONTAL' ? l.w : l.h) ? 'FIXED' : 'AUTO';
      node.counterAxisSizingMode = (l.layout === 'HORIZONTAL' ? l.h : l.w) ? 'FIXED' : 'AUTO';
    }
    if (l.type === 'table' && node.type === 'FRAME') {
      const cw = (l.w ?? 960) / l.cells[0]!.length,
        ch = (l.h ?? l.cells.length * 60) / l.cells.length;
      node.resize(cw * l.cells[0]!.length, ch * l.cells.length);
      l.cells.forEach((row, r) =>
        row.forEach((value, c) => {
          const cell = attach(node, api.createFrame());
          cell.name = 'Cell ' + (r + 1) + '-' + (c + 1);
          cell.resize(cw, ch);
          cell.x = c * cw;
          cell.y = r * ch;
          const background = r === 0 ? (theme?.accent ?? '#25395A') : (l.fill ?? '#FFFFFF');
          cell.fills = [solid(background)];
          cell.strokes = [solid('#DCE1EB')];
          const label = attach(cell, api.createText());
          label.fontName = l.font ?? theme?.font ?? regular;
          label.fontSize = l.size ?? 22;
          label.characters = value;
          label.fills = [solid(tableInk(background, r === 0 ? '#FFFFFF' : ink))];
          const cellKey = l.key + '_' + r + '_' + c;
          label.name = cellKey;
          label.setPluginData('myFigwrightKey', cellKey);
          label.textAutoResize = 'NONE';
          label.resize(Math.max(1, cw - 20), Math.max(1, ch - 8));
          label.textAlignVertical = 'CENTER';
          label.x = 10;
          label.y = 4;
        }),
      );
    }
  }
  node.name = l.key;
  node.setPluginData('myFigwrightKey', l.key);
  if (l.opacity !== undefined) node.opacity = l.opacity;
  if (l.shadow) {
    const s = l.shadow;
    node.effects = [
      {
        type: 'DROP_SHADOW',
        color: { ...rgb(s.color), a: s.alpha },
        offset: { x: s.x, y: s.y },
        radius: s.blur,
        visible: true,
        blendMode: 'NORMAL',
      },
    ];
  }
  if (parent.type === 'SLIDE' || parent.layoutMode === 'NONE') {
    node.x = l.x ?? 0;
    node.y = l.y ?? 0;
  }
  return node;
}

export type ContentField = 'key' | 'text' | 'box' | 'parent';

export type ReadContentOptions = {
  compact?: boolean | undefined;
  contentFields?: readonly ContentField[] | undefined;
};

export type ReadContentLayer = {
  id: string;
  key?: string;
  type: SceneNode['type'];
  parent?: string | undefined;
  box?: number[];
  text?: string;
  length?: number;
};

export type ReadContentResult = {
  id: string;
  width: number;
  height: number;
  layers: ReadContentLayer[];
  total: number;
  nextLayerOffset: number | null;
};

export type ContentCursor = {
  slideIndex: number;
  layerOffset: number;
};

export type SlideLayerSource = {
  slide: SlideNode;
  nodes: readonly SceneNode[];
};

const CONTENT_FIELD_SET = new Set<string>(['key', 'text', 'box', 'parent']);
const DEFAULT_CONTENT_FIELDS: readonly ContentField[] = ['key', 'text', 'box', 'parent'];
const MAX_CONTENT_LAYERS = 60;
const DEFAULT_TEXT_CAP = 1000;
const COMPACT_TEXT_CAP = 240;
export const MAX_CONTENT_BYTES = 32768;

export function validateContentFields(fields: unknown): ContentField[] | undefined {
  if (fields === undefined) return undefined;
  if (!Array.isArray(fields) || fields.length === 0) throw Error('INVALID_CONTENT_FIELDS');
  const out: ContentField[] = [];
  const seen = new Set<string>();
  for (const field of fields) {
    if (typeof field !== 'string' || !CONTENT_FIELD_SET.has(field)) {
      throw Error('INVALID_CONTENT_FIELDS');
    }
    if (!seen.has(field)) {
      seen.add(field);
      out.push(field as ContentField);
    }
  }
  return out;
}

export function utf8Bytes(s: string): number {
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

export function inspectLayers(slide: SlideNode) {
  const nodes: SceneNode[] = [];
  const visit = (p: SlideNode | FrameNode | GroupNode) => {
    for (const n of p.children) {
      if (nodes.length >= 5000) throw Error('LAYER_LIMIT');
      nodes.push(n);
      if (n.type === 'FRAME' || n.type === 'GROUP') visit(n);
    }
  };
  visit(slide);
  return nodes;
}
export const layerKey = (n: SceneNode) => n.getPluginData('myFigwrightKey') || n.name;
function resolveLayerFormat(options?: ReadContentOptions) {
  const compact = options?.compact ?? false;
  const validated = validateContentFields(options?.contentFields);
  const active = new Set<ContentField>(validated ?? DEFAULT_CONTENT_FIELDS);
  return {
    includeKey: active.has('key'),
    includeParent: active.has('parent'),
    includeBox: active.has('box'),
    includeText: active.has('text'),
    textCap: compact ? COMPACT_TEXT_CAP : DEFAULT_TEXT_CAP,
  };
}
function formatContentLayer(
  n: SceneNode,
  format: ReturnType<typeof resolveLayerFormat>,
): ReadContentLayer {
  return {
    id: n.id,
    ...(format.includeKey ? { key: layerKey(n).slice(0, 128) } : {}),
    type: n.type,
    ...(format.includeParent ? { parent: n.parent?.id } : {}),
    ...(format.includeBox ? { box: [n.x, n.y, n.width, n.height].map(Math.round) } : {}),
    ...(format.includeText && n.type === 'TEXT'
      ? { text: n.characters.slice(0, format.textCap), length: n.characters.length }
      : {}),
  };
}
export function readContentFromNodes(
  slide: SlideNode,
  nodes: SceneNode[],
  offset: number,
  options?: ReadContentOptions,
): ReadContentResult {
  const format = resolveLayerFormat(options);
  const sliceEnd = Math.min(nodes.length, offset + MAX_CONTENT_LAYERS);
  const layers: ReadContentLayer[] = [];
  let usedBytes = utf8Bytes(
    JSON.stringify({
      id: slide.id,
      width: slide.width,
      height: slide.height,
      layers: [],
      total: nodes.length,
      nextLayerOffset: nodes.length,
    }),
  );
  for (let i = offset; i < sliceEnd; i++) {
    const layer = formatContentLayer(nodes[i]!, format);
    const layerBytes = utf8Bytes(JSON.stringify(layer)) + (layers.length > 0 ? 1 : 0);
    if (layers.length > 0 && usedBytes + layerBytes > MAX_CONTENT_BYTES) break;
    layers.push(layer);
    usedBytes += layerBytes;
  }
  return {
    id: slide.id,
    width: slide.width,
    height: slide.height,
    layers,
    total: nodes.length,
    nextLayerOffset: offset + layers.length < nodes.length ? offset + layers.length : null,
  };
}
export function readMultiSlideContent(
  slides: readonly SlideLayerSource[],
  cursor: ContentCursor | undefined,
  emptyNullEnvelopeBytes: number,
  options?: ReadContentOptions,
): { contents: ReadContentResult[]; nextContentCursor: ContentCursor | null } {
  const format = resolveLayerFormat(options);
  const startSlideIndex = cursor?.slideIndex ?? 0;
  const contents: ReadContentResult[] = [];
  let slidesContentBytes = 0;
  let nextContentCursor: ContentCursor | null = null;
  const cursorExtraBytes = (nextCursor: ContentCursor | null) =>
    nextCursor === null ? 0 : utf8Bytes(JSON.stringify(nextCursor)) - 4;
  for (let slideIndex = startSlideIndex; slideIndex < slides.length; slideIndex++) {
    const { slide, nodes } = slides[slideIndex]!;
    const startLayerOffset = slideIndex === startSlideIndex ? (cursor?.layerOffset ?? 0) : 0;
    const slideBaseNullBytes = utf8Bytes(
      JSON.stringify({
        id: slide.id,
        width: slide.width,
        height: slide.height,
        layers: [],
        total: nodes.length,
        nextLayerOffset: null,
      }),
    );
    const slideCommaBytes = contents.length > 0 ? 1 : 0;
    if (startLayerOffset >= nodes.length) {
      const candidateCursor: ContentCursor | null =
        slideIndex + 1 < slides.length ? { slideIndex: slideIndex + 1, layerOffset: 0 } : null;
      const totalBytes =
        emptyNullEnvelopeBytes +
        slidesContentBytes +
        slideCommaBytes +
        slideBaseNullBytes +
        cursorExtraBytes(candidateCursor);
      if (contents.length > 0 && totalBytes > MAX_CONTENT_BYTES) {
        nextContentCursor = { slideIndex, layerOffset: startLayerOffset };
        break;
      }
      contents.push({
        id: slide.id,
        width: slide.width,
        height: slide.height,
        layers: [],
        total: nodes.length,
        nextLayerOffset: null,
      });
      slidesContentBytes += slideCommaBytes + slideBaseNullBytes;
      continue;
    }
    const layers: ReadContentLayer[] = [];
    let layersInnerBytes = 0;
    let stoppedEarly = false;
    for (let i = startLayerOffset; i < nodes.length; i++) {
      const layer = formatContentLayer(nodes[i]!, format);
      const layerJsonBytes = utf8Bytes(JSON.stringify(layer));
      const layerCommaBytes = layers.length > 0 ? 1 : 0;
      const afterLayerOffset = i + 1 < nodes.length ? i + 1 : null;
      const nextOffsetDiff = afterLayerOffset === null ? 0 : String(afterLayerOffset).length - 4;
      const candidateCursor: ContentCursor | null =
        afterLayerOffset !== null
          ? { slideIndex, layerOffset: afterLayerOffset }
          : slideIndex + 1 < slides.length
            ? { slideIndex: slideIndex + 1, layerOffset: 0 }
            : null;
      const candidateSlideBytes =
        slideBaseNullBytes + nextOffsetDiff + layersInnerBytes + layerCommaBytes + layerJsonBytes;
      const candidateTotalBytes =
        emptyNullEnvelopeBytes +
        slidesContentBytes +
        slideCommaBytes +
        candidateSlideBytes +
        cursorExtraBytes(candidateCursor);
      const isVeryFirstLayer = contents.length === 0 && layers.length === 0;
      if (!isVeryFirstLayer && candidateTotalBytes > MAX_CONTENT_BYTES) {
        if (layers.length === 0) {
          nextContentCursor = { slideIndex, layerOffset: startLayerOffset };
        } else {
          const stopOffset = i;
          const stopOffsetDiff = String(stopOffset).length - 4;
          const finalSlideBytes = slideBaseNullBytes + stopOffsetDiff + layersInnerBytes;
          contents.push({
            id: slide.id,
            width: slide.width,
            height: slide.height,
            layers,
            total: nodes.length,
            nextLayerOffset: stopOffset,
          });
          slidesContentBytes += slideCommaBytes + finalSlideBytes;
          nextContentCursor = { slideIndex, layerOffset: stopOffset };
        }
        stoppedEarly = true;
        break;
      }
      layers.push(layer);
      layersInnerBytes += layerCommaBytes + layerJsonBytes;
    }
    if (stoppedEarly) break;
    contents.push({
      id: slide.id,
      width: slide.width,
      height: slide.height,
      layers,
      total: nodes.length,
      nextLayerOffset: null,
    });
    slidesContentBytes += slideCommaBytes + slideBaseNullBytes + layersInnerBytes;
  }
  return { contents, nextContentCursor };
}
