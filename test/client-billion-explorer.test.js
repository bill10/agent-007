// @vitest-environment happy-dom
// Agent007 has no row in the Projects panel: its tab is the way to it. The
// CLI it runs on is a label in that tab's bar; the switch is in Settings.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));
vi.mock('../public/modules/terminal.js', () => ({ switchToSession: vi.fn(), restartAgent: vi.fn(), restartPending: () => false, updateTabs: vi.fn(), viewSwitched: vi.fn() }));

import { send } from '../public/modules/ws.js';
import { switchToSession } from '../public/modules/terminal.js';
import { agents, repos, orphans, setActiveSession, setBillionEnabled } from '../public/modules/state.js';
import { renderExplorer } from '../public/modules/explorer.js';
import { handleAccountState } from '../public/modules/account.js';

const content = () => document.getElementById('explorer-content');
const cli = () => document.getElementById('billion-cli');
const switchBtn = () => document.getElementById('billion-switch');
const section = () => document.getElementById('billion-settings');

beforeEach(() => {
  document.body.innerHTML = '<div id="explorer-content"></div><div id="billion-settings" hidden></div><div id="billion-bar"><span id="billion-cli" hidden></span></div>';
  agents.clear();
  repos.clear();
  orphans.clear();
  setActiveSession(null);
  setBillionEnabled(true);
  vi.clearAllMocks();
});

describe('Agent007 in the Projects panel', () => {
  it('has no row, running or stopped, and is not listed under "no repo"', () => {
    repos.set('/r/app', { slug: 'app', exists: true });
    renderExplorer();
    expect(content().textContent).not.toContain('Agent007');
    agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING', repoPath: null });
    setActiveSession('b');
    renderExplorer();
    expect(content().textContent).not.toContain('Agent007');
    expect(content().querySelectorAll('.explorer-repo')).toHaveLength(1);   // app only
  });

  it('still says "No projects yet" when Agent007 is the only agent', () => {
    agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING' });
    renderExplorer();
    expect(document.querySelector('.explorer-empty').textContent).toBe('No projects yet. Add one with + above.');
  });
});

describe("Agent007's CLI, in its tab's bar", () => {
  it('is hidden until Agent007 runs on a known CLI, with no switch in Settings', () => {
    renderExplorer();
    expect(cli().hidden).toBe(true);
    expect(section().hidden).toBe(true);
    expect(switchBtn()).toBeNull();
  });

  it('is a label: no button, no focus stop, and a click switches nothing', () => {
    agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING', agent: 'claude' });
    renderExplorer();
    expect(cli().hidden).toBe(false);
    expect(cli().textContent).toBe('claude');
    expect(cli().tagName).toBe('SPAN');
    expect(cli().tabIndex).toBe(-1);
    expect(cli().onclick).toBeNull();
    expect(document.querySelector('#billion-bar button')).toBeNull();
    globalThis.confirm = vi.fn(() => true);
    cli().click();
    expect(globalThis.confirm).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('follows a switch to Codex', () => {
    agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING', agent: 'codex' });
    renderExplorer();
    expect(cli().textContent).toBe('codex');
  });
});

describe("Agent007's CLI switch, in Settings", () => {
  it('shows Claude Code and switches to Codex once confirmed', () => {
    agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING', repoPath: null, agent: 'claude' });
    renderExplorer();
    expect(section().hidden).toBe(false);
    expect(section().textContent).toContain('Agent007 runs on Claude Code');
    expect(switchBtn().textContent).toBe('Switch to Codex');
    globalThis.confirm = vi.fn(() => false);
    switchBtn().click();
    expect(send).not.toHaveBeenCalled();
    globalThis.confirm = vi.fn(() => true);
    switchBtn().click();
    expect(send).toHaveBeenCalledWith({ type: 'billion-switch', agent: 'codex' });
    expect(switchToSession).not.toHaveBeenCalled();
  });

  it('follows a switch to Codex, and switches back to Claude Code', () => {
    agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING', agent: 'claude' });
    renderExplorer();
    agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING', agent: 'codex' });
    renderExplorer();
    expect(section().textContent).toContain('Agent007 runs on Codex');
    expect(switchBtn().textContent).toBe('Switch to Claude Code');
    globalThis.confirm = vi.fn(() => true);
    switchBtn().click();
    expect(send).toHaveBeenCalledWith({ type: 'billion-switch', agent: 'claude' });
  });

  it('marks its accounts when it starts and stops, with no account state sent', () => {
    document.body.insertAdjacentHTML('beforeend', '<div id="account-panel"><div class="account-body"></div></div>');
    const own = () => [...document.querySelectorAll('.rotation-account.is-agent007')].map(r => r.dataset.cli);
    const one = email => ({ enabled: false, active: email, accounts: [{ id: email, email, enabled: true, status: 'Active' }] });
    renderExplorer();
    handleAccountState({ type: 'account-state', billionCli: null, rotation: one('a@example.com'), codexRotation: one('c@example.com') });
    expect(own()).toEqual([]);
    agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING', agent: 'codex' });
    renderExplorer();
    expect(own()).toEqual(['codex']);
    agents.delete('b');
    renderExplorer();
    expect(own()).toEqual([]);
  });

  it('names the active login of the CLI it runs on, and follows a switch of either', () => {
    const login = () => { const el = document.getElementById('billion-login'); return el.hidden ? null : el.textContent; };
    const reg = (active, ...emails) => ({ enabled: false, active, accounts: emails.map(e => ({ id: e, email: e, enabled: true, status: 'Available' })) });
    const on = agent => { agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING', agent }); renderExplorer(); };
    handleAccountState({ type: 'account-state' });
    on('claude');
    expect(login()).toBeNull();      // not known yet: no empty line
    handleAccountState({ type: 'account-state', rotation: reg('a@example.com', 'a@example.com', 'b@example.com'), codexRotation: reg('c@example.com', 'c@example.com') });
    expect(login()).toBe('a@example.com');
    handleAccountState({ type: 'account-state', rotation: reg('b@example.com', 'a@example.com', 'b@example.com'), codexRotation: reg('c@example.com', 'c@example.com') });
    expect(login()).toBe('b@example.com');
    on('codex');
    expect(login()).toBe('c@example.com');
    // An interrupted switch: which login is in place is not certain.
    handleAccountState({ type: 'account-state', codexRotation: { ...reg('c@example.com', 'c@example.com'), pending: true } });
    expect(login()).toBeNull();
  });
});
