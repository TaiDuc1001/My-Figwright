import { expandSlideLayouts, type BuildArgs } from '@figwright/shared';

import {
  inspectLayers,
  layerKey,
  regular,
  renderLayer,
  solid,
  type Assets,
} from './slide-layers.js';

type Deck = {
  signature: string;
  nodes: Map<string, SlideNode>;
  rows: SlideRowNode[];
  stale: boolean;
  order: string[][];
};
const safeValue = (value: unknown) => (typeof value === 'symbol' ? '__MIXED__' : value);

const ancestorChain = (node: BaseNode, stop: SlideNode) => {
  const chain: string[] = [];
  let locked = false;
  let reached = false;
  let p: BaseNode | null = node;
  for (let depth = 0; p && depth < 256; depth++, p = p.parent) {
    if ('locked' in p && p.locked) locked = true;
    if (p === stop || p.id === stop.id) {
      reached = true;
      break;
    }
    chain.push(p.id);
  }
  return { chain, locked, reached };
};

const treePath = (node: BaseNode, stop: SlideNode) => {
  const path: number[] = [];
  let cur: BaseNode | null = node;
  for (let depth = 0; cur && cur !== stop && cur.id !== stop.id && depth < 256; depth++) {
    const parent: BaseNode | null = cur.parent;
    if (!parent || !('children' in parent)) return null;
    const index = (parent.children as readonly BaseNode[]).indexOf(cur);
    if (index < 0) return null;
    path.unshift(index);
    cur = parent;
  }
  return cur === stop || cur?.id === stop.id ? path : null;
};

const nodeAtPath = (root: SlideNode, path: number[] | null): SceneNode | undefined => {
  if (!path) return undefined;
  let cur: BaseNode = root;
  for (const index of path) {
    if (!('children' in cur)) return undefined;
    const next: SceneNode | undefined = (cur.children as readonly SceneNode[])[index];
    if (!next) return undefined;
    cur = next;
  }
  return cur === root ? undefined : (cur as SceneNode);
};

const hasMixedStyle = (node: TextNode) =>
  !node.fontName ||
  typeof node.fontName !== 'object' ||
  typeof node.fontSize !== 'number' ||
  !Array.isArray(node.fills) ||
  typeof node.textDecoration === 'symbol' ||
  typeof node.textCase === 'symbol' ||
  typeof node.lineHeight === 'symbol' ||
  typeof node.letterSpacing === 'symbol' ||
  typeof node.textStyleId === 'symbol' ||
  typeof node.fillStyleId === 'symbol' ||
  typeof node.hyperlink === 'symbol' ||
  node.getStyledTextSegments([
    'fontName',
    'fontSize',
    'fills',
    'textDecoration',
    'hyperlink',
    'textStyleId',
    'fillStyleId',
    'letterSpacing',
    'lineHeight',
    'textCase',
    'listOptions',
    'indentation',
  ]).length > 1;

const slotStyleSignature = (node: TextNode) =>
  JSON.stringify([
    safeValue(node.fontName),
    safeValue(node.fontSize),
    safeValue(node.fills),
    node.textAlignHorizontal,
    node.textAlignVertical,
    safeValue(node.textDecoration),
    safeValue(node.textCase),
    safeValue(node.lineHeight),
    safeValue(node.letterSpacing),
    safeValue(node.textStyleId),
    safeValue(node.fillStyleId),
    safeValue(node.hyperlink),
    node.textAutoResize,
    node.opacity,
    node.visible,
    node.getStyledTextSegments([
      'fontName',
      'fontSize',
      'fills',
      'textDecoration',
      'hyperlink',
      'textStyleId',
      'fillStyleId',
      'letterSpacing',
      'lineHeight',
      'textCase',
      'listOptions',
      'indentation',
    ]),
  ]);

const sourceState = (slide: SlideNode, layers: SceneNode[]) =>
  JSON.stringify([
    slide.removed,
    slide.parent?.id ?? null,
    slide.locked,
    safeValue(slide.fills),
    layers.map(n => [
      n.id,
      n.removed,
      n.parent?.id ?? null,
      n.locked,
      layerKey(n),
      n.type === 'TEXT'
        ? [
            n.characters,
            safeValue(n.fontName),
            safeValue(n.fontSize),
            safeValue(n.fills),
            n.hasMissingFont,
            safeValue(n.textDecoration),
            safeValue(n.textCase),
            safeValue(n.lineHeight),
            safeValue(n.letterSpacing),
            safeValue(n.textStyleId),
            safeValue(n.fillStyleId),
            safeValue(n.hyperlink),
            n.textAlignHorizontal,
            n.textAlignVertical,
            n.textAutoResize,
            n.opacity,
            n.visible,
          ]
        : null,
    ]),
  ]);

type NodeIndex = {
  byKeyOrId: Map<string, SceneNode[]>;
  indexByNode: Map<SceneNode, number>;
};

const indexNodes = (nodes: SceneNode[]): NodeIndex => {
  const byKeyOrId = new Map<string, SceneNode[]>();
  const indexByNode = new Map<SceneNode, number>();
  const add = (key: string, node: SceneNode) => {
    let list = byKeyOrId.get(key);
    if (!list) {
      list = [];
      byKeyOrId.set(key, list);
    }
    list.push(node);
  };
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    indexByNode.set(n, i);
    const k = layerKey(n);
    add(n.id, n);
    if (k !== n.id) add(k, n);
  }
  return { byKeyOrId, indexByNode };
};

const resolveSlot = (idx: NodeIndex, key: string, slide: SlideNode) => {
  const matches = idx.byKeyOrId.get(key) ?? [];
  const node = matches[0];
  if (matches.length !== 1 || node?.type !== 'TEXT' || node.removed)
    throw Error('TEXT_SLOT_MISSING_OR_AMBIGUOUS ' + key);
  const chain = ancestorChain(node, slide);
  if (!chain.reached) throw Error('REPARENTED_SLOT');
  if (chain.locked) throw Error('LOCKED_SLOT');
  return { node, chain, index: idx.indexByNode.get(node) ?? -1 };
};

const countDescendants = (root: BaseNode, limit = 5000): number => {
  let count = 0;
  const stack: BaseNode[] = [root];
  const seen = new Set<BaseNode>();
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (!('children' in cur) || !Array.isArray(cur.children)) continue;
    for (const child of cur.children as readonly BaseNode[]) {
      if (seen.has(child)) continue;
      seen.add(child);
      count++;
      if (count > limit) throw Error('LAYER_LIMIT');
      if ('children' in child) stack.push(child);
    }
  }
  return count;
};

const utf8Bytes = (s: string) => {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
};

export function prepareBuild(api: typeof figma, before: Deck, rawArgs: BuildArgs) {
  const args = expandSlideLayouts(rawArgs);
  const chunked = args.chunked === true;
  if (before.stale && args.slides.some(s => !s.id)) throw Error('STALE_GRID');
  if (!chunked) {
    if (args.offset !== undefined) throw Error('INVALID_OFFSET: offset requires chunked: true');
    if (
      args.maxChunkSlides !== undefined ||
      args.maxChunkNodes !== undefined ||
      args.maxChunkBytes !== undefined
    ) {
      throw Error(
        'INVALID_CHUNK_OPTION: maxChunkSlides, maxChunkNodes, and maxChunkBytes require chunked: true',
      );
    }
    if (args.slides.length > 32) throw Error('BUILD_LIMIT');
  } else {
    if (
      args.maxChunkSlides !== undefined &&
      (!Number.isSafeInteger(args.maxChunkSlides) ||
        args.maxChunkSlides < 1 ||
        args.maxChunkSlides > 32)
    ) {
      throw Error('INVALID_CHUNK_OPTION: maxChunkSlides must be an integer between 1 and 32');
    }
    if (
      args.maxChunkNodes !== undefined &&
      (!Number.isSafeInteger(args.maxChunkNodes) ||
        args.maxChunkNodes < 1 ||
        args.maxChunkNodes > 500)
    ) {
      throw Error('INVALID_CHUNK_OPTION: maxChunkNodes must be an integer between 1 and 500');
    }
    if (
      args.maxChunkBytes !== undefined &&
      (!Number.isSafeInteger(args.maxChunkBytes) ||
        args.maxChunkBytes < 1024 ||
        args.maxChunkBytes > 2000000)
    ) {
      throw Error(
        'INVALID_CHUNK_OPTION: maxChunkBytes must be an integer between 1024 and 2000000',
      );
    }
  }
  if ((args.assets?.length ?? 0) > 32) throw Error('BUILD_LIMIT');
  const offset = args.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= args.slides.length)
    throw Error('INVALID_OFFSET');
  const totalFonts = new Map<string, FontName>();
  const assetKeys = new Set<string>();
  const assetBytes = new Map<string, number>();
  const targets = new Set<string>(),
    keys = new Set<string>();
  const sourceLayers = new Map<string, SceneNode[]>();
  const sourceIndexes = new Map<string, NodeIndex>();
  const sourceStates = new Map<string, string>();
  const templateDescendantCounts = new Map<string, number>();
  const layersFor = (slide: SlideNode) => {
    let cached = sourceLayers.get(slide.id);
    if (!cached) {
      cached = inspectLayers(slide);
      sourceLayers.set(slide.id, cached);
    }
    return cached;
  };
  const indexFor = (slide: SlideNode, nodes: SceneNode[]) => {
    let cached = sourceIndexes.get(slide.id);
    if (!cached) {
      cached = indexNodes(nodes);
      sourceIndexes.set(slide.id, cached);
    }
    return cached;
  };
  const stateFor = (slide: SlideNode, nodes: SceneNode[]) => {
    let cached = sourceStates.get(slide.id);
    if (!cached) {
      cached = sourceState(slide, nodes);
      sourceStates.set(slide.id, cached);
    }
    return cached;
  };
  const templateDescendantCount = (slide: SlideNode) => {
    let cached = templateDescendantCounts.get(slide.id);
    if (cached === undefined) {
      cached = countDescendants(slide);
      templateDescendantCounts.set(slide.id, cached);
    }
    return cached;
  };
  const videoApi = api as typeof api & {
    createVideoAsync?: (data: Uint8Array) => Promise<{ hash: string }>;
  };
  for (const a of args.assets ?? []) {
    if (assetKeys.has(a.key)) throw Error('DUPLICATE_ASSET');
    assetKeys.add(a.key);
    if (a.type === 'local') throw Error('UNRESOLVED_ASSET');
    if (a.type === 'video' && !videoApi.createVideoAsync) throw Error('VIDEO_UNAVAILABLE');
    if (
      a.type === 'svg' &&
      (!/<svg[\s>]/i.test(a.svg) ||
        /<(?:script|foreignObject|!DOCTYPE)\b|\son\w+\s*=|(?:href\s*=\s*["']|url\(\s*["']?)(?!#)/i.test(
          a.svg,
        ))
    )
      throw Error('UNSUPPORTED_SVG');
    if (chunked) assetBytes.set(a.key, utf8Bytes(JSON.stringify(a)));
  }
  let totalLayerCount = 0;
  const specs = args.slides.map((s, slideIndex) => {
    if (keys.has(s.key) || (s.id && targets.has(s.id))) throw Error('DUPLICATE_TARGET');
    keys.add(s.key);
    if (s.id) targets.add(s.id);
    if (s.id && s.templateId) throw Error('AMBIGUOUS_TARGET');
    const source = before.nodes.get(s.id ?? s.templateId ?? '');
    if ((s.id || s.templateId) && !source) throw Error('UNKNOWN_SLIDE');
    if (source?.locked && s.id) throw Error('LOCKED_SLIDE');
    const nodes = source ? layersFor(source) : [];
    const nodeIdx = source ? indexFor(source, nodes) : undefined;
    const names = new Set(nodes.map(layerKey));
    const specLayerKeys = new Set<string>();
    const frames = new Set<string>();
    const slideFonts = new Map<string, FontName>();
    const slideAssetKeys = new Set<string>();
    const addFont = (font: FontName) => {
      const k = JSON.stringify([font.family, font.style]);
      slideFonts.set(k, font);
      totalFonts.set(k, font);
    };
    const slots = (s.slots ?? []).map(slot => {
      const { node, chain, index } = resolveSlot(nodeIdx!, slot.key, source!);
      if (s.id && slot.expected === undefined) throw Error('EXPECTED_TEXT_REQUIRED');
      if (slot.expected !== undefined) {
        if (!chunked || slideIndex >= offset) {
          if (node.characters !== slot.expected) throw Error('TEXT_CONFLICT ' + slot.key);
        } else if (node.characters !== slot.expected && node.characters !== slot.text) {
          throw Error('TEXT_CONFLICT ' + slot.key);
        }
      }
      if (node.hasMissingFont) throw Error('MISSING_FONT');
      if (hasMixedStyle(node)) throw Error('MIXED_SLOT_STYLE');
      addFont(node.fontName as FontName);
      return {
        requestKey: slot.key,
        keyName: layerKey(node),
        nodeName: node.name,
        node,
        nodeId: node.id,
        parentId: node.parent?.id ?? null,
        ancestors: chain.chain,
        path: treePath(node, source!),
        old: node.characters,
        text: slot.text,
        index,
        style: slotStyleSignature(node),
      };
    });
    if (new Set(slots.map(t => t.node.id)).size !== slots.length) throw Error('DUPLICATE_SLOT');
    let slideLayerCount = 0;
    for (const l of s.layers ?? []) {
      if (specLayerKeys.has(l.key) || ((!chunked || slideIndex >= offset) && names.has(l.key)))
        throw Error('DUPLICATE_LAYER ' + l.key);
      specLayerKeys.add(l.key);
      names.add(l.key);
      if (l.parent && !frames.has(l.parent)) throw Error('UNKNOWN_PARENT');
      if (l.type === 'frame') frames.add(l.key);
      if (l.type === 'text' || l.type === 'table') addFont(l.font ?? args.theme?.font ?? regular);
      if (l.type === 'text') {
        if (l.list && !l.text) throw Error('EMPTY_LIST');
        for (const r of l.runs ?? []) {
          if (r.start >= r.end || r.end > l.text.length) throw Error('INVALID_RANGE');
          if (r.font) addFont(r.font);
        }
      }
      if (l.type === 'table') {
        if (l.cells.some(r => r.length !== l.cells[0]!.length)) throw Error('RAGGED_TABLE');
        slideLayerCount += 2 * l.cells.length * l.cells[0]!.length;
      }
      if (l.type === 'media' && l.fill) throw Error('MEDIA_FILL_UNSUPPORTED');
      if (l.type === 'media' && !assetKeys.has(l.asset)) throw Error('UNKNOWN_ASSET');
      if (l.type === 'media') slideAssetKeys.add(l.asset);
      slideLayerCount++;
    }
    totalLayerCount += slideLayerCount;
    const templateNodes = s.templateId && source ? 1 + templateDescendantCount(source) : 0;
    const slideNodes = slideLayerCount + slots.length + templateNodes;
    if (chunked && (slideNodes > 500 || slideFonts.size > 64)) {
      throw Error(
        `BUILD_LIMIT: slide at index ${slideIndex} requires ${slideNodes} estimated nodes` +
          (templateNodes > 0
            ? ` (including ${templateNodes} for template clone and descendants)`
            : '') +
          ` and ${slideFonts.size} fonts (hard limits 500 nodes, 64 fonts)`,
      );
    }
    return {
      s,
      source,
      sourceId: source?.id ?? '',
      sourceParentId: source?.parent?.id ?? null,
      slots,
      initial: source ? stateFor(source, nodes) : '',
      slideLayerCount,
      templateNodes,
      slideNodes,
      slideFonts,
      slideAssetKeys,
      bytes: chunked ? utf8Bytes(JSON.stringify(s)) : 0,
    };
  });
  if (specs.some(({ s }) => s.templateId && targets.has(s.templateId)))
    throw Error('TEMPLATE_IS_EDIT_TARGET');
  let estimatedNodes = specs.reduce((n, t) => n + t.slideNodes, 0);
  if (!chunked && (estimatedNodes > 500 || totalFonts.size > 64)) throw Error('BUILD_LIMIT');
  let end = specs.length;
  let chunkLayerCount = totalLayerCount;
  let serializedBytes = 0;
  let chunkSpecs = specs;
  let chunkFonts = totalFonts;
  let chunkAssetKeys = assetKeys;
  if (chunked) {
    const maxSlides = Math.min(args.maxChunkSlides ?? 16, 32);
    const maxBytes = args.maxChunkBytes ?? 512000;
    const maxNodes = Math.min(args.maxChunkNodes ?? 150, 500);
    const first = specs[offset]!;
    let chunkSlideBytes = 2 + first.bytes;
    let chunkAssetBytes = 0;
    chunkAssetKeys = new Set<string>();
    for (const k of first.slideAssetKeys) {
      chunkAssetKeys.add(k);
      chunkAssetBytes += assetBytes.get(k) ?? 0;
    }
    end = offset + 1;
    chunkLayerCount = first.slideLayerCount;
    estimatedNodes = first.slideNodes;
    serializedBytes = chunkSlideBytes + chunkAssetBytes;
    chunkFonts = new Map(first.slideFonts);
    if (estimatedNodes > maxNodes || estimatedNodes > 500) {
      throw Error(
        `BUILD_LIMIT: slide at offset ${offset} requires ${estimatedNodes} estimated nodes` +
          (first.templateNodes > 0
            ? ` (including ${first.templateNodes} for template clone and descendants)`
            : '') +
          `, exceeding maxChunkNodes=${maxNodes}; increase maxChunkNodes (up to 500) or simplify the slide`,
      );
    }
    if (serializedBytes > maxBytes) {
      throw Error(
        `BUILD_LIMIT: slide at offset ${offset} requires ${serializedBytes} serialized bytes` +
          (chunkAssetBytes > 0
            ? ` (including ${chunkAssetBytes} bytes for referenced assets)`
            : '') +
          `, exceeding maxChunkBytes=${maxBytes}; increase maxChunkBytes (up to 2000000) or reduce slide/asset size`,
      );
    }
    if (chunkFonts.size > 64) {
      throw Error(
        `BUILD_LIMIT: slide at offset ${offset} requires ${chunkFonts.size} fonts, exceeding hard limit 64`,
      );
    }
    for (let i = offset + 1; i < specs.length && i - offset < maxSlides; i++) {
      const next = specs[i]!;
      const nextNodes = estimatedNodes + next.slideNodes;
      const nextSlideBytes = chunkSlideBytes + 1 + next.bytes;
      let addedAssetBytes = 0;
      for (const k of next.slideAssetKeys) {
        if (!chunkAssetKeys.has(k)) addedAssetBytes += assetBytes.get(k) ?? 0;
      }
      const nextAssetBytes = chunkAssetBytes + addedAssetBytes;
      const nextBytes = nextSlideBytes + nextAssetBytes;
      if (nextNodes > maxNodes || nextNodes > 500 || nextBytes > maxBytes) break;
      let unionFonts = chunkFonts.size;
      for (const k of next.slideFonts.keys()) if (!chunkFonts.has(k)) unionFonts++;
      if (unionFonts > 64) break;
      end = i + 1;
      estimatedNodes = nextNodes;
      chunkSlideBytes = nextSlideBytes;
      chunkAssetBytes = nextAssetBytes;
      serializedBytes = nextBytes;
      chunkLayerCount += next.slideLayerCount;
      for (const [k, f] of next.slideFonts) chunkFonts.set(k, f);
      for (const k of next.slideAssetKeys) chunkAssetKeys.add(k);
    }
    chunkSpecs = specs.slice(offset, end);
  }
  const chunkMetricScope = {
    scope: 'chunk' as const,
    estimatedNodes:
      'planned layers + slots + template clones and descendants in this chunk (excludes untouched layers on in-place id edits)',
    serializedBytes:
      'utf8 JSON bytes of chunk slide specs plus each unique referenced asset once per chunk',
  };
  const preview = chunked
    ? {
        status: 'preview',
        operationId: args.operationId,
        slides: chunkSpecs.length,
        layers: chunkLayerCount,
        fonts: chunkFonts.size,
        chunk: {
          offset,
          count: end - offset,
          nextOffset: end < args.slides.length ? end : null,
          estimatedNodes,
          serializedBytes,
          metricScope: chunkMetricScope,
        },
      }
    : {
        status: 'preview',
        operationId: args.operationId,
        slides: specs.length,
        layers: totalLayerCount,
        fonts: totalFonts.size,
      };
  const run = async (snapshot: () => Deck) => {
    const startMs = Date.now();
    const assets: Assets = new Map();
    try {
      await Promise.all([...chunkFonts.values()].map(f => api.loadFontAsync(f)));
      const activeAssets = (args.assets ?? []).filter(a => !chunked || chunkAssetKeys.has(a.key));
      const resolvedAssets = await Promise.all(
        activeAssets.map(async a => {
          if (a.type === 'svg') return [a.key, { type: a.type, value: a.svg }] as const;
          if (a.type === 'image' || a.type === 'video') {
            const bytes = api.base64Decode(a.data);
            const media =
              a.type === 'image' ? api.createImage(bytes) : await videoApi.createVideoAsync!(bytes);
            const gif = a.type === 'image' && bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70;
            if (
              gif &&
              typeof (api as typeof api & { createGif?: unknown }).createGif !== 'function'
            )
              throw Error('GIF_UNAVAILABLE');
            return [a.key, { type: gif ? ('gif' as const) : a.type, value: media.hash }] as const;
          }
          return null;
        }),
      );
      for (const entry of resolvedAssets) {
        if (entry) assets.set(entry[0], entry[1]);
      }
    } catch (e) {
      return { status: 'rejected', reason: String(e).slice(0, 220) };
    }
    const fresh = snapshot();
    const freshLayers = new Map<string, SceneNode[]>();
    const currentLayers = (slide: SlideNode) => {
      let cached = freshLayers.get(slide.id);
      if (!cached) {
        cached = inspectLayers(slide);
        freshLayers.set(slide.id, cached);
      }
      return cached;
    };
    const revalidate = (): string | null => {
      if (fresh.stale && chunkSpecs.some(t => !t.s.id)) return 'STALE_GRID';
      for (const t of chunkSpecs) {
        if (!t.source) continue;
        const current = fresh.nodes.get(t.sourceId);
        if (
          !current ||
          current !== t.source ||
          current.removed ||
          (current.parent?.id ?? null) !== t.sourceParentId
        )
          return 'STALE_TARGET';
        if (t.s.id && current.locked) return 'LOCKED_SLIDE';
        const nodes = currentLayers(current);
        for (const slot of t.slots) {
          if (slot.node.removed || !nodes.includes(slot.node)) return 'STALE_TARGET';
          const chain = ancestorChain(slot.node, current);
          if (
            !chain.reached ||
            (slot.node.parent?.id ?? null) !== slot.parentId ||
            JSON.stringify(chain.chain) !== JSON.stringify(slot.ancestors)
          )
            return 'REPARENTED_SLOT';
          if (chain.locked) return 'LOCKED_SLOT';
          const matches = nodes.filter(
            n => n.id === slot.requestKey || layerKey(n) === slot.requestKey,
          );
          if (
            matches.length !== 1 ||
            matches[0] !== slot.node ||
            slot.node.id !== slot.nodeId ||
            layerKey(slot.node) !== slot.keyName
          )
            return 'STALE_TARGET';
          if (slot.node.hasMissingFont) return 'MISSING_FONT';
          if (hasMixedStyle(slot.node)) return 'MIXED_SLOT_STYLE';
          if (slot.node.characters !== slot.old) return 'TEXT_CONFLICT';
          if (slotStyleSignature(slot.node) !== slot.style) return 'SLOT_STYLE_CHANGED';
        }
        if (sourceState(current, nodes) !== t.initial) return 'STALE_REVISION';
      }
      if (fresh.signature !== before.signature) return 'STALE_REVISION';
      return null;
    };
    const conflict = revalidate();
    if (conflict) return { status: 'rejected', reason: conflict };
    const made: SlideNode[] = [],
      created: SceneNode[] = [],
      restore: (() => void)[] = [],
      checks: (() => boolean)[] = [];
    const results: { key: string; id: string; layers: [string, string][] }[] = [];
    let newRow: SlideRowNode | undefined;
    let yielded = false;
    try {
      for (const { s, source, slots } of chunkSpecs) {
        let slide: SlideNode;
        if (s.id) slide = source!;
        else {
          const row = before.rows[before.rows.length - 1] ?? (newRow ??= api.createSlideRow());
          slide = source
            ? source.clone()
            : api.createSlide(Math.max(0, before.rows.length - 1), row.children.length);
          made.push(slide);
          if (source && row.children[row.children.length - 1]?.id !== slide.id)
            row.appendChild(slide);
        }
        const layers: [string, string][] = [];
        results.push({ key: s.key, id: slide.id, layers });
        const bg = s.background ?? (!source ? args.theme?.background : undefined);
        if (bg) {
          const old = slide.fills;
          if (typeof old === 'symbol') throw Error('MIXED_BACKGROUND');
          restore.push(() => {
            slide.fills = old;
          });
          slide.fills = [solid(bg)];
          checks.push(() => {
            const paint = slide.fills;
            return (
              typeof paint !== 'symbol' &&
              paint[0]?.type === 'SOLID' &&
              (['r', 'g', 'b'] as const).every(
                c => Math.abs((paint[0] as SolidPaint).color[c] - solid(bg).color[c]) < 0.001,
              )
            );
          });
        }
        if (s.skip !== undefined) {
          const old = slide.isSkippedSlide;
          restore.push(() => {
            slide.isSkippedSlide = old;
          });
          slide.isSkippedSlide = s.skip;
          checks.push(() => slide.isSkippedSlide === s.skip);
        }
        const cloned = slots.length && s.templateId ? inspectLayers(slide) : [];
        for (const slot of slots) {
          let node: TextNode | undefined;
          if (s.id) node = slot.node;
          else {
            const match = (n: SceneNode | undefined): n is TextNode =>
              !!n &&
              n.type === 'TEXT' &&
              !n.removed &&
              layerKey(n) === slot.keyName &&
              n.name === slot.nodeName &&
              n.characters === slot.old;
            const byPath = nodeAtPath(slide, slot.path);
            const byIndex = cloned[slot.index];
            if (match(byPath)) node = byPath;
            else if (match(byIndex)) node = byIndex;
            else if (slot.keyName) {
              const byKey = cloned.filter(
                (n): n is TextNode =>
                  n.type === 'TEXT' &&
                  !n.removed &&
                  layerKey(n) === slot.keyName &&
                  n.characters === slot.old,
              );
              if (byKey.length === 1) node = byKey[0];
            }
          }
          if (
            !node ||
            node.type !== 'TEXT' ||
            node.removed ||
            ancestorChain(node, slide).locked ||
            node.hasMissingFont ||
            hasMixedStyle(node) ||
            node.characters !== slot.old ||
            layerKey(node) !== slot.keyName
          )
            throw Error('SLOT_CHANGED');
          restore.push(() => {
            node.characters = slot.old;
          });
          node.characters = slot.text;
          checks.push(() => node.characters === slot.text);
          layers.push([layerKey(node), node.id]);
        }
        const frames = new Map<string, FrameNode>();
        for (const l of s.layers ?? []) {
          const parent = l.parent ? frames.get(l.parent)! : slide;
          const node = renderLayer(api, parent, l, args.theme, assets, created);
          if (node.type === 'FRAME') frames.set(l.key, node);
          layers.push([l.key, node.id]);
          checks.push(
            () =>
              !node.removed &&
              node.parent?.id === parent.id &&
              (l.type !== 'text' || (node.type === 'TEXT' && node.characters === l.text)),
          );
        }
      }
      const order = before.order.map(r => r.slice());
      if (!order.length && made.length) order.push([]);
      order[order.length - 1]?.push(...made.map(n => n.id));
      const verify = () => {
        const current = snapshot();
        if (
          !checks.every(check => check()) ||
          JSON.stringify(current.order) !== JSON.stringify(order)
        )
          throw Error('BUILD_READBACK_FAILED');
      };
      verify();
      yielded = true;
      await new Promise(resolve => setTimeout(resolve, 0));
      verify();
      if (!chunked) return { status: 'verified', slides: results };
      const elapsedMs = Math.max(0, Date.now() - startMs);
      const nextOffset = end < args.slides.length ? end : null;
      const priorOffsetStatus =
        offset === 0 ? ('start' as const) : ('unverified-client-offset' as const);
      const adaptiveHint =
        nextOffset === null
          ? `Reached end of slides[${offset}..${end - 1}] (total=${args.slides.length}; elapsedMs=${elapsedMs}, serializedBytes=${serializedBytes}, estimatedNodes=${estimatedNodes}); maxChunkSlides/maxChunkNodes/maxChunkBytes require no further offset calls.` +
            (offset > 0 ? ' Prior indices before offset were not verified by this call.' : '')
          : `Verified slides[${offset}..${end - 1}] (${end - offset} slides). Continue with offset=${nextOffset}, fresh operationId and revision. Tune maxChunkSlides, maxChunkNodes, or maxChunkBytes on the next call using chunk metrics (elapsedMs=${elapsedMs}, serializedBytes=${serializedBytes}, estimatedNodes=${estimatedNodes}).`;
      return {
        status: 'verified',
        slides: results,
        nextOffset,
        progress: {
          offset,
          count: end - offset,
          endOffset: end,
          total: args.slides.length,
          remaining: args.slides.length - end,
          reachedEnd: nextOffset === null,
          verifiedRange: [offset, end] as [number, number],
          priorOffsetStatus,
        },
        metrics: {
          elapsedMs,
          serializedBytes,
          estimatedNodes,
          metricScope: {
            ...chunkMetricScope,
            elapsedMs:
              'wall-clock ms for this chunk (font load, asset decode/create, apply, readback verify)',
          },
        },
        adaptiveHint,
      };
    } catch (e) {
      let clean = !yielded;
      if (!yielded) {
        const actions = [
          ...restore.toReversed(),
          ...created.toReversed().map(n => () => {
            if (!n.removed) n.remove();
          }),
          ...made.toReversed().map(n => () => n.remove()),
          () => {
            if (newRow && !newRow.children.length) newRow.remove();
          },
        ];
        for (const action of actions)
          try {
            action();
          } catch {
            clean = false;
          }
      }
      return {
        status:
          clean &&
          snapshot().signature === before.signature &&
          chunkSpecs.every(
            t => !t.source || sourceState(t.source, inspectLayers(t.source)) === t.initial,
          )
            ? 'rolled-back'
            : 'partial-residue',
        reason: String(e).slice(0, 220),
        slides: results,
      };
    }
  };
  return { preview, run };
}
