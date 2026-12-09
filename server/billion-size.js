// Agent007's file-size check (docs/AGENT007.md, "Keeping the files small").
//
// STATE.md is meant to fit one screen and CLAUDE.md to hold the owner's rules,
// but both grow over weeks. On each wake the server measures them (no model
// call) and, when one is over its limit, adds a line to the cycle prompt
// asking Agent007 to prune it (CHARTER.md, "Keeping your files small").
//
// Measured: STATE.md, CLAUDE.md, and each file CLAUDE.md imports with an
// @-line (and theirs, as Claude Code follows them), inside Agent007's folder
// only. Never the files Agent 007 itself writes on start (CHARTER.md,
// AGENTS.md, HANDOVER.md): Agent007 can't prune those.
//
// Backed off per file: after a flag, not again for SIZE_REMIND_MS unless the
// file grew another SIZE_REGROW. A file back under its limit is forgotten, so
// it is flagged at once if it outgrows it again.

import { readFileSync, realpathSync, statSync } from 'fs';
import { join, resolve, relative, isAbsolute, dirname } from 'path';

const KB = 1024;
// The one place the limits live, in bytes.
export const SIZE_LIMITS = {
  state: 8 * KB,      // STATE.md
  claude: 10 * KB,    // CLAUDE.md's own text
  imported: 8 * KB,   // each file CLAUDE.md imports
};
export const SIZE_REMIND_MS = 24 * 60 * 60_000;
export const SIZE_REGROW = 1.2;
// Claude Code follows imports five deep.
const MAX_DEPTH = 5;
// Written by Agent 007 on every start (server/billion.js), so never counted.
export const SERVER_WRITTEN = new Set(['CHARTER.md', 'AGENTS.md', 'HANDOVER.md']);

// The paths a file imports: lines that are only `@path`, outside code fences.
// Claude Code also takes an @path mid-sentence; the owner's rules use whole
// lines, and a mid-sentence @ is as often a handle or a package name.
export function parseImports(text) {
  const out = [];
  let fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const m = /^@(\S+)\s*$/.exec(line.trim());
    if (m) out.push(m[1]);
  }
  return out;
}

const size = (path) => { try { return readFileSync(path).length; } catch { return null; } };
const text = (path) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
const real = (path) => { try { return realpathSync(path); } catch { return path; } };

// A path inside dir, by its name relative to dir, or null: a home-folder
// (@~/...) or absolute import, or one leading out of the folder, is not
// Agent007's to prune, and is not read.
function insideDir(dir, from, spec) {
  if (spec.startsWith('~') || isAbsolute(spec)) return null;
  const full = resolve(from, spec);
  const rel = relative(dir, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  // Nor through a link that leads out of it.
  const relReal = relative(real(dir), real(full));
  if (relReal.startsWith('..') || isAbsolute(relReal)) return null;
  return rel.split('\\').join('/');
}

// A file's identity on disk, so @charter.md on a case-insensitive disk, or a
// link to CHARTER.md, is still known for the charter.
const identity = (path) => { try { const st = statSync(path); return `${st.dev}:${st.ino}`; } catch { return null; } };

// Every file the check covers that exists: [{ file, bytes, limit }].
export function measureDesk(dir, limits = SIZE_LIMITS) {
  const out = [];
  const ours = new Set([...SERVER_WRITTEN].map(name => identity(join(dir, name))).filter(Boolean));
  const serverWritten = (file) => SERVER_WRITTEN.has(file) || ours.has(identity(join(dir, file)));
  const add = (file, limit) => {
    if (serverWritten(file)) return;
    const bytes = size(join(dir, file));
    if (bytes !== null) out.push({ file, bytes, limit });
  };
  add('STATE.md', limits.state);
  add('CLAUDE.md', limits.claude);
  const seen = new Set(['STATE.md', 'CLAUDE.md']);
  const walk = (file, depth) => {
    if (depth > MAX_DEPTH) return;
    const path = join(dir, file);
    for (const spec of parseImports(text(path))) {
      const rel = insideDir(dir, dirname(path), spec);
      if (!rel || seen.has(rel)) continue;
      seen.add(rel);
      add(rel, limits.imported);
      if (!serverWritten(rel)) walk(rel, depth + 1);
    }
  };
  walk('CLAUDE.md', 1);
  return out;
}

export function formatKb(bytes) {
  const kb = bytes / KB;
  return `${kb < 10 ? String(Math.round(kb * 10) / 10) : Math.round(kb)} KB`;
}

export const sizeLine = ({ file, bytes, limit }) =>
  `${file} is ${formatKb(bytes)} (limit ${formatKb(limit)}): review and prune it this cycle (CHARTER.md, "Keeping your files small").`;

// The lines for this wake, and the back-off record to keep once they are sent.
// `flagged` is { [file]: { at, bytes } }, the last flag of each file.
export function sizeNotes(dir, flagged = {}, now = Date.now(), limits = SIZE_LIMITS) {
  const next = {};
  const lines = [];
  for (const m of measureDesk(dir, limits)) {
    if (m.bytes <= m.limit) continue;
    const last = flagged?.[m.file];
    const due = !last || now - last.at >= SIZE_REMIND_MS || m.bytes >= last.bytes * SIZE_REGROW;
    if (due) {
      lines.push(sizeLine(m));
      next[m.file] = { at: now, bytes: m.bytes };
    } else next[m.file] = last;
  }
  return { lines, flagged: next };
}
