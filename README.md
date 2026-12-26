# My Figwright

My Figwright is an independent fork of [Figwright](https://github.com/awdr74100/figwright) (MIT) with Figma Slides support for MCP agents. It preserves the existing Design, FigJam, and Dev Mode tooling (**163 MCP tools** total) and adds Slides structure, content authoring, compact/batched reads, reusable slide layouts, read-only layout audits, bounded large builds, export ordering, and Design-frame conversion tools.

> **Local preview fork**: Build and run this fork directly from your local checkout (`packages/mcp/dist/index.mjs` + `packages/plugin/manifest.json`). Do **not** install upstream `@figwright/mcp` for this fork—upstream `@figwright/mcp` uses port `3055` and does not include My Figwright's Slides tools.

## Design tools

For everyday editing across both editors set `MY_FIGWRIGHT_PROFILE=edit`. It advertises Slides, Design helpers and a smaller authoring selection. Full remains the default. Profiles control tool discovery only. The edit profile keeps internal reads available and omits prompts. For a patch baseline use `design_changes({nodeId,summaryOnly:true})` to skip the node list. The new plugin reads geometry for `design_bounds` directly without expanding children. Older plugins can still return full trees to the server.

The full profile includes nine built-in tools for Design. The server uses the same Figma connection for Design and Slides. No separate proxy, npm installation of Figwright or second MCP server is required. The dedicated Slides profile retains its 13-tool catalog.

| Task                                                            | Tool                           |
| --------------------------------------------------------------- | ------------------------------ |
| Find top-level frames and sections                              | `design_page_summary`          |
| Inspect a compact layer tree or selected bounds                 | `design_tree`, `design_bounds` |
| Count solid colors and typography together or separately        | `design_styles`                |
| Compare a subtree against a snapshot                            | `design_changes`               |
| Preview or apply changes by layer ID                            | `design_patch`                 |
| Check layout, contrast and connector geometry                   | `design_audit`                 |
| Check operation arguments and resize constraints before writing | `design_validate_batch`        |
| Inspect local counts, latency, byte totals and error categories | `design_stats`                 |

With multiple files open, bind a session using `use_file` before editing. Call `design_changes({nodeId})`, then `design_patch({nodeId,token,updates:[{nodeId:"1:3",x:80}]})` to preview. Set `apply:true` to send a single batch. The server rechecks the snapshot and skips unchanged fields. A snapshot expires after 15 minutes or eviction from the 16-entry process cache. After an attempted write, read fresh state before retrying. Concurrent edits can still occur during dispatch.

Audits are heuristic. Compact results reduce agent context but some tools still read a full subtree internally. Statistics use local SQLite at `%LOCALAPPDATA%\My Figwright\history.sqlite` on Windows. Set `MY_FIGWRIGHT_DB=:memory:` for process-only metrics. The database records counts and categories without document content.

## Side-by-side ports and guides

| Distribution                 | Relay port | Plugin name / manifest                           | Notes                                        |
| ---------------------------- | ---------- | ------------------------------------------------ | -------------------------------------------- |
| **My Figwright** (this fork) | `3155`     | `My Figwright` (`packages/plugin/manifest.json`) | Local build (`packages/mcp/dist/index.mjs`)  |
| **Upstream Figwright**       | `3055`     | `Figwright` (upstream release)                   | See [README.upstream.md](README.upstream.md) |

- Preview installation and side-by-side setup: [docs/install-preview.md](docs/install-preview.md)
- Reverting to upstream Figwright (`3055`): [docs/rollback.md](docs/rollback.md)
- Slides export and selective preview limits: [docs/slides-export.md](docs/slides-export.md)

## Run locally

Use the Node version in [.node-version](.node-version) and the pnpm version in [package.json](package.json). Run these commands at the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
```

1. Register the locally built MCP server (`packages/mcp/dist/index.mjs`) in your MCP client config (for example `.mcp.json` when your client launches from the checkout root, or adjust the relative path from your client's working directory):

```json
{
  "mcpServers": {
    "my-figwright": {
      "command": "node",
      "args": ["packages/mcp/dist/index.mjs"]
    }
  }
}
```

2. In Figma Desktop, open **Plugins → Development → Import plugin from manifest…** and select `packages/plugin/manifest.json`.
3. Open a scratch presentation (or Design/FigJam/Dev Mode file) and run **My Figwright**. The plugin UI displays **My Figwright** and **Slides Preview · :3155**, and automatically reconnects while the local server is offline.

## Optional Slides profile

For presentation work, set `"env": { "MY_FIGWRIGHT_PROFILE": "slides" }` alongside `command` and `args` in the MCP entry. Restart the client and check `tools/list`. This profile advertises seven Slides tools plus file selection, ping, screenshots and PDF export. Leave the variable unset to expose the full Design, FigJam and Slides catalog. The profile controls tool discovery and is not an editor permission boundary.

## Agent workflow

Use `list_files` and bind the target file with `use_file` by `sessionId` when multiple files are open.

### `slides_read`

Reads a Slides deck in page-tree order (`offset` default `0`, `limit` `1..100` default `40`, `sectionOffset` pages of 100 `[id, name]` pairs). Pass `transitions: true` only when needed.

- Pass `compact: true` to omit `sections` (`nextSectionOffset`) and item `name` fields while retaining `{ id, row, col, skipped? }`, `revision`, `total`, `nextOffset`, `warning` (`STALE_GRID` when stale), optional `transitions`, and `operation` lookup.
- Pass `contentId` (a single slide ID) and optional `layerOffset` (pages of 60 layers) to inspect editable layer keys, types, parent IDs, rounded bounding boxes, and text content (`contentVersion: 2`), or pass `contentFields` (a subset of `["key", "text", "box", "parent"]`) to filter layer fields while retaining `id` and `type`.
- **Batched content reads (`contentIds` + `contentCursor`)**: Pass `contentIds` to inspect editable layers across multiple slides in one call, and resume truncated multi-slide content pages with `contentCursor` using the returned cursor token:

```json
{
  "compact": true,
  "contentIds": ["1:10", "1:11"],
  "contentFields": ["key", "text"],
  "contentCursor": { "slideIndex": 0, "layerOffset": 0 }
}
```

- Pass `exportOrder: true` to include `exportPlan` (`{ ids, skipped, total, nextOffset }`) in page-tree row-major presentation order with skipped slides excluded before pagination (using the requested `offset` and `limit`, default `40`, max `100`).
- Pass `operationId` after a timeout or disconnect to read back the cached outcome (`verified`, `rejected`, `rolled-back`, `partial-residue`, `unknown`) or `{ operationId, status: "running" }`. Read caching is scoped to session, page, live revision, IDs, fields, and offsets, and never skips live revision validation or caches write validation.

### `slides_edit`, `slides_view`, and `slides_delete`

Send up to 64 operations per `slides_edit` using zero-based coordinates (`addRow`, `renameRow`, `create`, `duplicate`, `move`, `reorder`, `skip`, `transition`). `move` uses the final index, `reorder` must list every slide once across existing rows, and `preview: true` validates without writing.

```json
{
  "revision": "<from slides_read>",
  "operationId": "intro-01",
  "ops": [
    { "op": "addRow", "name": "Introduction" },
    { "op": "create", "key": "opening" },
    { "op": "duplicate", "id": "$opening", "key": "alternate" },
    { "op": "skip", "id": "$alternate", "value": true }
  ]
}
```

- `slides_view` switches between `grid` and `single-slide` (with optional `id` to focus).
- `slides_delete` previews explicit `ids` by default; pass a fresh `operationId` and `apply: true` to delete. Deleted IDs cannot be rolled back by the handler.
- Each `slides_edit`, `slides_view`, `slides_delete`, or `slides_build` call commits as one independent Figma undo step (`commitUndo()`).

### `slides_build`

Builds or updates up to 32 slides in a single default batch (`SlideBuildSchema`), or up to 100 specs in opt-in `chunked: true` mode. Omit `id` to append new slides, pass `templateId` to clone an existing slide, reference a reusable entry in `layouts`, or pass `id` to update a slide in place.

- **Reusable `layouts`, `layout`, and `textOverrides`**: Define shared slide templates once under top-level `layouts` and reference them per slide via `layout` with keyed `textOverrides` to avoid repeating identical layer trees across slides:

```json
{
  "revision": "<from slides_read>",
  "operationId": "deck-01",
  "theme": { "background": "#101E32", "ink": "#F3F6FE", "accent": "#21615C" },
  "assets": [{ "key": "logo", "type": "local", "path": "assets/mark.svg" }],
  "layouts": {
    "title-card": {
      "layers": [
        { "type": "media", "key": "logo", "asset": "logo", "x": 110, "y": 100, "w": 72, "h": 72 },
        { "type": "text", "key": "title", "x": 110, "y": 222, "size": 64, "text": "Title" },
        { "type": "text", "key": "subtitle", "x": 110, "y": 310, "size": 28, "text": "Subtitle" }
      ]
    }
  },
  "slides": [
    {
      "key": "base",
      "layout": "title-card",
      "textOverrides": {
        "title": "Quarterly review",
        "subtitle": "Q4 2026"
      }
    },
    {
      "key": "copy",
      "templateId": "<slide id>",
      "slots": [{ "key": "title", "text": "Appendix" }]
    }
  ]
}
```

- **Small independent single-send batches vs. full-plan `chunked: true`**: When creating or updating independent slides that do not share cross-batch `id` or `templateId` dependencies, prefer small non-chunked `slides_build` batches (for example, ~25 slides per call, each sending only its own slice once with the latest `revision` and a fresh `operationId`). Sending each slide once avoids repeatedly transmitting the full 1..100 `slides[]` plan on every chunk, reducing input payload bytes while keeping each write bounded. Note that each single-send batch validates only its own slides against the current `revision`.
- **When full preflight is needed (`chunked: true`)**: Use `chunked: true` (up to 100 specs) when the entire plan must be preflighted together before any mutation occurs—for example, to reject cross-chunk duplicate `id`/`key` targets, `templateId` vs. `id` edit conflicts, shared font/asset issues, or later-chunk errors before chunk 1 writes. Each call runs one verified prefix bounded by `maxChunkSlides` (default `16`, max `32`), `maxChunkNodes` (default `150`, max `500`), and `maxChunkBytes` (default `512000`, max `2000000`), enforcing node and byte limits on every slide including the first spec and returning `{ status, slides, nextOffset, progress, metrics, adaptiveHint }` with measured `elapsedMs`, `serializedBytes`, and `estimatedNodes`. Default non-chunked calls retain the 32-slide cap and original P2 result shape.
- **Correct use of `offset` and `revision`**: Only pass `offset`, `maxChunkSlides`, `maxChunkNodes`, or `maxChunkBytes` when `chunked: true` (passing them when `chunked` is `false` or omitted is rejected by both the MCP server and plugin). Start a chunked sequence at `offset: 0` (or omit `offset`) using the `revision` from `slides_read`. For each subsequent call, pass `offset: nextOffset` (never invent an arbitrary `offset`), the fresh `revision` returned by the previous chunk, and a fresh `operationId` (reusing an `operationId` with a different `offset` fails with `OPERATION_ID_CONFLICT`; reusing an older `revision` fails with `STALE_REVISION`). Never implicitly retry a failed or timed-out chunk with a new `operationId`.
- **Per-call undo**: Every mutating `slides_build` call (each independent single-send batch and each chunk in `chunked: true` mode) closes as its own Figma undo step (`commitUndo()`). Undoing in Figma (`Cmd+Z` / `Ctrl+Z`) reverts one call or chunk at a time, not an entire multi-call sequence at once; if a later chunk rolls back cleanly (`status: "rolled-back"`), earlier verified chunks stay committed as separate undo steps.
- **Slots and concurrent edits**: `slots` is an array of `{ key, text, expected? }`. Updating an existing slide (`id`) requires `expected` old text on every slot. After async font and media loading, `slides_build` revalidates target identity, ancestor locks, reparenting, missing fonts, mixed styles, text values, and style signatures before mutating (`status: "rejected"` on conflict). Template clones map slots to the cloned text nodes and preserve user overrides.
- **Supported layers**: `text` (plain text, `ALIGN`, `ORDERED`/`UNORDERED` lists, and up to 100 `runs`), `rect`, `ellipse`, `frame` (optional `HORIZONTAL`/`VERTICAL` auto layout, `gap`, `padding`, `radius`, `stroke`, `weight`), `vector` (`path`, `stroke`, `weight`), `media` (`asset`, `FIT`/`FILL`), and `table`. Preflight caps non-chunked batches at 500 total layers/slots, 64 unique fonts, and 4.2 MB serialized payload.
- **Editable table limitations**: Figma Slides does not expose a native `createTable` plugin API. `table` layers are constructed as an outer `FRAME` containing cell `FRAME`s and `TEXT` labels (keyed `<tableKey>_<row>_<col>`), each cell counting as two layers toward the 500-layer cap.
- **Local asset reuse**: `assets` accepts `local` file paths (PNG/JPEG/GIF/SVG/MP4), `svg`, `image`, or `video` (max 32 assets; local files capped at 3 MB total). The MCP server resolves each `local` path once per batch before dispatch so SVG or binary bytes are not repeated per slide or echoed back through the conversation; slides reference them by asset `key`.
- **Unknown outcomes**: Write tools (`slides_build`, `slides_edit`, `slides_delete`, `slides_view`) return `preview`, `verified`, `rejected`, `rolled-back`, `partial-residue`, or `unknown` (when an unexpected error escapes or the transport times out/disconnects; the MCP server sets `maxAttempts = 1` for Slides writes so lost writes are never auto-retried). On `unknown` or a timeout/disconnect: (1) call `slides_read({ operationId })` to retrieve the plugin's recorded status (`verified`, `rejected`, `rolled-back`, `partial-residue`, `unknown`, or `running`), (2) wait if `running`, and (3) re-read the deck for the live `revision` before retrying or resuming from `nextOffset`. Never recreate slides blindly on an unknown outcome. Revisions track structural state, transitions, and inspected slide content, not every uninspected deep property edit.

### `slides_audit`

Read-only structural and layout audit over Figma Slides (`ids` 1..100, `offset` default `0`, `limit` `1..50` default `10`, `includeSkipped` default `false`, `checks` subset of `["empty", "overflow", "contrast", "overlap"]`).

- Returns `{ total, scanned, nextOffset, issues, truncated, reviewIds, unsupported, unsupportedCount }` with up to 20 actionable issues (`slideId`, `nodeIds`, `check`, `severity`, `status`, `detail`, `value?`).
- Distinguishes definite/potential issues (`status: "issue" | "potential"`) from unsupported measurements (`unsupported` for rotated nodes, gradient/image/mixed/transparent backgrounds, etc.) and avoids false positives on hidden/zero-opacity subtrees, groups, and background layers.
- Never mutates the document or exports image bytes. Request low-scale `get_screenshot` thumbnails on selected `reviewIds`, then zoom individual problem slides. See [docs/slides-export.md](docs/slides-export.md) for presentation export order and selective preview guidance.

### `slides_source`

Converts a top-level Design `FRAME` (`frameId`, `editorType === "figma"`) into editable `slides_build` layer data (`{ slide, unsupported, omitted, approximated, geometry, sourceSize }`).

- Transfers `FRAME` (including `HORIZONTAL`/`VERTICAL` auto layout), `GROUP` (mapped to `frame`), `TEXT` (preserving supported `runs` and uniform lists), `RECTANGLE`, `ELLIPSE`, and single-path `VECTOR` layers, enforcing a 200-layer and 100 KB serialized slide limit.
- Never rasterizes or flattens interactive or unsupported objects (`INSTANCE`, `WIDGET`, `EMBED`, `TABLE`, etc.). Unsupported nodes, omitted properties, and approximated properties are returned explicitly.

## Preview validation

On a Figma Desktop test deck, the preview created five slides from one layout with Vietnamese text overrides, replayed the write without duplicates, read all five in reverse order, exported a thumbnail and restored the original slide IDs and focus. See [validation results](docs/preview-validation.md) and the [Slides coverage matrix](docs/slides-coverage.md).

The following areas are **not yet verified end-to-end against a live Figma Desktop runtime**:

- **Multi-page reads**: Automated tests cover contentCursor continuation. The live five-slide read fit on one page.
- **Native video (`createVideoAsync` / MP4 `video` assets)**: Depends on Figma plan/runtime support and remains unverified live.
- **Live `slides_source` Design-to-Slides round-trip**: Tested on mock Figma API objects only; live Design-to-Slides conversion has not yet been executed.
- **Live multi-file identical-name round-trip**: `list_files` / `use_file` switching across multiple identically named open Figma files has not yet been verified live in Figma Desktop.
- **Live plugin UI across Design, FigJam, Dev Mode, and Slides**: UI branding, layout, and accessibility attributes are checked via Vite builds and Vitest happy-dom component tests rather than a live Figma Desktop window.

## Development

See [packages/shared/src/slides.ts](packages/shared/src/slides.ts) and [packages/shared/src/slide-content.ts](packages/shared/src/slide-content.ts) for the input schemas, and [packages/plugin/src/handlers/slides.ts](packages/plugin/src/handlers/slides.ts), [packages/plugin/src/handlers/slides-build.ts](packages/plugin/src/handlers/slides-build.ts), [packages/plugin/src/handlers/slides-audit.ts](packages/plugin/src/handlers/slides-audit.ts), [packages/plugin/src/handlers/slide-export-order.ts](packages/plugin/src/handlers/slide-export-order.ts), and [packages/plugin/src/handlers/slides-source.ts](packages/plugin/src/handlers/slides-source.ts) for the handlers.

Run repository checks (`pnpm typecheck && pnpm lint && pnpm format:check && pnpm knip && pnpm build && pnpm test`) or focused Vitest suites under `packages/plugin/test/components/` and `packages/plugin/test/handlers/`.

Based on upstream Figwright commit `390ad88`. Upstream [MIT license](LICENSE) and [upstream documentation](README.upstream.md) are preserved. The upstream release workflow is disabled for this fork; this preview is intended for local builds.
