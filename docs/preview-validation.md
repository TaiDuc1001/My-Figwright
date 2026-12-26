# My Figwright preview validation

The Windows x64 preview passed typecheck, lint, format checks, knip, build and Vitest on Node 26.13.0 with pnpm 12.30.1. Vitest reported 290 files, 3,885 passing tests and 9 skipped tests. Packaging tests included starting the extracted MCP server. See [installation and rollback](install-preview.md).

## Figma Desktop

On a scratch Slides deck the development plugin created five slides with one shared layout and Vietnamese text overrides in 214 ms in a single run. Replaying the operation produced no duplicates. A single read returned all five slides in the requested reverse order. A quarter-scale PNG measured 2,877 bytes. Cleanup restored the original slide IDs and focus. The packaged MCP server also read and audited the deck through the existing preview relay.

An earlier run rejected an undersized node budget and an offset without chunking. Two writes created 15 temporary slides each. The audit returned 20 then 10 distinct slide IDs in order. Cleanup restored the original IDs and focus.

## Agent costs

The packaged server's serialized `tools/list` result measured 79,175 tokens for 154 tools and 7,985 for 13 tools with `MY_FIGWRIGHT_PROFILE=slides`. Clients may cache definitions or load individual tools on demand.

| Vietnamese mock deck, 100 slides                               | Calls before → after | JSON tokens before → after | p95 ms before → after |
| -------------------------------------------------------------- | -------------------- | -------------------------- | --------------------- |
| Individual writes → shared layouts in independent groups of 25 | 101 → 5              | 46,107 → 16,704            | 1,555.610 → 62.746    |
| Individual reads → multi-slide content reads                   | 103 → 5              | 126,449 → 24,405           | 20.288 → 0.917        |

The external development harness compared equivalent results over 30 runs after three warmups. Times measure in-process mock handlers. Counts use `gpt-tokenizer@3.4.0` with `o200k_base` on request and response JSON, excluding tool definitions and chat overhead. Actual billing and Desktop latency depend on the client and document. Independent groups validate one group per call. Use whole-plan chunking when every slide must pass preflight before the first write.

## Remaining checks

Manual import of the final plugin archive, cross-editor UI, multi-page content reads, same-name file switching, Undo, Design-to-Slides conversion and paid-plan video still need live checks. See the [coverage matrix](slides-coverage.md) for individual limitations.
