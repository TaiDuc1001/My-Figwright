import { createHash } from 'node:crypto';

import { newId } from '@figwright/shared';
import { z } from 'zod';

import type { ConnectedFile, SessionDispatch } from './list-files.js';
import { openNotesDesktop } from './notes-windows.js';
import type { ToolSpec } from './spec.js';

const content = z
  .string()
  .max(12000)
  .refine(
    s => !/[\p{Cc}\p{Cs}]/u.test(s.replaceAll(/\r?\n/gu, '')),
    'Use plain text with LF or CRLF, no tabs or control keys',
  );
const schema = z.strictObject({
  action: z.enum(['read', 'set', 'append', 'clear', 'preview', 'status']),
  items: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(128),
        text: content.optional(),
        expected: content
          .optional()
          .describe('Exact previous plain text from read. Required to change existing notes.'),
      }),
    )
    .min(1)
    .max(50)
    .optional(),
  revision: z.string().min(1).max(128).optional(),
  operationId: z.string().min(1).max(128).optional(),
  foreground: z
    .boolean()
    .optional()
    .describe('Set true only after user agrees to foreground keyboard input.'),
});
export const slidesNotesTool: ToolSpec = {
  name: 'slides_notes',
  kind: 'write',
  destructive: true,
  inputSchema: schema,
  description:
    'Windows x64, English Figma Desktop. Pin use_file, then slides_read for revision. Up to 50 IDs. preview checks targets. read takes items:[{id}] without keyboard input. set/append take {id,text}, clear takes {id,expected}. Supply exact expected for existing notes. Formatting may be lost. Writes need revision, unique operationId and consent for foreground:true. Pause typing. status takes only operationId. Re-read unverified notes before resuming with a fresh revision and ID.',
};

type Args = z.infer<typeof schema>;
type Item = NonNullable<Args['items']>[number];
type Deck = {
  revision: string;
  view: string;
  focus: string | null;
  pageId: string;
  items: { id: string }[];
  nextOffset: number | null;
};
type Row = { id: string; status: string; text?: string };
type Result = {
  elapsedMs?: number;
  nextIndex?: number;
  windowRestored?: boolean;
  revision?: string;
  status: string;
  items: Row[];
  reason?: string;
  restored?: boolean;
  operationId?: string;
};
type Deps = {
  files: () => Promise<{ files: ConnectedFile[] }>;
  dispatch: SessionDispatch;
  desktop?: typeof openNotesDesktop;
};
const norm = (s: string) => s.replaceAll('\r\n', '\n');
function validate(a: Args) {
  if (a.action === 'status') {
    if (!a.operationId || a.items || a.foreground !== undefined || a.revision)
      throw Error('STATUS_REQUIRES_ONLY_OPERATION_ID');
    return;
  }
  if (!a.items || !a.revision) throw Error('ITEMS_AND_REVISION_REQUIRED');
  if (new Set(a.items.map(i => i.id)).size !== a.items.length) throw Error('DUPLICATE_SLIDE');
  if (a.action === 'preview') return;
  if (a.action !== 'read' && (!a.operationId || !a.foreground))
    throw Error('FOREGROUND_AND_OPERATION_ID_REQUIRED');
  for (const i of a.items) {
    if (a.action === 'read' && (i.text !== undefined || i.expected !== undefined))
      throw Error('READ_IDS_ONLY');
    if (a.action === 'clear' && (i.text !== undefined || i.expected === undefined))
      throw Error('CLEAR_REQUIRES_EXPECTED');
    if ((a.action === 'set' || a.action === 'append') && !i.text?.trim())
      throw Error('TEXT_REQUIRED');
  }
}

export function createNotesHandler(deps: Deps) {
  const history = new Map<string, { digest: string; result: Result }>();
  let active = false;
  return async (raw: unknown, scope = '', signal?: AbortSignal): Promise<Result> => {
    const a = schema.parse(raw);
    validate(a);
    const key = JSON.stringify([scope, a.operationId]);
    const previous = history.get(key);
    if (a.action === 'status') return previous?.result ?? { status: 'unknown', items: [] };
    const write = a.action !== 'read' && a.action !== 'preview';
    const digest = createHash('sha256').update(JSON.stringify(a)).digest('hex');
    if (write && previous) {
      if (previous.digest !== digest) throw Error('OPERATION_ID_CONFLICT');
      return previous.result;
    }
    if (active) throw Error('NOTES_BUSY');
    const started = performance.now();
    active = true;
    const result: Result = {
      status: 'running',
      items: a.items!.map(i => ({ id: i.id, status: 'notAttempted' })),
    };
    if (write) {
      result.operationId = a.operationId!;
      history.set(key, { digest, result });
      if (history.size > 64) history.delete(history.keys().next().value!);
    }
    try {
      await execute(deps, a, result, signal);
      result.status = a.action === 'preview' ? 'preview' : 'completed';
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      result.reason = /^[A-Z][A-Z_0-9]*$/.test(msg) ? msg : 'NOTES_INTERRUPTED';
      result.nextIndex = result.items.findIndex(
        i => !['verified', 'unchanged', 'read', 'targetValid'].includes(i.status),
      );
      result.status = result.items.some(i =>
        ['verified', 'unchanged', 'unverified', 'read'].includes(i.status),
      )
        ? 'partial'
        : 'stopped';
    } finally {
      result.elapsedMs = Math.round(performance.now() - started);
      active = false;
    }
    return result;
  };
}

async function execute(deps: Deps, a: Args, result: Result, signal?: AbortSignal) {
  const ensureActive = () => {
    if (signal?.aborted) throw Error('NOTES_CANCELLED');
  };
  ensureActive();
  const { files } = await deps.files();
  const file = files.find(f => f.bound);
  if (
    !file?.fileName ||
    file.duplicateName ||
    file.error ||
    file.editorType !== 'slides' ||
    !file.currentPage
  )
    throw Error('PIN_UNIQUE_SLIDES_FILE');
  const dispatch = (name: string, args: unknown) => deps.dispatch(file.sessionId, name, args, 5000);
  const read = async (offset = 0, limit = 100) => {
    const d = (await dispatch('slides_read', { compact: true, limit, offset })) as Deck;
    if (d.pageId !== file.currentPage!.id || d.revision !== (result.revision ?? a.revision))
      throw Error('STALE_REVISION');
    return d;
  };
  const start = await read();
  result.revision = start.revision;
  const ids = start.items.map(i => i.id);
  let next = start.nextOffset;
  while (next !== null) {
    ensureActive();
    if (next !== ids.length || next === 0) throw Error('INVALID_SLIDE_ORDER');
    // eslint-disable-next-line no-await-in-loop -- each page supplies the next cursor
    const page = await read(next);
    if (!page.items.length) throw Error('INVALID_SLIDE_ORDER');
    ids.push(...page.items.map(i => i.id));
    next = page.nextOffset;
  }
  for (const row of result.items) if (!ids.includes(row.id)) throw Error('UNKNOWN_SLIDE');
  ensureActive();
  const desktop = (deps.desktop ?? openNotesDesktop)(file.fileName);
  let current = start.focus,
    view = start.view;
  const check = async () => {
    const d = await read(0, 1);
    if (d.focus !== current || d.view !== view) throw Error('SLIDE_CHANGED');
  };
  const select = async (id: string | null, mode = 'single-slide') => {
    await check();
    if (mode === view && id === current) return;
    const v = (await dispatch('slides_view', {
      mode,
      ...(id && mode === 'single-slide' ? { id } : {}),
      revision: result.revision,
      operationId: newId(),
      requestId: newId(),
    })) as { status: string; revision: string };
    if (v.status !== 'verified' || !v.revision) throw Error('VIEW_NOT_VERIFIED');
    // Only our own verified slides_view may advance the pinned deck revision.
    result.revision = v.revision;
    current = id;
    view = mode;
    if (mode === 'single-slide') await check();
  };
  let opened = false;
  try {
    await desktop.request('open');
    opened = true;
    if (a.action === 'preview') {
      for (const r of result.items) r.status = 'targetValid';
      return;
    }
    if (start.view === 'single-slide' && !start.focus) throw Error('NO_FOCUSED_SLIDE');
    /* eslint-disable no-await-in-loop -- only one slide can own native keyboard focus */
    for (const [index, row] of result.items.entries()) {
      ensureActive();
      const item: Item = a.items![index]!;
      await select(item.id);
      const number = ids.indexOf(item.id) + 1;
      const old = await desktop.request('read', number);
      await check();
      if (a.action === 'read') {
        row.text = old;
        row.status = 'read';
        continue;
      }
      const text =
        a.action === 'clear' ? '' : (a.action === 'append' ? old : '') + norm(item.text!);
      if (text === old) {
        row.status = 'unchanged';
        continue;
      }
      if (old !== norm(item.expected ?? '')) {
        row.status = 'conflict';
        throw Error('NOTES_CONFLICT');
      }
      if (text.length > 12000 || !content.safeParse(text).success) throw Error('INVALID_NOTE_TEXT');
      ensureActive();
      if ((await desktop.request('prepare', number)) !== old) throw Error('NOTES_CONFLICT');
      await check();
      ensureActive();
      row.status = 'unverified';
      if ((await desktop.request('commit', number, old, text)) !== text)
        throw Error('NOTES_VERIFY_FAILED');
      await check();
      ensureActive();
      const other = ids[number] ?? ids[number - 2];
      if (!other) throw Error('NOTES_SINGLE_SLIDE_UNVERIFIED');
      await select(other);
      // The plugin reports focus before the native notes editor has switched slides.
      await desktop.request('observe', ids.indexOf(other) + 1);
      await select(item.id);
      if ((await desktop.request('read', number)) !== text) throw Error('NOTES_VERIFY_FAILED');
      await check();
      row.status = 'verified';
    }
    /* eslint-enable no-await-in-loop */
  } finally {
    try {
      if (opened && a.action !== 'preview') {
        try {
          if (start.view === 'grid' && start.focus && current !== start.focus)
            await select(start.focus);
          await select(start.focus, start.view);
          result.restored = true;
        } catch {
          result.restored = false;
        }
        if (a.foreground && a.action !== 'read') {
          try {
            result.windowRestored = (await desktop.request('restore')) === 'restored';
          } catch {
            result.windowRestored = false;
          }
        }
      }
    } finally {
      desktop.close();
    }
  }
}
