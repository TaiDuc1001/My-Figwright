# My Figwright — Installation & Verification Guide

This guide covers installing, verifying, running side-by-side, and rolling back the **My Figwright** local distribution (Windows x64 portable MCP server + Figma development plugin).

## Distribution Contents

Running `pnpm build` followed by `node scripts/preview/package-preview.mjs` assembles the release artifacts in `build/preview/`:

- `my-figwright-plugin-preview.zip` — Figma plugin bundle containing `manifest.json`, `dist/code.js`, `dist/index.html`, and `LICENSE`.
- `my-figwright-mcp-win-x64/` (and `my-figwright-mcp-win-x64.zip`) — Portable Windows x64 MCP stdio server containing `dist/index.mjs`, a production-only `package.json`, dereferenced production `node_modules/` (including `@oxc-parser/binding-win32-x64-msvc`), `LICENSE`, and `README.txt`.
- `SHA256SUMS.txt` — SHA-256 checksums for all distributed files.
- `LICENSE` — MIT License preserving upstream attribution.

## Requirements & Known Limits

- Use Node.js 24.11 or later in the 24.x series, or Node.js 26+. The release build uses Node 26.13.0.
- **Platform Scope**: The portable server package (`my-figwright-mcp-win-x64`) bundles the Windows x64 native binding (`@oxc-parser/binding-win32-x64-msvc`) and does not include macOS or Linux native binaries. On non-Windows platforms, build directly from source (`pnpm install --frozen-lockfile && pnpm build`).
- **Figma Desktop**: Required for loading local development plugins via manifest import.
- **No Upstream Registry Package**: Do not install the upstream npm package to run this preview—upstream uses port `3055` and does not contain My Figwright's Slides tools.
- **No Single-File Binary**: The server runs via `node dist/index.mjs` against its bundled `node_modules/` directory rather than a standalone executable.

## 1. Verify Checksums

Before extracting or registering the preview, verify the files against `SHA256SUMS.txt` from the `build/preview/` directory.

### PowerShell

```powershell
$archives = Get-Content .\SHA256SUMS.txt | Where-Object { $_ -match "\.zip$" }
if ($archives.Count -ne 2) { throw "Expected two archive checksums" }
$archives | ForEach-Object {
  $parts = $_ -split '\s{2}', 2
  $expected = $parts[0].ToLower()
  $path = $parts[1]
  $actual = (Get-FileHash -Algorithm SHA256 -Path $path).Hash.ToLower()
  if ($actual -ne $expected) {
    throw "Checksum mismatch for ${path}: expected $expected, got $actual"
  }
  "$path : OK"
}
```

### Git Bash / POSIX `sha256sum`

```sh
grep '\.zip
```

## 2. Extract Artifacts

Choose an installation directory (for example, `<install-dir>` such as `D:\Tools\my-figwright-preview`).

```powershell
$installDir = Join-Path $HOME 'Tools\my-figwright-preview'
Expand-Archive -LiteralPath .\my-figwright-mcp-win-x64.zip -DestinationPath (Join-Path $installDir 'my-figwright-mcp-win-x64')
Expand-Archive -LiteralPath .\my-figwright-plugin-preview.zip -DestinationPath (Join-Path $installDir 'my-figwright-plugin-preview')
```

Confirm that `<install-dir>\my-figwright-plugin-preview` contains:

- `manifest.json` (`"main": "dist/code.js"`, `"ui": "dist/index.html"`)
- `dist\code.js`
- `dist\index.html`
- `LICENSE`

## 3. Register the MCP Server

Add the portable server entry to your MCP client configuration (Claude Code, Cursor, Codex, or any stdio MCP client), replacing `<install-dir>` with your chosen path:

```json
{
  "mcpServers": {
    "my-figwright": {
      "command": "node",
      "args": ["<install-dir>/my-figwright-mcp-win-x64/dist/index.mjs"]
    }
  }
}
```

To register the presentation profile in Codex instead, run the following in the same PowerShell session. Omit the `--env` option and its value for the full catalog.

```powershell
codex.cmd mcp add my-figwright --env MY_FIGWRIGHT_PROFILE=slides -- node (Join-Path $installDir 'my-figwright-mcp-win-x64\dist\index.mjs')
```

You can also test stdio startup manually:

```powershell
node (Join-Path $installDir 'my-figwright-mcp-win-x64\dist\index.mjs')
```

Close stdin (`Ctrl+Z` then `Enter` on Windows) to exit cleanly.

## 4. Import the Figma Plugin

1. Open **Figma Desktop**.
2. Navigate to **Plugins -> Development -> Import plugin from manifest...**.
3. Select `<install-dir>\my-figwright-plugin-preview\manifest.json`.
4. Open a Figma Design, FigJam, Dev, or Slides document and run **My Figwright**.

## Side-by-Side Operation (Port `3155` vs `3055`)

| Installation           | Plugin Name    | Relay Port (`127.0.0.1`) | Conflict Risk          |
| ---------------------- | -------------- | ------------------------ | ---------------------- |
| **My Figwright**       | `My Figwright` | `3155`                   | Isolated from upstream |
| **Upstream Figwright** | `Figwright`    | `3055`                   | Isolated from preview  |

Both servers and plugins can stay installed and active at the same time without port collisions.

- Do not set `FIGWRIGHT_PORT` in normal usage; the preview plugin connects exclusively to `127.0.0.1:3155` (as declared in `manifest.json`), so overriding the server port makes the plugin unreachable. `FIGWRIGHT_PORT` exists only for isolated automated tests.

## Reproducing Locally from Source

From the `figwright/` repository root:

```powershell
pnpm build
node scripts/preview/package-preview.mjs
pnpm test test/release-preview/
```

## Rollback & Uninstall

To remove the preview cleanly without affecting upstream Figwright on port `3055`:

1. **Figma Desktop**: Go to **Plugins -> Development**, locate **My Figwright**, and remove it from development plugins.
2. **MCP Client**: Remove the `"my-figwright"` entry from your MCP client config and restart the client so any running server process closes via stdin EOF.
3. **Disk Cleanup**: Delete `<install-dir>\my-figwright-mcp-win-x64` and `<install-dir>\my-figwright-plugin-preview` (and optionally `%TEMP%\figwright\leader-3155.json`).
   SHA256SUMS.txt | sha256sum -c -

````

## 2. Extract Artifacts

Choose an installation directory (for example, `<install-dir>` such as `D:\Tools\my-figwright-preview`).

```powershell
$installDir = Join-Path $HOME 'Tools\my-figwright-preview'
Expand-Archive -LiteralPath .\my-figwright-mcp-win-x64.zip -DestinationPath (Join-Path $installDir 'my-figwright-mcp-win-x64')
Expand-Archive -LiteralPath .\my-figwright-plugin-preview.zip -DestinationPath (Join-Path $installDir 'my-figwright-plugin-preview')
````

Confirm that `<install-dir>\my-figwright-plugin-preview` contains:

- `manifest.json` (`"main": "dist/code.js"`, `"ui": "dist/index.html"`)
- `dist\code.js`
- `dist\index.html`
- `LICENSE`

## 3. Register the MCP Server

Add the portable server entry to your MCP client configuration (Claude Code, Cursor, Codex, or any stdio MCP client), replacing `<install-dir>` with your chosen path:

```json
{
  "mcpServers": {
    "my-figwright": {
      "command": "node",
      "args": ["<install-dir>/my-figwright-mcp-win-x64/dist/index.mjs"]
    }
  }
}
```

To register the presentation profile in Codex instead, run the following in the same PowerShell session. Omit the `--env` option and its value for the full catalog.

```powershell
codex.cmd mcp add my-figwright --env MY_FIGWRIGHT_PROFILE=slides -- node (Join-Path $installDir 'my-figwright-mcp-win-x64\dist\index.mjs')
```

You can also test stdio startup manually:

```powershell
node (Join-Path $installDir 'my-figwright-mcp-win-x64\dist\index.mjs')
```

Close stdin (`Ctrl+Z` then `Enter` on Windows) to exit cleanly.

## 4. Import the Figma Plugin

1. Open **Figma Desktop**.
2. Navigate to **Plugins -> Development -> Import plugin from manifest...**.
3. Select `<install-dir>\my-figwright-plugin-preview\manifest.json`.
4. Open a Figma Design, FigJam, Dev, or Slides document and run **My Figwright**.

## Side-by-Side Operation (Port `3155` vs `3055`)

| Installation           | Plugin Name    | Relay Port (`127.0.0.1`) | Conflict Risk          |
| ---------------------- | -------------- | ------------------------ | ---------------------- |
| **My Figwright**       | `My Figwright` | `3155`                   | Isolated from upstream |
| **Upstream Figwright** | `Figwright`    | `3055`                   | Isolated from preview  |

Both servers and plugins can stay installed and active at the same time without port collisions.

- Do not set `FIGWRIGHT_PORT` in normal usage; the preview plugin connects exclusively to `127.0.0.1:3155` (as declared in `manifest.json`), so overriding the server port makes the plugin unreachable. `FIGWRIGHT_PORT` exists only for isolated automated tests.

## Reproducing Locally from Source

From the `figwright/` repository root:

```powershell
pnpm build
node scripts/preview/package-preview.mjs
pnpm test test/release-preview/
```

## Rollback & Uninstall

To remove the preview cleanly without affecting upstream Figwright on port `3055`:

1. **Figma Desktop**: Go to **Plugins -> Development**, locate **My Figwright**, and remove it from development plugins.
2. **MCP Client**: Remove the `"my-figwright"` entry from your MCP client config and restart the client so any running server process closes via stdin EOF.
3. **Disk Cleanup**: Delete `<install-dir>\my-figwright-mcp-win-x64` and `<install-dir>\my-figwright-plugin-preview` (and optionally `%TEMP%\figwright\leader-3155.json`).
