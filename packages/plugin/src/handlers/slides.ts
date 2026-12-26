import {
  SlideBuildSchema,
  SlideEditSchema,
  SlideViewSchema,
  SlideDeleteSchema,
  type SlideArgs,
} from '@figwright/shared';

import { markWriteHandler, type SandboxToolHandler } from '../dispatcher.js';
import { planSlideExport } from './slide-export-order.js';
import {
  MAX_CONTENT_BYTES,
  inspectLayers,
  layerKey,
  readContentFromNodes,
  readMultiSlideContent,
  utf8Bytes,
  validateContentFields,
  type ContentCursor,
  type ContentField,
  type ReadContentResult,
  type SlideLayerSource,
} from './slide-layers.js';
import { planSlides } from './slide-plan.js';
import { prepareBuild } from './slides-build.js';
import { scanSlideDeck, transitionKey, type SlideReadItem } from './slides-read.js';
import { createSlidesSourceHandler } from './slides-source.js';

const serialize = JSON.stringify;
const same = (a: unknown, b: unknown) => serialize(a) === serialize(b);

function snapshot(api: typeof figma, params: unknown = {}) {
  const scanned = scanSlideDeck(api, params);
  const props = new Map<string, { skip: boolean; transition: SlideTransition | undefined }>();
  for (const [id, node] of scanned.nodes) {
    props.set(id, {
      skip: node.isSkippedSlide,
      transition: scanned.transitions.get(id),
    });
  }
  return {
    ...scanned,
    props,
  };
}

type Deck = ReturnType<typeof snapshot>;
type Plan = ReturnType<typeof planSlides>;

function arrange(rows: SlideRowNode[], nodes: Map<string, SlideNode>, order: string[][]) {
  order.forEach((ids, r) => {
    const row = rows[r]!;
    let children = row.children;
    ids.forEach((id, c) => {
      const node = nodes.get(id)!;
      if (children[c]?.id !== node.id) {
        row.insertChild(c, node);
        children = row.children;
      }
    });
  });
}

async function apply(api: typeof figma, before: Deck, args: SlideArgs, plan: Plan) {
  const rows = before.rows.slice();
  const nodes = new Map(before.nodes);
  const viewport = api.viewport as typeof api.viewport & { slidesView: string };
  const page = api.currentPage;
  const focus = page.focusedSlide;
  const mode = viewport.slidesView;
  const created: { key: string; id: string }[] = [];
  const deleted: string[] = [];
  const names = rows.map(row => row.name);
  const expected = new Map(before.props);
  const result = { created, deleted };
  let yielded = false;
  try {
    if ('mode' in args) {
      viewport.slidesView = args.mode;
      if (args.id) page.focusedSlide = nodes.get(args.id)!;
    } else if ('ids' in args) {
      for (const id of args.ids) {
        nodes.get(id)!.remove();
        deleted.push(id);
        expected.delete(id);
      }
    } else {
      while (rows.length < plan.rows.length) rows.push(api.createSlideRow());
      for (const { id, source, row } of plan.additions) {
        const node = source
          ? nodes.get(source)!.clone()
          : api.createSlide(row, rows[row]!.children.length);
        created.push({ key: id, id: node.id });
        nodes.set(id, node);
        expected.set(
          id,
          source
            ? expected.get(source)!
            : {
                skip: node.isSkippedSlide,
                transition:
                  typeof node.getSlideTransition === 'function'
                    ? node.getSlideTransition()
                    : undefined,
              },
        );
      }
      arrange(rows, nodes, plan.rows);
      for (const [r, name] of plan.names) rows[r]!.name = name;
      for (const [id, value] of plan.skip) nodes.get(id)!.isSkippedSlide = value;
      for (const [id, value] of plan.transitions) nodes.get(id)!.setSlideTransition(value);
    }
    const verify = () => {
      const after = snapshot(api);
      if (
        after.summary.pageId !== before.summary.pageId ||
        !same(
          after.rows.map(r => r.id),
          rows.map(r => r.id),
        ) ||
        !same(
          after.order,
          plan.rows.map(row => row.map(id => nodes.get(id)!.id)),
        )
      )
        throw Error('ORDER_CHANGED');
      for (const [r, name] of plan.names)
        if (after.rows[r]?.name !== name) throw Error('NAME_CHANGED');
      for (const [id, original] of expected) {
        const actual = after.props.get(nodes.get(id)!.id);
        if (
          !actual ||
          actual.skip !== (plan.skip.get(id) ?? original.skip) ||
          transitionKey(actual.transition) !==
            transitionKey(plan.transitions.get(id) ?? original.transition)
        )
          throw Error('PROPERTIES_CHANGED ' + id);
      }
      if (
        'mode' in args &&
        (viewport.slidesView !== args.mode || (args.id && page.focusedSlide?.id !== args.id))
      )
        throw Error('VIEW_CHANGED');
    };
    if (!('mode' in args)) verify();
    yielded = true;
    await new Promise(resolve => setTimeout(resolve, 0));
    verify();
    return { ...result, status: 'verified' };
  } catch (error) {
    const reason = String(error).slice(0, 200);
    // After yielding, another editor may own the changed state. Never overwrite it during recovery.
    if (!yielded && !('ids' in args) && api.currentPage.id === before.summary.pageId) {
      try {
        for (const { key } of created.toReversed()) nodes.get(key)!.remove();
        arrange(before.rows, before.nodes, before.order);
        for (const row of rows.slice(before.rows.length).toReversed())
          if (!row.children.length) row.remove();
        before.rows.forEach((row, i) => {
          if (row.name !== names[i]) row.name = names[i]!;
        });
        for (const [id, prop] of before.props) {
          const node = nodes.get(id)!;
          if (node.isSkippedSlide !== prop.skip) node.isSkippedSlide = prop.skip;
          if (
            prop.transition !== undefined &&
            transitionKey(node.getSlideTransition()) !== transitionKey(prop.transition)
          )
            node.setSlideTransition(prop.transition);
        }
        if (focus && page.focusedSlide?.id !== focus.id) page.focusedSlide = focus;
        if (viewport.slidesView !== mode) viewport.slidesView = mode;
      } catch {
        // Read back the residue even when a compensating write failed.
      }
    }
    const after = snapshot(api);
    const transitionsRestored =
      after.props.size === before.props.size &&
      [...before.props].every(([id, prop]) => {
        const actual = after.props.get(id);
        return actual && transitionKey(actual.transition) === transitionKey(prop.transition);
      });
    const restored =
      after.signature === before.signature &&
      transitionsRestored &&
      page.focusedSlide?.id === focus?.id &&
      viewport.slidesView === mode;
    return { ...result, status: restored ? 'rolled-back' : 'partial-residue', reason };
  }
}

export type SlidesReadParams = {
  offset?: number | undefined;
  limit?: number | undefined;
  compact?: boolean | undefined;
  contentId?: string | undefined;
  contentIds?: readonly string[] | undefined;
  contentCursor?: ContentCursor | undefined;
  contentFields?: readonly ContentField[] | undefined;
  layerOffset?: number | undefined;
  sectionOffset?: number | undefined;
  transitions?: boolean | undefined;
  exportOrder?: boolean | undefined;
  operationId?: string | undefined;
};

type SlidesReadCommonResult = {
  editorType: typeof figma.editorType;
  pageId: string;
  rows: number[];
  total: number;
  grids: Record<string, string>;
  items: (SlideReadItem & { transition?: SlideTransition })[];
  nextOffset: number | null;
  content?: ReadContentResult;
  exportPlan?: ReturnType<typeof planSlideExport>;
  contentVersion: 2;
  revision: string;
  view: string;
  focus: string | null;
  warning?: 'STALE_GRID';
  operation?: unknown;
};

export type SlidesReadFullResult = SlidesReadCommonResult & {
  sections: [string, string][];
  nextSectionOffset?: number;
};

export type SlidesReadCompactResult = SlidesReadCommonResult;

export type SlidesReadSummaryResult = SlidesReadCommonResult & {
  sections?: [string, string][];
  nextSectionOffset?: number;
};

export type SlidesReadMultiContentResult = {
  editorType: typeof figma.editorType;
  pageId: string;
  total: number;
  contents: ReadContentResult[];
  nextContentCursor: ContentCursor | null;
  contentVersion: 2;
  revision: string;
  view: string;
  focus: string | null;
  warning?: 'STALE_GRID';
  operation?: unknown;
};

export type SlidesReadResult = SlidesReadSummaryResult | SlidesReadMultiContentResult;

type SlidesReadCachePayload =
  | Omit<SlidesReadSummaryResult, 'operation'>
  | Omit<SlidesReadMultiContentResult, 'operation'>;

export interface SlidesReadHandler {
  (raw: SlidesReadParams & { contentIds: readonly string[] }): SlidesReadMultiContentResult;
  (
    raw?: SlidesReadParams & { contentIds?: undefined; compact?: false | undefined },
  ): SlidesReadFullResult;
  (raw: SlidesReadParams & { contentIds?: undefined; compact: true }): SlidesReadCompactResult;
  (raw?: unknown): SlidesReadResult;
}

const contentStateSignature = (slide: SlideNode, nodes: SceneNode[]) =>
  serialize([
    slide.width,
    slide.height,
    nodes.map(n => [
      n.id,
      n.type,
      n.parent?.id ?? null,
      layerKey(n),
      Math.round(n.x),
      Math.round(n.y),
      Math.round(n.width),
      Math.round(n.height),
      n.type === 'TEXT' ? n.characters : null,
    ]),
  ]);

export function createSlidesHandlers(
  api: typeof figma,
  undo: (handler: SandboxToolHandler) => SandboxToolHandler,
) {
  const session = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  let serial = 0,
    signature = '',
    lastPageId = '',
    busy = false;
  const contentSignatures = new Map<string, string>();
  type ReadCacheEntry = {
    gridsKey: string;
    view: string;
    focus: string | null;
    rawTransitionKey: string | null;
    payload: SlidesReadCachePayload;
  };
  const readCache = new Map<string, ReadCacheEntry>();
  const invalidateCache = (clearContent = true) => {
    readCache.clear();
    if (clearContent) contentSignatures.clear();
  };
  const syncDeckRevision = (
    pageId: string,
    nextSignature: string,
    nodes: Map<string, SlideNode>,
  ) => {
    if (lastPageId !== pageId) {
      lastPageId = pageId;
      signature = nextSignature;
      serial++;
      invalidateCache(true);
      return;
    }
    if (signature !== nextSignature) {
      signature = nextSignature;
      serial++;
      invalidateCache(false);
      for (const id of contentSignatures.keys()) {
        if (!nodes.has(id)) contentSignatures.delete(id);
      }
    }
  };
  const revision = (deck: Deck) => {
    syncDeckRevision(deck.summary.pageId, deck.signature, deck.nodes);
    for (const [slideId, prevSig] of contentSignatures) {
      const node = deck.nodes.get(slideId);
      if (!node || contentStateSignature(node, inspectLayers(node)) !== prevSig) {
        serial++;
        invalidateCache(true);
        break;
      }
    }
    return session + '-' + serial;
  };
  const history = new Map<
    string,
    { payload: string; promise: Promise<unknown>; result?: unknown }
  >();
  const write = (
    schema:
      | typeof SlideBuildSchema
      | typeof SlideEditSchema
      | typeof SlideDeleteSchema
      | typeof SlideViewSchema,
  ) =>
    markWriteHandler(raw => {
      const { requestId, ...input } = raw as Record<string, unknown>;
      const args = schema.parse(input);
      if (api.editorType !== 'slides') throw Error('WRONG_EDITOR');
      const { operationId } = args;
      const payload = serialize(args);
      if (payload.length > ('slides' in args ? 4200000 : 128000)) throw Error('PAYLOAD_TOO_LARGE');
      const prior = history.get(operationId);
      if (prior) {
        if (prior.payload !== payload) throw Error('OPERATION_ID_CONFLICT');
        return prior.promise;
      }
      if (busy) throw Error('WRITE_IN_PROGRESS');
      const before = snapshot(api);
      if (args.revision !== revision(before)) throw Error('STALE_REVISION');
      if (
        before.stale &&
        'ops' in args &&
        args.ops.some(op => !['skip', 'transition'].includes(op.op))
      )
        throw Error('STALE_GRID');
      const build = 'slides' in args ? prepareBuild(api, before, args) : undefined;
      if (build && 'slides' in args && args.preview) return build.preview;
      const plan = 'slides' in args ? undefined : planSlides(before.order, args);
      if (('ops' in args && args.preview) || ('ids' in args && !args.apply))
        return {
          operationId,
          status: 'preview',
          revision: args.revision,
          ...('ids' in args ? { ids: args.ids } : { rows: plan!.rows.map(r => r.length) }),
        };
      busy = true;
      const run = async () => {
        try {
          invalidateCache();
          const outcome = await undo(() =>
            'slides' in args ? build!.run(() => snapshot(api)) : apply(api, before, args, plan!),
          )({});
          signature = '';
          invalidateCache();
          return {
            operationId,
            requestId,
            ...(outcome as object),
            revision: revision(snapshot(api)),
          };
        } catch (error) {
          signature = '';
          invalidateCache();
          return { operationId, requestId, status: 'unknown', reason: String(error).slice(0, 200) };
        } finally {
          busy = false;
        }
      };
      const entry: { payload: string; promise: Promise<unknown>; result?: unknown } = {
        payload,
        promise: run(),
      };
      history.set(operationId, entry);
      void entry.promise.then(result => {
        entry.result = result;
        return result;
      });
      let chars = 0;
      for (const [key, item] of [...history].toReversed()) {
        chars += item.payload.length;
        if (chars > 8000000 || (history.size > 64 && key === history.keys().next().value))
          history.delete(key);
      }
      return entry.promise;
    });
  const slidesRead = (raw: unknown = {}): SlidesReadResult => {
    const {
      offset = 0,
      limit = 40,
      compact = false,
      contentId,
      contentIds,
      contentCursor,
      contentFields,
      layerOffset: rawLayerOffset,
      sectionOffset = 0,
      transitions = false,
      exportOrder = false,
      operationId,
    } = (raw ?? {}) as {
      offset?: number;
      limit?: number;
      compact?: boolean;
      contentId?: unknown;
      contentIds?: unknown;
      contentCursor?: unknown;
      contentFields?: unknown;
      layerOffset?: unknown;
      sectionOffset?: number;
      transitions?: boolean;
      exportOrder?: boolean;
      operationId?: string;
    };
    if (contentId !== undefined && contentIds !== undefined) throw Error('MIXED_CONTENT_TARGETS');
    if (contentCursor !== undefined && contentIds === undefined)
      throw Error('INVALID_CONTENT_CURSOR');
    if (contentIds !== undefined && rawLayerOffset !== undefined)
      throw Error('INVALID_LAYER_OFFSET');
    const layerOffset = rawLayerOffset === undefined ? 0 : rawLayerOffset;
    if (typeof layerOffset !== 'number' || !Number.isSafeInteger(layerOffset) || layerOffset < 0)
      throw Error('INVALID_LAYER_OFFSET');
    if (!Number.isSafeInteger(sectionOffset) || sectionOffset < 0)
      throw Error('INVALID_SECTION_OFFSET');
    if (typeof transitions !== 'boolean') throw Error('INVALID_TRANSITIONS');
    if (typeof exportOrder !== 'boolean') throw Error('INVALID_EXPORT_ORDER');
    const validatedFields = validateContentFields(contentFields);
    let validatedContentIds: string[] | undefined;
    if (contentIds !== undefined) {
      if (!Array.isArray(contentIds) || contentIds.length === 0 || contentIds.length > 25)
        throw Error('INVALID_CONTENT_IDS');
      const seenIds = new Set<string>();
      validatedContentIds = [];
      for (const id of contentIds) {
        if (typeof id !== 'string' || id.length === 0 || id.length > 128)
          throw Error('INVALID_CONTENT_IDS');
        if (seenIds.has(id)) throw Error('DUPLICATE_SLIDE_ID');
        seenIds.add(id);
        validatedContentIds.push(id);
      }
    }
    let validatedCursor: ContentCursor | undefined;
    if (contentCursor !== undefined) {
      if (
        typeof contentCursor !== 'object' ||
        contentCursor === null ||
        Array.isArray(contentCursor)
      )
        throw Error('INVALID_CONTENT_CURSOR');
      if (Object.keys(contentCursor).some(k => k !== 'slideIndex' && k !== 'layerOffset'))
        throw Error('INVALID_CONTENT_CURSOR');
      const { slideIndex, layerOffset: cursorLayerOffset } = contentCursor as {
        slideIndex?: unknown;
        layerOffset?: unknown;
      };
      if (
        typeof slideIndex !== 'number' ||
        !Number.isSafeInteger(slideIndex) ||
        slideIndex < 0 ||
        typeof cursorLayerOffset !== 'number' ||
        !Number.isSafeInteger(cursorLayerOffset) ||
        cursorLayerOffset < 0 ||
        !validatedContentIds ||
        slideIndex >= validatedContentIds.length
      )
        throw Error('INVALID_CONTENT_CURSOR');
      validatedCursor = { slideIndex, layerOffset: cursorLayerOffset };
    }
    const deck = scanSlideDeck(api, { offset, limit, compact });
    const { summary } = deck;
    syncDeckRevision(summary.pageId, deck.signature, deck.nodes);
    let slide: SlideNode | undefined;
    let slideNodes: SceneNode[] | undefined;
    const inspectedSlides: SlideLayerSource[] = [];
    if (validatedContentIds !== undefined) {
      for (const id of validatedContentIds) {
        if (!deck.nodes.has(id)) throw Error('UNKNOWN_SLIDE');
      }
      let contentChanged = false;
      for (const id of validatedContentIds) {
        const target = deck.nodes.get(id)!;
        const nodes = inspectLayers(target);
        const contentSig = contentStateSignature(target, nodes);
        const prevContentSig = contentSignatures.get(id);
        if (prevContentSig !== undefined && prevContentSig !== contentSig) contentChanged = true;
        contentSignatures.set(id, contentSig);
        inspectedSlides.push({ slide: target, nodes });
      }
      if (contentChanged) {
        serial++;
        invalidateCache(false);
      }
    } else if (contentId !== undefined) {
      if (typeof contentId !== 'string' || !deck.nodes.has(contentId)) throw Error('UNKNOWN_SLIDE');
      slide = deck.nodes.get(contentId)!;
      slideNodes = inspectLayers(slide);
      const contentSig = contentStateSignature(slide, slideNodes);
      const prevContentSig = contentSignatures.get(contentId);
      if (prevContentSig !== undefined && prevContentSig !== contentSig) {
        serial++;
        invalidateCache(false);
      }
      contentSignatures.set(contentId, contentSig);
    }
    const currentRevision = session + '-' + serial;
    const view = (api.viewport as typeof api.viewport & { slidesView: string }).slidesView;
    const focus = api.currentPage.focusedSlide?.id ?? null;
    const entry = operationId ? history.get(operationId) : undefined;
    const operation = operationId
      ? (entry?.result ?? { operationId, status: entry ? 'running' : 'unknown' })
      : undefined;
    const canonicalFieldsKey = validatedFields ? validatedFields.toSorted().join(',') : 'all';
    const canonicalCursorKey = validatedCursor
      ? [validatedCursor.slideIndex, validatedCursor.layerOffset]
      : null;
    const cacheKey = serialize([
      session,
      summary.pageId,
      currentRevision,
      contentId ?? '',
      validatedContentIds ?? null,
      canonicalCursorKey,
      canonicalFieldsKey,
      compact,
      offset,
      limit,
      sectionOffset,
      layerOffset,
      transitions,
      exportOrder,
    ]);
    const gridsKey = serialize(summary.grids);
    const paginatedTransitions =
      transitions && !validatedContentIds
        ? summary.items.map(item => deck.transitions.get(item.id))
        : undefined;
    const rawTransitionKey = paginatedTransitions ? serialize(paginatedTransitions) : null;
    const cached = readCache.get(cacheKey);
    if (cached && cached.gridsKey === gridsKey && cached.view === view && cached.focus === focus) {
      if (transitions && cached.rawTransitionKey !== rawTransitionKey) {
        if ('items' in cached.payload) {
          const refreshedItems = cached.payload.items.map((item, i) => {
            const t = paginatedTransitions![i];
            return t !== undefined ? { ...item, transition: t } : item;
          });
          cached.payload = { ...cached.payload, items: refreshedItems };
        }
        cached.rawTransitionKey = rawTransitionKey;
      }
      const cachedPayload = cached.payload;
      const candidate: SlidesReadResult =
        'contents' in cachedPayload
          ? { ...cachedPayload, ...(operation !== undefined ? { operation } : {}) }
          : { ...cachedPayload, ...(operation !== undefined ? { operation } : {}) };
      if (
        !('contents' in candidate) ||
        operation === undefined ||
        utf8Bytes(serialize(candidate)) <= MAX_CONTENT_BYTES ||
        (candidate.contents.length <= 1 && (candidate.contents[0]?.layers.length ?? 0) <= 1)
      ) {
        return candidate;
      }
    }
    if (validatedContentIds !== undefined) {
      const emptyNullEnvelopeBytes = utf8Bytes(
        serialize({
          editorType: summary.editorType,
          pageId: summary.pageId,
          total: summary.total,
          contents: [],
          nextContentCursor: null,
          contentVersion: 2,
          revision: currentRevision,
          view,
          focus,
          ...(deck.stale ? { warning: 'STALE_GRID' as const } : {}),
          ...(operation !== undefined ? { operation } : {}),
        }),
      );
      const { contents, nextContentCursor } = readMultiSlideContent(
        inspectedSlides,
        validatedCursor,
        emptyNullEnvelopeBytes,
        { compact, contentFields: validatedFields },
      );
      const basePayload: Omit<SlidesReadMultiContentResult, 'operation'> = {
        editorType: summary.editorType,
        pageId: summary.pageId,
        total: summary.total,
        contents,
        nextContentCursor,
        contentVersion: 2,
        revision: currentRevision,
        view,
        focus,
        ...(deck.stale ? { warning: 'STALE_GRID' as const } : {}),
      };
      if (!cached) {
        if (readCache.size >= 64) {
          const oldest = readCache.keys().next().value;
          if (oldest !== undefined) readCache.delete(oldest);
        }
        readCache.set(cacheKey, {
          gridsKey,
          view,
          focus,
          rawTransitionKey,
          payload: basePayload,
        });
      }
      return {
        ...basePayload,
        ...(operation !== undefined ? { operation } : {}),
      };
    }
    const items: (SlideReadItem & { transition?: SlideTransition })[] = paginatedTransitions
      ? summary.items.map((item, i) => {
          const t = paginatedTransitions[i];
          return t !== undefined ? { ...item, transition: t } : item;
        })
      : summary.items;
    const content =
      slide && slideNodes
        ? readContentFromNodes(slide, slideNodes, layerOffset, {
            compact,
            contentFields: validatedFields,
          })
        : undefined;
    const exportPlan = exportOrder ? planSlideExport(api, offset, limit) : undefined;
    const sections = !compact
      ? deck.rows
          .slice(sectionOffset, sectionOffset + 100)
          .map(r => [r.id, r.name.slice(0, 160)] as [string, string])
      : undefined;
    const nextSectionOffset =
      !compact && deck.rows.length > sectionOffset + 100 ? sectionOffset + 100 : undefined;
    const basePayload: Omit<SlidesReadSummaryResult, 'operation'> = {
      ...summary,
      items,
      ...(content ? { content } : {}),
      ...(exportPlan ? { exportPlan } : {}),
      contentVersion: 2,
      revision: currentRevision,
      view,
      focus,
      ...(sections !== undefined ? { sections } : {}),
      ...(nextSectionOffset !== undefined ? { nextSectionOffset } : {}),
      ...(deck.stale ? { warning: 'STALE_GRID' } : {}),
    };
    if (readCache.size >= 64) {
      const oldest = readCache.keys().next().value;
      if (oldest !== undefined) readCache.delete(oldest);
    }
    readCache.set(cacheKey, {
      gridsKey,
      view,
      focus,
      rawTransitionKey,
      payload: basePayload,
    });
    return {
      ...basePayload,
      ...(operation ? { operation } : {}),
    };
  };
  return {
    slides_read: slidesRead as SlidesReadHandler,
    slides_source: createSlidesSourceHandler(api),
    slides_build: write(SlideBuildSchema),
    slides_edit: write(SlideEditSchema),
    slides_delete: write(SlideDeleteSchema),
    slides_view: write(SlideViewSchema),
  };
}
