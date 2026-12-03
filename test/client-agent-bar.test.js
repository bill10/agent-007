// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

import { agents, jobs, setSelf, setActiveSession, setBoardActive, setWaitingActive } from '../public/modules/state.js';
import { updateTopbarAgent } from '../public/modules/terminal.js';

// An agent tab's project and branch sit in the bar under the tab row, where
// the Agent007 tab has its pill bar. The top bar names no tab.
describe('the agent bar', () => {
  const show = (agent) => {
    document.body.innerHTML = '<div id="agent-bar" hidden></div><div id="terminal-panel"></div>';
    agents.clear();
    agents.set('s1', { name: 'falcon', state: 'IDLE', ownerId: 'u1', ...agent });
    setActiveSession('s1');
    updateTopbarAgent();
  };
  const bar = () => document.getElementById('agent-bar');

  beforeEach(() => { setSelf('u1', true); setBoardActive(false); setWaitingActive(false); });

  it('names the project and branch in the bar', () => {
    show({ repoSlug: 'acme-widgets', branchName: 'feature/very-long-branch-name-for-tooltip' });
    expect(bar().hidden).toBe(false);
    expect(bar().querySelector('.agent-bar-repo').textContent).toBe('acme-widgets');
    const branch = bar().querySelector('.agent-bar-branch');
    expect(branch.textContent).toBe('feature/very-long-branch-name-for-tooltip');
    expect(branch.title).toContain('feature/very-long-branch-name-for-tooltip');
    expect(bar().querySelector('.agent-bar-rename')).not.toBeNull();
  });

  it("labels the worker's CLI, with its card's model when a job started it", () => {
    show({ repoSlug: 'acme-widgets', branchName: 'main', agent: 'codex' });
    const label = bar().querySelector('.agent-bar-cli');
    expect(label.tagName).toBe('SPAN');
    expect(label.textContent).toBe('codex');
    jobs.set('j1', { id: 'j1', model: 'claude-opus-4-7' });
    show({ repoSlug: 'acme-widgets', branchName: 'main', agent: 'claude', jobId: 'j1' });
    expect(bar().querySelector('.agent-bar-cli').textContent).toBe('claude · opus-4-7');
    expect(bar().querySelector('.agent-bar-cli').title).toBe('Runs on Claude Code, model claude-opus-4-7');
    jobs.clear();
    show({ repoSlug: 'acme-widgets', branchName: 'main' });
    expect(bar().querySelector('.agent-bar-cli')).toBeNull();
  });

  it('shows the "no git" chip, with its tooltip, for a plain folder', () => {
    show({ repoSlug: 'notes', folder: true });
    const chip = bar().querySelector('.agent-bar-folder');
    expect(chip.textContent).toBe('no git');
    expect(chip.title).toMatch(/Plain folder, no git/);
  });

  it("badges another user's agent view only, with no rename", () => {
    show({ ownerId: 'u2', ownerName: 'Robin', repoSlug: 'acme-widgets', branchName: 'main' });
    expect(bar().querySelector('.agent-bar-readonly').textContent).toBe('view only · Robin');
    expect(bar().querySelector('.agent-bar-rename')).toBeNull();
  });

  it('hides on the Jobs board and the Agent007 tab', () => {
    show({ repoSlug: 'acme-widgets', branchName: 'main' });
    setBoardActive(true);
    updateTopbarAgent();
    expect(bar().hidden).toBe(true);
    setBoardActive(false);
    setWaitingActive(true);
    updateTopbarAgent();
    expect(bar().hidden).toBe(true);
    setWaitingActive(false);
    updateTopbarAgent();
    expect(bar().hidden).toBe(false);
    expect(bar().querySelector('.agent-bar-repo').textContent).toBe('acme-widgets');
  });

  it('escapes what it shows', () => {
    show({ name: '<b>x</b>', repoSlug: '<i>r</i>', branchName: '<u>b</u>' });
    expect(bar().querySelector('i, u')).toBeNull();
  });
});

describe('the agent bar, rebuilt', () => {
  it('fills a new bar even when the agent shows the same as before', () => {
    setSelf('u1', true); setBoardActive(false); setWaitingActive(false);
    for (let i = 0; i < 2; i++) {
      document.body.innerHTML = '<div id="agent-bar" hidden></div><div id="terminal-panel"></div>';
      agents.clear();
      agents.set('s1', { name: 'falcon', state: 'IDLE', ownerId: 'u1', repoSlug: 'acme-widgets', branchName: 'main' });
      setActiveSession('s1');
      updateTopbarAgent();
      expect(document.querySelector('#agent-bar .agent-bar-repo').textContent).toBe('acme-widgets');
    }
  });

  it('hands Rename\'s focus to the open tab when the bar hides', () => {
    document.body.innerHTML = '<div id="terminal-tabs"><button class="station active">falcon</button></div><div id="agent-bar" hidden></div><div id="terminal-panel"></div>';
    agents.clear();
    agents.set('s1', { name: 'falcon', state: 'IDLE', ownerId: 'u1', repoSlug: 'acme-widgets', branchName: 'main' });
    setActiveSession('s1');
    updateTopbarAgent();
    document.querySelector('.agent-bar-rename').focus();
    setBoardActive(true);
    updateTopbarAgent();
    expect(document.activeElement).toBe(document.querySelector('.station.active'));
    setBoardActive(false);
  });
});
