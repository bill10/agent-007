import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { vi } from 'vitest';
import { join } from 'path';
import { tmpdir } from 'os';

// The suite tests the built-in defaults, so the host's own agent-007 settings
// must not leak in: a shell exporting CLAUDE_PERMISSION_MODE, AGENT_MESSAGING
// and friends (as a configured .env user's often does) failed tests that assume
// them unset. Every variable .env.example documents, commented out or not, is
// cleared; tests that exercise one set it themselves. This runs first so it
// can never undo the temp dirs set below.
for (const [, key] of readFileSync(join(import.meta.dirname, '../.env.example'), 'utf8').matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)) {
  delete process.env[key];
}
// And their names before the rename to Agent007, still read (server/rename-agent007.js).
for (const key of ['BILLION', 'BILLION_DIR', 'BILLION_AGENT', 'BILLION_AUTO_SWITCH']) delete process.env[key];

// Skill families scan the real ~/.claude/skills at every Claude spawn and
// tell Agent007 about unfiled ones; test/skill-families.test.js turns them on
// with fixture folders of its own.
process.env.SKILL_FAMILIES = '0';

// A PR job's prompt and finish_job's refusals name /ship, or gh when the CLI
// has no ship skill (job.noShipSkill), which the board reads from the real
// ~/.claude and ~/.codex. So the suite runs against a skill home of its own
// with a ship skill for both CLIs, whatever the machine has installed; tests
// of the no-ship path set job.noShipSkill or pass their own homes.
const skillHome = mkdtempSync(join(tmpdir(), 'a007-skills-'));
const testHomes = { claudeDir: join(skillHome, '.claude'), codexDir: join(skillHome, '.codex'), agentsDir: join(skillHome, '.agents') };
for (const dir of [join(testHomes.claudeDir, 'skills', 'ship'), join(testHomes.codexDir, 'skills', 'ship')]) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: ship\n---\n');
}
// A test that points CLAUDE_CONFIG_DIR or CODEX_HOME at a home of its own
// (the skill store's routes) gets that one, as the server would.
// A caller that passes a home of its own gets exactly what it asked for.
vi.mock('../server/skills.js', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    skillHomes: (env = process.env, ...home) => {
      if (home.length) return real.skillHomes(env, ...home);
      const r = real.skillHomes(env);
      const own = env.CLAUDE_CONFIG_DIR || env.CODEX_HOME;
      return {
        claudeDir: env.CLAUDE_CONFIG_DIR ? r.claudeDir : testHomes.claudeDir,
        codexDir: env.CODEX_HOME ? r.codexDir : testHomes.codexDir,
        agentsDir: own ? r.agentsDir : testHomes.agentsDir,
      };
    },
  };
});

// Memory back-pressure reads the real machine's swap and disk; a developer's
// busy Mac would hold the dispatch tests back. Tests of the gate inject their
// own readings.
process.env.MEMORY_BACK_PRESSURE = '0';

// Point auth at a throwaway users path so the suite is hermetic: the file does
// not exist, so auth starts DISABLED regardless of the dev machine's real
// ~/.agent-007/users.json. Auth-specific tests create/remove users at this path.
process.env.AGENT007_USERS_PATH = join(mkdtempSync(join(tmpdir(), 'a007-test-')), 'users.json');

// Same idea for worktrees: createWorktree mkdirs and git-worktree-adds under
// WORKTREE_DIR, which defaults to the developer's live ~/.agent-007/worktrees.
// Without this a worktree test would litter (or collide with) a running server.
process.env.AGENT007_WORKTREE_DIR = mkdtempSync(join(tmpdir(), 'a007-worktrees-'));

// And the config file: saveConfig() serialises the whole in-memory config over
// ~/.agent-007/config.json, so any test that adds a repo, a job, or an orphan
// would otherwise wipe the developer's real repo list and orphan records.
process.env.AGENT007_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'a007-config-'));

// And the per-session MCP configs: they default to ~/.agent-007/mcp/<PORT>, and
// sweepMcpConfigs() rmSyncs that whole directory, so a test booting on the live
// server's port would delete its agents' configs.
process.env.AGENT007_MCP_DIR = mkdtempSync(join(tmpdir(), 'a007-mcp-'));

// Node 25+ ships its own Web Storage globals (localStorage, sessionStorage,
// Storage); without --localstorage-file, localStorage is undefined. Vitest's
// happy-dom environment only copies window keys that are NOT already on the
// global, so under Node 26 the happy-dom storage never arrives and every
// client test touching localStorage fails. Install happy-dom's in their place.
if (globalThis.happyDOM) {
  const { Storage } = await import('happy-dom');
  for (const [key, value] of [['Storage', Storage], ['localStorage', new Storage()], ['sessionStorage', new Storage()]]) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
}
