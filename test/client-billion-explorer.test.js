// @vitest-environment happy-dom
// Agent007 has no row in the Projects panel: its tab is the way to it. The
// CLI it runs on, and the switch to the other, sit in that tab's bar.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));
vi.mock('../public/modules/terminal.js', () => ({ switchToSession: vi.fn(), restartAgent: vi.fn(), restartPending: () => false, updateTabs: vi.fn(), viewSwitched: vi.fn() }));

import { send } from '../public/modules/ws.js';
import { switchToSession } from '../public/modules/terminal.js';
import { agents, repos, orphans, setActiveSession, setBillionEnabled } from '../public/modules/state.js';
import { renderExplorer } from '../public/modules/explorer.js';

const content = () => document.getElementById('explorer-content');
const cli = () => document.getElementById('billion-cli');

beforeEach(() => {
  document.body.innerHTML = '<div id="explorer-content"></div><div id="billion-bar"><button id="billion-cli" hidden></button></div>';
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
  it('is hidden until Agent007 runs on a known CLI', () => {
    renderExplorer();
    expect(cli().hidden).toBe(true);
  });

  it('shows the CLI Agent007 runs on, and switches to the other once confirmed', () => {
    agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING', repoPath: null, agent: 'claude' });
    renderExplorer();
    expect(cli().hidden).toBe(false);
    expect(cli().textContent).toBe('claude');
    globalThis.confirm = vi.fn(() => false);
    cli().click();
    expect(send).not.toHaveBeenCalled();
    globalThis.confirm = vi.fn(() => true);
    cli().click();
    expect(send).toHaveBeenCalledWith({ type: 'billion-switch', agent: 'codex' });
    expect(switchToSession).not.toHaveBeenCalled();
  });

  it('follows a switch to Codex', () => {
    agents.set('b', { name: 'Agent007', isBillion: true, state: 'WAITING', agent: 'codex' });
    renderExplorer();
    expect(cli().textContent).toBe('codex');
    globalThis.confirm = vi.fn(() => true);
    cli().click();
    expect(send).toHaveBeenCalledWith({ type: 'billion-switch', agent: 'claude' });
  });
});
