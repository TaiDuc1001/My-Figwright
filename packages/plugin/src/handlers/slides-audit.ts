export type SlideAuditCheck = 'empty' | 'overflow' | 'contrast' | 'overlap';
export type SlideAuditSeverity = 'high' | 'medium' | 'low';
export type SlideAuditStatus = 'issue' | 'potential';

export interface SlideAuditIssue {
  slideId: string;
  nodeIds: string[];
  check: SlideAuditCheck;
  severity: SlideAuditSeverity;
  status: SlideAuditStatus;
  detail: string;
  value?: number;
}

export interface SlideAuditUnsupported {
  slideId: string;
  nodeIds: string[];
  check: SlideAuditCheck;
  reason: string;
}

export interface SlideAuditPartial {
  slideId: string;
  reason: string;
}

export interface SlideAuditResult {
  total: number;
  scanned: number;
  nextOffset: number | null;
  issues: SlideAuditIssue[];
  truncated: boolean;
  reviewIds: string[];
  unsupported: SlideAuditUnsupported[];
  unsupportedCount: number;
  partialSlides: SlideAuditPartial[];
}

const VALID_CHECKS: readonly SlideAuditCheck[] = ['empty', 'overflow', 'contrast', 'overlap'];
const VALID_CHECK_SET = new Set<string>(VALID_CHECKS);

const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 10;
const MAX_IDS = 100;
const MAX_ISSUES = 20;
const MAX_UNSUPPORTED = 20;
const MAX_DEPTH = 32;
const MAX_NODES_PER_SLIDE = 1000;
const MAX_COMPARISONS_PER_SLIDE = 5000;
const MAX_COMPARISONS_TOTAL = 40000;
const OVERFLOW_EPS = 0.5;
const OVERLAP_MIN = 2;

type BoundedNode = SceneNode & {
  x: number;
  y: number;
  width: number;
  height: number;
};

type TrailEntry = {
  node: SlideNode | SceneNode;
  siblings: SceneNode[];
  index: number;
  originX: number;
  originY: number;
};

type PaintResolution =
  | { kind: 'none' }
  | { kind: 'opaque'; color: RGB }
  | { kind: 'semi'; color: RGB; alpha: number }
  | { kind: 'unsupported'; reason: string };

const round = (v: number) => Math.round(v * 100) / 100;

const linearize = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

const luminance = (c: RGB) =>
  0.2126 * linearize(c.r) + 0.7152 * linearize(c.g) + 0.0722 * linearize(c.b);

const contrastRatio = (a: RGB, b: RGB) => {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

const compositeColor = (fg: RGB, alpha: number, bg: RGB): RGB => ({
  r: fg.r * alpha + bg.r * (1 - alpha),
  g: fg.g * alpha + bg.g * (1 - alpha),
  b: fg.b * alpha + bg.b * (1 - alpha),
});

const isHidden = (node: { visible?: boolean; opacity?: number }) =>
  node.visible === false || (typeof node.opacity === 'number' && node.opacity <= 0);

const isRotated = (node: object) =>
  'rotation' in node &&
  typeof (node as { rotation?: unknown }).rotation === 'number' &&
  Math.abs((node as { rotation: number }).rotation) > 1e-6;

const hasBounds = (node: object): node is BoundedNode => {
  const n = node as Partial<BoundedNode>;
  return (
    typeof n.x === 'number' &&
    Number.isFinite(n.x) &&
    typeof n.y === 'number' &&
    Number.isFinite(n.y) &&
    typeof n.width === 'number' &&
    Number.isFinite(n.width) &&
    typeof n.height === 'number' &&
    Number.isFinite(n.height)
  );
};

const isOverflowContainerType = (type: string) =>
  type === 'SLIDE' || type === 'FRAME' || type === 'COMPONENT' || type === 'INSTANCE';

const isDivider = (node: BoundedNode) =>
  node.type === 'LINE' ||
  node.type === 'CONNECTOR' ||
  (node.type === 'VECTOR' && Math.min(node.width, node.height) <= 4);

const containsRect = (
  outer: { x: number; y: number; width: number; height: number },
  inner: { x: number; y: number; width: number; height: number },
) =>
  outer.x <= inner.x + OVERFLOW_EPS &&
  outer.y <= inner.y + OVERFLOW_EPS &&
  outer.x + outer.width >= inner.x + inner.width - OVERFLOW_EPS &&
  outer.y + outer.height >= inner.y + inner.height - OVERFLOW_EPS;

const intersectsRect = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) =>
  Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) + OVERFLOW_EPS &&
  Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y) + OVERFLOW_EPS;

const hasVisiblePaintArray = (paints: unknown): boolean => {
  if (typeof paints === 'symbol') return true;
  if (!Array.isArray(paints)) return false;
  return paints.some(
    p =>
      p &&
      typeof p === 'object' &&
      (p as Paint).visible !== false &&
      ((p as Paint).opacity ?? 1) > 0,
  );
};

const hasVisibleEffects = (node: object): boolean =>
  'effects' in node &&
  Array.isArray((node as { effects?: unknown }).effects) &&
  (node as { effects: Effect[] }).effects.some(e => e.visible !== false);

const isLeafRenderable = (node: SceneNode): boolean => {
  if (node.type === 'GROUP') return false;
  if (node.type === 'TEXT') {
    return typeof node.characters !== 'string' || node.characters.trim().length > 0;
  }
  if (
    node.type === 'FRAME' ||
    node.type === 'COMPONENT' ||
    node.type === 'COMPONENT_SET' ||
    node.type === 'SECTION'
  ) {
    return (
      hasVisiblePaintArray(node.fills) ||
      hasVisiblePaintArray(node.strokes) ||
      hasVisibleEffects(node)
    );
  }
  if (node.type === 'INSTANCE') {
    return (
      hasVisiblePaintArray(node.fills) ||
      hasVisiblePaintArray(node.strokes) ||
      hasVisibleEffects(node) ||
      !('children' in node) ||
      !Array.isArray(node.children)
    );
  }
  return true;
};

const getNodeFills = (
  node: SlideNode | SceneNode,
): ReadonlyArray<Paint> | PluginAPI['mixed'] | undefined => {
  if ('fills' in node && node.fills !== undefined) {
    if (
      node.type === 'SLIDE' &&
      Array.isArray(node.fills) &&
      node.fills.length === 0 &&
      'backgrounds' in node
    ) {
      const bg = (node as { backgrounds?: ReadonlyArray<Paint> | PluginAPI['mixed'] }).backgrounds;
      if (bg !== undefined) return bg;
    }
    return node.fills;
  }
  if (node.type === 'SLIDE' && 'backgrounds' in node) {
    return (node as { backgrounds?: ReadonlyArray<Paint> | PluginAPI['mixed'] }).backgrounds;
  }
  return undefined;
};

const inspectBackgroundPaints = (node: SlideNode | SceneNode, label: string): PaintResolution => {
  const blend = 'blendMode' in node ? node.blendMode : undefined;
  if (blend && blend !== 'NORMAL' && blend !== 'PASS_THROUGH') {
    return { kind: 'unsupported', reason: label + ' blendMode=' + blend };
  }
  const fills = getNodeFills(node);
  if (fills === undefined) return { kind: 'none' };
  if (typeof fills === 'symbol')
    return { kind: 'unsupported', reason: 'mixed ' + label + ' fills' };
  if (!Array.isArray(fills)) return { kind: 'unsupported', reason: 'unknown ' + label + ' fills' };
  const visible = fills.filter(p => p.visible !== false && (p.opacity ?? 1) > 0);
  if (visible.length === 0) return { kind: 'none' };

  const nodeOpacity = 'opacity' in node && typeof node.opacity === 'number' ? node.opacity : 1;
  let hasBase = false;
  let baseOpaque = false;
  let currentColor: RGB = { r: 0, g: 0, b: 0 };
  let currentAlpha = 0;

  for (let i = 0; i < visible.length; i++) {
    const paint = visible[i]!;
    if (paint.blendMode && paint.blendMode !== 'NORMAL') {
      return { kind: 'unsupported', reason: label + ' paint blendMode=' + paint.blendMode };
    }
    if (paint.type !== 'SOLID') {
      if (i === visible.length - 1) {
        return { kind: 'unsupported', reason: paint.type + ' ' + label };
      }
      hasBase = false;
      baseOpaque = false;
      currentAlpha = 0;
      continue;
    }
    const alpha = Math.min(1, Math.max(0, paint.opacity ?? 1));
    if (alpha >= 1 - 1e-6) {
      currentColor = paint.color;
      currentAlpha = 1;
      hasBase = true;
      baseOpaque = true;
    } else if (baseOpaque) {
      currentColor = compositeColor(paint.color, alpha, currentColor);
    } else if (!hasBase) {
      currentColor = paint.color;
      currentAlpha = alpha;
      hasBase = true;
    } else {
      const outAlpha = alpha + currentAlpha * (1 - alpha);
      if (outAlpha <= 0) {
        currentAlpha = 0;
      } else {
        currentColor = {
          r: (paint.color.r * alpha + currentColor.r * currentAlpha * (1 - alpha)) / outAlpha,
          g: (paint.color.g * alpha + currentColor.g * currentAlpha * (1 - alpha)) / outAlpha,
          b: (paint.color.b * alpha + currentColor.b * currentAlpha * (1 - alpha)) / outAlpha,
        };
        currentAlpha = outAlpha;
      }
    }
  }

  if (!hasBase || currentAlpha <= 0) return { kind: 'none' };
  const effectiveAlpha = currentAlpha * nodeOpacity;
  if (effectiveAlpha >= 1 - 1e-6) {
    return { kind: 'opaque', color: currentColor };
  }
  return { kind: 'semi', color: currentColor, alpha: effectiveAlpha };
};

const inspectTextForeground = (
  node: TextNode,
): { ok: true; color: RGB } | { ok: false; reason: string } => {
  const opacity = typeof node.opacity === 'number' ? node.opacity : 1;
  if (opacity < 1 - 1e-6) {
    return { ok: false, reason: 'semi-transparent text' };
  }
  if (typeof node.fills === 'symbol') {
    return { ok: false, reason: 'mixed text fills' };
  }
  if (!Array.isArray(node.fills)) {
    return { ok: false, reason: 'unknown text fills' };
  }
  const visible = node.fills.filter(p => p.visible !== false);
  if (visible.length === 0) {
    return { ok: false, reason: 'no visible text fill' };
  }
  if (visible.length > 1) {
    return { ok: false, reason: 'layered text fills' };
  }
  const paint = visible[0]!;
  if (paint.type !== 'SOLID') {
    return { ok: false, reason: paint.type + ' text fill' };
  }
  if ((paint.opacity ?? 1) < 1 - 1e-6) {
    return { ok: false, reason: 'semi-transparent text fill' };
  }
  if (paint.blendMode && paint.blendMode !== 'NORMAL') {
    return { ok: false, reason: 'blended text fill' };
  }
  return { ok: true, color: paint.color };
};

const parseParams = (raw: unknown) => {
  if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) {
    throw new Error('INVALID_PARAMS: expected object');
  }
  const input = (raw ?? {}) as Record<string, unknown>;
  const offset = input.offset === undefined ? 0 : input.offset;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('INVALID_OFFSET: expected integer >= 0');
  }
  const limit = input.limit === undefined ? DEFAULT_LIMIT : input.limit;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error('INVALID_LIMIT: expected integer 1..' + MAX_LIMIT);
  }
  const includeSkipped = input.includeSkipped === undefined ? false : input.includeSkipped;
  if (typeof includeSkipped !== 'boolean') {
    throw new Error('INVALID_INCLUDE_SKIPPED: expected boolean');
  }
  let checks: Set<SlideAuditCheck>;
  if (input.checks !== undefined) {
    if (!Array.isArray(input.checks) || input.checks.length === 0) {
      throw new Error('INVALID_CHECKS: expected non-empty check array');
    }
    const list: SlideAuditCheck[] = [];
    for (const item of input.checks) {
      if (typeof item !== 'string' || !VALID_CHECK_SET.has(item)) {
        throw new Error('INVALID_CHECK: ' + String(item));
      }
      list.push(item as SlideAuditCheck);
    }
    checks = new Set(list);
  } else {
    checks = new Set(VALID_CHECKS);
  }
  let ids: string[] | undefined;
  if (input.ids !== undefined) {
    if (!Array.isArray(input.ids) || input.ids.length < 1 || input.ids.length > MAX_IDS) {
      throw new Error('INVALID_IDS: expected 1..' + MAX_IDS + ' unique slide ids');
    }
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of input.ids) {
      if (typeof item !== 'string' || item.length === 0 || seen.has(item)) {
        throw new Error('INVALID_IDS: expected 1..' + MAX_IDS + ' unique non-empty slide ids');
      }
      seen.add(item);
      list.push(item);
    }
    ids = list;
  }
  return { offset, limit, includeSkipped, checks, ids };
};

export const createSlidesAuditHandler =
  (api: typeof figma) =>
  (params: unknown): SlideAuditResult => {
    if (api.editorType !== 'slides') {
      throw new Error('WRONG_EDITOR: open a Slides presentation');
    }
    const { offset, limit, includeSkipped, checks, ids } = parseParams(params);
    const grid = api.currentPage.children.find(n => n.type === 'SLIDE_GRID');
    if (!grid || grid.type !== 'SLIDE_GRID') {
      throw new Error('NO_SLIDE_GRID');
    }

    const slides: SlideNode[] = [];
    const byId = new Map<string, SlideNode>();
    for (const row of grid.children) {
      if (row.type !== 'SLIDE_ROW') throw new Error('INVALID_ROW');
      for (const slide of row.children) {
        if (slide.type !== 'SLIDE' || byId.has(slide.id)) throw new Error('INVALID_SLIDE');
        byId.set(slide.id, slide);
        slides.push(slide);
      }
    }

    let idFilter: Set<string> | null = null;
    if (ids !== undefined) {
      for (const id of ids) {
        if (!byId.has(id)) throw new Error('UNKNOWN_SLIDE: ' + id);
      }
      idFilter = new Set(ids);
    }

    const eligible = slides.filter(
      s => (!idFilter || idFilter.has(s.id)) && (includeSkipped || !s.isSkippedSlide),
    );
    const total = eligible.length;
    const slice = eligible.slice(offset, offset + limit);

    const issues: SlideAuditIssue[] = [];
    const unsupported: SlideAuditUnsupported[] = [];
    const reviewIds: string[] = [];
    const reviewSet = new Set<string>();
    const partialSlides: SlideAuditPartial[] = [];
    const partialSet = new Set<string>();
    let unsupportedCount = 0;
    let truncated = false;
    let issueCapReached = false;
    let totalComparisonCapReached = false;
    let totalComparisons = 0;
    let scanned = 0;

    const addPartialSlide = (slideId: string, reason: string) => {
      if (partialSet.has(slideId)) return;
      partialSet.add(slideId);
      partialSlides.push({ slideId, reason });
    };

    const addIssue = (issue: SlideAuditIssue) => {
      if (issues.length >= MAX_ISSUES) {
        truncated = true;
        issueCapReached = true;
        return;
      }
      issues.push(issue);
      if (!reviewSet.has(issue.slideId)) {
        reviewSet.add(issue.slideId);
        reviewIds.push(issue.slideId);
      }
    };

    const addUnsupported = (
      slideId: string,
      nodeIds: string[],
      check: SlideAuditCheck,
      reason: string,
    ) => {
      unsupportedCount++;
      if (unsupported.length < MAX_UNSUPPORTED) {
        unsupported.push({ slideId, nodeIds, check, reason });
      }
    };

    const doEmpty = checks.has('empty');
    const doOverflow = checks.has('overflow');
    const doContrast = checks.has('contrast');
    const doOverlap = checks.has('overlap');

    const resolveTextContrast = (
      slide: SlideNode,
      textNode: TextNode,
      trail: TrailEntry[],
      originX: number,
      originY: number,
      ancestorRotated: boolean,
    ) => {
      if (typeof textNode.characters === 'string' && textNode.characters.trim().length === 0) {
        return;
      }
      const fg = inspectTextForeground(textNode);
      if (!fg.ok) {
        addUnsupported(slide.id, [textNode.id], 'contrast', fg.reason);
        return;
      }

      const textRotated = ancestorRotated || isRotated(textNode);
      const textBounds =
        !textRotated && hasBounds(textNode)
          ? {
              x: originX + textNode.x,
              y: originY + textNode.y,
              width: textNode.width,
              height: textNode.height,
            }
          : null;

      const semiLayers: { color: RGB; alpha: number }[] = [];
      let bgNode: SlideNode | SceneNode | null = null;
      let baseColor: RGB | null = null;

      for (let t = trail.length - 1; t >= 0; t--) {
        const entry = trail[t]!;
        if (textBounds) {
          for (let s = entry.index - 1; s >= 0; s--) {
            const sib = entry.siblings[s]!;
            if (isHidden(sib)) continue;
            if (sib.type === 'TEXT' || sib.type === 'LINE' || sib.type === 'CONNECTOR') continue;
            if (!hasBounds(sib)) continue;
            const sibBox = {
              x: entry.originX + sib.x,
              y: entry.originY + sib.y,
              width: sib.width,
              height: sib.height,
            };
            if (isRotated(sib)) {
              if (intersectsRect(sibBox, textBounds)) {
                addUnsupported(slide.id, [textNode.id, sib.id], 'contrast', 'rotated backdrop');
                return;
              }
              continue;
            }
            if (containsRect(sibBox, textBounds)) {
              const res = inspectBackgroundPaints(sib, 'backdrop');
              if (res.kind === 'unsupported') {
                addUnsupported(slide.id, [textNode.id, sib.id], 'contrast', res.reason);
                return;
              }
              if (res.kind === 'opaque') {
                baseColor = res.color;
                bgNode = sib;
                break;
              }
              if (res.kind === 'semi') {
                semiLayers.push({ color: res.color, alpha: res.alpha });
                continue;
              }
              if (
                'children' in sib &&
                Array.isArray(sib.children) &&
                sib.children.some(c => !isHidden(c))
              ) {
                addUnsupported(slide.id, [textNode.id, sib.id], 'contrast', 'container backdrop');
                return;
              }
            } else if (intersectsRect(sibBox, textBounds)) {
              if (hasVisiblePaintArray('fills' in sib ? sib.fills : undefined)) {
                addUnsupported(slide.id, [textNode.id, sib.id], 'contrast', 'partial backdrop');
                return;
              }
            }
          }
        }
        if (baseColor) break;

        const anc = entry.node;
        if (anc.type === 'GROUP') {
          if (typeof anc.opacity === 'number' && anc.opacity < 1 - 1e-6) {
            addUnsupported(slide.id, [textNode.id, anc.id], 'contrast', 'semi-transparent group');
            return;
          }
          continue;
        }
        const res = inspectBackgroundPaints(anc, anc.type === 'SLIDE' ? 'slide' : 'ancestor');
        if (res.kind === 'unsupported') {
          addUnsupported(slide.id, [textNode.id, anc.id], 'contrast', res.reason);
          return;
        }
        if (res.kind === 'opaque') {
          baseColor = res.color;
          bgNode = anc;
          break;
        }
        if (res.kind === 'semi') {
          if (anc.type === 'SLIDE') {
            addUnsupported(
              slide.id,
              [textNode.id, anc.id],
              'contrast',
              'semi-transparent slide background',
            );
            return;
          }
          semiLayers.push({ color: res.color, alpha: res.alpha });
          continue;
        }
        if (anc.type === 'SLIDE') {
          addUnsupported(slide.id, [textNode.id, anc.id], 'contrast', 'no opaque solid background');
          return;
        }
      }

      if (!baseColor || !bgNode) {
        addUnsupported(slide.id, [textNode.id], 'contrast', 'no opaque solid background');
        return;
      }

      let resolvedBg = baseColor;
      for (let i = semiLayers.length - 1; i >= 0; i--) {
        const layer = semiLayers[i]!;
        resolvedBg = compositeColor(layer.color, layer.alpha, resolvedBg);
      }

      const ratio = contrastRatio(fg.color, resolvedBg);
      const isLarge = typeof textNode.fontSize === 'number' && textNode.fontSize >= 24;
      if (ratio < 3.0) {
        addIssue({
          slideId: slide.id,
          nodeIds: [textNode.id, bgNode.id],
          check: 'contrast',
          severity: 'high',
          status: 'issue',
          detail: 'Text contrast ratio below 3.0:1',
          value: round(ratio),
        });
      } else if (!isLarge && ratio < 4.5) {
        addIssue({
          slideId: slide.id,
          nodeIds: [textNode.id, bgNode.id],
          check: 'contrast',
          severity: 'medium',
          status: 'potential',
          detail: 'Text contrast ratio below 4.5:1',
          value: round(ratio),
        });
      }
    };

    for (let sliceIndex = 0; sliceIndex < slice.length; sliceIndex++) {
      const slide = slice[sliceIndex]!;
      const issuesBeforeSlide = issues.length;
      const comparisonsBeforeSlide = totalComparisons;
      let slideNodes = 0;
      let slideComparisons = 0;
      let walkTruncated = false;
      let overlapTruncated = false;
      let slidePartialReason: string | null = null;
      let hasRenderable = false;

      const checkContainerOverlap = (
        container: SlideNode | SceneNode,
        visibleKids: SceneNode[],
      ) => {
        if (!doOverlap || issueCapReached || totalComparisonCapReached || overlapTruncated) return;
        if (totalComparisons >= MAX_COMPARISONS_TOTAL) {
          truncated = true;
          totalComparisonCapReached = true;
          return;
        }
        const cw = hasBounds(container) ? container.width : 0;
        const ch = hasBounds(container) ? container.height : 0;
        const containerArea = cw > 0 && ch > 0 ? cw * ch : 0;
        const eligibleNodes: BoundedNode[] = [];
        for (const kid of visibleKids) {
          if (isRotated(kid)) {
            addUnsupported(slide.id, [kid.id], 'overlap', 'rotated node');
            continue;
          }
          if (!hasBounds(kid)) continue;
          if (kid.width <= 0 || kid.height <= 0) continue;
          if (isDivider(kid)) continue;
          eligibleNodes.push(kid);
        }
        const isFullBleed = (n: BoundedNode) =>
          n.type !== 'TEXT' && containerArea > 0 && n.width * n.height >= 0.85 * containerArea;

        for (let i = 0; i < eligibleNodes.length; i++) {
          if (issueCapReached) return;
          const b = eligibleNodes[i]!;
          if (isFullBleed(b)) continue;
          for (let j = i + 1; j < eligibleNodes.length; j++) {
            if (issueCapReached) return;
            if (totalComparisons >= MAX_COMPARISONS_TOTAL) {
              truncated = true;
              totalComparisonCapReached = true;
              return;
            }
            if (slideComparisons >= MAX_COMPARISONS_PER_SLIDE) {
              truncated = true;
              overlapTruncated = true;
              slidePartialReason ??=
                'Slide exceeded max sibling comparison limit (' + MAX_COMPARISONS_PER_SLIDE + ')';
              return;
            }
            slideComparisons++;
            totalComparisons++;
            const c = eligibleNodes[j]!;
            if (isFullBleed(c)) continue;
            if (b.type !== 'TEXT' && containsRect(b, c)) continue;
            const dx = Math.min(b.x + b.width, c.x + c.width) - Math.max(b.x, c.x);
            const dy = Math.min(b.y + b.height, c.y + c.height) - Math.max(b.y, c.y);
            if (dx > OVERLAP_MIN && dy > OVERLAP_MIN) {
              const bothText = b.type === 'TEXT' && c.type === 'TEXT';
              addIssue({
                slideId: slide.id,
                nodeIds: [b.id, c.id],
                check: 'overlap',
                severity: bothText ? 'high' : 'medium',
                status: bothText ? 'issue' : 'potential',
                detail: bothText
                  ? 'Text nodes overlap'
                  : b.type === 'TEXT' || c.type === 'TEXT'
                    ? 'Text overlaps sibling layer'
                    : 'Sibling layers overlap',
                value: round(dx * dy),
              });
            }
          }
        }
      };

      const visit = (
        container: SlideNode | SceneNode,
        depth: number,
        overflowParent: SlideNode | SceneNode,
        originX: number,
        originY: number,
        ancestorRotated: boolean,
        trail: TrailEntry[],
      ) => {
        if (issueCapReached || totalComparisonCapReached || walkTruncated) return;
        if (depth > MAX_DEPTH) {
          truncated = true;
          walkTruncated = true;
          slidePartialReason ??= 'Slide exceeded max nesting depth (' + MAX_DEPTH + ')';
          return;
        }
        if (!('children' in container) || !Array.isArray(container.children)) return;
        const visibleKids: SceneNode[] = [];
        for (const rawChild of container.children) {
          if (!isHidden(rawChild)) visibleKids.push(rawChild);
        }

        checkContainerOverlap(container, visibleKids);

        for (let i = 0; i < visibleKids.length; i++) {
          if (issueCapReached || totalComparisonCapReached || walkTruncated) return;
          if (slideNodes >= MAX_NODES_PER_SLIDE) {
            truncated = true;
            walkTruncated = true;
            slidePartialReason ??= 'Slide exceeded max node limit (' + MAX_NODES_PER_SLIDE + ')';
            return;
          }
          slideNodes++;
          const child = visibleKids[i]!;
          if (isLeafRenderable(child)) hasRenderable = true;

          const childKids =
            'children' in child && Array.isArray(child.children)
              ? child.children.some(c => !isHidden(c))
              : false;

          if (doOverflow && !(child.type === 'GROUP' && childKids)) {
            if (isRotated(child)) {
              addUnsupported(
                slide.id,
                [overflowParent.id, child.id],
                'overflow',
                'rotated node bounds',
              );
            } else if (
              hasBounds(overflowParent) &&
              hasBounds(child) &&
              overflowParent.width > 0 &&
              overflowParent.height > 0
            ) {
              const overLeft = -child.x;
              const overTop = -child.y;
              const overRight = child.x + child.width - overflowParent.width;
              const overBottom = child.y + child.height - overflowParent.height;
              const maxOver = Math.max(overLeft, overTop, overRight, overBottom);
              if (maxOver > OVERFLOW_EPS) {
                if (overflowParent.type === 'SLIDE') {
                  addIssue({
                    slideId: slide.id,
                    nodeIds: [overflowParent.id, child.id],
                    check: 'overflow',
                    severity: 'high',
                    status: 'issue',
                    detail: 'Node overflows slide bounds',
                    value: round(maxOver),
                  });
                } else {
                  const clips =
                    'clipsContent' in overflowParent ? overflowParent.clipsContent !== false : true;
                  const isText = child.type === 'TEXT';
                  addIssue({
                    slideId: slide.id,
                    nodeIds: [overflowParent.id, child.id],
                    check: 'overflow',
                    severity: 'medium',
                    status: isText ? 'issue' : 'potential',
                    detail: isText
                      ? 'Text overflows container bounds'
                      : clips
                        ? 'Node exceeds clipped container bounds'
                        : 'Node overflows unclipped container bounds',
                    value: round(maxOver),
                  });
                }
              }
            }
          }

          const nextTrail: TrailEntry[] = [
            ...trail,
            { node: container, siblings: visibleKids, index: i, originX, originY },
          ];

          if (doContrast && child.type === 'TEXT' && !issueCapReached) {
            resolveTextContrast(slide, child, nextTrail, originX, originY, ancestorRotated);
          }

          if (childKids) {
            const childRotated = ancestorRotated || isRotated(child);
            if (child.type === 'GROUP') {
              visit(child, depth + 1, overflowParent, originX, originY, childRotated, nextTrail);
            } else {
              const nextOriginX = originX + (hasBounds(child) ? child.x : 0);
              const nextOriginY = originY + (hasBounds(child) ? child.y : 0);
              const nextOverflowParent = isOverflowContainerType(child.type)
                ? child
                : overflowParent;
              visit(
                child,
                depth + 1,
                nextOverflowParent,
                nextOriginX,
                nextOriginY,
                childRotated,
                nextTrail,
              );
            }
          }
        }
      };

      const slideRotated = isRotated(slide);
      visit(slide, 0, slide, 0, 0, slideRotated, []);

      if (
        doEmpty &&
        !issueCapReached &&
        !totalComparisonCapReached &&
        !walkTruncated &&
        !hasRenderable
      ) {
        addIssue({
          slideId: slide.id,
          nodeIds: [slide.id],
          check: 'empty',
          severity: 'medium',
          status: 'issue',
          detail: 'Slide has no visible content',
        });
      }

      if (issueCapReached) {
        if (issuesBeforeSlide > 0) {
          break;
        }
        addPartialSlide(slide.id, 'Slide exceeded per-call issue cap (' + MAX_ISSUES + ')');
        scanned++;
        break;
      }

      if (totalComparisonCapReached) {
        if (comparisonsBeforeSlide > 0) {
          break;
        }
        addPartialSlide(
          slide.id,
          'Slide exceeded max total comparison limit (' + MAX_COMPARISONS_TOTAL + ')',
        );
        scanned++;
        break;
      }

      if (slidePartialReason !== null) {
        addPartialSlide(slide.id, slidePartialReason);
      }
      scanned++;
    }

    const nextOffset = offset + scanned < total ? offset + scanned : null;

    return {
      total,
      scanned,
      nextOffset,
      issues,
      truncated,
      reviewIds,
      unsupported,
      unsupportedCount,
      partialSlides,
    };
  };
