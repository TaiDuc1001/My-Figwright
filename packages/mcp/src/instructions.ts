/**
 * The `instructions` string returned with `initialize`, which clients may fold into the model's
 * system prompt.
 *
 * Claude Code users get this guidance from the skills in `skills/`. Every other client — Cursor,
 * Codex, Windsurf — gets nothing, and the prompts that were meant to be the cross-client twin of
 * those skills only help once someone deliberately invokes one. This is the only channel that is
 * always present, so it carries the part of the workflow the tool descriptions structurally cannot:
 * which tool to reach for first, and why.
 *
 * It is deliberately short. Clients may put it in the system prompt of every session, so anything
 * here is paid for on every turn — it earns its place only by describing order and intent, never by
 * restating what a tool's own description already says.
 */
const NOTES_INSTRUCTIONS =
  'For native notes on Windows, pin use_file even for one deck. Use slides_notes read before changing existing text. Get consent for foreground typing. Check uncertain notes with slides_notes status and read before resuming.';
export const SLIDES_INSTRUCTIONS = `Open My Figwright in the presentation. Use list_files and use_file to pin the session. Start with slides_read (compact=true). For text, request contentIds in groups of 25 and follow nextContentCursor. Use slides_build with layouts and textOverrides for independent groups. Use slides_edit for structure. After a timeout, check operationId with slides_read. Never repeat an unknown write. Audit first, then get_screenshot for reviewIds. ${NOTES_INSTRUCTIONS}`;

export const SERVER_INSTRUCTIONS = `My Figwright connects this codebase to a Figma file in both directions. It needs the plugin open in Figma; \`ping\` reports whether it is.

${NOTES_INSTRUCTIONS}

In Slides, start with \`slides_read\` (compact: true, exportOrder: true, contentIds + contentCursor for bounded multi-slide text). Group structural edits in \`slides_edit\`. Use \`slides_build\` for editable content or template copies (prefer layouts + textOverrides and small batches ~25 slides; use chunked: true only for whole-plan preflight, advancing offset: nextOffset with fresh revision and operationId). After a timeout or unknown outcome, check operationId via \`slides_read\` before retrying. Use \`slides_audit\` then \`get_screenshot\` on reviewIds; use \`slides_view\` for focus and \`slides_delete\` for deletion.

Design to code: \`get_design_context\` is the source of truth for measurements, colours, fonts and spacing; never read those from \`get_screenshot\` (use it only to verify your build). Mirror frame nesting and layout modes directly instead of deriving spacing from child coordinates. Join with \`component_map\`, \`token_map\` and \`icon_map\` first; extract pixels via \`save_screenshots\` or \`save_image_fills\`. Call \`get_motion_context\` on animated roots (only "complete" coverage with no nodes guarantees no motion).

Code to Figma: check \`get_variable_defs\`, \`scan_components\` and \`get_styles\` first to instance components and bind variables over raw primitives.`;
