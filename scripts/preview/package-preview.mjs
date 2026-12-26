import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const ALLOWLIST_RUNTIME_DEPS = [
  '@modelcontextprotocol/server',
  '@msgpack/msgpack',
  'fdir',
  'ignore',
  'oxc-parser',
  'ws',
  'zod',
];

const NON_WIN_X64_BINDING_PATTERNS = [
  '-darwin-',
  '-linux-',
  '-android-',
  '-freebsd-',
  '-openharmony-',
  '-ia32-',
  '-arm64',
  '-arm-',
  '-ppc64-',
  '-riscv64-',
  '-s390x-',
];

const FORBIDDEN_TEXT_PATTERNS = [
  { label: 'Windows user path', pattern: /C:[\\/]Users[\\/]/i },
  { label: 'macOS user path', pattern: /(?:^|[\s"'(=])\/Users\/[A-Za-z0-9._-]+/m },
  { label: 'local workspace name', pattern: /figwright-extending/i },
  { label: 'workspace dependency ref', pattern: /workspace:\*/ },
  { label: 'upstream npx install instruction', pattern: /npx\s+(?:-y\s+)?@figwright\/mcp/i },
  {
    label: 'token literal',
    pattern: /(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,})/,
  },
];

const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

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

const crc32 = buf => {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const createZipBuffer = entries => {
  const sorted = entries.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of sorted) {
    if (entry.name.startsWith('/') || entry.name.includes('..') || entry.name.includes('\\')) {
      throw new Error(`Invalid zip entry name: ${entry.name}`);
    }
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = entry.data;
    const deflated = deflateRawSync(raw);
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : raw;
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(DOS_TIME, 10);
    localHeader.writeUInt16LE(DOS_DATE, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DOS_TIME, 12);
    centralHeader.writeUInt16LE(DOS_DATE, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
};

const assertCleanText = (label, text) => {
  for (const { label: ruleName, pattern } of FORBIDDEN_TEXT_PATTERNS) {
    if (pattern.test(text)) {
      throw new Error(`Hygiene violation (${ruleName}) in ${label}`);
    }
  }
};

const assertCleanDirectory = rootDir => {
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') {
        throw new Error(`Hygiene violation (.git entry) at ${join(dir, entry.name)}`);
      }
      const fullPath = join(dir, entry.name);
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Hygiene violation (symbolic link) at ${fullPath}`);
      }
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (!/\.(node|wasm|zip|png|jpg|jpeg|gif|ico)$/i.test(entry.name)) {
        assertCleanText(relative(rootDir, fullPath), readFileSync(fullPath, 'utf8'));
      }
    }
  };
  walk(rootDir);
};

const copyTreeDereferenced = (srcDir, destDir) => {
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const srcPath = join(srcDir, entry.name);
    const destPath = join(destDir, entry.name);
    const resolvedSrc = realpathSync(srcPath);
    const stat = statSync(resolvedSrc);
    if (stat.isDirectory()) {
      copyTreeDereferenced(resolvedSrc, destPath);
    } else {
      const data = readFileSync(resolvedSrc);
      writeFileSync(destPath, data);
      if ((stat.mode & 0o111) !== 0) {
        try {
          chmodSync(destPath, 0o755);
        } catch {}
      }
    }
  }
};

const isAllowedOptionalDep = name =>
  !NON_WIN_X64_BINDING_PATTERNS.some(pattern => name.includes(pattern));

const collectZipEntriesFromDir = (baseDir, prefix = '') => {
  const out = [];
  for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
    const fullPath = join(baseDir, entry.name);
    const relPath = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      out.push(...collectZipEntriesFromDir(fullPath, relPath));
    } else {
      out.push({ name: relPath, data: readFileSync(fullPath) });
    }
  }
  return out;
};

const resolveRuntimePackages = (mcpNodeModulesDir, rootAllowlist) => {
  const resolvedByRealPath = new Map();
  const resolvedByName = new Map();

  const visit = (pkgPath, expectedName) => {
    if (!existsSync(pkgPath)) {
      throw new Error(`Missing runtime package ${expectedName} at ${pkgPath}`);
    }
    const realDir = realpathSync(pkgPath);
    const pkgJsonPath = join(realDir, 'package.json');
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    if (pkgJson.name !== expectedName) {
      throw new Error(
        `Package name mismatch at ${realDir}: expected ${expectedName}, got ${pkgJson.name}`,
      );
    }
    if (resolvedByRealPath.has(realDir)) return;

    const existing = resolvedByName.get(expectedName);
    if (existing !== undefined && existing.version !== pkgJson.version) {
      throw new Error(
        `Version conflict for ${expectedName}: ${existing.version} vs ${pkgJson.version}`,
      );
    }

    const record = { name: expectedName, version: pkgJson.version, realDir };
    resolvedByRealPath.set(realDir, record);
    resolvedByName.set(expectedName, record);

    const storeNodeModules = expectedName.includes('/')
      ? dirname(dirname(realDir))
      : dirname(realDir);

    for (const depName of Object.keys(pkgJson.dependencies ?? {})) {
      visit(join(storeNodeModules, depName), depName);
    }

    for (const optName of Object.keys(pkgJson.optionalDependencies ?? {})) {
      if (!isAllowedOptionalDep(optName)) continue;
      const optPath = join(storeNodeModules, optName);
      if (existsSync(optPath)) {
        visit(optPath, optName);
      } else if (optName.includes('win32-x64')) {
        throw new Error(`Missing required Windows x64 binding: ${optName}`);
      }
    }

    for (const peerName of Object.keys(pkgJson.peerDependencies ?? {})) {
      const peerPath = join(storeNodeModules, peerName);
      if (existsSync(peerPath)) {
        visit(peerPath, peerName);
      }
    }
  };

  for (const depName of rootAllowlist) {
    visit(join(mcpNodeModulesDir, depName), depName);
  }

  return [...resolvedByName.values()].toSorted((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
};

const sha256File = filePath => createHash('sha256').update(readFileSync(filePath)).digest('hex');

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const mcpDir = join(repoRoot, 'packages', 'mcp');
const pluginDir = join(repoRoot, 'packages', 'plugin');
const outDir = join(repoRoot, 'build', 'preview');

const mcpEntrySrc = join(mcpDir, 'dist', 'index.mjs');
const mcpPkgSrc = join(mcpDir, 'package.json');
const pluginManifestSrc = join(pluginDir, 'manifest.json');
const pluginCodeSrc = join(pluginDir, 'dist', 'code.js');
const pluginUiSrc = join(pluginDir, 'dist', 'index.html');
const licenseSrc = join(repoRoot, 'LICENSE');

for (const required of [
  mcpEntrySrc,
  mcpPkgSrc,
  pluginManifestSrc,
  pluginCodeSrc,
  pluginUiSrc,
  licenseSrc,
]) {
  if (!existsSync(required)) {
    throw new Error(`Required build artifact missing: ${required}. Run pnpm build first.`);
  }
}

const mcpPkg = JSON.parse(readFileSync(mcpPkgSrc, 'utf8'));
const pluginManifestRaw = readFileSync(pluginManifestSrc, 'utf8');
const pluginManifest = JSON.parse(pluginManifestRaw);
if (pluginManifest.main !== 'dist/code.js' || pluginManifest.ui !== 'dist/index.html') {
  throw new Error(
    `Plugin manifest paths must be dist/code.js and dist/index.html; got ${pluginManifest.main} / ${pluginManifest.ui}`,
  );
}

const licenseData = readFileSync(licenseSrc);
assertCleanText('LICENSE', licenseData.toString('utf8'));
assertCleanText('packages/plugin/manifest.json', pluginManifestRaw);
assertCleanText('plugin sandbox', readFileSync(pluginCodeSrc, 'utf8'));
assertCleanText('plugin UI', readFileSync(pluginUiSrc, 'utf8'));

if (existsSync(outDir)) {
  if (realpathSync(outDir) !== join(realpathSync(repoRoot), 'build', 'preview')) {
    throw new Error('Unexpected preview output location');
  }
  const generated = new Set([
    'LICENSE',
    'SHA256SUMS.txt',
    'my-figwright-plugin-preview.zip',
    'my-figwright-mcp-win-x64.zip',
    'my-figwright-mcp-win-x64',
  ]);
  for (const file of readdirSync(outDir)) {
    if (!generated.has(file)) throw new Error(`Unexpected preview file: ${file}`);
  }
  rmSync(outDir, { recursive: true });
}
mkdirSync(outDir, { recursive: true });

writeFileSync(join(outDir, 'LICENSE'), licenseData);

const pluginZipEntries = [
  { name: 'LICENSE', data: licenseData },
  { name: 'dist/code.js', data: readFileSync(pluginCodeSrc) },
  { name: 'dist/index.html', data: readFileSync(pluginUiSrc) },
  { name: 'manifest.json', data: Buffer.from(pluginManifestRaw, 'utf8') },
];
const pluginZipName = 'my-figwright-plugin-preview.zip';
writeFileSync(join(outDir, pluginZipName), createZipBuffer(pluginZipEntries));

const portableDirName = 'my-figwright-mcp-win-x64';
const portableDir = join(outDir, portableDirName);
mkdirSync(join(portableDir, 'dist'), { recursive: true });

writeFileSync(join(portableDir, 'dist', 'index.mjs'), readFileSync(mcpEntrySrc));
writeFileSync(join(portableDir, 'LICENSE'), licenseData);

const cleanDeps = {};
for (const depName of ALLOWLIST_RUNTIME_DEPS.toSorted()) {
  const version = mcpPkg.dependencies?.[depName];
  if (typeof version !== 'string') {
    throw new Error(`Missing production dependency ${depName} in packages/mcp/package.json`);
  }
  cleanDeps[depName] = version;
}

const cleanPackageJson = {
  name: mcpPkg.name,
  version: mcpPkg.version,
  private: true,
  description: mcpPkg.description,
  license: mcpPkg.license,
  author: mcpPkg.author,
  repository: mcpPkg.repository,
  homepage: mcpPkg.homepage,
  bugs: mcpPkg.bugs,
  bin: {
    'figwright-mcp': './dist/index.mjs',
  },
  type: 'module',
  engines: mcpPkg.engines,
  dependencies: cleanDeps,
};
writeFileSync(join(portableDir, 'package.json'), `${JSON.stringify(cleanPackageJson, null, 2)}\n`);

const readmeLines = [
  `My Figwright v${mcpPkg.version} (Windows x64 portable)`,
  '',
  'Requirements:',
  `  - Node.js ${mcpPkg.engines.node} (tested on Node 26.13.0)`,
  '  - Windows x64 (bundled native binding: @oxc-parser/binding-win32-x64-msvc)',
  '',
  'Run via stdio:',
  '  node dist/index.mjs',
  '  Optional: set MY_FIGWRIGHT_PROFILE=slides for a smaller tool catalog.',
  '',
  'MCP client configuration example:',
  '  {',
  '    "mcpServers": {',
  '      "my-figwright": {',
  '        "command": "node",',
  '        "args": ["<extracted-dir>/dist/index.mjs"]',
  '      }',
  '    }',
  '  }',
  '',
  'Relay Port:',
  '  - My Figwright uses 127.0.0.1:3155.',
  '  - Upstream Figwright uses 127.0.0.1:3055 and runs side-by-side without conflict.',
  '  - Import manifest.json from my-figwright-plugin-preview.zip in Figma Desktop.',
  '',
];
writeFileSync(join(portableDir, 'README.txt'), readmeLines.join('\n'));

const runtimePackages = resolveRuntimePackages(
  join(mcpDir, 'node_modules'),
  ALLOWLIST_RUNTIME_DEPS,
);
const portableNodeModules = join(portableDir, 'node_modules');
mkdirSync(portableNodeModules, { recursive: true });
for (const pkg of runtimePackages) {
  const destPkgDir = join(portableNodeModules, ...pkg.name.split('/'));
  copyTreeDereferenced(pkg.realDir, destPkgDir);
}

assertCleanDirectory(outDir);

const mcpZipName = `${portableDirName}.zip`;
const mcpZipEntries = collectZipEntriesFromDir(portableDir);
writeFileSync(join(outDir, mcpZipName), createZipBuffer(mcpZipEntries));

const checksumTargets = [
  'LICENSE',
  mcpZipName,
  `${portableDirName}/LICENSE`,
  `${portableDirName}/README.txt`,
  `${portableDirName}/dist/index.mjs`,
  `${portableDirName}/package.json`,
  pluginZipName,
].toSorted();

const checksumLines = checksumTargets.map(rel => {
  const abs = join(outDir, ...rel.split('/'));
  return `${sha256File(abs)}  ${rel.split(sep).join('/')}`;
});
writeFileSync(join(outDir, 'SHA256SUMS.txt'), `${checksumLines.join('\n')}\n`);

console.log(`Packaged preview into ${relative(repoRoot, outDir)}`);
console.log(
  `Runtime packages (${runtimePackages.length}): ${runtimePackages.map(p => `${p.name}@${p.version}`).join(', ')}`,
);
for (const line of checksumLines) {
  console.log(`  ${line}`);
}
