import { describe, it, expect } from 'vitest';

import { createNotesHandler } from '../../src/tools/slides-notes.js';

function setup(onRequest?: (cmd: string) => void) {
  const values = ['', 'previous'];
  const calls: string[] = [];
  let focus = 'b';
  let revision = 'r';
  let failed = false;
  const file = {
    bound: true,
    sessionId: 's',
    fileName: 'Deck',
    currentPage: { id: 'p', name: 'Page' },
    editorType: 'slides',
    pluginVersion: '1',
    fileKey: null,
    routed: true,
    duplicateName: false,
  };
  const handle = createNotesHandler({
    files: async () => ({
      files: [
        { ...file, bound: false, routed: true, fileName: 'Another deck', sessionId: 'other' },
        { ...file, routed: false },
      ],
    }),
    dispatch: async (session, name, args) => {
      expect(session).toBe('s');
      if (name === 'slides_view') {
        if ((args as { revision: string }).revision !== revision) throw Error('STALE_REVISION');
        focus = (args as { id: string }).id;
        revision += 'x';
        return { status: 'verified', revision };
      }
      return {
        pageId: 'p',
        revision,
        view: 'single-slide',
        focus,
        items: [{ id: 'a' }, { id: 'b' }],
        nextOffset: null,
      };
    },
    desktop: () => ({
      async request(cmd, n = 0, expected, text) {
        calls.push(cmd);
        onRequest?.(cmd);
        if (cmd === 'commit') {
          if (values[n - 1] !== expected) throw Error('NOTES_CONFLICT');
          values[n - 1] = text!;
          if (failed) throw Error('NOTES_FOCUS_LOST');
        }
        return values[n - 1] ?? '';
      },
      close() {
        calls.push('closed');
      },
    }),
  });
  return {
    values,
    calls,
    file,
    handle,
    focus: () => focus,
    fail: () => {
      failed = true;
    },
  };
}
const args = {
  action: 'set',
  items: [{ id: 'a', text: 'Xin chào\r\nViệt Nam' }],
  foreground: true,
  operationId: 'x',
  revision: 'r',
};
describe('native presenter notes', () => {
  it('accepts a 50-slide plan and rejects 51 before contacting the desktop', async () => {
    const s = setup();
    const items = Array.from({ length: 51 }, (_, i) => ({ id: String(i) }));
    await expect(s.handle({ ...args, action: 'preview', items })).rejects.toThrow(/50/);
    expect(await s.handle({ ...args, action: 'preview', items: items.slice(1) })).toMatchObject({
      reason: 'UNKNOWN_SLIDE',
    });
    expect(s.calls).toEqual([]);
  });
  it('stops before typing if cancellation arrives during focus acquisition', async () => {
    const c = new AbortController();
    const s = setup(cmd => {
      if (cmd === 'prepare') c.abort();
    });
    expect(await s.handle(args, '', c.signal)).toMatchObject({
      status: 'stopped',
      reason: 'NOTES_CANCELLED',
      nextIndex: 0,
      restored: true,
    });
    expect(s.calls).not.toContain('commit');
  });
  it('supports a read without foreground input and skips identical notes', async () => {
    const s = setup();
    const read = await s.handle({ action: 'read', revision: 'r', items: [{ id: 'b' }] });
    expect(read.items[0]?.text).toBe('previous');
    const r = await s.handle({ ...args, items: [{ id: 'b', text: 'previous' }] });
    expect(r.items).toEqual([{ id: 'b', status: 'unchanged' }]);
    expect(s.calls).not.toContain('prepare');
    expect(s.calls).not.toContain('commit');
  });
  it('rejects an unpinned call even with a routed file and rejects invalid targets before writing', async () => {
    const s = setup();
    s.file.bound = false;
    expect(await s.handle(args)).toMatchObject({ reason: 'PIN_UNIQUE_SLIDES_FILE' });
    s.file.bound = true;
    const r = await s.handle({
      ...args,
      operationId: 'broken',
      items: [...args.items, { id: 'missing', text: 'x' }],
    });
    expect(r.reason).toBe('UNKNOWN_SLIDE');
    expect(s.calls).toEqual([]);
  });
  it('rejects a new manual edit between reading and committing', async () => {
    const s = setup(cmd => {
      if (cmd === 'prepare') s.values[0] = 'edited manually';
    });
    expect(await s.handle(args)).toMatchObject({ reason: 'NOTES_CONFLICT', nextIndex: 0 });
    expect(s.values[0]).toBe('edited manually');
    expect(s.calls).not.toContain('commit');
  });
  it('resumes a conflicting batch without re-appending a verified prefix', async () => {
    const s = setup();
    const items = [
      { id: 'a', text: 'first' },
      { id: 'b', text: '!', expected: 'stale' },
    ];
    const first = await s.handle({ ...args, action: 'append', items });
    expect(first).toMatchObject({
      status: 'partial',
      nextIndex: 1,
      items: [{ status: 'verified' }, { status: 'conflict' }],
    });
    const resumed = await s.handle({
      ...args,
      action: 'append',
      revision: first.revision,
      operationId: 'new',
      items: [{ ...items[1], expected: 'previous' }],
    });
    expect(resumed.status).toBe('completed');
    expect(s.values).toEqual(['first', 'previous!']);
    expect(s.calls.filter(c => c === 'commit')).toHaveLength(2);
  });
  it('returns running status during a write and rejects another desktop operation', async () => {
    const s = setup();
    const pending = s.handle(args);
    const status = await s.handle({ action: 'status', operationId: 'x' });
    expect(status.status).toBe('running');
    await expect(s.handle({ ...args, operationId: 'concurrent' })).rejects.toThrow(/NOTES_BUSY/);
    await pending;
  });
  it('previews without typing and refuses stale or ambiguous targets', async () => {
    const s = setup();
    expect(await s.handle({ ...args, action: 'preview' })).toMatchObject({ status: 'preview' });
    expect(s.calls).toEqual(['open', 'closed']);
    expect(await s.handle({ ...args, revision: 'old' })).toMatchObject({
      reason: 'STALE_REVISION',
    });
    s.file.duplicateName = true;
    expect(await s.handle({ ...args, operationId: 'y' })).toMatchObject({
      reason: 'PIN_UNIQUE_SLIDES_FILE',
    });
    expect(s.calls).toHaveLength(2);
  });
  it('requires explicit foreground use, rejects control keys and repeated ids', async () => {
    const { handle } = setup();
    await expect(handle({ ...args, foreground: false })).rejects.toThrow(/FOREGROUND/);
    await expect(handle({ ...args, items: [...args.items, ...args.items] })).rejects.toThrow(
      /DUPLICATE/,
    );
    await expect(handle({ ...args, items: [{ id: 'a', text: 'x\ty' }] })).rejects.toThrow(
      /plain text/,
    );
  });
  it('round trips text, restores the slide and replays without retyping', async () => {
    const s = setup();
    const result = await s.handle(args);
    expect(result).toMatchObject({
      status: 'completed',
      restored: true,
      items: [{ status: 'verified' }],
    });
    expect(s.focus()).toBe('b');
    expect(s.values[0]).toBe('Xin chào\nViệt Nam');
    expect(await s.handle(args)).toEqual(result);
    expect(s.calls.filter(x => x === 'commit')).toHaveLength(1);
    await expect(s.handle({ ...args, action: 'append' })).rejects.toThrow(/OPERATION_ID_CONFLICT/);
    expect(await s.handle({ action: 'status', operationId: 'x' }, 'other')).toMatchObject({
      status: 'unknown',
    });
    expect(
      await s.handle({ action: 'read', revision: 'rxxxx', items: [{ id: 'a' }] }),
    ).toMatchObject({
      items: [{ text: s.values[0] }],
    });
  });
  it('compares existing text for append, replace and clear', async () => {
    const s = setup();
    let revision = 'r';
    for (const action of ['append', 'set', 'clear']) {
      const item = { id: 'b', ...(action === 'clear' ? {} : { text: '+' }) };
      expect(
        await s.handle({
          ...args,
          action,
          revision,
          operationId: action,
          items: [{ ...item, expected: 'stale' }],
        }),
      ).toMatchObject({ reason: 'NOTES_CONFLICT' });
      expect(
        await s.handle({
          ...args,
          action,
          revision,
          operationId: action + '2',
          items: [{ ...item, expected: s.values[1] }],
        }),
      ).toMatchObject({ status: 'completed' });
      revision += 'xx';
      expect(s.values[1]).toBe(action === 'clear' ? '' : action === 'append' ? 'previous+' : '+');
    }
  });
  it('stops an uncertain operation and keeps payloads out of status', async () => {
    const s = setup();
    s.fail();
    const r = await s.handle({ ...args, items: [...args.items, { id: 'b', text: 'different' }] });
    expect(r).toMatchObject({
      status: 'partial',
      items: [{ status: 'unverified' }, { status: 'notAttempted' }],
    });
    expect(await s.handle({ action: 'status', operationId: 'x' })).toEqual(r);
    expect(JSON.stringify(r)).not.toContain('Xin');
    expect(s.values[1]).toBe('previous');
  });
});
