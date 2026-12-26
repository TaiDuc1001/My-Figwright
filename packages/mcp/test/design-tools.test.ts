import assert from 'node:assert/strict';

import type { Tool, CallToolResult } from '@modelcontextprotocol/server';
import { test } from 'vitest';

import { Snapshots } from '../src/design/changes.js';
import { DesignTools } from '../src/design/core.js';
import { guard, type Args } from '../src/design/guard.js';
import { History } from '../src/design/history.js';
import { audit, inventory } from '../src/design/layout.js';

const paint = { type: 'SOLID', color: { r: 1, g: 1, b: 1 } };
function frame(): Args {
  return {
    id: '1:2',
    name: 'Private frame',
    type: 'FRAME',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    fills: [paint],
    children: [
      {
        id: '1:3',
        type: 'TEXT',
        name: 'Title',
        characters: 'abc',
        parentId: '1:2',
        x: 10,
        y: 10,
        width: 60,
        height: 40,
        fills: [paint],
      },
      { id: '1:4', type: 'VECTOR', x: 20, y: 25, width: 90, height: 1, visible: true, opacity: 1 },
    ],
  };
}
const reply = (d: Args): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(d) }],
});
const decode = (r: CallToolResult) => {
  const text = (r.content[0] as Args).text;
  assert(!r.isError, text);
  return JSON.parse(text);
};
function harness() {
  const root = frame();
  const dest = {
    fileName: 'test',
    currentPage: { id: '1:1' },
    sessionId: 'a',
    bound: false,
    routed: true,
  };
  const files = [dest];
  const history = new History(':memory:');
  const calls: { name: string; args: Args }[] = [];
  const specs: Tool[] = [
    'batch',
    'get_screenshot',
    'get_document',
    'get_design_context',
    'resize_nodes',
    'delete_nodes',
    'get_local_components',
  ].map(name => ({
    name,
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: name.startsWith('get_') },
  }));
  const state = { disconnect: false, switchPage: false };
  const core = new DesignTools(
    specs,
    async (name, args) => {
      calls.push({ name, args });
      if (name === 'list_files') return reply({ files });
      if (name === 'get_nodes_info') {
        if (state.switchPage) dest.currentPage.id = 'other';
        return reply({
          nodes: args.nodeIds.map(
            (id: string) => [root, ...root.children].find(n => n.id === id) ?? null,
          ),
        });
      }
      if (name === 'get_metadata') return reply({ pages: [{ id: '1:1' }] });
      if (name === 'get_selection') return reply({ nodes: [] });
      if (name === 'batch') {
        if (state.disconnect) throw Error('response interrupted');
        return reply({ ok: true, results: args.ops.map(() => ({ ok: true })) });
      }
      if (name === 'get_screenshot')
        return { content: [{ type: 'image', mimeType: 'image/png', data: 'test' }] };
      return reply({ ok: true });
    },
    history,
  );
  const snap = async () => decode(await core.execute('design_changes', { nodeId: root.id })).token;
  return { core, files, root, calls, history, snap, state };
}
test('native images pass intact, logs omit node names and content', async () => {
  const { core, history } = harness();
  const r = await core.execute('get_screenshot', { nodeIds: ['Secret'] });
  assert.deepEqual(r.content, [{ type: 'image', mimeType: 'image/png', data: 'test' }]);
  const stats = history.stats();
  assert.equal(stats.tools.length, 1);
  assert.equal(stats.tools[0]!.calls, 1);
  assert.doesNotMatch(
    JSON.stringify(history.db!.prepare('SELECT * FROM calls').all()),
    /Secret|test|image\/png/,
  );
});
test('invalid reads fail before the original tool is dispatched', async () => {
  const { core, calls } = harness();
  for (const [tool, args] of [
    ['get_document', { depth: 1 }],
    ['get_local_components', {}],
    ['get_design_context', { nodeId: '1:1' }],
  ] as const)
    assert((await core.execute(tool, args)).isError);
  assert.deepEqual(
    calls.map(x => x.name),
    ['get_selection', 'get_metadata'],
  );
});
test('batch preflight refuses destructive operations and mixed or unknown zero-height nodes', async () => {
  const { core, calls } = harness();
  for (const op of [
    { tool: 'delete_nodes', params: { nodeIds: ['1:3'] } },
    { tool: 'resize_nodes', params: { nodeIds: ['1:4', 'missing'], height: 0, width: 40 } },
    { tool: 'resize_nodes', params: { nodeIds: ['$0'], height: 0, width: 40 } },
  ]) {
    assert((await core.execute('batch', { ops: [op] })).isError);
  }
  assert(!calls.some(c => c.name === 'batch'));
});
test('known vector corrected without modifying caller or batch references', async () => {
  const { core, calls } = harness();
  const p = { nodeIds: ['1:4'], width: 50, height: 0 };
  const res = await core.execute('batch', { ops: [{ tool: 'resize_nodes', params: p }] });
  assert.equal(p.height, 0);
  assert.equal(calls.at(-1)?.args.ops[0].params.height, 0.01);
  assert.equal(res.content.length, 2);
  assert(decode(res).ok);
  const q = await guard('resize_nodes', p, async () => ({ nodes: [{ type: 'LINE' }] }));
  assert.equal(q.args.height, 0);
});
test('refuses writes with ambiguous destination or a changed page', async () => {
  const { core, calls, files, state } = harness();
  files.push({ ...files[0]!, sessionId: 'b', routed: false });
  assert((await core.execute('delete_nodes', { nodeIds: ['1:4'] })).isError);
  files[0]!.bound = true;
  state.switchPage = true;
  assert((await core.execute('resize_nodes', { nodeIds: ['1:4'], width: 50, height: 0 })).isError);
  assert(!calls.some(c => ['delete_nodes', 'resize_nodes'].includes(c.name)));
});
test('preview and commit merge position and skip unchanged properties, token consumed once', async () => {
  const { core, calls, snap } = harness();
  const p = {
    nodeId: '1:2',
    token: await snap(),
    updates: [
      { nodeId: '1:3', characters: 'abc', fillHex: '#FFFFFF', x: 12, y: 14 },
      { nodeId: '1:4', opacity: 0.7 },
    ],
  };
  const plan = decode(await core.execute('design_patch', p));
  assert.equal(plan.skipped, 2);
  assert.equal(plan.ops.length, 2);
  assert(!calls.some(c => c.name === 'batch'));
  assert(decode(await core.execute('design_patch', { ...p, apply: true })).applied);
  assert((await core.execute('design_patch', { ...p, apply: true })).isError);
  assert.equal(calls.filter(c => c.name === 'batch').length, 1);
});
test('snapshot detects edits, removal and addition, refuses stale writes', async () => {
  const { core, root, snap, calls } = harness();
  const token = await snap();
  root.children[0].characters = 'manual edit';
  root.children[1].id = '1:7';
  const changes = decode(
    await core.execute('design_changes', { nodeId: root.id, previous: token }),
  );
  assert.deepEqual(changes.removed, ['1:4']);
  assert.equal(changes.counts.added, 1);
  assert(changes.changed.some((x: Args) => x.id === '1:3'));
  assert(
    (
      await core.execute('design_patch', {
        nodeId: root.id,
        token,
        updates: [{ nodeId: '1:3', characters: 'overwrite' }],
        apply: true,
      })
    ).isError,
  );
  assert(!calls.some(c => c.name === 'batch'));
});
test('snapshot scope, expiry, duplicate nodes, unknown fields and locked layers', () => {
  const snapshots = new Snapshots(),
    root = frame();
  root.children[1].locked = true;
  const { token } = snapshots.record(root, 'page');
  for (const changes of [
    [{ nodeId: '1:3', fontSize: 44 }],
    [{ nodeId: '1:4', x: 1 }],
    [
      { nodeId: '1:3', x: 1 },
      { nodeId: '1:3', x: 2 },
    ],
  ])
    assert.throws(() => snapshots.plan(root, 'page', token, changes));
  assert.throws(() => snapshots.baseline(token, 'other', root.id));
  snapshots.entries.get(token)!.at = 0;
  assert.throws(() => snapshots.baseline(token, 'page', root.id));
});
test('no-op writes and interrupted writes are not replayed', async () => {
  const { core, snap, state, calls } = harness();
  const p = {
    nodeId: '1:2',
    token: await snap(),
    updates: [{ nodeId: '1:3', x: 10 }],
    apply: true,
  };
  assert(decode(await core.execute('design_patch', p)).unchanged);
  state.disconnect = true;
  p.updates[0]!.x = 15;
  const r = await core.execute('design_patch', p);
  assert(r.isError);
  assert.match((r.content[0] as Args).text, /Verify live state/);
  assert.equal(calls.filter(c => c.name === 'batch').length, 1);
});
test('audit filters hidden layers, reports likely connector crossing, overflow and contrast', () => {
  const f = frame();
  const issues = audit(f, ['overflow', 'connectors', 'contrast'], 20).issues;
  assert.deepEqual(
    issues.map(x => x.check),
    ['contrast', 'overflow', 'connectors'],
  );
  f.children[0].visible = false;
  assert.deepEqual(inventory(f, true), []);
  assert.equal(audit(f, ['connectors'], 20).issues.length, 0);
});
test('cancelled request never dispatches', async () => {
  const { core, calls } = harness();
  assert((await core.execute('delete_nodes', { nodeIds: ['1:4'] }, AbortSignal.abort())).isError);
  assert.equal(calls.length, 0);
});
