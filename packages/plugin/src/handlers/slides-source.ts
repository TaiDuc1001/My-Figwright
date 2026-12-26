import { SlideBuildSchema, SlideSourceSchema, type SlideLayer } from '@figwright/shared';

const INTERACTIVE_TYPES = new Set([
  'INSTANCE',
  'COMPONENT',
  'COMPONENT_SET',
  'WIDGET',
  'EMBED',
  'LINK_UNFURL',
  'MEDIA',
  'CONNECTOR',
  'STICKY',
  'SHAPE_WITH_TEXT',
  'TABLE',
  'CODE_BLOCK',
]);

const clamp = (value: number, min: number, max: number) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;

const toHex = (color: { r: number; g: number; b: number }) =>
  '#' +
  [color.r, color.g, color.b]
    .map(v =>
      Math.round(clamp(v, 0, 1) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');

const pushNote = (list: string[], id: string, detail: string) => {
  if (list.length < 200) list.push((id + ' ' + detail).slice(0, 160));
};

type TextRun = NonNullable<Extract<SlideLayer, { type: 'text' }>['runs']>[number];

export const createSlidesSourceHandler = (api: typeof figma) => async (raw: unknown) => {
  if (api.editorType !== 'figma') throw Error('OPEN_DESIGN_SOURCE');
  const { frameId } = SlideSourceSchema.parse(raw);
  const frame = await api.getNodeByIdAsync(frameId);
  if (frame?.type !== 'FRAME' || frame.parent?.type !== 'PAGE')
    throw Error('EXPECTED_TOP_LEVEL_FRAME');
  const layers: SlideLayer[] = [];
  const unsupported: string[] = [];
  const omitted: string[] = [];
  const approximated: string[] = [];
  let count = 0;
  let hasAutoLayout = false;
  let hasFixedFrame = false;

  const extractSolidOrApproxFill = (
    fills: readonly Paint[] | PluginAPI['mixed'] | undefined,
    id: string,
    allowEmpty: boolean,
  ): string | null | undefined => {
    if (typeof fills === 'symbol') {
      pushNote(omitted, id, 'mixed fills');
      return allowEmpty ? undefined : null;
    }
    const visible = (fills ?? []).filter(p => p.visible !== false);
    if (!visible.length) return allowEmpty ? undefined : null;
    if (visible.length > 1)
      pushNote(approximated, id, `layered fills (${visible.length}) -> top fill`);
    const paint = visible[visible.length - 1]!;
    if (paint.type === 'SOLID') {
      const opacity = paint.opacity ?? 1;
      if (opacity === 0) return allowEmpty ? undefined : null;
      if (opacity < 1) pushNote(approximated, id, `fill opacity ${opacity.toFixed(2)}`);
      return toHex(paint.color);
    }
    if (
      'gradientStops' in paint &&
      Array.isArray(paint.gradientStops) &&
      paint.gradientStops.length > 0
    ) {
      pushNote(approximated, id, `${paint.type} -> solid stop`);
      return toHex(paint.gradientStops[0]!.color);
    }
    pushNote(omitted, id, `${paint.type} fill`);
    return allowEmpty ? undefined : null;
  };

  const extractShadow = (node: SceneNode) => {
    if (!('effects' in node) || !Array.isArray(node.effects)) return undefined;
    const visible = node.effects.filter(e => e.visible !== false);
    if (!visible.length) return undefined;
    let chosen: DropShadowEffect | undefined;
    for (const effect of visible) {
      if (effect.type === 'DROP_SHADOW' && !chosen) {
        chosen = effect;
      } else {
        pushNote(omitted, node.id, `${effect.type} effect`);
      }
    }
    if (!chosen) return undefined;
    if ('spread' in chosen && chosen.spread) pushNote(omitted, node.id, 'shadow spread');
    if (chosen.radius > 500) pushNote(approximated, node.id, 'shadow blur clamped');
    return {
      color: toHex(chosen.color),
      blur: clamp(chosen.radius, 0, 500),
      x: clamp(chosen.offset.x, -65536, 65536),
      y: clamp(chosen.offset.y, -65536, 65536),
      alpha: clamp(chosen.color.a, 0, 1),
    };
  };

  const extractStroke = (node: SceneNode) => {
    if (!('strokes' in node) || !Array.isArray(node.strokes)) return {};
    const visible = node.strokes.filter(s => s.visible !== false);
    if (!visible.length) return {};
    if (visible.length > 1)
      pushNote(approximated, node.id, `multiple strokes (${visible.length}) -> top stroke`);
    const paint = visible[visible.length - 1]!;
    if (paint.type !== 'SOLID') {
      pushNote(omitted, node.id, `${paint.type} stroke`);
      return {};
    }
    if ((paint.opacity ?? 1) < 1) pushNote(approximated, node.id, 'stroke opacity');
    let weight: number | undefined;
    if ('strokeWeight' in node) {
      if (typeof node.strokeWeight === 'symbol') {
        pushNote(approximated, node.id, 'mixed strokeWeight');
        weight =
          'strokeTopWeight' in node &&
          typeof node.strokeTopWeight === 'number' &&
          node.strokeTopWeight > 0
            ? clamp(node.strokeTopWeight, 0.01, 16384)
            : 1;
      } else if (typeof node.strokeWeight === 'number' && node.strokeWeight > 0) {
        if (node.strokeWeight > 16384) pushNote(approximated, node.id, 'strokeWeight clamped');
        weight = clamp(node.strokeWeight, 0.01, 16384);
      }
    }
    if (!weight) return {};
    if ('dashPattern' in node && Array.isArray(node.dashPattern) && node.dashPattern.length > 0)
      pushNote(omitted, node.id, 'dashPattern');
    if ('strokeAlign' in node && node.strokeAlign && node.strokeAlign !== 'CENTER')
      pushNote(omitted, node.id, `strokeAlign=${node.strokeAlign}`);
    return { stroke: toHex(paint.color), weight };
  };

  const extractRadius = (node: SceneNode) => {
    if (!('cornerRadius' in node)) return undefined;
    if (typeof node.cornerRadius === 'number') {
      if (node.cornerRadius <= 0) return undefined;
      if (node.cornerRadius > 8192) pushNote(approximated, node.id, 'cornerRadius clamped');
      return clamp(node.cornerRadius, 0, 8192);
    }
    if (typeof node.cornerRadius === 'symbol') {
      pushNote(approximated, node.id, 'mixed cornerRadius');
      if (
        'topLeftRadius' in node &&
        typeof node.topLeftRadius === 'number' &&
        node.topLeftRadius > 0
      )
        return clamp(node.topLeftRadius, 0, 8192);
    }
    return undefined;
  };

  const extractText = (node: TextNode, common: Record<string, unknown>): SlideLayer | null => {
    if (node.characters.length > 12000) {
      pushNote(unsupported, node.id, 'TEXT_TOO_LONG');
      return null;
    }
    if (
      'strokes' in node &&
      Array.isArray(node.strokes) &&
      node.strokes.some(s => s.visible !== false)
    )
      pushNote(omitted, node.id, 'text stroke');
    if (node.textAlignHorizontal === 'JUSTIFIED')
      pushNote(approximated, node.id, 'textAlignHorizontal=JUSTIFIED -> LEFT');
    if (node.textAlignVertical && node.textAlignVertical !== 'TOP')
      pushNote(omitted, node.id, `textAlignVertical=${node.textAlignVertical}`);
    if (typeof node.lineHeight === 'symbol' || (node.lineHeight && node.lineHeight.unit !== 'AUTO'))
      pushNote(omitted, node.id, 'lineHeight');
    if (
      typeof node.letterSpacing === 'symbol' ||
      (node.letterSpacing && node.letterSpacing.value !== 0)
    )
      pushNote(omitted, node.id, 'letterSpacing');

    const align =
      node.textAlignHorizontal === 'JUSTIFIED'
        ? 'LEFT'
        : ((node.textAlignHorizontal ?? 'LEFT') as 'LEFT' | 'CENTER' | 'RIGHT');

    const segments =
      typeof node.getStyledTextSegments === 'function' && node.characters.length > 0
        ? node.getStyledTextSegments([
            'fontName',
            'fontSize',
            'fills',
            'textDecoration',
            'textCase',
            'hyperlink',
            'listOptions',
          ])
        : [];

    if (segments.length > 0 && segments[0]?.fontName && typeof segments[0].fontSize === 'number') {
      let baseSeg = segments[0]!;
      let bestLen = baseSeg.end - baseSeg.start;
      for (const seg of segments) {
        const len = seg.end - seg.start;
        if (len > bestLen && seg.fontName && typeof seg.fontSize === 'number') {
          baseSeg = seg;
          bestLen = len;
        }
      }
      const baseFont = {
        family: baseSeg.fontName.family.slice(0, 128),
        style: baseSeg.fontName.style.slice(0, 128),
      };
      const baseSize = clamp(baseSeg.fontSize, 0.1, 16384);
      const baseFill = extractSolidOrApproxFill(baseSeg.fills, node.id, true);
      const runs: TextRun[] = [];
      const seenOmitted = new Set<string>();
      const listTypes = new Set<'ORDERED' | 'UNORDERED' | 'NONE'>();

      for (const seg of segments) {
        if (seg.textDecoration && seg.textDecoration !== 'NONE' && !seenOmitted.has('decoration')) {
          seenOmitted.add('decoration');
          pushNote(omitted, node.id, `textDecoration=${seg.textDecoration}`);
        }
        if (seg.textCase && seg.textCase !== 'ORIGINAL' && !seenOmitted.has('case')) {
          seenOmitted.add('case');
          pushNote(omitted, node.id, `textCase=${seg.textCase}`);
        }
        if (seg.hyperlink && !seenOmitted.has('hyperlink')) {
          seenOmitted.add('hyperlink');
          pushNote(omitted, node.id, 'hyperlink');
        }
        if (seg.listOptions?.type) listTypes.add(seg.listOptions.type);
        const segFont = {
          family: seg.fontName.family.slice(0, 128),
          style: seg.fontName.style.slice(0, 128),
        };
        const segSize = clamp(seg.fontSize, 0.1, 16384);
        const segFill = extractSolidOrApproxFill(seg.fills, node.id, true);
        const fontDiff = segFont.family !== baseFont.family || segFont.style !== baseFont.style;
        const sizeDiff = segSize !== baseSize;
        const fillDiff = segFill !== baseFill;
        if (fontDiff || sizeDiff || fillDiff) {
          const run: TextRun = { start: seg.start, end: seg.end };
          if (fontDiff) run.font = segFont;
          if (sizeDiff) run.size = segSize;
          if (fillDiff && segFill) run.fill = segFill;
          if (run.font || run.size !== undefined || run.fill) runs.push(run);
        }
      }
      if (runs.length > 100) pushNote(approximated, node.id, 'runs truncated to 100');
      let list: 'ORDERED' | 'UNORDERED' | undefined;
      if (listTypes.size === 1) {
        const only = [...listTypes][0];
        if (only === 'ORDERED' || only === 'UNORDERED') list = only;
      } else if (listTypes.size > 1) {
        pushNote(omitted, node.id, 'mixed listOptions');
      }
      return {
        ...common,
        fill: baseFill ?? undefined,
        type: 'text',
        text: node.characters,
        font: baseFont,
        size: baseSize,
        align,
        ...(list ? { list } : {}),
        ...(runs.length ? { runs: runs.slice(0, 100) } : {}),
      } as SlideLayer;
    }

    if (!node.fontName || typeof node.fontName === 'symbol' || typeof node.fontSize !== 'number') {
      pushNote(unsupported, node.id, 'TEXT');
      return null;
    }
    const textFill = extractSolidOrApproxFill(node.fills, node.id, true);
    return {
      ...common,
      fill: textFill ?? undefined,
      type: 'text',
      text: node.characters,
      font: {
        family: node.fontName.family.slice(0, 128),
        style: node.fontName.style.slice(0, 128),
      },
      size: clamp(node.fontSize, 0.1, 16384),
      align,
    } as SlideLayer;
  };

  const visit = (node: SceneNode, parent?: string, originX = 0, originY = 0, depth = 0) => {
    if (depth > 32) {
      pushNote(unsupported, node.id, 'DEPTH_LIMIT');
      return;
    }
    if (++count > 200) throw Error('SOURCE_LAYER_LIMIT');
    const key = 'layer' + count;

    if (INTERACTIVE_TYPES.has(node.type)) {
      pushNote(unsupported, node.id, node.type);
      return;
    }
    if (
      node.type !== 'FRAME' &&
      node.type !== 'GROUP' &&
      node.type !== 'TEXT' &&
      node.type !== 'RECTANGLE' &&
      node.type !== 'ELLIPSE' &&
      node.type !== 'VECTOR'
    ) {
      pushNote(unsupported, node.id, node.type);
      return;
    }
    if (!node.visible) {
      pushNote(unsupported, node.id, 'hidden');
      return;
    }
    if ('rotation' in node && node.rotation !== 0) {
      pushNote(unsupported, node.id, 'rotation');
      return;
    }
    if ('isMask' in node && node.isMask) {
      pushNote(unsupported, node.id, 'mask');
      return;
    }

    const rawX = parent ? node.x - originX : 0;
    const rawY = parent ? node.y - originY : 0;
    const x = clamp(rawX, -65536, 65536);
    const y = clamp(rawY, -65536, 65536);
    if (x !== rawX || y !== rawY) pushNote(approximated, node.id, 'position clamped');

    let w: number | undefined;
    if (node.width > 0) {
      if (node.width > 16384) pushNote(approximated, node.id, 'width clamped');
      w = clamp(node.width, 0.01, 16384);
    } else pushNote(omitted, node.id, 'zero width');

    let h: number | undefined;
    if (node.height > 0) {
      if (node.height > 16384) pushNote(approximated, node.id, 'height clamped');
      h = clamp(node.height, 0.01, 16384);
    } else pushNote(omitted, node.id, 'zero height');

    const shadow = extractShadow(node);
    const opacity = clamp(node.opacity ?? 1, 0, 1);
    const common = {
      key,
      ...(parent ? { parent } : {}),
      opacity,
      x,
      y,
      ...(w !== undefined ? { w } : {}),
      ...(h !== undefined ? { h } : {}),
      ...(shadow ? { shadow } : {}),
    };

    if (node.type === 'GROUP') {
      pushNote(approximated, node.id, 'group -> frame');
      hasFixedFrame = true;
      layers.push({ ...common, type: 'frame' });
      for (const child of node.children) visit(child, key, node.x, node.y, depth + 1);
      return;
    }

    if (node.type === 'TEXT') {
      const layer = extractText(node, common);
      if (layer) layers.push(layer);
      return;
    }

    const fill = extractSolidOrApproxFill(node.fills, node.id, node.type === 'FRAME');
    if (fill === null) {
      pushNote(unsupported, node.id, 'missing fill');
      return;
    }
    const strokeProps = extractStroke(node);
    const radius = extractRadius(node);

    if (node.type === 'FRAME') {
      let layoutProps: {
        layout?: 'HORIZONTAL' | 'VERTICAL';
        gap?: number;
        padding?: number;
      } = {};
      if (node.layoutMode === 'HORIZONTAL' || node.layoutMode === 'VERTICAL') {
        hasAutoLayout = true;
        layoutProps.layout = node.layoutMode;
        if (typeof node.itemSpacing === 'number')
          layoutProps.gap = clamp(node.itemSpacing, -65536, 65536);
        if (
          typeof node.paddingTop === 'number' &&
          typeof node.paddingRight === 'number' &&
          typeof node.paddingBottom === 'number' &&
          typeof node.paddingLeft === 'number'
        ) {
          const samePadding =
            node.paddingTop === node.paddingRight &&
            node.paddingTop === node.paddingBottom &&
            node.paddingTop === node.paddingLeft;
          const rawPad = samePadding
            ? node.paddingTop
            : Math.round(
                (node.paddingTop + node.paddingRight + node.paddingBottom + node.paddingLeft) / 4,
              );
          if (!samePadding) pushNote(approximated, node.id, 'non-uniform padding');
          if (rawPad > 1024) pushNote(approximated, node.id, 'padding clamped');
          if (rawPad > 0) layoutProps.padding = clamp(rawPad, 0, 1024);
        }
        if ('layoutWrap' in node && node.layoutWrap === 'WRAP')
          pushNote(omitted, node.id, 'layoutWrap=WRAP');
        if (
          'primaryAxisAlignItems' in node &&
          node.primaryAxisAlignItems &&
          node.primaryAxisAlignItems !== 'MIN'
        )
          pushNote(omitted, node.id, `primaryAxisAlignItems=${node.primaryAxisAlignItems}`);
        if (
          'counterAxisAlignItems' in node &&
          node.counterAxisAlignItems &&
          node.counterAxisAlignItems !== 'MIN'
        )
          pushNote(omitted, node.id, `counterAxisAlignItems=${node.counterAxisAlignItems}`);
      } else {
        hasFixedFrame = true;
        if ((node.layoutMode as string) === 'GRID') pushNote(omitted, node.id, 'layoutMode=GRID');
      }
      if (node.clipsContent === false) pushNote(omitted, node.id, 'clipsContent=false');
      layers.push({
        ...common,
        ...(fill !== undefined ? { fill } : {}),
        ...(radius !== undefined ? { radius } : {}),
        ...strokeProps,
        ...layoutProps,
        type: 'frame',
      });
      for (const child of node.children) visit(child, key, 0, 0, depth + 1);
      return;
    }

    if (node.type === 'RECTANGLE') {
      layers.push({
        ...common,
        fill,
        ...(radius !== undefined ? { radius } : {}),
        ...strokeProps,
        type: 'rect',
      });
      return;
    }

    if (node.type === 'ELLIPSE') {
      layers.push({ ...common, fill, ...strokeProps, type: 'ellipse' });
      return;
    }

    if (
      node.type === 'VECTOR' &&
      node.vectorPaths.length === 1 &&
      node.vectorPaths[0]?.windingRule === 'NONZERO' &&
      node.vectorPaths[0].data.length > 0 &&
      node.vectorPaths[0].data.length <= 32000
    ) {
      layers.push({
        ...common,
        fill,
        ...strokeProps,
        type: 'vector',
        path: node.vectorPaths[0].data,
      });
      return;
    }

    pushNote(unsupported, node.id, node.type);
  };

  visit(frame);
  const slide = { key: 'imported', layers };
  if (JSON.stringify(slide).length > 100000) throw Error('SOURCE_TOO_LARGE');
  SlideBuildSchema.parse({ operationId: 'check', revision: 'check', slides: [slide] });
  const geometry = hasAutoLayout ? (hasFixedFrame ? 'mixed' : 'auto-layout') : 'fixed';
  const result = {
    slide,
    unsupported,
    omitted,
    approximated,
    geometry,
    sourceSize: [frame.width, frame.height],
  };
  if (JSON.stringify(result).length > 120000) throw Error('SOURCE_TOO_LARGE');
  return result;
};
