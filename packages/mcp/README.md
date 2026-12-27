# @figwright/mcp (My Figwright Fork)

> Local MCP server for **My Figwright**, an independent fork of **[Figwright](https://github.com/awdr74100/figwright)** adding Figma Slides support on relay port `3155` (separate from upstream port `3055`).

My Figwright bridges MCP clients to the My Figwright Figma plugin over a local WebSocket relay (`127.0.0.1:3155`), exposing **164 tools** spanning Design, FigJam, Dev Mode, and Slides reads, writes, audits, and codebase-grounded context.

## Usage

Build from the repository root (`pnpm install --frozen-lockfile && pnpm build`) and point your MCP client at the local build (do not install upstream `@figwright/mcp` for this fork):

```json
{
  "mcpServers": {
    "my-figwright": {
      "command": "node",
      "args": ["/absolute/path/to/My Figwright/server.mjs"]
    }
  }
}
```

See the root [README](../../README.md), [install guide](../../docs/install-preview.md), and [rollback guide](../../docs/rollback.md) for plugin installation, checksums, and side-by-side ports.

## Requirements

Native presenter notes are experimental. See the [Windows guide](../../docs/slides-notes.md). The server does not require AutoHotkey.

- Node.js 24.11+ within 24.x or Node.js 26+. Run the built or portable server over stdio with Node.js. Set `MY_FIGWRIGHT_PROFILE=slides` for the optional 14-tool profile.

## Links

- Upstream repository: https://github.com/awdr74100/figwright
- Upstream issues: https://github.com/awdr74100/figwright/issues

## License

[MIT](https://github.com/awdr74100/figwright/blob/main/LICENSE)
