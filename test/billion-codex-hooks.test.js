// Agent007's turns from Codex's hooks (server/billion-hook.js --cli codex,
// server/billion-codex-hooks.js, server/billion-turns.js): the payloads read
// from a recorded turn (test/fixtures/codex-hooks/, made-up values), the step
// lines for a shell call, apply_patch and an MCP tool, the closing text as the
// reply, the hook flags with their trust, and a Codex too old for hooks
// keeping the screen steps and tell_owner. All names and messages are made up.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { readFileSync, readdirSync, rmSync, mkdtempSync } from 'fs';
import { join, resolve } from 'path';
import { tmpdir } from 'os';
import { removeTempDir } from './temp-dir.js';
import { addChat, chatMessages } from '../server/owner.js';
import { statusPayload, setStatusFacts, noteScreenSteps, _resetStatus } from '../server/billion-status.js';
import {
  billionHookEvent, noteIdle, stepLine, shortCommand, currentTurn, billionStarted, reportsTurns, _resetTurns, IDLE_CLOSE_MS, TURN_FILE,
} from '../server/billion-turns.js';
import { HOOK_SCRIPT, trimPayload, patchFiles, writeHookConfig, HOOK_TIMEOUT_S, hookArgPath } from '../server/billion-hook.js';
import {
  codexHookFlags, codexHookArgs, codexHookKey, pickBillionHashes, codexBillionCommand, codexHooksSupport, billionCodexHooks,
  hooksFeatureOn, codexVersionOf, CODEX_EVENTS,
} from '../server/billion-codex-hooks.js';
import { billionCommand, CODEX_HOOKS_ON, CODEX_HOOKS_OFF } from '../server/billion.js';
import { checkBillionHooks } from '../server/doctor.js';
import { parseCommand } from '../lib/helpers.js';
import { CONFIG_DIR } from '../server/state.js';

const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/codex-hooks/owner-turn.json', import.meta.url), 'utf8'));
const T0 = Date.parse('2026-11-30T10:00:00Z');
const HOME = '/home/sam';
const trimmed = () => FIXTURE.map(p => trimPayload(p, { cli: 'codex' }));
const ownerMessage = (text) => addChat({ from: 'owner', via: 'app', text, awaitsReply: true, deliveredAt: new Date(T0 - 1000).toISOString() }).id;
const replies = () => chatMessages().filter(m => m.from === 'agent007');
const codexBillion = (extra = {}) => ({ state: 'WORKING', exited: false, agent: 'codex', turnHooks: true, ...extra });
let tmp;

beforeEach(() => {
  rmSync(join(CONFIG_DIR, 'chat.json'), { force: true });
  rmSync(join(CONFIG_DIR, TURN_FILE), { force: true });
  _resetStatus();
  _resetTurns();
  setStatusFacts(() => ({ billion: codexBillion() }));
  tmp = mkdtempSync(join(tmpdir(), 'a007-codex-hooks-'));
});
afterEach(() => {
  _resetStatus();
  _resetTurns();
  removeTempDir(tmp);
});

describe("Codex's payloads (the recorded turn)", () => {
  it('trims each to the turn, the tool and one shown value: turn_id as prompt_id, never a result or the patch', () => {
    const [start, ups, bash, bashDone, patch, , mcp, , stop] = trimmed();
    const turn = FIXTURE[1].turn_id;
    expect(start).toEqual({ hook_event_name: 'SessionStart', session_id: FIXTURE[0].session_id, cli: 'codex' });
    expect(ups).toEqual({ hook_event_name: 'UserPromptSubmit', session_id: FIXTURE[1].session_id, prompt_id: turn, cli: 'codex', prompt: FIXTURE[1].prompt });
    expect(bash).toMatchObject({ hook_event_name: 'PreToolUse', prompt_id: turn, tool_name: 'Bash', tool_use_id: 'exec-0001', tool_input: { command: 'gh run list --repo sam/docs-site --limit 3' } });
    expect(bashDone).not.toHaveProperty('tool_response');
    expect(patch.tool_input).toEqual({ files: ['STATE.md', 'notes/docs-build.md'] });
    expect(JSON.stringify(patch)).not.toContain('build green');
    expect(mcp.tool_input).toEqual({ input: 'review' });
    expect(stop).toMatchObject({ hook_event_name: 'Stop', prompt_id: turn, stop_hook_active: false, last_assistant_message: FIXTURE.at(-1).last_assistant_message });
    expect(trimmed().map(p => p.cwd ?? p.model ?? p.transcript_path)).toEqual(FIXTURE.map(() => undefined));
  });

  it("without --cli codex, a Codex payload is read as Claude Code's (no turn id), so the flag matters", () => {
    expect(trimPayload(FIXTURE[1])).not.toHaveProperty('prompt_id');
    expect(trimPayload(FIXTURE[4]).tool_input).toEqual({ command: expect.stringContaining('*** Begin Patch') });
  });

  it("reads apply_patch's added, updated, deleted and moved files, once each", () => {
    expect(patchFiles('*** Begin Patch\n*** Update File: a.js\n*** Move to: b.js\n*** Delete File: c.js\n*** Update File: a.js\n*** End Patch')).toEqual(['a.js', 'b.js', 'c.js']);
    expect(patchFiles('no patch here')).toEqual([]);
    expect(patchFiles(undefined)).toEqual([]);
  });
});

describe('the step line on Codex', () => {
  const line = (tool, input) => stepLine(tool, input, HOME, { cli: 'codex' });

  it('a shell call is its command, short: first line, wrapper off, cut, home as ~', () => {
    expect(line('Bash', { command: 'gh run list --limit 3' })).toBe('Running gh run list --limit 3');
    expect(line('Bash', { command: "/bin/zsh -lc 'cat /home/sam/.agent-007/agent007/STATE.md'" })).toBe('Running cat ~/.agent-007/agent007/STATE.md');
    expect(line('Bash', { command: "python3 - <<'EOF'\nprint(1)\nEOF" })).toBe("Running python3 - <<'EOF' …");
    const long = line('Bash', { command: `echo ${'word '.repeat(40)}` });
    expect(long.length).toBeLessThanOrEqual('Running '.length + 80);
    expect(long.endsWith('…')).toBe(true);
    expect(shortCommand('   ')).toBe('');
  });

  it('masks credentials and redacts as on Claude Code', () => {
    expect(line('Bash', { command: 'curl -H "Authorization: Bearer abc123def456" https://api.example.com' })).not.toContain('abc123def456');
    expect(line('Bash', { command: 'git push https://sam:hunter2@example.com/r.git' })).toBe('Running git push https://•••@example.com/r.git');
    expect(line('Bash', { command: 'export API_KEY=sk-live-0000aaaa1111bbbb' })).toBe('Running export API_KEY=•••');
    // A long credential past the cut is masked before the line is cut, not left half shown.
    const signed = line('Bash', { command: 'curl -s "https://api.example.com/v1/download?file=report.pdf&sig=Zq9xK2mP7vR4tY8wB3nL6hJ1cF5dG0sA"' });
    expect(signed).not.toMatch(/Zq9x/);
    expect(signed).toContain('•••');
  });

  it('apply_patch is "Editing" its files; an MCP tool its phrase or name and main input', () => {
    expect(line('apply_patch', { files: ['/home/sam/.agent-007/agent007/STATE.md', 'notes/docs-build.md'] })).toBe('Editing agent007/STATE.md, notes/docs-build.md');
    expect(line('apply_patch', { files: ['a', 'b', 'c', 'd', 'e'] })).toBe('Editing a, b, c and 2 more');
    expect(line('apply_patch', {})).toBe('Editing files');
    expect(line('mcp__agent_007_board__list_jobs', { input: 'review' })).toBe('Checking the job board: review');
    expect(line('mcp__agent_007_board__read_job', {})).toBe('Reading a card');
    expect(line('mcp__docs_search__lookup', { input: 'theme pinning' })).toBe('lookup: theme pinning');
    expect(line('mcp__agent_007_board__set_status', { input: 'x' })).toBeNull();
    expect(line('mcp__agent_007_board__tell_owner', { input: 'x' })).toBeNull();
    expect(line('update_plan', {})).toBe('Planning the steps');
    // Only the shell's command reads as one Agent007 ran.
    expect(line('mcp__x__run', { command: 'ls' })).toBe('run: ls');
  });

  it("leaves Claude Code's lines as they were", () => {
    expect(stepLine('Bash', { command: 'npm test' }, HOME)).toBe('Running npm test');
    expect(stepLine('mcp__x__lookup', { input: 'y' }, HOME)).toBe('lookup');
  });
});

describe('a Codex turn through the same pipeline', () => {
  it('the recorded turn: the placeholder gets a step per tool call, then the closing text is the reply', async () => {
    const id = ownerMessage('Is the docs site build green again?');
    const steps = [];
    for (const [i, p] of trimmed().entries()) {
      const r = await billionHookEvent(p, { now: T0 + i * 1000 });
      if (r.step) steps.push(r.step);
      if (p.hook_event_name === 'UserPromptSubmit') expect(r).toEqual({ turn: 'owner' });
    }
    expect(steps).toEqual([
      'Running gh run list --repo sam/docs-site --limit 3',
      'Editing STATE.md, notes/docs-build.md',
      'Checking the job board: review',
    ]);
    const [reply] = replies();
    expect(reply.text).toBe(FIXTURE.at(-1).last_assistant_message);
    expect(reply.replyTo).toBe(id);
    expect(reply.workDetails.map(s => s.text)).toEqual(steps);
    expect(statusPayload(T0).pending).toEqual([]);
    expect(currentTurn()).toBeNull();
  });

  it("a hook from another turn_id changes nothing (a subagent's or a stale spool file)", async () => {
    ownerMessage('Is the docs site build green again?');
    const [, ups, bash, , , , , , stop] = trimmed();
    await billionHookEvent(ups, { now: T0 });
    expect(await billionHookEvent({ ...bash, prompt_id: 'other-turn' }, { now: T0 + 1 })).toEqual({ ignored: 'another turn' });
    expect(await billionHookEvent({ ...stop, prompt_id: 'other-turn' }, { now: T0 + 2 })).toEqual({ ignored: 'another turn' });
    expect(currentTurn()).not.toBeNull();
  });

  it('with hooks, a Codex Agent007 reads no steps off its screen; the turn is closed on idle by its "esc to interrupt" mark', async () => {
    const id = ownerMessage('Is the docs site build green again?');
    const screen = '[Owner via app] Is the docs site build green again?\n• Ran gh run list\n';
    setStatusFacts(() => ({ billion: codexBillion({ ringBuffer: { getAll: () => [screen] } }) }));
    expect(noteScreenSteps()).toEqual([]);
    await billionHookEvent(trimmed()[1], { now: T0 });
    const at = (text, state) => codexBillion({ state, ringBuffer: { getAll: () => [text] } });
    expect(noteIdle(at('• Working (4s • esc to interrupt)', 'WORKING'), T0 + 1000)).toBe(false);
    expect(noteIdle(at('• Working (4s • esc to interrupt)', 'IDLE'), T0 + 2000)).toBe(false);
    expect(noteIdle(at('■ Conversation interrupted\n› ', 'IDLE'), T0 + 3000)).toBe(false);
    expect(noteIdle(at('■ Conversation interrupted\n› ', 'IDLE'), T0 + 3000 + IDLE_CLOSE_MS)).toBe(true);
    expect(currentTurn()).toBeNull();
    expect(chatMessages().find(m => m.id === id).noReply).toBe(true);
  });

  it("reads Codex's last frame, not its raw output, whose last lines can keep a status row it has cleared", async () => {
    ownerMessage('Is the docs site build green again?');
    await billionHookEvent(trimmed()[1], { now: T0 });
    const stale = { getAll: () => ['• Working (9s • esc to interrupt)\n'] };
    const at = (lastFrame) => codexBillion({ state: 'WAITING', ringBuffer: stale, lastFrame });
    // A frame painted as a diff, letters dropped, still counts as working.
    expect(noteIdle(at('› [Owner via app] … • Workig (6s • escto intrrupt)'), T0 + 1000)).toBe(false);
    expect(noteIdle(at('■Conversationinterrupted-use/feedbackifsomethingwentwrong › '), T0 + 2000)).toBe(false);
    expect(noteIdle(at('■Conversationinterrupted-use/feedbackifsomethingwentwrong › '), T0 + 2000 + IDLE_CLOSE_MS)).toBe(true);
  });

  it('a frame older than the last whole line printed outside one does not speak for the screen', async () => {
    ownerMessage('Is the docs site build green again?');
    await billionHookEvent(trimmed()[1], { now: T0 });
    const b = (ring, frame, frameAt, lineAt) => codexBillion({ state: 'WAITING', ringBuffer: { getAll: () => [ring] }, lastFrame: frame, lastFrameAt: frameAt, lastLineAt: lineAt });
    // The stale frame still shows the status row; the newer lines say it is at its prompt.
    expect(noteIdle(b('■ Conversation interrupted\n› ', '• Working (3s • esc to interrupt)', 100, 200), T0 + 1000)).toBe(false);
    expect(noteIdle(b('■ Conversation interrupted\n› ', '• Working (3s • esc to interrupt)', 100, 200), T0 + 1000 + IDLE_CLOSE_MS)).toBe(true);
  });

  it('a Codex Agent007 started with hooks keeps an open turn for the spool and the retype; one without closes it', async () => {
    ownerMessage('Is the docs site build green again?');
    await billionHookEvent(trimmed()[1], { now: T0 });
    billionStarted('codex', { hooks: true });
    expect(currentTurn()?.promptId).toBe(FIXTURE[1].turn_id);
    billionStarted('codex', { hooks: false });
    expect(currentTurn()).toBeNull();
  });

  it('reportsTurns: Claude Code always, Codex only when started with hooks', () => {
    expect(reportsTurns({ agent: 'claude' })).toBe(true);
    expect(reportsTurns({ agent: 'codex', turnHooks: true })).toBe(true);
    expect(reportsTurns({ agent: 'codex' })).toBe(false);
    expect(reportsTurns(null)).toBe(false);
  });
});

describe('a Codex too old for hooks keeps today\'s behaviour', () => {
  it('reads its steps off its screen and closes no turn of its own', () => {
    const id = ownerMessage('Status?');
    const screen = '[Owner via app] Status?\n• Ran npm test\n';
    setStatusFacts(() => ({ billion: { state: 'WORKING', exited: false, agent: 'codex', ringBuffer: { getAll: () => [screen] } } }));
    expect(noteScreenSteps()).toEqual(['Running a command']);
    expect(statusPayload().progress[id].map(s => s.text)).toEqual(['Running a command']);
  });

  it('gets no hook flags, and its prompt says to answer with tell_owner', async () => {
    const fake = (outs) => async (_env, args) => outs[args[0]];
    expect(await codexHooksSupport({ exec: fake({ '--version': 'codex-cli 0.150.2\n' }) }))
      .toEqual({ ok: false, version: '0.150.2', why: 'Codex 0.150.2 is older than 0.172.0, which has hooks' });
    expect(await codexHooksSupport({ exec: fake({ '--version': 'codex-cli 0.172.0', features: 'hooks   stable   false\n' }) }))
      .toMatchObject({ ok: false, why: "Codex's hooks feature is turned off" });
    expect(await codexHooksSupport({ exec: fake({ '--version': 'codex-cli 0.172.0', features: 'apps  stable  true\n' }) }))
      .toMatchObject({ ok: false, why: 'Codex lists no hooks feature' });
    expect(await codexHooksSupport({ exec: fake({}) })).toMatchObject({ ok: false, version: null });
    expect(await codexHooksSupport({ exec: fake({ '--version': 'codex-cli 0.173.1', features: 'hooks  stable  true\nplugin_hooks  removed  false\n' }) }))
      .toEqual({ ok: true, version: '0.173.1' });

    let listed = false;
    const old = await billionCodexHooks({ config: '/c/hook.json', spool: '/c/spool', support: async () => ({ ok: false, why: 'too old' }), list: async () => { listed = true; } });
    expect(old).toEqual({ version: undefined, why: 'too old' });
    expect(listed).toBe(false);
    const cmd = billionCommand({ agent: 'codex', created: false, dir: '/b', projectsHint: null, codexHookArgs: old.args });
    expect(cmd).toMatch(/^codex --dangerously-bypass-approvals-and-sandbox /);
    expect(parseCommand(cmd).args.at(-1)).toContain(CODEX_HOOKS_OFF);
  });

  it('doctor says which', async () => {
    const probes = (can, over = {}) => ({ billionRuns: () => true, billionAgent: () => 'codex', which: () => '/bin/codex', codexHooks: async () => can, ...over });
    const [on] = await checkBillionHooks(probes({ version: '0.172.0', args: ['-c', 'x'] }));
    expect(on).toEqual({ status: 'ok', text: "Agent007 on Codex 0.172.0: its steps and replies come from Codex's hooks" });
    const [off] = await checkBillionHooks(probes({ version: '0.150.0', why: 'Codex 0.150.0 is older than 0.172.0, which has hooks' }));
    expect(off.status).toBe('na');
    expect(off.text).toMatch(/no hooks \(Codex 0\.150\.0 is older.*read off its screen and it answers with tell_owner/);
    const [unlisted] = await checkBillionHooks(probes({ version: '0.173.0', why: 'Codex did not list its hooks as expected' }));
    expect(unlisted).toMatchObject({ status: 'na', text: expect.stringContaining('did not list its hooks') });
    expect(await checkBillionHooks(probes(null, { billionAgent: () => 'claude' }))).toEqual([]);
    expect(await checkBillionHooks(probes(null, { which: () => null }))).toEqual([]);
  });
});

describe("the hooks on Agent007's codex command line", () => {
  const command = codexBillionCommand({ config: '/c/hook.json', spool: '/c/spool', node: '/bin/node', script: '/s/billion-hook.js' });
  const hash = (n) => `sha256:${String(n).repeat(64)}`;
  const listed = (over = {}) => ({
    data: [{
      cwd: '/home/sam',
      hooks: [
        { key: '/home/sam/.codex/hooks.json:stop:0:0', eventName: 'stop', source: 'user', command: 'other', timeoutSec: 5, statusMessage: null, currentHash: hash(9) },
        ...CODEX_EVENTS.map(([, snake, eventName], i) => ({
          key: codexHookKey(snake), eventName, source: 'sessionFlags', command, timeoutSec: HOOK_TIMEOUT_S, statusMessage: null, currentHash: hash(i + 1), ...(over[snake] || {}),
        })),
      ],
    }],
  });

  it('runs the same hook script with --cli codex, naming the config file, never the token', () => {
    const shown = (p) => hookArgPath(resolve(p));   // the host's absolute form, with forward slashes on Windows
    expect(parseCommand(command.replace(/'/g, '"'))).toEqual({ file: '/bin/node', args: ['/s/billion-hook.js', '--config', shown('/c/hook.json'), '--spool', shown('/c/spool'), '--cli', 'codex'] });
    // On Windows the command carries no backslash, whatever shell runs it.
    const win = codexBillionCommand({ config: 'C:\\a007\\hook.json', spool: 'C:\\a007\\spool', node: 'C:\\node\\node.exe', script: 'C:\\s\\billion-hook.js', platform: 'win32' });
    expect(win).not.toContain('\\');
    expect(win).toContain("'C:/node/node.exe'");
  });

  it('passes each of the four hooks as a -c flag, then their trusted hashes as hooks.state', () => {
    const hashes = pickBillionHashes(listed(), command);
    expect(hashes).toEqual({ user_prompt_submit: hash(1), pre_tool_use: hash(2), post_tool_use: hash(3), stop: hash(4) });
    const args = codexHookArgs(command, hashes);
    expect(args.filter(a => a === '-c')).toHaveLength(5);
    expect(args[1]).toBe(`hooks.UserPromptSubmit=[{hooks=[{type="command",command=${JSON.stringify(command)},timeout=${HOOK_TIMEOUT_S}}]}]`);
    expect(args[3]).toContain('hooks.PreToolUse=[{matcher="*",hooks=');
    expect(args.at(-1)).toBe(`hooks.state={${CODEX_EVENTS.map(([, s], i) => `"${codexHookKey(s)}"={trusted_hash="${hash(i + 1)}"}`).join(',')}}`);
    expect(codexHookFlags(command)).toEqual(args.slice(0, 8));
    const cmd = billionCommand({ agent: 'codex', created: false, dir: '/b', projectsHint: null, codexHookArgs: args, codexSessionId: '019a0000-0000-7000-8000-000000000001' });
    const { file, args: argv } = parseCommand(cmd);
    expect([file, ...argv.slice(0, 10)]).toEqual(['codex', ...args]);
    expect(argv.slice(10, 13)).toEqual(['resume', '019a0000-0000-7000-8000-000000000001', '--dangerously-bypass-approvals-and-sandbox']);
    expect(argv.at(-1)).toContain(CODEX_HOOKS_ON);
  });

  it('takes no hashes unless hooks/list shows exactly our four hooks as we passed them', () => {
    for (const bad of [{ stop: { command: 'changed' } }, { stop: { timeoutSec: 99 } }, { pre_tool_use: { key: 'x:pre_tool_use:0:1' } },
      { post_tool_use: { statusMessage: 'Reporting' } }, { user_prompt_submit: { currentHash: 'md5:1' } }, { stop: { eventName: 'sessionStart' } }]) {
      expect(pickBillionHashes(listed(bad), command)).toBeNull();
    }
    const doubled = listed();
    doubled.data[0].hooks.push({ ...doubled.data[0].hooks[1] });
    expect(pickBillionHashes(doubled, command)).toBeNull();
    expect(pickBillionHashes(null, command)).toBeNull();
    expect(pickBillionHashes({ data: 'oops' }, command)).toBeNull();
  });

  it('billionCodexHooks: the args when Codex lists them, else why not', async () => {
    const support = async () => ({ ok: true, version: '0.172.0' });
    const cfg = { config: '/c/hook.json', spool: '/c/spool' };
    const own = codexBillionCommand(cfg);
    let asked = null;
    const found = await billionCodexHooks({ ...cfg, support, list: async (flags) => { asked = flags; return listedFor(own); } });
    expect(asked).toEqual(codexHookFlags(own));
    expect(found.args.at(-1)).toMatch(/^hooks\.state=/);
    expect(await billionCodexHooks({ ...cfg, support, list: async () => null })).toEqual({ version: '0.172.0', why: 'Codex did not list its hooks as expected' });
    function listedFor(cmd) {
      return { data: [{ hooks: CODEX_EVENTS.map(([, snake, eventName]) => ({ key: codexHookKey(snake), eventName, source: 'sessionFlags', command: cmd, timeoutSec: HOOK_TIMEOUT_S, statusMessage: null, currentHash: hash(7) })) }] };
    }
  });

  it('reads the version and the hooks row off the CLI\'s own output', () => {
    expect(codexVersionOf('codex-cli 0.172.0\n')).toBe('0.172.0');
    expect(codexVersionOf('')).toBeNull();
    expect(hooksFeatureOn('hooks                                    stable             true')).toBe(true);
    expect(hooksFeatureOn('plugin_hooks   removed   false')).toBeNull();
  });
});

describe('the hook script with --cli codex', () => {
  it('with the server down: silent, exits 0, and spools the trimmed Codex payload', () => {
    const config = join(tmp, 'hook.json');
    const spool = join(tmp, 'spool');
    writeHookConfig(config, { url: 'http://127.0.0.1:9/billion-hook', token: 't' });
    const res = spawnSync(process.execPath, [HOOK_SCRIPT, '--config', config, '--spool', spool, '--cli', 'codex'], { input: JSON.stringify(FIXTURE[4]), encoding: 'utf8', timeout: 15_000 });
    expect(res.status).toBe(0);
    expect(res.stdout).toBe('');
    const [file] = readdirSync(spool);
    expect(JSON.parse(readFileSync(join(spool, file), 'utf8'))).toEqual({
      hook_event_name: 'PreToolUse', session_id: FIXTURE[4].session_id, prompt_id: FIXTURE[4].turn_id, cli: 'codex',
      tool_name: 'apply_patch', tool_use_id: 'exec-0002', tool_input: { files: ['STATE.md', 'notes/docs-build.md'] },
      spooled_at: expect.any(Number),
    });
  });
});
