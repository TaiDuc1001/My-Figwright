import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  createError,
  createRequest,
  createResponse,
  decodeEnvelope,
  encodeEnvelope,
  ErrorCode,
  MIN_PLUGIN_VERSION,
  newId,
  PROTOCOL_VERSION,
  SystemMethod,
} from '@figwright/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { Follower } from '../../src/election/follower.js';
import { attachLeaderEndpoints } from '../../src/election/leader-endpoints.js';
import { Relay } from '../../src/relay/relay.js';
import { checkBatchOps, checkWireCall } from '../../src/tools/wire-schema.js';

type SandboxHandler = (params: unknown) => unknown | Promise<unknown>;
type SandboxHandlers = Record<string, SandboxHandler>;

interface PluginModules {
  NON_BATCHABLE: Readonly<Record<string, string>>;
  createBatchHandler: (figmaCtx: unknown, apply: SandboxHandlers) => SandboxHandler;
  createSandboxHandlers: (figmaCtx: unknown) => SandboxHandlers;
  dispatchSandboxMessage: (input: {
    raw: unknown;
    handlers: SandboxHandlers;
    editorType: string;
  }) => Promise<
    | {
        kind: 'reply';
        reply:
          | { kind: 'tool-result'; id: string; result: unknown }
          | { kind: 'tool-error'; id: string; code: string; message: string };
      }
    | { kind: 'ignore' }
  >;
  createToolCall: (input: { id: string; method: string; params?: unknown }) => unknown;
}

let cachedPluginModules: Promise<PluginModules> | null = null;

const loadPluginModules = (): Promise<PluginModules> => {
  if (cachedPluginModules !== null) return cachedPluginModules;
  cachedPluginModules = (async () => {
    const resolve = (rel: string): string => new URL(rel, import.meta.url).href;
    const batchMod = (await import(resolve('../../../plugin/src/handlers/batch.ts'))) as {
      NON_BATCHABLE: Readonly<Record<string, string>>;
      createBatchHandler: PluginModules['createBatchHandler'];
    };
    const registryMod = (await import(resolve('../../../plugin/src/handlers/registry.ts'))) as {
      createSandboxHandlers: PluginModules['createSandboxHandlers'];
    };
    const dispatcherMod = (await import(resolve('../../../plugin/src/dispatcher.ts'))) as {
      dispatchSandboxMessage: PluginModules['dispatchSandboxMessage'];
    };
    const bridgeMod = (await import(resolve('../../../plugin/protocol/bridge.ts'))) as {
      createToolCall: PluginModules['createToolCall'];
    };
    return {
      NON_BATCHABLE: batchMod.NON_BATCHABLE,
      createBatchHandler: batchMod.createBatchHandler,
      createSandboxHandlers: registryMod.createSandboxHandlers,
      dispatchSandboxMessage: dispatcherMod.dispatchSandboxMessage,
      createToolCall: bridgeMod.createToolCall,
    };
  })();
  return cachedPluginModules;
};

interface FakeNode {
  id: string;
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fills?: unknown[];
  strokes?: unknown[];
  parent: FakeContainer | null;
  removed: boolean;
  resize: (w: number, h: number) => void;
  remove: () => void;
}

interface FakeContainer {
  id: string;
  type: string;
  children: FakeNode[];
  flowStartingPoints: Array<{ nodeId: string; name: string }>;
  appendChild: (node: FakeNode) => void;
}

interface FakeDocHarness {
  figma: Record<string, unknown>;
  nodes: Map<string, FakeNode>;
  page: FakeContainer;
  commitUndo: ReturnType<typeof vi.fn<() => void>>;
  createFrameSpy: ReturnType<typeof vi.fn<() => FakeNode>>;
  createRectangleSpy: ReturnType<typeof vi.fn<() => FakeNode>>;
}

const makeFakeDoc = (editorType: 'figma' | 'figjam' | 'dev' | 'slides'): FakeDocHarness => {
  let seq = 10;
  const nodes = new Map<string, FakeNode>();
  const page: FakeContainer = {
    id: '0:1',
    type: 'PAGE',
    children: [],
    flowStartingPoints: [],
    appendChild(node: FakeNode) {
      if (node.parent !== null) {
        const prevIdx = node.parent.children.indexOf(node);
        if (prevIdx !== -1) node.parent.children.splice(prevIdx, 1);
      }
      node.parent = page;
      page.children.push(node);
    },
  };

  const makeNode = (type: string, defaultName: string): FakeNode => {
    const id = `1:${++seq}`;
    const node: FakeNode = {
      id,
      name: defaultName,
      type,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      fills: [],
      strokes: [],
      parent: null,
      removed: false,
      resize(w: number, h: number) {
        node.width = w;
        node.height = h;
      },
      remove() {
        node.removed = true;
        if (node.parent !== null) {
          const idx = node.parent.children.indexOf(node);
          if (idx !== -1) node.parent.children.splice(idx, 1);
        }
        nodes.delete(id);
      },
    };
    nodes.set(id, node);
    return node;
  };

  const makeContainerNode = (type: string, defaultName: string): FakeNode & FakeContainer => {
    const base = makeNode(type, defaultName);
    const children: FakeNode[] = [];
    const container = Object.assign(base, {
      children,
      flowStartingPoints: [] as Array<{ nodeId: string; name: string }>,
      appendChild(child: FakeNode) {
        if (child.parent !== null) {
          const prevIdx = child.parent.children.indexOf(child);
          if (prevIdx !== -1) child.parent.children.splice(prevIdx, 1);
        }
        child.parent = container;
        children.push(child);
      },
    });
    return container;
  };

  const createFrameSpy = vi.fn<() => FakeNode>(() => makeContainerNode('FRAME', 'Frame'));
  const createRectangleSpy = vi.fn<() => FakeNode>(() => makeNode('RECTANGLE', 'Rectangle'));
  const commitUndo = vi.fn<() => void>();

  const figmaApi: Record<string, unknown> = {
    editorType,
    mixed: Symbol('mixed'),
    currentPage: page,
    root: { children: [page] },
    commitUndo,
    createFrame: createFrameSpy,
    createRectangle: createRectangleSpy,
    getNodeByIdAsync: async (id: string) => {
      if (id === page.id) return page;
      return nodes.get(id) ?? null;
    },
    getFileThumbnailNodeAsync: async () => null,
    viewport: { center: { x: 0, y: 0 }, zoom: 1, bounds: { x: 0, y: 0, width: 800, height: 600 } },
    notify: () => ({ cancel: () => {} }),
  };

  return {
    figma: figmaApi,
    nodes,
    page,
    commitUndo,
    createFrameSpy,
    createRectangleSpy,
  };
};

interface LocalServerHarness {
  http: HttpServer;
  relay: Relay;
  port: number;
  detach: () => void;
  ws: WebSocket;
}

const activeServers: LocalServerHarness[] = [];

afterEach(async () => {
  await Promise.all(
    activeServers.map(async s => {
      if (s.ws.readyState === WebSocket.OPEN || s.ws.readyState === WebSocket.CONNECTING) {
        s.ws.close();
      }
      s.detach();
      await s.relay.stop();
      await new Promise<void>(resolve => s.http.close(() => resolve()));
    }),
  );
  activeServers.length = 0;
});

const startLocalBridge = async (
  handlers: SandboxHandlers,
  editorType: string,
  pluginMod: PluginModules,
): Promise<{ port: number; sessionId: string; follower: Follower }> => {
  const http = createServer();
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', () => resolve()));
  const port = (http.address() as AddressInfo).port;
  const relay = new Relay({
    serverVersion: '0.8.1',
    server: http,
    heartbeatIntervalMs: 60_000,
    heartbeatMaxMisses: 2,
    disconnectGraceMs: 30_000,
  });
  const detach = attachLeaderEndpoints(http, {
    relay,
    serverVersion: '0.8.1',
    rpcTimeoutMs: 5_000,
  });

  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  ws.binaryType = 'arraybuffer';
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  const sessionId = newId();
  const helloId = newId();
  await new Promise<void>((resolve, reject) => {
    const onMessage = (raw: WebSocket.RawData): void => {
      const env = decodeEnvelope(new Uint8Array(raw as ArrayBuffer));
      if (env.kind === 'res' && env.id === helloId) {
        ws.off('message', onMessage);
        resolve();
      }
    };
    ws.on('message', onMessage);
    ws.once('error', reject);
    ws.send(
      encodeEnvelope(
        createRequest({
          id: helloId,
          sessionId,
          method: SystemMethod.Hello,
          params: {
            clientType: 'plugin',
            clientVersion: MIN_PLUGIN_VERSION,
            protocolVersion: PROTOCOL_VERSION,
          },
        }),
      ),
    );
  });

  ws.on('message', async raw => {
    const env = decodeEnvelope(new Uint8Array(raw as ArrayBuffer));
    if (env.kind !== 'req') return;
    if (env.method === SystemMethod.Ping) {
      ws.send(
        encodeEnvelope(
          createResponse({ id: env.id, sessionId: env.sessionId, result: { ok: true } }),
        ),
      );
      return;
    }
    const outcome = await pluginMod.dispatchSandboxMessage({
      raw: pluginMod.createToolCall({ id: env.id, method: env.method, params: env.params }),
      handlers,
      editorType,
    });
    if (outcome.kind !== 'reply') return;
    if (outcome.reply.kind === 'tool-result') {
      ws.send(
        encodeEnvelope(
          createResponse({ id: env.id, sessionId: env.sessionId, result: outcome.reply.result }),
        ),
      );
    } else {
      ws.send(
        encodeEnvelope(
          createError({
            id: env.id,
            sessionId: env.sessionId,
            code: outcome.reply.code,
            message: outcome.reply.message,
          }),
        ),
      );
    }
  });

  activeServers.push({ http, relay, port, detach, ws });
  return {
    port,
    sessionId,
    follower: new Follower({ leaderUrl: `http://127.0.0.1:${port}` }),
  };
};

describe('NON_BATCHABLE enforcement for Slides tools', () => {
  const validSlidesOps: Array<{ tool: string; params: Record<string, unknown> }> = [
    {
      tool: 'slides_build',
      params: {
        revision: 'r1',
        operationId: 'op1',
        slides: [{ key: 's1' }],
      },
    },
    {
      tool: 'slides_edit',
      params: {
        revision: 'r1',
        operationId: 'op2',
        ops: [{ op: 'create' }],
      },
    },
    {
      tool: 'slides_delete',
      params: {
        revision: 'r1',
        operationId: 'op3',
        ids: ['1:1'],
      },
    },
    {
      tool: 'slides_view',
      params: {
        revision: 'r1',
        operationId: 'op4',
        mode: 'grid',
      },
    },
  ];

  it('registers NON_BATCHABLE reasons for all four Slides write tools and validates inner op schemas on the server', () => {
    const modPromise = loadPluginModules();
    return modPromise.then(mod => {
      for (const { tool, params } of validSlidesOps) {
        expect(mod.NON_BATCHABLE[tool]).toBeTruthy();
        expect(checkBatchOps({ ops: [{ tool, params }] })).toBeNull();
        expect(checkWireCall('batch', { ops: [{ tool, params: {} }] })).toMatchObject({
          code: ErrorCode.InvalidParams,
        });
      }
      return;
    });
  }, 20_000);

  it('refuses slides_build, slides_edit, slides_delete, and slides_view inside sandbox batch before any op runs', async () => {
    const mod = await loadPluginModules();
    const doc = makeFakeDoc('figma');
    const handlers = mod.createSandboxHandlers(doc.figma);
    const batchHandler = mod.createBatchHandler(doc.figma, handlers);

    for (const { tool, params } of validSlidesOps) {
      await expect(batchHandler({ ops: [{ tool, params }] })).rejects.toThrow(
        new RegExp(`not batchable.*${mod.NON_BATCHABLE[tool]!}`),
      );
      await expect(
        batchHandler({
          ops: [
            { tool: 'create_frame', params: { name: 'ShouldNotExist' } },
            { tool, params },
          ],
        }),
      ).rejects.toThrow(/not batchable/);
    }

    expect(doc.createFrameSpy).not.toHaveBeenCalled();
    expect(doc.page.children).toHaveLength(0);
  });

  it('rejects batch containing Slides writes over local /rpc -> Relay -> sandbox bridge with zero side effects', async () => {
    const mod = await loadPluginModules();
    const doc = makeFakeDoc('figma');
    const handlers = mod.createSandboxHandlers(doc.figma);
    const { follower, sessionId } = await startLocalBridge(handlers, 'figma', mod);

    for (const { tool, params } of validSlidesOps) {
      const resp = await follower.sendRpc(
        'batch',
        {
          ops: [
            { tool: 'create_frame', params: { name: 'ShouldNotExist' } },
            { tool, params },
          ],
        },
        undefined,
        sessionId,
      );
      expect(resp).toMatchObject({
        kind: 'err',
        code: ErrorCode.Internal,
        message: expect.stringContaining('not batchable'),
      });
      expect((resp as { message: string }).message).toContain(mod.NON_BATCHABLE[tool]!);
    }

    expect(doc.createFrameSpy).not.toHaveBeenCalled();
    expect(doc.page.children).toHaveLength(0);
  });
});

describe('Design preservation and editor isolation', () => {
  it('preserves create_frame, create_rectangle, set_fills, and batch (including $N refs and rollback) in Design', async () => {
    const mod = await loadPluginModules();
    const doc = makeFakeDoc('figma');
    const handlers = mod.createSandboxHandlers(doc.figma);

    expect(checkWireCall('create_frame', { name: 'Card', width: 320, height: 200 })).toBeNull();
    expect(checkWireCall('create_rectangle', { name: 'Bg', width: 100, height: 50 })).toBeNull();
    expect(
      checkWireCall('set_fills', {
        nodeId: '1:1',
        fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }],
      }),
    ).toBeNull();

    const frameOutcome = await mod.dispatchSandboxMessage({
      raw: mod.createToolCall({
        id: 'c1',
        method: 'create_frame',
        params: { name: 'Card', width: 320, height: 200, x: 12, y: 24 },
      }),
      handlers,
      editorType: 'figma',
    });
    expect(frameOutcome).toMatchObject({
      kind: 'reply',
      reply: {
        kind: 'tool-result',
        result: { ok: true, name: 'Card', type: 'FRAME' },
      },
    });
    if (frameOutcome.kind !== 'reply' || frameOutcome.reply.kind !== 'tool-result') return;
    const frameId = (frameOutcome.reply.result as { nodeId: string }).nodeId;

    const rectOutcome = await mod.dispatchSandboxMessage({
      raw: mod.createToolCall({
        id: 'c2',
        method: 'create_rectangle',
        params: { parentId: frameId, name: 'Bg', width: 120, height: 60 },
      }),
      handlers,
      editorType: 'figma',
    });
    expect(rectOutcome).toMatchObject({
      kind: 'reply',
      reply: {
        kind: 'tool-result',
        result: { ok: true, name: 'Bg', type: 'RECTANGLE' },
      },
    });
    if (rectOutcome.kind !== 'reply' || rectOutcome.reply.kind !== 'tool-result') return;
    const rectId = (rectOutcome.reply.result as { nodeId: string }).nodeId;

    const fillsOutcome = await mod.dispatchSandboxMessage({
      raw: mod.createToolCall({
        id: 'c3',
        method: 'set_fills',
        params: {
          nodeId: rectId,
          fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.8 }, opacity: 1, visible: true }],
        },
      }),
      handlers,
      editorType: 'figma',
    });
    expect(fillsOutcome).toMatchObject({
      kind: 'reply',
      reply: {
        kind: 'tool-result',
        result: { ok: true, nodeId: rectId },
      },
    });
    expect(doc.nodes.get(rectId)?.fills).toEqual([
      { type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.8 }, opacity: 1, visible: true },
    ]);

    const batchOutcome = await mod.dispatchSandboxMessage({
      raw: mod.createToolCall({
        id: 'c4',
        method: 'batch',
        params: {
          ops: [
            { tool: 'create_frame', params: { name: 'BatchFrame', width: 200, height: 100 } },
            {
              tool: 'create_rectangle',
              params: { parentId: '$0', name: 'BatchRect', width: 50, height: 50 },
            },
            {
              tool: 'set_fills',
              params: {
                nodeId: '$1',
                fills: [{ type: 'SOLID', color: { r: 0, g: 1, b: 0 }, opacity: 1, visible: true }],
              },
            },
          ],
        },
      }),
      handlers,
      editorType: 'figma',
    });
    expect(batchOutcome).toMatchObject({
      kind: 'reply',
      reply: {
        kind: 'tool-result',
        result: { ok: true },
      },
    });
    expect(doc.page.children.some(c => c.name === 'BatchFrame')).toBe(true);

    const beforeFailCount = doc.page.children.length;
    const failedBatch = await mod.dispatchSandboxMessage({
      raw: mod.createToolCall({
        id: 'c5',
        method: 'batch',
        params: {
          ops: [
            { tool: 'create_frame', params: { name: 'RolledBackFrame' } },
            {
              tool: 'set_fills',
              params: {
                nodeId: '999:999',
                fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 }, opacity: 1, visible: true }],
              },
            },
          ],
        },
      }),
      handlers,
      editorType: 'figma',
    });
    expect(failedBatch).toMatchObject({
      kind: 'reply',
      reply: { kind: 'tool-error', code: ErrorCode.Internal },
    });
    expect(doc.page.children).toHaveLength(beforeFailCount);
    expect(doc.page.children.some(c => c.name === 'RolledBackFrame')).toBe(false);
  });

  it('blocks unrelated Design writes and batch from running in Slides editorType', async () => {
    const mod = await loadPluginModules();
    const doc = makeFakeDoc('slides');
    const handlers = mod.createSandboxHandlers(doc.figma);

    for (const call of [
      { method: 'create_frame', params: { name: 'Leak' } },
      { method: 'create_rectangle', params: { name: 'LeakRect' } },
      {
        method: 'set_fills',
        params: { nodeId: '1:1', fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }] },
      },
      {
        method: 'batch',
        params: { ops: [{ tool: 'create_frame', params: { name: 'BatchLeak' } }] },
      },
      { method: 'rename_node', params: { nodeId: '1:1', name: 'Renamed' } },
      { method: 'delete_nodes', params: { nodeIds: ['1:1'] } },
    ]) {
      const outcome = await mod.dispatchSandboxMessage({
        raw: mod.createToolCall({
          id: `s-${call.method}`,
          method: call.method,
          params: call.params,
        }),
        handlers,
        editorType: 'slides',
      });
      expect(outcome).toMatchObject({
        kind: 'reply',
        reply: {
          kind: 'tool-error',
          code: ErrorCode.Internal,
          message: expect.stringContaining('This tool is read-only in Slides'),
        },
      });
    }

    expect(doc.createFrameSpy).not.toHaveBeenCalled();
    expect(doc.createRectangleSpy).not.toHaveBeenCalled();
  });

  it('rejects Slides-only tools with WRONG_EDITOR in Design, FigJam, and Dev Mode, and restricts slides_source to Design', async () => {
    const mod = await loadPluginModules();
    const slidesCalls: Array<{ method: string; params: Record<string, unknown> }> = [
      { method: 'slides_read', params: {} },
      { method: 'slides_audit', params: {} },
      {
        method: 'slides_build',
        params: { revision: 'r1', operationId: 'op1', slides: [{ key: 's1' }] },
      },
      {
        method: 'slides_edit',
        params: { revision: 'r1', operationId: 'op2', ops: [{ op: 'create' }] },
      },
      {
        method: 'slides_delete',
        params: { revision: 'r1', operationId: 'op3', ids: ['1:1'] },
      },
      {
        method: 'slides_view',
        params: { revision: 'r1', operationId: 'op4', mode: 'grid' },
      },
    ];

    for (const editorType of ['figma', 'figjam', 'dev'] as const) {
      const doc = makeFakeDoc(editorType);
      const handlers = mod.createSandboxHandlers(doc.figma);
      for (const call of slidesCalls) {
        const outcome = await mod.dispatchSandboxMessage({
          raw: mod.createToolCall({
            id: `${editorType}-${call.method}`,
            method: call.method,
            params: call.params,
          }),
          handlers,
          editorType,
        });
        expect(outcome).toMatchObject({
          kind: 'reply',
          reply: {
            kind: 'tool-error',
            code: ErrorCode.Internal,
            message: expect.stringContaining('WRONG_EDITOR'),
          },
        });
      }
    }

    for (const editorType of ['slides', 'figjam', 'dev'] as const) {
      const doc = makeFakeDoc(editorType);
      const handlers = mod.createSandboxHandlers(doc.figma);
      const outcome = await mod.dispatchSandboxMessage({
        raw: mod.createToolCall({
          id: `source-${editorType}`,
          method: 'slides_source',
          params: { frameId: '1:1' },
        }),
        handlers,
        editorType,
      });
      expect(outcome).toMatchObject({
        kind: 'reply',
        reply: {
          kind: 'tool-error',
          code: ErrorCode.Internal,
          message: expect.stringContaining('OPEN_DESIGN_SOURCE'),
        },
      });
    }
  });
});
