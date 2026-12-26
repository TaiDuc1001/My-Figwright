# Rollback to Upstream Figwright

Use this guide to revert from **My Figwright** (local relay port `3155`) back to upstream **Figwright** (relay port `3055`).

Because the preview fork uses port `3155` and manifest ID `my-figwright-slides-preview`, it can sit side-by-side with upstream Figwright on port `3055` (see [docs/install-preview.md](install-preview.md)). Rolling back only switches your MCP client and Figma Desktop back to the upstream server and plugin.

## Before you roll back: Figma document state

Rolling back the MCP server or removing the preview plugin **does not automatically undo** edits that were already written to your Figma documents.

- **Document edits persist**: Slides, rows, layers, transitions, and deletions committed by `slides_build`, `slides_edit`, `slides_delete`, or other write tools remain in the Figma file. Slides created by `slides_build` use standard Figma Slides nodes and stay editable in Figma.
- **Reverting edits in an open file**: Each mutating My Figwright tool call closes as an independent Figma undo step (`commitUndo()`). Press `Cmd+Z` (macOS) or `Ctrl+Z` (Windows) in Figma Desktop to step back call by call while the session is open.
- **Reverting after closing or across many steps**: Use **File → Show version history** in Figma to restore an earlier checkpoint saved before your preview session.

## Step 1: Remove the local preview MCP server config

1. Close or reload any active MCP client session that launched the local preview server (`packages/mcp/dist/index.mjs`) so it releases port `3155`.
2. Edit your MCP client configuration (for example, `.mcp.json` or your IDE/desktop client's MCP settings) and remove the `my-figwright` server entry pointing at `packages/mcp/dist/index.mjs`.

## Step 2: Remove the preview plugin from Figma Desktop

1. Open **Figma Desktop**.
2. Go to **Menu → Plugins → Development → Manage plugins in development…** (or right-click **My Figwright** under **Plugins → Development**).
3. Remove **My Figwright** (manifest ID `my-figwright-slides-preview`, imported from `packages/plugin/manifest.json`).

## Step 3: Restore upstream Figwright on port `3055`

1. Restore or add the upstream `@figwright/mcp` server entry in your MCP client configuration (see [README.upstream.md](../README.upstream.md) for upstream setup instructions). Upstream `@figwright/mcp` binds port `3055`.
2. In Figma Desktop, ensure the upstream **Figwright** plugin (from the upstream release, connecting to `127.0.0.1:3055`) is imported under **Plugins → Development**.
3. Run the upstream **Figwright** plugin, restart or reconnect your MCP client, and verify:
   - The plugin status bar shows **Connected** with `:3055` (not `:3155` or `My Figwright`).
   - Calling `ping` from your MCP client succeeds against the upstream plugin session.

## Optional: Clean up local build outputs

If you no longer plan to run the local preview checkout, remove build artifacts or delete the local fork directory after completing Steps 1–3.
