# Native presenter notes on Windows

`slides_notes` is an experimental My Figwright MCP tool for Figma Desktop on Windows x64 with an English UI. It uses the existing Slides plugin to select a slide, then Windows UI Automation and Win32 keyboard input for the native Presenter Notes field. The plugin alone cannot access `slide.speakerNotes`. No AutoHotkey installation, clipboard, separate proxy or remote Figma MCP is required.

## Before you start

- Rebuild and restart the MCP client after updating. Keep the My Figwright plugin running in the target deck. Open that deck in a visible Figma Desktop window with the slide filmstrip and presenter notes controls available. Avoid duplicate document names.
- Use `list_files` and `use_file` with the precise session ID, even for one file. Use `slides_read` with `compact:true` for slide IDs and the latest revision. Use the revision returned by the notes tool for the next call, since navigation can change it.
- Ask before taking keyboard focus. Stop typing and leave Figma in front during writes. Never send secrets. Switching applications can interrupt input. Plain text replacement can remove formatting, including when appending.

## Calls

Send 1–50 unique slide IDs. Start with one. For clients with short timeouts, send groups of 10 and pass the latest revision to the next call. Use LF for newlines. The maximum resulting note is 12,000 UTF-16 code units. Tabs and other control characters are rejected.

| Action    | Arguments and behavior                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `preview` | `revision`, `items:[{id}]`. Checks the session, deck IDs and window without typing. Does not inspect existing notes.                 |
| `read`    | `revision`, `items:[{id}]`. Temporarily navigates to each slide and returns its plain text.                                          |
| `set`     | Supply `text`. By default the destination must be empty. To replace a note, supply its exact prior text in `expected`.               |
| `append`  | Supply the suffix in `text`, including any separator. Supply `expected` for a nonempty destination.                                  |
| `clear`   | Supply the exact prior text in `expected` and omit `text`.                                                                           |
| `status`  | Supply only `operationId` alongside `action`. Checks the last 64 write operations in this MCP session without accessing the desktop. |

For set, append and clear, supply a current revision, a new operation ID and `foreground:true`. Example for a blank slide note, with placeholders for the live IDs.

```json
{
  "action": "set",
  "revision": "<current revision>",
  "operationId": "<unique operation ID>",
  "foreground": true,
  "items": [{ "id": "<slide ID>", "text": "Giới thiệu câu hỏi nghiên cứu." }]
}
```

## Recovery

A verified write matched the native editor both immediately and after switching slides and returning. This checks the local editor, not cloud persistence. With only one slide there is no second slide for that check, so a write can remain `unverified`. The tool attempts to restore the original view and reports `restored`.

On `partial`, `stopped` or timeout, call `slides_notes` with `{"action":"status","operationId":"<original operation ID>"}`. This history belongs to the MCP process and conversation. The plugin's `slides_read` operation history only covers plugin writes. A restarted server may return `unknown`.

1. Find the first unresolved item using zero-based `nextIndex`. Do not repeat items marked `verified` or `unchanged`.
2. For `unverified`, use `read` to compare the current note with the intended result. A note can already be saved when focus is lost. For `conflict`, review the user's changes before replacing anything.
3. Refresh the revision and send only outstanding IDs with a new operation ID. Never blindly repeat an append. A batch does not have a shared undo group.

`elapsedMs` reports server time. `restored` describes the deck view. `windowRestored` indicates whether the original window was restored or was already active after a foreground operation. A false value may also mean no activation was necessary. For `NOTES_FOCUS_LOST` or `NOTES_USER_ACTIVE`, wait for the keyboard to be free. If the UI cannot be identified, no fallback keystrokes are sent.

## Windows measurements

Single-run timings through MCP stdio on a Windows x64 desktop with 50 temporary slides and one original slide. Each write used two lines of Vietnamese text with emoji and punctuation. Timings include the desktop helper and verification. They are observations, not latency guarantees.

| Requested slides | Observed outcome                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1                | Verified in 2.441 s                                                                                                                                           |
| 10               | Verified in 13.189 s                                                                                                                                          |
| 30               | Verified in 39.389 s                                                                                                                                          |
| 50               | Focus lost after 30.162 s. 22 verified, one confirmed by a separate read in 1.281 s, 27 remaining verified in 76.204 s. No uninterrupted timing for this run. |

All 50 notes matched on a fresh read (14.382 s) and again after closing and reopening the deck with a new plugin session (16.481 s). The sampled note appeared in Presenter View and its marker was absent from the Audience window's accessible text. A separate 12-line numbered note of 1,549 UTF-16 code units passed after correcting automatic list numbering. Repeating identical content skipped typing. A stale expectation stopped the write.

## Background operation

`preview`, `status` and `read` do not activate the keyboard. Reading can temporarily change the selected slide. Keep the deck open in the active tab of its own visible Figma window. A minimized window or a hidden filmstrip can prevent Windows from finding the editor.

Writing requires foreground mode. The [public plugin typings](https://github.com/figma/plugin-typings/blob/master/plugin-api.d.ts) lack a notes setter. A direct Windows UI Automation value assignment took focus and did not persist the test note. [Win32 SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput) uses the system input stream. The helper checks the active window and editor before sending, but cannot recall already submitted input. A separate browser session would require independent Figma sign-in and validation. My Figwright does not read browser credentials or launch a browser.
