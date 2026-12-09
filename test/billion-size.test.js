// Agent007's file-size check (server/billion-size.js) and its wake line.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  parseImports, measureDesk, sizeNotes, sizeLine, formatKb,
  SIZE_LIMITS, SIZE_REMIND_MS, SIZE_REGROW,
} from '../server/billion-size.js';
import { wakeTick, wakePrompt, WAKE_PROMPT, WAKE_QUIET_MIN } from '../server/billion-wake.js';

const KB = 1024;
let dir, outside;
const put = (name, bytes, head = '') => {
  mkdirSync(join(dir, name, '..'), { recursive: true });
  writeFileSync(join(dir, name), head + 'x'.repeat(Math.max(0, bytes - head.length)));
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'a007-size-'));
  outside = mkdtempSync(join(tmpdir(), 'a007-size-out-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
const files = () => measureDesk(dir).map(m => m.file);

describe('parseImports', () => {
  it('takes whole @-lines, not code fences or mid-sentence @s', () => {
    const text = [
      '# Rules', '@CHARTER.md', '  @notes/team.md  ', 'Ask @someone first.',
      '```', '@inside-fence.md', '```', '@./style.md',
    ].join('\n');
    expect(parseImports(text)).toEqual(['CHARTER.md', 'notes/team.md', './style.md']);
  });

  it('reads CRLF files', () => {
    expect(parseImports('@a.md\r\n@b.md\r\n')).toEqual(['a.md', 'b.md']);
  });
});

describe('measureDesk', () => {
  it('measures STATE.md, CLAUDE.md and its imports, with their limits', () => {
    put('STATE.md', 100);
    put('CLAUDE.md', 200, '@extra.md\n');
    put('extra.md', 300);
    expect(measureDesk(dir)).toEqual([
      { file: 'STATE.md', bytes: 100, limit: SIZE_LIMITS.state },
      { file: 'CLAUDE.md', bytes: 200, limit: SIZE_LIMITS.claude },
      { file: 'extra.md', bytes: 300, limit: SIZE_LIMITS.imported },
    ]);
  });

  it('never counts the files Agent 007 writes on start, nor follows them', () => {
    put('CLAUDE.md', 50, '@CHARTER.md\n@AGENTS.md\n@HANDOVER.md\n');
    put('CHARTER.md', 40 * KB, '@deep.md\n');
    put('AGENTS.md', 40 * KB);
    put('HANDOVER.md', 40 * KB);
    put('deep.md', 20 * KB);
    expect(files()).toEqual(['CLAUDE.md']);
  });

  it('knows the charter by any spelling or link that reaches it', () => {
    put('CHARTER.md', 40 * KB);
    symlinkSync(join(dir, 'CHARTER.md'), join(dir, 'rules-link.md'));
    put('CLAUDE.md', 50, '@rules-link.md\n@charter.md\n');
    expect(files()).toEqual(['CLAUDE.md']);
  });

  it('follows nested imports once each, relative to the importing file', () => {
    put('CLAUDE.md', 50, '@notes/a.md\n@notes/a.md\n');
    put('notes/a.md', 50, '@b.md\n@../CLAUDE.md\n');
    put('notes/b.md', 50, '@a.md\n');
    expect(files()).toEqual(['CLAUDE.md', 'notes/a.md', 'notes/b.md']);
  });

  it('skips imports outside the folder: home, absolute, ../, links out', () => {
    writeFileSync(join(outside, 'big.md'), 'x'.repeat(20 * KB));
    symlinkSync(join(outside, 'big.md'), join(dir, 'link.md'));
    put('CLAUDE.md', 50, `@~/rules.md\n@${join(outside, 'big.md')}\n@../big.md\n@link.md\n`);
    expect(files()).toEqual(['CLAUDE.md']);
  });

  it('leaves out files that are missing', () => {
    put('CLAUDE.md', 50, '@gone.md\n');
    expect(files()).toEqual(['CLAUDE.md']);
  });
});

describe('sizeNotes', () => {
  const T0 = 1_000_000_000;

  it('is quiet when every file is within its limit', () => {
    put('STATE.md', SIZE_LIMITS.state);
    put('CLAUDE.md', SIZE_LIMITS.claude);
    expect(sizeNotes(dir, {}, T0)).toEqual({ lines: [], flagged: {} });
  });

  it('flags each file over its limit, with sizes in KB', () => {
    put('STATE.md', 17 * KB);
    put('CLAUDE.md', 11 * KB, '@rules.md\n');
    put('rules.md', 9 * KB);
    const { lines, flagged } = sizeNotes(dir, {}, T0);
    expect(lines).toEqual([
      'STATE.md is 17 KB (limit 8 KB): review and prune it this cycle (CHARTER.md, "Keeping your files small").',
      'CLAUDE.md is 11 KB (limit 10 KB): review and prune it this cycle (CHARTER.md, "Keeping your files small").',
      'rules.md is 9 KB (limit 8 KB): review and prune it this cycle (CHARTER.md, "Keeping your files small").',
    ]);
    expect(flagged['STATE.md']).toEqual({ at: T0, bytes: 17 * KB });
  });

  it('backs off for a day, unless the file grows another 20%', () => {
    put('STATE.md', 10 * KB);
    const first = sizeNotes(dir, {}, T0);
    expect(first.lines).toHaveLength(1);
    // Same size, an hour later: nothing, and the record is kept.
    const later = sizeNotes(dir, first.flagged, T0 + 60 * 60_000);
    expect(later).toEqual({ lines: [], flagged: first.flagged });
    // Grown, but less than 20%: still nothing.
    put('STATE.md', Math.floor(10 * KB * SIZE_REGROW) - 1);
    expect(sizeNotes(dir, first.flagged, T0 + 60 * 60_000).lines).toEqual([]);
    // 20% more: flagged again at once.
    put('STATE.md', Math.ceil(10 * KB * SIZE_REGROW));
    expect(sizeNotes(dir, first.flagged, T0 + 60 * 60_000).lines).toHaveLength(1);
    // Or a day on, at the same size.
    put('STATE.md', 10 * KB);
    expect(sizeNotes(dir, first.flagged, T0 + SIZE_REMIND_MS).lines).toHaveLength(1);
  });

  it('forgets a file back under its limit, so it is flagged again when it outgrows it', () => {
    put('STATE.md', 10 * KB);
    const first = sizeNotes(dir, {}, T0);
    put('STATE.md', 2 * KB);
    const pruned = sizeNotes(dir, first.flagged, T0 + 60_000);
    expect(pruned.flagged).toEqual({});
    put('STATE.md', 9 * KB);
    expect(sizeNotes(dir, pruned.flagged, T0 + 120_000).lines).toHaveLength(1);
  });

  it('takes other limits', () => {
    put('STATE.md', 2 * KB);
    expect(sizeNotes(dir, {}, T0, { ...SIZE_LIMITS, state: KB }).lines).toHaveLength(1);
  });

  it('is quiet for a folder that is not there', () => {
    expect(sizeNotes(join(dir, 'nope'), {}, T0)).toEqual({ lines: [], flagged: {} });
  });
});

describe('formatKb', () => {
  it('keeps a decimal under 10 KB, so a file just over says so', () => {
    expect(formatKb(8 * KB + 300)).toBe('8.3 KB');
    expect(formatKb(8 * KB)).toBe('8 KB');
    expect(formatKb(17.4 * KB)).toBe('17 KB');
    expect(sizeLine({ file: 'STATE.md', bytes: 17 * KB, limit: 8 * KB })).toMatch(/^STATE\.md is 17 KB \(limit 8 KB\)/);
  });
});

describe('the wake prompt', () => {
  const MIN = 60_000;
  const T0 = 1_000_000_000;
  let ids = 0;
  const billion = () => ({
    id: `size-${++ids}`, isBillion: true, exited: false, messagesHeld: false, createdAt: T0,
    state: 'WAITING', stateChangedAt: T0, lastOutputAt: T0, isTUI: true,
    lastStrippedLine: '>', recentStrippedLines: ['>'], ringBuffer: { getAll: () => [] },
    pty: { write: vi.fn() },
  });
  const due = T0 + WAKE_QUIET_MIN * MIN;
  // The server's own wiring (server.js billionSizeNotes), on a temp folder.
  const wire = (store) => (now) => {
    const { lines, flagged } = sizeNotes(dir, store.flagged, now);
    return { lines, sent: () => { store.flagged = flagged; } };
  };

  it('is the plain cycle prompt when nothing is over', () => {
    put('STATE.md', KB);
    const send = vi.fn(() => true);
    expect(wakeTick(billion(), { now: due, send, notes: wire({}) })).toBe(true);
    expect(send.mock.calls[0][1]).toBe(WAKE_PROMPT);
  });

  it('adds the line for a file over its limit, once until the back-off ends', () => {
    put('STATE.md', 17 * KB);
    const store = {};
    const send = vi.fn(() => true);
    const s = billion();
    wakeTick(s, { now: due, send, notes: wire(store) });
    expect(send.mock.calls[0][1]).toBe(wakePrompt([sizeLine({ file: 'STATE.md', bytes: 17 * KB, limit: SIZE_LIMITS.state })]));
    expect(send.mock.calls[0][1]).not.toMatch(/\n/);
    wakeTick(s, { now: due + WAKE_QUIET_MIN * MIN, send, notes: wire(store) });
    expect(send.mock.calls[1][1]).toBe(WAKE_PROMPT);
  });

  it('keeps no back-off when the prompt was not sent, nor measures when no cycle is due', () => {
    put('STATE.md', 17 * KB);
    const store = {};
    const notes = vi.fn(wire(store));
    wakeTick(billion(), { now: due, send: () => false, notes });
    expect(store.flagged).toBeUndefined();
    wakeTick(billion(), { now: T0 + MIN, send: () => true, notes });
    expect(notes).toHaveBeenCalledTimes(1);
  });

  it('still wakes when the check throws', () => {
    const send = vi.fn(() => true);
    expect(wakeTick(billion(), { now: due, send, notes: () => { throw new Error('boom'); } })).toBe(true);
    expect(send.mock.calls[0][1]).toBe(WAKE_PROMPT);
  });
});
