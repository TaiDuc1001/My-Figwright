# Slides Preview and Export Guide

## Presentation Order Guarantees

- **`planSlideExport` (via `slides_read` with `exportOrder: true`)**:
  - Requires `api.editorType === 'slides'` (`WRONG_EDITOR: open a Slides presentation` otherwise) and validates `offset >= 0` (safe integer) and `limit` in `1..100` (`Expected offset >= 0 and limit 1..100`).
  - Locates the `SLIDE_GRID` node in `api.currentPage.children` (`NO_SLIDE_GRID` if missing) and walks `grid.children` in page-tree row-major presentation order (`row 0`, `row 1`, ...).
  - Empty `SLIDE_ROW` rows are valid and skipped over cleanly without affecting order.
  - Validates that every row has `type === 'SLIDE_ROW'` (`INVALID_ROW`) and every child has `type === 'SLIDE'` with a unique ID across the entire deck (`INVALID_SLIDE`), including skipped slides.
  - Excludes skipped slides (`slide.isSkippedSlide === true`) **before** pagination and returns `{ ids, skipped, total, nextOffset }`, where `skipped` is the count of excluded slides, `total` is the count of non-skipped slides, `ids` is `includedIds.slice(offset, offset + limit)` (default `offset = 0`, `limit = 40`), and `nextOffset` is `offset + ids.length < total ? offset + ids.length : null`.
- **Coordinate cache lag (`getSlideGrid` / `getCanvasGrid`)**:
  - `slides_read` cross-checks `api.getSlideGrid()` and `api.getCanvasGrid()` against the `SLIDE_GRID` page tree (`grids` reports `'matched' | 'stale' | 'error'`, and emits `warning: 'STALE_GRID'` when stale).
  - Figma's coordinate caches can lag behind recent slide insertions, deletions, or reorders. Because `planSlideExport` traverses the `SLIDE_GRID` page tree directly rather than `getSlideGrid()` or `getCanvasGrid()`, export order stays authoritative even when coordinate caches are stale.

## Export and Preview Limits

### `export_pdf`

- Calls `node.exportAsync({ format: 'PDF' })` on either the target `nodeId` or `figma.currentPage` when `nodeId` is omitted (`packages/plugin/src/handlers/export-pdf.ts`).
- Produces a **single-page** vector PDF per call (`packages/mcp/src/tools/export-pdf.ts` writes bytes via `binary: true` to `outPath` and returns `{ nodeId, path, empty? }`).
- Omitting `nodeId` exports the current page as one PDF page and can be slow on large decks.

### `get_screenshot`

- **Vision resolution ceiling (`VISION_LONG_EDGE = 2576` px)**: When `forVision: true` (used by `get_screenshot`), omitted `scale` auto-fits each node's long edge into `512..2576` px (`MIN_LONG_EDGE = 512`, `MAX_UPSCALE = 4`, floor `MIN_SCALE = 0.01`), and an explicit `scale` is capped by `capScaleForVision` so the long edge does not exceed `2576` px. (`save_screenshots` omits `forVision`, defaults `scale` to `1`, and writes full-resolution files to `outDir` via `binary: true`.)
- **Many-image step-down (`MANY_IMAGE_THRESHOLD = 20`, `MANY_IMAGE_LONG_EDGE = 2000` px)**: When `forVision: true` and a single `get_screenshot` call requests more than `20` `nodeIds`, the long-edge ceiling drops from `2576` px to `2000` px for every node in that batch.
- **Inline payload budget (`INLINE_IMAGE_BUDGET_BYTES`)**: Defined in `packages/mcp/src/tools/get-screenshot.ts` as `CLIENT_MESSAGE_LIMIT_BYTES - 512 * 1024`, where `CLIENT_MESSAGE_LIMIT_BYTES` is `10 * 1024 * 1024` bytes (10 MiB, `packages/shared/src/result-budget.ts`). `screenshotContent` accumulates serialized block sizes and stops inlining payloads once adding an image would exceed `INLINE_IMAGE_BUDGET_BYTES`. Un-inlined nodes still keep their text labels, and a closing warning separates:
  - `deferred` IDs (did not fit in the remaining budget; re-request in smaller batches or at a smaller `scale`), and
  - `oversized` IDs (exceeded the entire budget alone; re-request at a smaller `scale` or use `save_screenshots`).

## Selective Low-Res Preview Workflow

To inspect large slide decks without hitting the 20-node step-down or overflowing `INLINE_IMAGE_BUDGET_BYTES`:

1. **`slides_read`**: Read the deck structure and presentation order (with `exportOrder: true` when wired, paging via `offset` / `limit`), noting slide IDs, skipped flags, and `revision`.
2. **`slides_audit`**: Run deck auditing (`checks`: `'empty' | 'overflow' | 'contrast' | 'overlap'`, default `limit` 10, max 50, `includeSkipped` defaults to `false`). Returns up to 20 `issues`, `reviewIds`, `nextOffset`, and `truncated`, narrowing the deck down to candidate `reviewIds` that warrant visual inspection.
3. **Low-res batch preview (`get_screenshot`)**: Call `get_screenshot` on `reviewIds` using a low explicit `scale` (and keeping batches at `<= 20` IDs if you want to avoid the `2000` px ceiling step-down) so multiple slides fit within `INLINE_IMAGE_BUDGET_BYTES` in a single response.
4. **Targeted high-detail zoom**: Re-request `get_screenshot` on only the specific problem slide IDs (omitting `scale` to auto-fit up to `2576` px, or passing a higher `scale` within that ceiling). Use `save_screenshots` when full-resolution rasters on disk are required, or `export_pdf` with an individual slide `nodeId` when a single-slide vector PDF is needed.

## Unsupported PDF Cases

- **No multi-page slide deck PDF merge in `export_pdf`**: Figma's plugin API (`exportAsync({ format: 'PDF' })`) renders one PDF page per node; `export_pdf` cannot paginate a page into one-slide-per-page or merge multiple slides into a multi-page PDF. Multi-page deck PDFs require exporting slides individually (using ordered IDs from `planSlideExport`) and merging them outside `export_pdf`.
- **No automatic skipped-slide filtering on page export**: Calling `export_pdf` with `nodeId` omitted exports `figma.currentPage` directly as a single PDF page without filtering `isSkippedSlide` or applying `planSlideExport` pagination.
- **Missing or non-exportable targets**: If `nodeId` does not resolve (`getNodeByIdAsync` returns `null`) or the node lacks `'exportAsync'`, `export_pdf` returns `{ nodeId, base64: null }` from the plugin and `{ nodeId, path: null }` from the MCP tool without writing a file.
- **Blank renders (`empty: true`)**: When a target node has `absoluteRenderBounds === null` (note: a `PAGE` node has no `absoluteRenderBounds` property, so only nodes where the property exists and is `null` are flagged), `export_pdf` flags `empty: true` to indicate a blank PDF render. (By contrast, `get_screenshot` attempts read-only `useAbsoluteBounds: true` recovery when `visible !== false` and `absoluteBoundingBox` is non-empty, setting `recovered: true`, and flags `empty: true` only when nothing can be rendered.)
