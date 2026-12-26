import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  ActivityParamsSchema,
  BATCH_REFS_VERSION,
  checkPluginCompatibility,
  compareVersions,
  createError,
  createRequest,
  createResponse,
  decodeEnvelope,
  encodeEnvelope,
  type Envelope,
  ErrorCode,
  type HelloParams,
  HelloParamsSchema,
  type HelloResult,
  HelloResultSchema,
  MIN_PLUGIN_VERSION,
  newId,
  pluginSkewNotice,
  pluginSkewSummary,
  PROTOCOL_VERSION,
  requiredPluginVersion,
  SystemMethod,
  versionLabel,
} from '@figwright/shared';
import { decode, encode } from '@msgpack/msgpack';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

import { dispatchTool } from '../../src/dispatch.js';
import { Follower } from '../../src/election/follower.js';
import {
  attachLeaderEndpoints,
  checkWireArgs,
  type LeaderEndpointDeps,
  RPC_PATH,
} from '../../src/election/leader-endpoints.js';
import type { Node } from '../../src/election/node.js';
import { Relay } from '../../src/relay/relay.js';
import { captureNotices, withSkewNotice } from '../../src/tools/notices.js';
import { derivePluginContract } from '../plugin-contract.js';

interface Harness {
  http: HttpServer;
  relay: Relay;
  port: number;
  detach: () => void;
  sockets: WebSocket[];
}

const harnesses: Harness[] = [];
const rawServers: Array<{ wss: WebSocketServer; http: HttpServer }> = [];

afterEach(async () => {
  await Promise.all(
    harnesses.map(async h => {
      for (const ws of h.sockets) {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      }
      h.detach();
      await h.relay.stop();
      await new Promise<void>(resolve => h.http.close(() => resolve()));
    }),
  );
  harnesses.length = 0;

  await Promise.all(
    rawServers.map(async s => {
      for (const client of s.wss.clients) client.terminate();
      await new Promise<void>(resolve => s.wss.close(() => resolve()));
      await new Promise<void>(resolve => s.http.close(() => resolve()));
    }),
  );
  rawServers.length = 0;
});

const startHarness = async (
  serverVersion = '0.8.1',
  deps: Partial<LeaderEndpointDeps> = {},
): Promise<Harness> => {
  const http = createServer();
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', () => resolve()));
  const port = (http.address() as AddressInfo).port;
  const relay = new Relay({
    serverVersion,
    server: http,
    heartbeatIntervalMs: 60_000,
    heartbeatMaxMisses: 2,
    disconnectGraceMs: 30_000,
  });
  const detach = attachLeaderEndpoints(http, {
    relay,
    serverVersion,
    rpcTimeoutMs: 5_000,
    ...deps,
  });
  const h: Harness = { http, relay, port, detach, sockets: [] };
  harnesses.push(h);
  return h;
};

const connectPlugin = async (
  h: Harness,
  opts: {
    clientVersion: string;
    protocolVersion?: string;
    sessionId?: string;
    handlers?: Record<string, (params: unknown) => unknown>;
  },
): Promise<{
  ws: WebSocket;
  hello: Envelope;
  closed: Promise<{ code: number; reason: string }>;
  received: Array<{ method: string; params: unknown }>;
}> => {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
  ws.binaryType = 'arraybuffer';
  h.sockets.push(ws);

  const closed = new Promise<{ code: number; reason: string }>(resolve => {
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') }));
  });

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  const sessionId = opts.sessionId ?? newId();
  const helloId = newId();
  const received: Array<{ method: string; params: unknown }> = [];

  const hello = await new Promise<Envelope>((resolve, reject) => {
    const onMessage = (raw: WebSocket.RawData): void => {
      const env = decodeEnvelope(new Uint8Array(raw as ArrayBuffer));
      if (env.id === helloId) {
        ws.off('message', onMessage);
        resolve(env);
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
            clientVersion: opts.clientVersion,
            protocolVersion: opts.protocolVersion ?? PROTOCOL_VERSION,
          } satisfies HelloParams,
        }),
      ),
    );
  });

  ws.on('message', raw => {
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
    received.push({ method: env.method, params: env.params });
    const handler = opts.handlers?.[env.method];
    if (handler === undefined) {
      ws.send(
        encodeEnvelope(
          createError({
            id: env.id,
            sessionId: env.sessionId,
            code: ErrorCode.MethodNotFound,
            message: `no sandbox handler (method=${env.method})`,
          }),
        ),
      );
      return;
    }
    const result = handler(env.params);
    ws.send(encodeEnvelope(createResponse({ id: env.id, sessionId: env.sessionId, result })));
  });

  return { ws, hello, closed, received };
};

const makeLeaderNode = (h: Harness, serverVersion = '0.8.1'): Node =>
  ({
    serverVersion,
    isLeader: () => true,
    isConflicted: () => false,
    conflictMessage: '',
    onRoleChange: () => () => {},
    getLeader: () => ({ relay: h.relay, http: h.http, port: h.port }),
  }) as unknown as Node;

const makeFollowerNode = (serverVersion = '0.8.1'): Node =>
  ({
    serverVersion,
    isLeader: () => false,
    isConflicted: () => false,
    conflictMessage: '',
    onRoleChange: () => () => {},
    getLeader: () => null,
  }) as unknown as Node;

const postRpc = async (port: number, body: unknown) => {
  const bytes = encode(body);
  const res = await fetch(`http://127.0.0.1:${port}${RPC_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/msgpack' },
    body: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  });
  return {
    status: res.status,
    body: decode(new Uint8Array(await res.arrayBuffer())) as Record<string, unknown>,
  };
};

describe('compatibility matrix: new server / old plugin', () => {
  it('admits a plugin below MIN_PLUGIN_VERSION (0.7.0), attaches skewNotice once then summary', async () => {
    const h = await startHarness('0.8.1');
    const sessionId = newId();
    const { hello } = await connectPlugin(h, {
      clientVersion: '0.7.0',
      sessionId,
      handlers: {
        get_document: () => ({ ok: true, pages: [] }),
      },
    });

    expect(hello.kind).toBe('res');
    const helloResult = (hello as Extract<Envelope, { kind: 'res' }>).result as HelloResult;
    expect(helloResult.serverVersion).toBe('0.8.1');
    expect(helloResult.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(helloResult.foregroundFlag).toBe(true);
    expect(helloResult.skewNotice).toBe(pluginSkewNotice('0.7.0', '0.8.1'));

    const node = makeLeaderNode(h, '0.8.1');
    const follower = new Follower({ leaderUrl: `http://127.0.0.1:${h.port}` });

    const first = await captureNotices(
      async () => {
        const res = await dispatchTool({ node, follower }, 'get_document', {}, { sessionId });
        return { content: [{ type: 'text', text: JSON.stringify(res) }] };
      },
      (result, notices) => withSkewNotice(result, notices.skew),
    );
    const firstText = first.content.map(c => ('text' in c ? c.text : '')).join('\n');
    expect(firstText).toContain('FIGWRIGHT PLUGIN OUT OF DATE');
    expect(firstText).toContain(pluginSkewNotice('0.7.0', '0.8.1'));

    const second = await captureNotices(
      async () => {
        const res = await dispatchTool({ node, follower }, 'get_document', {}, { sessionId });
        return { content: [{ type: 'text', text: JSON.stringify(res) }] };
      },
      (result, notices) => withSkewNotice(result, notices.skew),
    );
    const secondText = second.content.map(c => ('text' in c ? c.text : '')).join('\n');
    expect(secondText).toContain(pluginSkewSummary('0.7.0', '0.8.1'));
    expect(secondText).not.toContain('releases/latest');
  });

  it('returns METHOD_NOT_FOUND with skew attribution when old plugin (0.7.0) lacks slides_* handlers', async () => {
    const h = await startHarness('0.8.1');
    const sessionId = newId();
    await connectPlugin(h, {
      clientVersion: '0.7.0',
      sessionId,
      handlers: {},
    });

    const node = makeLeaderNode(h, '0.8.1');
    const follower = new Follower({ leaderUrl: `http://127.0.0.1:${h.port}` });

    for (const toolName of [
      'slides_read',
      'slides_source',
      'slides_audit',
      'slides_build',
      'slides_edit',
      'slides_delete',
      'slides_view',
    ]) {
      await expect(
        captureNotices(
          async () => {
            await dispatchTool({ node, follower }, toolName, {}, { sessionId });
            return { content: [{ type: 'text', text: 'unexpected' }] };
          },
          (result, notices) => withSkewNotice(result, notices.skew),
        ),
      ).rejects.toThrow(/METHOD_NOT_FOUND[\s\S]*FIGWRIGHT PLUGIN OUT OF DATE/);
    }

    const rpcReply = await follower.sendRpc('slides_read', {}, undefined, sessionId);
    expect(rpcReply).toMatchObject({
      kind: 'err',
      code: ErrorCode.MethodNotFound,
    });
  });

  it('treats 0.8.0 (MIN_PLUGIN_VERSION) as compatible without skewNotice, while still surfacing METHOD_NOT_FOUND for slides_*', async () => {
    const h = await startHarness('0.8.1');
    const sessionId = newId();
    const { hello } = await connectPlugin(h, {
      clientVersion: MIN_PLUGIN_VERSION,
      sessionId,
      handlers: {
        get_document: () => ({ ok: true }),
      },
    });

    expect(hello).toMatchObject({ kind: 'res' });
    const helloResult = (hello as Extract<Envelope, { kind: 'res' }>).result as HelloResult;
    expect(helloResult.skewNotice).toBeUndefined();
    expect(h.relay.skewNotice(sessionId)).toBeNull();

    const follower = new Follower({ leaderUrl: `http://127.0.0.1:${h.port}` });
    const rpcOk = await follower.sendRpc('get_document', {}, undefined, sessionId);
    expect(rpcOk).toEqual({
      kind: 'ok',
      requestId: expect.any(String),
      result: { ok: true },
    });

    const rpcMissing = await follower.sendRpc('slides_audit', {}, undefined, sessionId);
    expect(rpcMissing).toMatchObject({ kind: 'err', code: ErrorCode.MethodNotFound });
  });

  it('refuses PROTOCOL_VERSION mismatch at $hello instead of emitting skewNotice', async () => {
    const h = await startHarness('0.8.1');
    const { hello, closed } = await connectPlugin(h, {
      clientVersion: '0.7.0',
      protocolVersion: '99.0.0',
    });

    expect(hello).toMatchObject({
      kind: 'err',
      error: {
        code: ErrorCode.ProtocolMismatch,
        message: expect.stringContaining(`server speaks ${PROTOCOL_VERSION}`),
        data: {
          reason: 'protocol',
          supported: PROTOCOL_VERSION,
          requested: '99.0.0',
        },
      },
    });
    const helloErr = hello as Extract<Envelope, { kind: 'err' }>;
    expect(helloErr.error.message).toContain('plugin speaks 99.0.0');
    const closeInfo = await closed;
    expect(closeInfo.code).toBe(1008);
    expect(h.relay.sessions.connected()).toHaveLength(0);
  });

  it('refuses batch with "$0" refs when plugin predates BATCH_REFS_VERSION (0.7.0), but forwards to 0.8.0', async () => {
    const h = await startHarness('0.8.1');
    const oldSession = newId();
    const { received: oldReceived } = await connectPlugin(h, {
      clientVersion: '0.7.0',
      sessionId: oldSession,
      handlers: { batch: () => ({ ok: true }) },
    });

    await expect(
      h.relay.sendRequest(
        'batch',
        {
          ops: [
            { tool: 'create_frame', params: { name: 'Card' } },
            { tool: 'rename_node', params: { nodeId: '$0', name: 'Renamed' } },
          ],
        },
        5_000,
        oldSession,
      ),
    ).rejects.toThrow(/cannot resolve them/);
    expect(oldReceived).toHaveLength(0);

    const currentSession = newId();
    const { received: currentReceived } = await connectPlugin(h, {
      clientVersion: BATCH_REFS_VERSION,
      sessionId: currentSession,
      handlers: { batch: () => ({ ok: true, results: [{ nodeId: '1:1' }, { ok: true }] }) },
    });

    const result = await h.relay.sendRequest(
      'batch',
      {
        ops: [
          { tool: 'create_frame', params: { name: 'Card' } },
          { tool: 'rename_node', params: { nodeId: '$0', name: 'Renamed' } },
        ],
      },
      5_000,
      currentSession,
    );
    expect(result).toEqual({ ok: true, results: [{ nodeId: '1:1' }, { ok: true }] });
    expect(currentReceived).toHaveLength(1);
  });
});

describe('compatibility matrix: old server / new plugin', () => {
  it('tolerates older server $hello omitting foregroundFlag/skewNotice and extra future fields on handshake and activity', async () => {
    const http = createServer();
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', () => resolve()));
    const port = (http.address() as AddressInfo).port;
    const wss = new WebSocketServer({ server: http });
    rawServers.push({ wss, http });

    wss.on('connection', socket => {
      socket.on('message', raw => {
        const env = decodeEnvelope(new Uint8Array(raw as ArrayBuffer));
        if (env.kind === 'req' && env.method === SystemMethod.Hello) {
          socket.send(
            encodeEnvelope(
              createResponse({
                id: env.id,
                sessionId: env.sessionId,
                result: {
                  serverVersion: '0.5.0',
                  protocolVersion: PROTOCOL_VERSION,
                  sessionResumed: false,
                },
              }),
            ),
          );
        }
      });
    });

    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.binaryType = 'arraybuffer';
    await new Promise<void>(resolve => ws.once('open', () => resolve()));

    const helloReply = await new Promise<Envelope>(resolve => {
      ws.once('message', data => resolve(decodeEnvelope(new Uint8Array(data as ArrayBuffer))));
      ws.send(
        encodeEnvelope(
          createRequest({
            id: 'h1',
            sessionId: 's1',
            method: SystemMethod.Hello,
            params: {
              clientType: 'plugin',
              clientVersion: '0.8.1',
              protocolVersion: PROTOCOL_VERSION,
            },
          }),
        ),
      );
    });
    ws.close();

    expect(helloReply.kind).toBe('res');
    const parsed = HelloResultSchema.safeParse(
      (helloReply as Extract<Envelope, { kind: 'res' }>).result,
    );
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({
      serverVersion: '0.5.0',
      protocolVersion: PROTOCOL_VERSION,
      sessionResumed: false,
    });
    expect(parsed.data?.foregroundFlag).toBeUndefined();
    expect(parsed.data?.skewNotice).toBeUndefined();

    expect(
      HelloResultSchema.safeParse({
        serverVersion: '0.9.0',
        protocolVersion: PROTOCOL_VERSION,
        sessionResumed: true,
        foregroundFlag: true,
        futureCapability: { nested: true },
      }).success,
    ).toBe(true);

    expect(
      HelloParamsSchema.safeParse({
        clientType: 'plugin',
        clientVersion: '0.9.0',
        protocolVersion: PROTOCOL_VERSION,
        editorType: 'slides',
      }).success,
    ).toBe(true);

    expect(
      ActivityParamsSchema.safeParse({
        fileName: 'Deck',
        pageId: '0:1',
        pageName: 'Slides',
        foreground: true,
        editorType: 'slides',
      }).success,
    ).toBe(true);
  });

  it('tolerates an older leader /ping omitting buildId/sessions and extra optional fields', async () => {
    const follower = new Follower({
      leaderUrl: 'http://127.0.0.1:1',
      fetch: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            serverVersion: '0.5.0',
            plugins: 1,
            extraFieldFromFuture: 'ignored',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });

    await expect(follower.ping()).resolves.toBe(true);
    await expect(follower.leaderInfo()).resolves.toEqual({
      serverVersion: '0.5.0',
      buildId: undefined,
    });
    await expect(follower.listSessions()).resolves.toEqual([]);
  });

  it('bypasses /rpc schema validation when follower buildId > leader buildId, while enforcing for <=', async () => {
    const h = await startHarness('0.8.0', { buildId: 100 });
    const sessionId = newId();
    const { received } = await connectPlugin(h, {
      clientVersion: '0.8.1',
      sessionId,
      handlers: {
        future_slides_tool: params => ({ echoed: params }),
        create_frame: params => ({ ok: true, received: params }),
      },
    });

    expect(
      checkWireArgs(
        { requestId: 'r1', toolName: 'future_slides_tool', args: { extra: 1 }, buildId: 101 },
        100,
      ),
    ).toBeNull();

    expect(
      checkWireArgs(
        { requestId: 'r2', toolName: 'future_slides_tool', args: { extra: 1 }, buildId: 100 },
        100,
      ),
    ).toMatchObject({ code: ErrorCode.MethodNotFound });

    const bypassed = await postRpc(h.port, {
      requestId: 'r-bypass',
      toolName: 'future_slides_tool',
      args: { futureFlag: true },
      sessionId,
      buildId: 200,
    });
    expect(bypassed.status).toBe(200);
    expect(bypassed.body).toEqual({
      kind: 'ok',
      requestId: 'r-bypass',
      result: { echoed: { futureFlag: true } },
    });

    const widenedArgs = await postRpc(h.port, {
      requestId: 'r-widen',
      toolName: 'create_frame',
      args: { name: 'F', unknownFutureProp: 'kept' },
      sessionId,
      buildId: 200,
    });
    expect(widenedArgs.status).toBe(200);
    expect(widenedArgs.body).toMatchObject({
      kind: 'ok',
      result: { ok: true, received: { name: 'F', unknownFutureProp: 'kept' } },
    });
    expect(received.at(-1)?.params).toEqual({ name: 'F', unknownFutureProp: 'kept' });

    const rejected = await postRpc(h.port, {
      requestId: 'r-reject',
      toolName: 'future_slides_tool',
      args: {},
      sessionId,
      buildId: 100,
    });
    expect(rejected.status).toBe(400);
    expect(rejected.body).toMatchObject({
      kind: 'err',
      code: ErrorCode.MethodNotFound,
    });
  });

  it('allows an older server (0.7.0) to invoke slides_* handlers on a newer plugin cleanly', async () => {
    const h = await startHarness('0.7.0');
    const sessionId = newId();
    const { hello, received } = await connectPlugin(h, {
      clientVersion: '0.8.1',
      sessionId,
      handlers: {
        slides_read: params => ({
          editorType: 'slides',
          revision: 'rev-1',
          items: [],
          params,
        }),
        slides_build: params => ({ status: 'applied', params }),
      },
    });

    expect(hello.kind).toBe('res');
    expect(
      ((hello as Extract<Envelope, { kind: 'res' }>).result as HelloResult).skewNotice,
    ).toBeUndefined();

    const follower = new Follower({ leaderUrl: `http://127.0.0.1:${h.port}`, buildId: 2 });
    const node = makeFollowerNode('0.7.0');
    const res = await dispatchTool(
      { node, follower },
      'slides_read',
      { compact: true, exportOrder: true },
      { sessionId },
    );
    expect(res).toEqual({
      editorType: 'slides',
      revision: 'rev-1',
      items: [],
      params: { compact: true, exportOrder: true },
    });
    expect(received).toEqual([
      { method: 'slides_read', params: { compact: true, exportOrder: true } },
    ]);
  });
});

describe('version skew, protocol constants, and contract derivation', () => {
  it('pins protocol and version floor constants and treats unparseable versions as skewed', () => {
    expect(PROTOCOL_VERSION).toBe('0.1.0');
    expect(MIN_PLUGIN_VERSION).toBe('0.8.0');
    expect(BATCH_REFS_VERSION).toBe('0.8.0');

    expect(compareVersions('0.7.9', MIN_PLUGIN_VERSION)).toBeLessThan(0);
    expect(compareVersions('0.8.0', MIN_PLUGIN_VERSION)).toBe(0);
    expect(compareVersions('0.8.1', MIN_PLUGIN_VERSION)).toBeGreaterThan(0);

    for (const bad of ['nightly', 'unknown', 'v0.8.0', '0.8', '']) {
      expect(checkPluginCompatibility(bad, '0.8.1')).toBe(false);
      expect(versionLabel(bad)).toBe(`"${bad}"`);
    }

    expect(requiredPluginVersion('0.7.0')).toBe('0.7.0');
    expect(checkPluginCompatibility('0.7.0', '0.7.0')).toBe(true);
    expect(checkPluginCompatibility('0.7.0', '0.8.1')).toBe(false);
    expect(checkPluginCompatibility('0.8.0', '0.8.1')).toBe(true);
  });

  it('derives complete nested argument paths for Slides strictObject and superRefine schemas without dropping paths', () => {
    const contract = derivePluginContract();
    expect(contract.slides_build).toEqual(
      expect.arrayContaining([
        'revision',
        'operationId',
        'chunked',
        'offset',
        'maxChunkSlides',
        'maxChunkNodes',
        'maxChunkBytes',
        'theme.background',
        'theme.font.family',
        'assets[].svg',
        'assets[].data',
        'assets[].path',
        'slides[].key',
        'slides[].slots[].expected',
        'slides[].layers[].runs[].font.family',
        'slides[].layers[].shadow.alpha',
        'slides[].layers[].cells',
        'requestId',
      ]),
    );
    expect(contract.slides_edit).toEqual(
      expect.arrayContaining([
        'revision',
        'operationId',
        'ops[].op',
        'ops[].rows',
        'ops[].value.style',
        'ops[].value.timing.delay',
        'requestId',
      ]),
    );
    expect(contract.slides_delete).toEqual(
      expect.arrayContaining(['revision', 'operationId', 'ids', 'apply', 'requestId']),
    );
    expect(contract.slides_view).toEqual(
      expect.arrayContaining(['revision', 'operationId', 'mode', 'id', 'requestId']),
    );
    expect(contract.slides_read).toEqual(
      expect.arrayContaining(['contentId', 'compact', 'contentFields', 'exportOrder']),
    );
    expect(contract.slides_source).toEqual(['frameId']);
    expect(contract.slides_audit).toEqual(
      expect.arrayContaining(['ids', 'offset', 'limit', 'includeSkipped', 'checks']),
    );
  });
});
