// @vitest-environment happy-dom
// Agent007's terminal: no tab of its own, it lives under the Agent007 tab's
// Terminal pill (public/modules/waiting.js paintBillionTerm), and a restarted
// Agent007 replaces it there in place.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

import { agents, activeSessionId, setActiveSession, setBoardActive, setSelf, setWaitingActive, waitingActive } from '../public/modules/state.js';
import { handleSessionCreated, switchToSession } from '../public/modules/terminal.js';
import { showWaiting, hideWaiting } from '../public/modules/waiting.js';
import { setSubTab } from '../public/modules/round.js';

beforeEach(() => {
  window.Terminal = class {
    open() {} loadAddon() {} attachCustomKeyEventHandler() {} onData() {}
    scrollToBottom() {} focus() {} dispose() {}
  };
  document.body.innerHTML = '<div id="terminal-viewport"></div><div id="terminal-tabs"></div>'
    + '<div id="status-bar"></div><div id="terminal-empty"></div>'
    + '<span id="topbar-agent-info"></span><div id="terminal-panel"></div><div id="job-board"></div>'
    + '<div id="waiting-board" style="display:none"><div id="billion-subtabs"><button data-sub="chat"></button><button data-sub="round"></button><button data-sub="terminal"></button></div>'
    + '<div id="round-view"></div><div id="billion-term"></div><div id="waiting-list"></div></div>';
  agents.clear();
  setActiveSession(null);
  setBoardActive(false);
  setSelf(null, false);
  hideWaiting();
  setSubTab('chat');
});

const created = (sessionId, extra = {}) => handleSessionCreated({ type: 'session-created', sessionId, name: sessionId, state: 'IDLE', ...extra });
const tabIds = () => [...document.querySelectorAll('.terminal-tab[data-session-id]')].map(t => t.dataset.sessionId);
const shown = (id) => agents.get(id).termEl.style.display === 'block';

describe("Agent007's terminal", () => {
  it('never gets a tab of its own; its terminal is made under the Terminal pill', async () => {
    await created('w1');
    await created('b1', { isBillion: true, name: 'Agent007' });
    expect(tabIds()).toEqual(['w1']);
    expect(agents.get('b1').termEl.parentNode.id).toBe('billion-term');
    expect(agents.get('w1').termEl.parentNode.id).toBe('terminal-viewport');
    switchToSession('b1');
    expect(tabIds()).toEqual(['w1']);
    expect([activeSessionId, waitingActive, shown('b1')]).toEqual(['b1', true, true]);
  });

  it('a restarted Agent007 replaces the stopped one under the pill, still on screen', async () => {
    await created('b1', { isBillion: true });
    switchToSession('b1');
    await created('b2', { isBillion: true });
    expect(agents.has('b1')).toBe(false);
    expect([activeSessionId, shown('b2')]).toEqual(['b2', true]);
    expect(tabIds()).toEqual([]);
  });

  it("takes Agent007's notice from session-created, and a re-emit without one clears it", async () => {
    showWaiting();
    await created('b1', { isBillion: true, notice: 'Claude Code says it is not logged in.' });
    expect(document.getElementById('chat-notice').textContent).toMatch(/^Claude Code says it is not logged in\./);
    await created('b1', { isBillion: true, notice: null });
    expect(document.getElementById('chat-notice').hidden).toBe(true);
  });

  it('a restart does not take over the chat or the briefing', async () => {
    await created('b1', { isBillion: true });
    switchToSession('b1');
    setSubTab('chat');
    await created('b2', { isBillion: true, focus: true });
    expect(shown('b2')).toBe(false);
    setSubTab('round');
    await created('b3', { isBillion: true, focus: true });
    expect(shown('b3')).toBe(false);
    expect(waitingActive).toBe(true);
  });

  it('an Agent007 started from this window (focus) does not cover the board', async () => {
    setBoardActive(true);
    await created('b1', { isBillion: true, focus: true });
    expect([activeSessionId, shown('b1')]).toEqual([null, false]);
    setBoardActive(false);
  });

  it('a restart does not steal focus from another tab', async () => {
    await created('b1', { isBillion: true });
    await created('w1', { focus: true });
    await created('b2', { isBillion: true });
    expect(activeSessionId).toBe('w1');
    expect(shown('b2')).toBe(false);
    expect(tabIds()).toEqual(['w1']);
  });
});
