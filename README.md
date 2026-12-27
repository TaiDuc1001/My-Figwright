<div align="center">

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./.github/assets/logo-light.svg">
  <img alt="My Figwright" src="./.github/assets/logo-light.svg" width="96" height="96">
</picture>

<h1>My Figwright</h1>

<p>
  A local, two-way Figma MCP server &amp; plugin for <strong>Design</strong>, <strong>FigJam</strong>, <strong>Dev Mode</strong>, and <strong>Figma Slides</strong>.
  <br />
  Forked from <a href="https://github.com/awdr74100/figwright">Figwright</a> with Slides authoring, compact Design inspection, and safe ID-based patching.
</p>

[Features](#features) · [Setup](#setup) · [References](#references--inspirations) · [License](#license)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-24.11%2B%20%7C%2026%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Figma Editors](https://img.shields.io/badge/Figma-Design%20%C2%B7%20FigJam%20%C2%B7%20Dev%20%C2%B7%20Slides-F24E1E?logo=figma&logoColor=white)](#features)
[![MCP Relay](https://img.shields.io/badge/MCP-stdio%20%C2%B7%20ws%3A%2F%2F3155-6366F1)](#setup)
[![Fork of Figwright](https://img.shields.io/badge/Fork%20of-awdr74100%2Ffigwright-181717?logo=github)](https://github.com/awdr74100/figwright)

</div>

---

My Figwright (`v0.8.1`) bridges MCP clients (Codex, Claude Code, Cursor, etc.) to a local Figma Desktop plugin over `127.0.0.1:3155`, running side-by-side with upstream Figwright (`3055`) without conflict.

## Features

### Core Figma Design, FigJam & Dev Mode

`import_svg` accepts exactly one of inline `svg` or a local UTF-8 `path` ending in `.svg` (up to 3,000,000 bytes), including in `batch`. The MCP server reads the file and forwards markup to the plugin. Use trusted or sanitized files. The header check is not a sanitizer. Restart the MCP client after upgrading to refresh its tool schemas.
- Bidirectional canvas reading and authoring across frames, text, auto-layout, styles, variables, components, vectors, screenshots, and exports.
- Multi-file session management via `list_files` and `use_file` (`sessionId`) to prevent writing to the wrong open file.

### Figma Slides (`slides_*`)
- **[`slides_notes`](./docs/slides-notes.md)** reads native Presenter Notes and can set, append or clear plain text for up to 50 slides per call. On Windows x64 with English Figma Desktop, reading can run in the background. Writes temporarily take keyboard focus.
- **`slides_read`**: Page-tree deck overview (`compact`, `transitions`, `contentId`/`contentIds` with `contentCursor`, `exportOrder` excluding skipped slides, and `operationId` outcome lookup).
- **`slides_build`**: Create, clone (`templateId`), or update slides in place with reusable `layouts` / `textOverrides`, themes, local assets resolved once per batch, slot conflict checks, and bounded `chunked: true` mode (up to 100 specs).
- **`slides_edit`, `slides_view`, `slides_delete`**: Row/section operations, reordering, skip toggles, transitions, `grid` / `single-slide` view switching, slide focus, and preview-first deletion with per-call Figma undo (`commitUndo()`).
- **`slides_audit`**: Read-only layout checks (`empty`, `overflow`, `contrast`, `overlap`) returning actionable issues and `reviewIds` for selective thumbnails.
- **`slides_source`**: Converts top-level Design frames into editable `slides_build` layer data without rasterizing unsupported objects.

### Built-in Design Optimization & Safe Patching (`design_*`)
Built-in helpers for token-efficient Design inspection, snapshot-verified updates, and geometry checks:
- **`design_page_summary`, `design_tree`, `design_bounds`, `design_styles`**: Compact top-level frame summaries, depth-limited subtree reads, bounding-box lookups, and solid color / typography counts.
- **`design_changes` & `design_patch`**: Session-local subtree snapshots with diffing, dry-run preview, stale-snapshot validation, unchanged-field skipping, and single-batch verified patching.
- **`design_audit`, `design_validate_batch`, `design_stats`**: Heuristic geometry/contrast/connector checks, pre-write safety checks, and local SQLite tool telemetry (`%LOCALAPPDATA%\My Figwright\history.sqlite` on Windows, or `MY_FIGWRIGHT_DB=:memory:`).

### Choosing tools and profiles
- Set `MY_FIGWRIGHT_PROFILE=edit` for a 31-tool catalog covering Slides, compact Design reads, patches, batch editing and basic creation. Use the default full profile for advanced tools. Profiles change discovery only.
- For placement use `design_bounds` with up to 50 IDs. The plugin skips descendants. For hierarchy use `design_tree`. Use `get_design_context` for full styling and code generation.
- Before a patch, request `design_changes({nodeId, summaryOnly:true})` for a short-lived token and counts. Omit `summaryOnly` to review individual changes. Use `design_diff` for a persistent code-generation baseline.
- Read text using `slides_read` with `contentIds` in groups of up to 25. Follow `nextContentCursor` with the same IDs and fields. For template copies, include cloned descendants and slot edits in the 500-node budget. Use `chunked:true` and continue at `nextOffset` with a fresh revision and operation ID when needed.
- Set `MY_FIGWRIGHT_PROFILE=slides` in the MCP server environment to expose only the Slides-focused tool subset (`slides_*`, file selection, `ping`, screenshots, and PDF export). Leave unset to expose the full Design, FigJam, Dev Mode, and Slides catalog.

## Setup

My Figwright runs from one folder. Your MCP client starts the server through **`server.mjs`**. Figma Desktop loads the plugin through **`manifest.json`**. Both files live at the repository root. No separate proxy, global Figwright package or GitHub Actions workflow is required.

**Already using My Figwright?** If your client already points to `server.mjs` and Figma has the root manifest, skip registration and go to [Verify the connection](#4-verify-the-connection).

### 1. Build from source

Use Git, Figma Desktop and Node.js. For a source build, use Node.js 26.13.0 and pnpm 12.30.1 as pinned in [`.node-version`](.node-version) and [`package.json`](package.json). The built server supports Node.js 24.11 or later in the 24.x series, or Node.js 26+.

For a fresh checkout, run these commands in PowerShell from the parent directory where you want to keep My Figwright.

```powershell
git clone https://github.com/TaiDuc1001/My-Figwright.git "My Figwright"
Set-Location "My Figwright"
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
```

If you already have the source folder, open PowerShell there and run just the two pnpm commands. Keep the folder in place after registration. The server loads `packages/mcp/dist/index.mjs` and the plugin loads `packages/plugin/dist/code.js` and `packages/plugin/dist/index.html`.

### 2. Register the MCP server

**Codex** — Run this once from the repository root. The command resolves the full path even when the folder name contains spaces.

```powershell
$server = (Resolve-Path -LiteralPath .\server.mjs).Path
codex.cmd mcp add my-figwright -- node $server
codex.cmd mcp get my-figwright
```

The default profile exposes all tools. For the smaller Design and Slides profile, use `codex.cmd mcp add my-figwright --env MY_FIGWRIGHT_PROFILE=edit -- node $server` in place of the default registration command. See [Choosing tools and profiles](#choosing-tools-and-profiles).

**Other stdio clients** — If your client uses `mcpServers`, replace the example path below with the absolute path to your own `server.mjs`.

```json
{
  "mcpServers": {
    "my-figwright": {
      "command": "node",
      "args": ["C:/Tools/My Figwright/server.mjs"]
    }
  }
}
```

Restart your MCP client so it loads the configuration. The client starts the server automatically.

### 3. Import the plugin

1. In Figma Desktop, open **Plugins → Development → Import plugin from manifest…**.
2. Select [`manifest.json`](manifest.json) beside `server.mjs` at the repository root.
3. Open the file you want to work on and run **Plugins → Development → My Figwright**. Keep the plugin running in each file you want the agent to access.

### 4. Verify the connection

Ask your agent to call `ping` and `list_files`.

| Result | What to do |
| --- | --- |
| `hop: "e2e"` and your file is listed | The plugin is connected. |
| `hop: "server-only"` | The server is running. Open My Figwright in the target Figma file. |
| Plugin shows **Waiting to connect** | Check the MCP client is running and points to the root `server.mjs`. Restart the client and check `ping` again. My Figwright uses `127.0.0.1:3155`. |
| Multiple files are listed | Call `use_file` with the target `sessionId` before editing. |

### Update an existing checkout

After updating the source, run `pnpm.cmd install --frozen-lockfile` and `pnpm.cmd build` from the repository root. Restart the MCP client and reopen the plugin. If the folder stayed in place, the existing registration and manifest still work.

## [Documentation](./docs/)

For Figma Slides, see [supported features, limitations and test coverage](./docs/slides-coverage.md) and [preview and export order](./docs/slides-export.md).

[Presenter notes on Windows](./docs/slides-notes.md) explains how to use `slides_notes` with Figma Desktop. Writes require foreground keyboard access.

The [Windows ZIP guide](./docs/install-preview.md) and [guide to switching back to upstream Figwright](./docs/rollback.md) apply to the optional preview distribution. For a Git checkout, follow [Setup](#setup).

## References & Inspirations

My Figwright builds on upstream Figwright and draws design ideas, API findings, and validation patterns from these public repositories:

| Repository | License | Ideas & Contributions Referenced |
| --- | --- | --- |
| [awdr74100/figwright](https://github.com/awdr74100/figwright) | MIT | Base commit `390ad88`: bidirectional MCP server, WebSocket relay, typed handler registry, schema validation, undo handling, and request deduplication. |
| [figma/mcp-server-guide](https://github.com/figma/mcp-server-guide) | — | Official Figma Slides skill patterns, in-place editing workflows, read/write examples, and Slides Plugin API behavior notes (`e72fb1f`). |
| [Clovis500c/figma-bridge](https://github.com/Clovis500c/figma-bridge) | MIT | Declarative `slides` array + `defaults`/layer-tree builder structure, grouped font loading, and created-ID mapping (`f2acdc0`). |
| [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp) | MIT | 16-operation Figma Slides tool surface (`slides-tools.ts`) used as the functional parity checklist (`5a5d1d3`). |
| [KaiUweHella/figma-bridge-mcp](https://github.com/KaiUweHella/figma-bridge-mcp) | MIT | Page-tree vs. canvas-grid reconciliation, persistent keys, batch validation, and partial-residue error reporting (`ba80fa1`, `docs/slides-roadmap.md`). |
| [trelakor/ligma](https://github.com/trelakor/ligma) | MIT | Reference for multi-editor Figwright integration and session/protocol bridging (`c81bf2ba`, `src-tauri/src/mcp_bridge.rs`). |

## License

Preserves the upstream [MIT License](LICENSE).
