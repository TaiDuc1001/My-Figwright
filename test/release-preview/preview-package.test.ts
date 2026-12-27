import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once as onExit } from 'node:events';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = join(import.meta.dirname, '..', '..');
const PREVIEW_DIR = join(REPO_ROOT, 'build', 'preview');
const INSTALL_DOC_PATH = join(REPO_ROOT, 'docs', 'install-preview.md');

const REQUIRED_SLIDES_TOOLS = [
  'slides_read',
  'slides_build',
  'slides_audit',
  'slides_notes',
  'slides_source',
  'slides_edit',
  'slides_delete',
  'slides_view',
];

const REQUIRED_DESIGN_TOOLS = [
  'ping',
  'get_design_context',
  'get_screenshot',
  'get_metadata',
  'get_selection',
  'get_document',
  'batch',
  'create_frame',
  'export_pdf',
];

const COMBINED_FORBIDDEN_RE =
  /C:[\\/]Users[\\/]|(?:^|[\s"'(=])\/Users\/[A-Za-z0-9._-]+|figwright-extending|workspace:\*|npx\s+(?:-y\s+)?@figwright\/mcp/im;

const FORBIDDEN_TEXT_RULES = [
  { name: 'Windows user path', pattern: /C:[\\/]Users[\\/]/i },
  { name: 'macOS user path', pattern: /(?:^|[\s"'(=])\/Users\/[A-Za-z0-9._-]+/m },
  { name: 'local workspace path', pattern: /figwright-extending/i },
  { name: 'workspace dependency ref', pattern: /workspace:\*/ },
  { name: 'upstream npx install command', pattern: /npx\s+(?:-y\s+)?@figwright\/mcp/i },
];

interface ZipEntry {
  name: string;
  data: Buffer;
}

interface JsonRpcResponse {
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const crc32 = (buf: Buffer): number => {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const readZipEntries = (zipBuffer: Buffer): ZipEntry[] => {
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65_557);
  for (let pos = zipBuffer.length - 22; pos >= minOffset; pos -= 1) {
    if (zipBuffer.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid zip: EOCD record not found');
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  const entries: ZipEntry[] = [];
  let cursor = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`Invalid central directory header at ${cursor}`);
    }
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localOffset = zipBuffer.readUInt32LE(cursor + 42);
    const name = zipBuffer.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    if (zipBuffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Invalid local header for ${name}`);
    }
    const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const payload = zipBuffer.subarray(dataStart, dataStart + compressedSize);

    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(payload);
    } else if (method === 8) {
      data = inflateRawSync(payload);
    } else {
      throw new Error(`Unsupported zip compression method ${method} for ${name}`);
    }

    if (data.length !== uncompressedSize) {
      throw new Error(
        `Size mismatch for ${name}: expected ${uncompressedSize}, got ${data.length}`,
      );
    }
    if (crc32(data) !== expectedCrc) {
      throw new Error(`CRC32 mismatch for ${name}`);
    }
    entries.push({ name, data });
  }
  return entries;
};

const extractZipToDir = (zipPath: string, destDir: string): ZipEntry[] => {
  const entries = readZipEntries(readFileSync(zipPath));
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    if (entry.name.startsWith('/') || entry.name.includes('..') || entry.name.includes('\\')) {
      throw new Error(`Unsafe zip entry path: ${entry.name}`);
    }
    const target = join(destDir, ...entry.name.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, entry.data);
  }
  return entries;
};

const freePort = async (): Promise<number> => {
  const server = createServer();
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>(resolve => {
    server.close(() => resolve());
  });
  return port;
};

const sha256File = (filePath: string): string =>
  createHash('sha256').update(readFileSync(filePath)).digest('hex');

const walkTree = (
  rootDir: string,
): { symlinks: string[]; gitPaths: string[]; textViolations: string[] } => {
  const symlinks: string[] = [];
  const gitPaths: string[] = [];
  const textViolations: string[] = [];

  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.name === '.git') {
        gitPaths.push(fullPath);
        continue;
      }
      if (lstatSync(fullPath).isSymbolicLink()) {
        symlinks.push(fullPath);
        continue;
      }
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (!/\.(node|wasm|zip|png|jpg|jpeg|gif|ico)$/i.test(entry.name)) {
        const text = readFileSync(fullPath, 'utf8');
        if (COMBINED_FORBIDDEN_RE.test(text)) {
          for (const rule of FORBIDDEN_TEXT_RULES) {
            if (rule.pattern.test(text)) {
              textViolations.push(`${rule.name}: ${fullPath}`);
            }
          }
        }
      }
    }
  };

  visit(rootDir);
  return { symlinks, gitPaths, textViolations };
};

describe.skipIf(!existsSync(join(PREVIEW_DIR, 'SHA256SUMS.txt')))(
  'preview release distribution',
  () => {
    let stageDir = '';
    let extractedPluginDir = '';
    let extractedMcpDir = '';
    let pluginEntries: ZipEntry[] = [];
    const usedPorts = new Set<number>();

    beforeAll(() => {
      stageDir = mkdtempSync(join(tmpdir(), 'figwright-preview-smoke-'));
      cpSync(PREVIEW_DIR, stageDir, { recursive: true });
      extractedPluginDir = join(stageDir, 'extracted-plugin');
      extractedMcpDir = join(stageDir, 'extracted-mcp');
      pluginEntries = extractZipToDir(
        join(stageDir, 'my-figwright-plugin-preview.zip'),
        extractedPluginDir,
      );
      extractZipToDir(join(stageDir, 'my-figwright-mcp-win-x64.zip'), extractedMcpDir);
    }, 30_000);

    afterAll(() => {
      if (stageDir !== '') {
        rmSync(stageDir, { recursive: true, force: true });
      }
      for (const port of usedPorts) {
        rmSync(join(tmpdir(), 'figwright', `leader-${port}.json`), { force: true });
      }
    });

    it('verifies SHA256SUMS.txt and MIT LICENSE attribution', () => {
      const sumsRaw = readFileSync(join(stageDir, 'SHA256SUMS.txt'), 'utf8');
      const lines = sumsRaw
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.length > 0);

      expect(lines.length).toBeGreaterThanOrEqual(7);

      const recordedFiles = new Set<string>();
      for (const line of lines) {
        const match = /^([a-f0-9]{64})\s{2}(.+)$/.exec(line);
        expect(match, `Invalid checksum line: ${line}`).not.toBeNull();
        const expectedHash = match![1]!;
        const relPath = match![2]!;
        recordedFiles.add(relPath);
        const absPath = join(stageDir, ...relPath.split('/'));
        expect(existsSync(absPath), `Missing checksum target ${relPath}`).toBe(true);
        expect(sha256File(absPath)).toBe(expectedHash);
      }

      expect(recordedFiles.has('LICENSE')).toBe(true);
      expect(recordedFiles.has('my-figwright-plugin-preview.zip')).toBe(true);
      expect(recordedFiles.has('my-figwright-mcp-win-x64.zip')).toBe(true);
      expect(recordedFiles.has('my-figwright-mcp-win-x64/dist/index.mjs')).toBe(true);
      expect(recordedFiles.has('my-figwright-mcp-win-x64/package.json')).toBe(true);

      const licenseText = readFileSync(join(stageDir, 'LICENSE'), 'utf8');
      expect(licenseText).toContain('MIT License');
      expect(licenseText).toContain('Copyright (c) 2026-present Roya');
    });

    it('verifies plugin zip entries match manifest paths with allowlist only', () => {
      const entryNames = pluginEntries.map(e => e.name).toSorted();
      expect(entryNames).toEqual(['LICENSE', 'dist/code.js', 'dist/index.html', 'manifest.json']);

      const manifest = JSON.parse(
        readFileSync(join(extractedPluginDir, 'manifest.json'), 'utf8'),
      ) as { main: string; ui: string; networkAccess?: { reasoning?: string } };

      expect(manifest.main).toBe('dist/code.js');
      expect(manifest.ui).toBe('dist/index.html');
      expect(manifest.networkAccess?.reasoning).toContain('3155');
      expect(existsSync(join(extractedPluginDir, 'dist', 'code.js'))).toBe(true);
      expect(existsSync(join(extractedPluginDir, 'dist', 'index.html'))).toBe(true);
    });

    it(
      'verifies clean portable package.json, README.txt, docs, and zero hygiene violations',
      { timeout: 30_000 },
      () => {
        const pkg = JSON.parse(
          readFileSync(join(extractedMcpDir, 'package.json'), 'utf8'),
        ) as Record<string, unknown>;

        expect(pkg.devDependencies).toBeUndefined();
        expect(pkg.scripts).toBeUndefined();
        expect(Object.keys((pkg.dependencies ?? {}) as Record<string, string>).toSorted()).toEqual([
          '@modelcontextprotocol/server',
          '@msgpack/msgpack',
          'fdir',
          'ignore',
          'oxc-parser',
          'ws',
          'zod',
        ]);

        const readme = readFileSync(join(extractedMcpDir, 'README.txt'), 'utf8');
        expect(readme).toContain('3155');
        expect(readme).toContain('3055');
        expect(readme).toContain('^24.11.0 || >=26.0.0');
        expect(readme).toContain('MY_FIGWRIGHT_PROFILE=slides');
        expect(readme).toContain('26');

        expect(
          existsSync(
            join(
              extractedMcpDir,
              'node_modules',
              '@oxc-parser',
              'binding-win32-x64-msvc',
              'parser.win32-x64-msvc.node',
            ),
          ),
        ).toBe(true);

        const portableCheck = walkTree(join(stageDir, 'my-figwright-mcp-win-x64'));
        expect(portableCheck.symlinks).toEqual([]);
        expect(portableCheck.gitPaths).toEqual([]);
        expect(portableCheck.textViolations).toEqual([]);

        const extractedCheck = walkTree(extractedMcpDir);
        expect(extractedCheck.symlinks).toEqual([]);
        expect(extractedCheck.gitPaths).toEqual([]);
        expect(extractedCheck.textViolations).toEqual([]);

        expect(existsSync(INSTALL_DOC_PATH)).toBe(true);
        const docText = readFileSync(INSTALL_DOC_PATH, 'utf8');
        for (const rule of FORBIDDEN_TEXT_RULES) {
          expect(rule.pattern.test(docText), `Install doc violates ${rule.name}`).toBe(false);
        }
      },
    );

    it(
      'spawns extracted portable MCP server on ephemeral port and lists Slides + Design tools',
      { timeout: 20_000 },
      async () => {
        const port = await freePort();
        expect(port).not.toBe(3055);
        expect(port).not.toBe(3155);
        usedPorts.add(port);

        const entry = join(extractedMcpDir, 'dist', 'index.mjs');
        const child: ChildProcess = spawn(process.execPath, [entry], {
          cwd: extractedMcpDir,
          env: { ...process.env, FIGWRIGHT_PORT: String(port) },
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        let stdoutBuf = '';
        let stderrBuf = '';
        const pending = new Map<number, (msg: JsonRpcResponse) => void>();
        let nextId = 1;

        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk: string) => {
          stderrBuf += chunk;
        });

        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', (chunk: string) => {
          stdoutBuf += chunk;
          for (let nl = stdoutBuf.indexOf('\n'); nl !== -1; nl = stdoutBuf.indexOf('\n')) {
            const line = stdoutBuf.slice(0, nl).trim();
            stdoutBuf = stdoutBuf.slice(nl + 1);
            if (line === '') continue;
            const msg = JSON.parse(line) as JsonRpcResponse;
            const resolve = pending.get(msg.id);
            if (resolve !== undefined) {
              pending.delete(msg.id);
              resolve(msg);
            }
          }
        });

        const send = (
          method: string,
          params: Record<string, unknown> = {},
        ): Promise<JsonRpcResponse> => {
          const id = nextId;
          nextId += 1;
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              pending.delete(id);
              reject(new Error(`Timed out waiting for ${method}\nstderr:\n${stderrBuf}`));
            }, 10_000);
            timer.unref();
            pending.set(id, response => {
              clearTimeout(timer);
              resolve(response);
            });
            child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
          });
        };

        try {
          const initRes = await send('initialize', {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'preview-package-smoke', version: '1.0.0' },
          });
          expect(initRes.error).toBeUndefined();
          expect(initRes.result?.serverInfo).toMatchObject({ name: 'my-figwright' });
          expect(initRes.result?.capabilities).toHaveProperty('tools');

          child.stdin?.write(
            `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
          );

          const toolsRes = await send('tools/list', {});
          expect(toolsRes.error).toBeUndefined();
          const tools = (toolsRes.result?.tools ?? []) as Array<{ name: string }>;
          const toolNames = new Set(tools.map(t => t.name));

          for (const name of REQUIRED_SLIDES_TOOLS) {
            expect(toolNames.has(name), `Missing Slides tool: ${name}`).toBe(true);
          }
          for (const name of REQUIRED_DESIGN_TOOLS) {
            expect(toolNames.has(name), `Missing Design tool: ${name}`).toBe(true);
          }

          child.stdin?.end();
          const [exitCode] = (await onExit(child, 'exit')) as [number | null];
          expect(exitCode).toBe(0);
        } finally {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
          }
        }
      },
    );
  },
);
