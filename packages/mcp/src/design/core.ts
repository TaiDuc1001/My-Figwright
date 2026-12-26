import type { CallToolResult, Tool } from '@modelcontextprotocol/server';

import { normalizeIdArgs } from '../node-id.js';
import { checkBatchOps } from '../tools/wire-schema.js';
import { Snapshots } from './changes.js';
import { extras, checks } from './extras.js';
import { guard, target, scope, type Args, type Read } from './guard.js';
import type { History } from './history.js';
import { audit, brief, inventory } from './layout.js';

export type Dispatch = (
  name: string,
  args: Args,
  signal?: AbortSignal,
  meta?: Args,
) => Promise<CallToolResult>;
const json = (v: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(v) }],
});
const fail = (text: string): CallToolResult => ({
  isError: true,
  content: [{ type: 'text', text }],
});
function unpack(v: CallToolResult): Args {
  const msg = v.content.find(c => c.type === 'text')?.text;
  if (!msg || v.isError) throw Error(msg?.slice(0, 500) || 'No text response');
  const obj = JSON.parse(msg);
  if (!obj || obj.ok === false) throw Error('Upstream operation was not confirmed');
  return obj;
}
export class DesignTools {
  snapshots = new Snapshots();
  native: Map<string, Pick<Tool, 'name' | 'annotations'>>;
  send: Dispatch;
  history: History;
  queue = Promise.resolve();
  private sessionCount?: () => Promise<number>;
  constructor(
    tools: Pick<Tool, 'name' | 'annotations'>[],
    send: Dispatch,
    history: History,
    sessionCount?: () => Promise<number>,
  ) {
    this.native = new Map(tools.map(x => [x.name, x]));
    this.send = send;
    this.history = history;
    if (sessionCount) this.sessionCount = sessionCount;
  }
  execute(name: string, args: Args, signal?: AbortSignal, meta?: Args) {
    // Keep target selection and dependent operations in the same critical section.
    if (
      name !== 'use_file' &&
      name !== 'get_design_context' &&
      name !== 'get_local_components' &&
      name !== 'design_patch' &&
      name !== 'design_changes' &&
      this.native.get(name)?.annotations?.readOnlyHint === true
    )
      return this.run(name, args, signal, meta);
    const task = this.queue.then(() => this.run(name, args, signal, meta));
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }
  private async run(name: string, input: Args, signal?: AbortSignal, meta?: Args) {
    const start = performance.now();
    let rpc = 0,
      ops = Array.isArray(input.ops) ? input.ops.length : 0,
      skipped = 0,
      adjustments = 0,
      hit = false,
      category = 'validation',
      writeSent = false;
    const call: Dispatch = async (t, a) => {
      signal?.throwIfAborted();
      rpc++;
      if (this.native.get(t)?.annotations?.readOnlyHint === false && t !== 'use_file')
        writeSent = true;
      return this.send(t, a, signal, t === name ? meta : undefined);
    };
    const read: Read = async (t, a = {}) => unpack(await call(t, a));
    const file = async (write = false) => target((await read('list_files')).files, write);
    const info = async (nodeIds: string[], boundsOnly = false) =>
      (await read('get_nodes_info', { nodeIds, ...(boundsOnly ? { boundsOnly: true } : {}) }))
        .nodes as (Args | null)[];
    const handle = async (): Promise<CallToolResult> => {
      signal?.throwIfAborted();
      const spec = this.native.get(name);
      if (spec) {
        const writing =
          spec.annotations?.readOnlyHint === false &&
          ![
            'use_file',
            'save_screenshots',
            'export_pdf',
            'save_image_fills',
            'export_video',
          ].includes(name);
        const validateTarget =
          writing &&
          (!this.sessionCount ||
            (await this.sessionCount()) > 1 ||
            name === 'resize_nodes' ||
            (name === 'batch' && input.ops?.some((op: Args) => op.tool === 'resize_nodes')));
        const initial = validateTarget ? await file(true) : null;
        const checked = await guard(name, input, read);
        adjustments = checked.notes.length;
        if (initial && rpc > 1 && scope(initial) !== scope(await file(true)))
          throw Error('Destination changed during validation.');
        category = 'upstream';
        const r = await call(name, checked.args);
        if (
          name === 'get_document' &&
          r.isError &&
          r.content.some(c => c.type === 'text' && c.text.includes('does not exist'))
        )
          return {
            ...r,
            content: [
              ...r.content,
              {
                type: 'text',
                text: 'Refresh design_page_summary, then read each surviving frame with design_tree. Do not reuse stale child indices.',
              },
            ],
          };
        if (adjustments)
          return {
            ...r,
            _meta: { ...r['_meta'], designAdjustments: checked.notes },
            content: [...r.content, { type: 'text', text: checked.notes.join(', ') }],
          };
        return r;
      }
      if (!Object.hasOwn(extras, name)) throw Error('Unknown tool');
      const a: Args = extras[name as keyof typeof extras].schema.parse(input);
      const limit = a.limit ?? 60,
        startAt = a.offset ?? 0;
      const page = (list: unknown[]) => ({
        total: list.length,
        items: list.slice(startAt, startAt + limit),
        nextOffset: list.length > startAt + limit ? startAt + limit : null,
      });
      if (name === 'design_stats') return json(this.history.stats(a.hours));
      if (name === 'design_validate_batch') {
        const g = await guard('batch', a, read);
        const rejection = checkBatchOps(g.args);
        if (rejection) throw Error(rejection.message);
        adjustments = g.notes.length;
        return json({
          checked: ops,
          adjustments: g.notes,
          scope: 'Design checks only, no writes.',
        });
      }
      if (name === 'design_page_summary') {
        const f = await file();
        const scan = await read('scan_nodes_by_types', {
          types: ['FRAME', 'SECTION', 'COMPONENT', 'COMPONENT_SET'],
        });
        if (scope(await file()) !== scope(f)) throw Error('Destination changed during scan');
        return json({
          file: f.fileName,
          page: f.currentPage,
          ...page(scan.nodes.filter((n: Args) => n.parentId === f.currentPage.id).map(brief)),
          truncated: scan.truncated ?? false,
        });
      }
      if (name === 'design_tree') {
        const c = await read('get_design_context', {
          nodeId: a.nodeId,
          depth: a.depth ?? 2,
          detail: 'compact',
        });
        const nodes: Args[] = [];
        function visit(n: Args, parentId?: string) {
          nodes.push({ ...brief(n), parentId });
          for (const child of n.children ?? []) visit(child, n.id);
        }
        for (const node of c.nodes) visit(node);
        return json(page(nodes));
      }
      if (name === 'design_bounds')
        return json({ nodes: (await info(a.nodeIds, true)).map(n => (n ? brief(n) : null)) });
      const patch = name === 'design_patch';
      const before = await file(patch && !!a.apply);
      const [root] = await info([a.nodeId]);
      if (!root || root.id !== a.nodeId)
        throw Error('Missing node. Use the current node ID from design_page_summary.');
      if (scope(before) !== scope(await file(patch && !!a.apply)))
        throw Error('Destination changed during read.');
      if (name === 'design_changes') {
        const snapshot = this.snapshots.record(
          root,
          scope(before),
          a.previous,
          a.summaryOnly ? 0 : limit,
        );
        hit = !!a.previous;
        return json(
          a.summaryOnly
            ? { token: snapshot.token, total: snapshot.total, counts: snapshot.counts }
            : snapshot,
        );
      }
      if (patch) {
        const plan = this.snapshots.plan(
          root,
          scope(before),
          a.token,
          a.updates.map((u: Args) => normalizeIdArgs(u)),
        );
        hit = true;
        ops = plan.ops.length;
        skipped = plan.skipped;
        if (!a.apply || !ops) return json({ applied: false, unchanged: !ops, ...plan });
        if (!this.native.has('batch')) throw Error('No upstream batch support');
        category = 'upstream';
        this.snapshots.entries.delete(a.token);
        const r = await call('batch', { ops: plan.ops });
        if (r.isError) return r;
        const result = unpack(r);
        if (!result.ok || result.results?.length !== ops || result.results.some((x: Args) => !x.ok))
          throw Error('Unexpected batch result');

        return json({ applied: true, skipped, results: result.results });
      }
      if (name === 'design_audit') return json(audit(root, a.checks ?? checks, limit));
      if (name === 'design_styles')
        return json({
          ...(a.include !== 'typography' ? { colors: page(inventory(root, false)) } : {}),
          ...(a.include !== 'colors' ? { typography: page(inventory(root, true)) } : {}),
        });
      throw Error('Unsupported operation');
    };
    let result: CallToolResult;
    try {
      result = await handle();
      if (!result.isError) category = 'ok';
      else if (result.content.some(c => c.type === 'text' && c.text.includes('rolled back')))
        category = 'rolled_back';
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Design tool failure';
      if (writeSent) category = 'verify_write';
      else if (/snapshot|Live frame changed/i.test(msg)) category = 'stale_snapshot';
      else if (/page is not|selection empty/i.test(msg)) category = 'missing_scope';
      else if (/file|destination/i.test(msg)) category = 'destination';
      else if (/resize|zero-height|needs height/i.test(msg)) category = 'resize';
      else if (/not reversible/i.test(msg)) category = 'irreversible_op';
      result = fail(
        'My Figwright: ' +
          msg.slice(0, 600) +
          (writeSent ? ' Verify live state before retrying any write.' : ''),
      );
    }
    this.history.write({
      name: this.native.has(name) || Object.hasOwn(extras, name) ? name : 'unknown',
      ms: performance.now() - start,
      ok: !result.isError,
      req: Buffer.byteLength(JSON.stringify(input)),
      res: Buffer.byteLength(JSON.stringify(result)),
      ops,
      skipped,
      adjustments,
      hit,
      rpc,
      category,
    });
    return result;
  }
}
