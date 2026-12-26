export type SlideReadItem = {
  id: string;
  name?: string;
  row: number;
  col: number;
  skipped?: true;
};

export type SlideReadSummary = {
  editorType: typeof figma.editorType;
  pageId: string;
  rows: number[];
  total: number;
  grids: Record<string, string>;
  items: SlideReadItem[];
  nextOffset: number | null;
};

export type SlideDeckSnapshot = {
  summary: SlideReadSummary;
  rows: SlideRowNode[];
  nodes: Map<string, SlideNode>;
  transitions: Map<string, SlideTransition | undefined>;
  order: string[][];
  stale: boolean;
  signature: string;
};

export const transitionKey = (t: SlideTransition | undefined | null) => {
  if (!t) return 'null';
  const duration = typeof t.duration === 'number' ? t.duration.toFixed(4) : '0.0000';
  const timingType = t.timing?.type ?? 'ON_CLICK';
  const delay = typeof t.timing?.delay === 'number' ? t.timing.delay.toFixed(4) : '0.0000';
  return JSON.stringify([
    t.style,
    t.style === 'NONE' ? null : (t.curve ?? null),
    duration,
    timingType,
    delay,
  ]);
};

const validateReadParams = (params: unknown) => {
  const {
    offset = 0,
    limit = 40,
    compact = false,
  } = (params ?? {}) as {
    offset?: number;
    limit?: number;
    compact?: boolean;
  };
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    throw new Error('Expected offset >= 0 and limit 1..100');
  }
  if (typeof compact !== 'boolean') {
    throw new Error('Expected compact to be a boolean');
  }
  return { offset, limit, compact };
};

export function scanSlideDeck(api: typeof figma, params: unknown = {}): SlideDeckSnapshot {
  if (api.editorType !== 'slides') throw new Error('WRONG_EDITOR: open a Slides presentation');
  const { offset, limit, compact } = validateReadParams(params);
  const page = api.currentPage;
  const grid = page.children.find(n => n.type === 'SLIDE_GRID');
  if (!grid || grid.type !== 'SLIDE_GRID') throw new Error('NO_SLIDE_GRID');
  const items: SlideReadItem[] = [];
  const seen = new Set<string>();
  const rows: SlideRowNode[] = [];
  const nodes = new Map<string, SlideNode>();
  const transitions = new Map<string, SlideTransition | undefined>();
  const rowCounts: number[] = [];
  const order: string[][] = [];
  const state: unknown[] = [];
  const tree = grid.children.map((row, r) => {
    if (row.type !== 'SLIDE_ROW') throw new Error('INVALID_ROW');
    rows.push(row);
    const rowOrder: string[] = [];
    const rowSlidesState: unknown[] = [];
    const rowIds = row.children.map((slide, c) => {
      if (slide.type !== 'SLIDE' || seen.has(slide.id)) throw new Error('INVALID_SLIDE');
      const index = seen.size;
      seen.add(slide.id);
      nodes.set(slide.id, slide);
      rowOrder.push(slide.id);
      const getTransition = (slide as unknown as { getSlideTransition?: () => SlideTransition })
        .getSlideTransition;
      const transition =
        typeof getTransition === 'function' ? getTransition.call(slide) : undefined;
      transitions.set(slide.id, transition);
      const childIds = Array.isArray(slide.children) ? slide.children.map(n => n.id) : [];
      rowSlidesState.push([
        slide.id,
        slide.name,
        slide.isSkippedSlide,
        transitionKey(transition),
        childIds,
      ]);
      if (index >= offset && index - offset < limit) {
        items.push({
          id: slide.id,
          ...(compact ? {} : { name: slide.name.slice(0, 160) }),
          row: r,
          col: c,
          ...(slide.isSkippedSlide ? { skipped: true as const } : {}),
        });
      }
      return slide.id;
    });
    rowCounts.push(rowIds.length);
    order.push(rowOrder);
    state.push([row.id, row.name, rowSlidesState]);
    return rowIds;
  });
  const methods = api as unknown as Partial<
    Record<'getCanvasGrid' | 'getSlideGrid', () => SceneNode[][]>
  >;
  const grids: Record<string, string> = {};
  // Coordinate caches can be stale even when the page tree already contains the new slide.
  for (const key of ['getCanvasGrid', 'getSlideGrid'] as const) {
    try {
      const get = methods[key];
      if (!get) continue;
      const gridRows = get.call(api);
      grids[key] =
        gridRows.length === tree.length &&
        gridRows.every(
          (row, r) =>
            row.length === tree[r]?.length && row.every((node, c) => node.id === tree[r]?.[c]),
        )
          ? 'matched'
          : 'stale';
    } catch (error) {
      if (/invalid id -\d/.test(String(error))) throw error;
      grids[key] = 'error';
    }
  }
  const next = offset + items.length;
  const summary: SlideReadSummary = {
    editorType: api.editorType,
    pageId: page.id,
    rows: rowCounts,
    total: seen.size,
    grids,
    items,
    nextOffset: next < seen.size ? next : null,
  };
  const gridValues = Object.values(grids);
  const stale = !gridValues.includes('matched') || gridValues.some(s => s !== 'matched');
  return {
    summary,
    rows,
    nodes,
    transitions,
    order,
    stale,
    signature: JSON.stringify([page.id, grid.id, state]),
  };
}

export const createSlidesReadHandler = (api: typeof figma) => (params: unknown) =>
  scanSlideDeck(api, params).summary;
