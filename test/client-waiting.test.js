// @vitest-environment happy-dom
// The "Agent007" tab (public/modules/waiting.js): the chat bubble's badge, the chat
// thread with question bubbles whose choices collapse on answer, the text box
// and which question it answers, and the pinned strip of open questions.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

import { send } from '../public/modules/ws.js';
import { agents, setActiveSession, setBoardActive, setWaitingItems, setWaitingActive, setChatMessages, upsertChatMessage, activeSessionId, waitingActive, billionTermOn, setBillionEnabled, setView } from '../public/modules/state.js';
import { updateTabs, switchToSession, removeSession, setupUpload, setupTabRow } from '../public/modules/terminal.js';
import { readFileSync } from 'node:fs';
import { showWaiting, renderWaiting, handleWaitingError, handleChatSent, handleChatMessage, hideWaiting, answerTarget, replyToQuestion, setBillionNotice, _resetComposer, questionGroups, setQuestionsOpen, setTelegramState, setGroupBy, _reloadQuestionPrefs } from '../public/modules/waiting.js';
import { voiceTarget, stopVoice, setupVoice } from '../public/modules/voice.js';
import { setSubTab, subTab } from '../public/modules/round.js';
import { _resetReadAloud, speakingMessage, stopReading, autoReadOn } from '../public/modules/readaloud.js';

const open = (n, extra = {}) => ({ id: `w${n}`, n, text: `Question ${n}?`, at: new Date().toISOString(), status: 'open', ...extra });
const bubbleOf = (qid) => document.querySelector(`.chat-msg[data-q="${qid}"]`);
// A question's bubble in the thread, carrying the same state as its item.
const qMsg = (item) => ({
  id: `m-${item.id}`, at: item.at, from: 'agent007', text: item.text,
  q: { id: item.id, n: item.n, urgency: item.urgency || 'normal', status: item.status, choices: item.choices, recommended: item.recommended, answer: item.answer, answeredVia: item.answeredVia, answeredAt: item.answeredAt },
});
const questions = (...items) => { setWaitingItems(items); setChatMessages(items.map(qMsg)); renderWaiting(); };
const input = () => document.getElementById('chat-input');
const type = (text, opts = {}) => {
  input().value = text;
  input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...opts }));
};

const hideWaitingState = () => document.body.classList.remove('billion-chat');

beforeEach(() => {
  document.body.innerHTML = '<div id="terminal-tabs"></div><div id="terminal-empty"></div><div id="job-board"></div>'
    + '<div id="waiting-board" style="display:none"><div id="billion-subtabs"><button data-sub="chat"></button><button data-sub="round"></button><button data-sub="terminal"></button></div>'
    + '<div id="round-view"></div><div id="billion-term"></div><div id="waiting-list"></div></div>'
    + '<nav class="mobile-nav"><button data-view="files"></button><button data-view="terminal"></button></nav>'
    + '<div id="tab-menu" hidden><div class="tab-menu-title"></div><button role="menuitem" data-act="rename"><span>Rename</span></button><button role="menuitem" data-act="close"><span>Close agent</span></button></div>';
  agents.clear();
  setActiveSession(null);
  setBoardActive(false);
  setWaitingActive(false);
  setSubTab('chat');
  setWaitingItems([]);
  setChatMessages([]);
  hideWaitingState();
  vi.clearAllMocks();
});

describe('the Agent007 tab', () => {
  it('is the only tab with no agents (no Jobs tab), Agent007 at its desk, badged with open questions only', () => {
    setWaitingItems([open(1), open(2), { ...open(3), status: 'answered', answer: 'yes' }]);
    updateTabs();
    const tabs = [...document.querySelectorAll('.terminal-tab')];
    expect(tabs.map(t => t.querySelector('.station-name').textContent)).toEqual(['Agent007']);
    const tab = tabs[0];
    expect(tab.classList.contains('waiting-tab')).toBe(true);
    expect(tab.querySelector('canvas')).not.toBeNull();
    expect(tab.querySelector('.station-badge').textContent).toBe('2');
    expect(tab.getAttribute('aria-label')).toBe('Agent007, 2 open questions');
    expect(tab.title).toBe('Agent007 · 2 open questions');

    setWaitingItems([open(1)]);
    updateTabs();
    expect(document.querySelector('.waiting-tab').getAttribute('aria-label')).toBe('Agent007, 1 open question');

    setWaitingItems(Array.from({ length: 10 }, (_, i) => open(i + 1)));
    updateTabs();
    expect(document.querySelector('.waiting-tab .station-badge').textContent).toBe('9+');
    expect(document.querySelector('.waiting-tab').getAttribute('aria-label')).toBe('Agent007, 10 open questions');

    setWaitingItems([]);
    updateTabs();
    expect(document.querySelector('.waiting-tab .station-badge')).toBeNull();
    expect(document.querySelector('.waiting-tab').classList.contains('empty')).toBe(true);
    // No Agent007 session yet: the empty chair, said in words too.
    expect(document.querySelector('.waiting-tab').getAttribute('aria-label')).toBe('Agent007, Not running');
  });

  it('opens on an empty thread with the text box, and lights the phone button', () => {
    document.body.dataset.view = 'terminal';
    showWaiting();
    expect(document.getElementById('waiting-board').style.display).toBe('flex');
    expect(document.getElementById('job-board').style.display).toBe('none');
    expect(document.getElementById('waiting-list').textContent).toBe('Nothing here yet. Say something to Agent007.');
    expect(input()).not.toBeNull();
    expect(document.getElementById('chat-strip').hidden).toBe(true);
    // On a phone it is in the Agents panel, lit as Agents.
    expect(document.querySelector('.mobile-nav [data-view="terminal"]').getAttribute('aria-current')).toBe('true');
    hideWaiting();
    expect(document.getElementById('waiting-board').style.display).toBe('none');
  });
});

describe("the chat tab and Agent007's terminal tab", () => {
  // Enough of an agent for the tab strip and switchToSession.
  const fakeAgent = (name, extra = {}) => {
    const termEl = document.createElement('div');
    termEl.style.display = 'none';
    return { name, state: 'IDLE', termEl, term: { dispose: vi.fn(), focus() {}, scrollToBottom() {} }, ...extra };
  };
  const tabNames = () => [...document.querySelectorAll('.terminal-tab .station-name')].map(t => t.textContent);

  it('is where the page opens: init shows the chat before the replay arrives', () => {
    const app = readFileSync('public/app.js', 'utf8');
    const init = app.slice(app.indexOf('async function init()'));
    expect(init.indexOf('showWaiting();')).toBeGreaterThan(-1);
    expect(init.indexOf('showWaiting();')).toBeLessThan(init.indexOf('connect(onMessage)'));
    // and a reload with the chat last open comes back to it
    localStorage.setItem('agent007-active-tab', 's1');
    showWaiting();
    expect(localStorage.getItem('agent007-active-tab')).toBeNull();
  });

  it('is where a phone opens too, in the Agents panel', () => {
    const app = readFileSync('public/app.js', 'utf8');
    expect(app.slice(app.indexOf('async function init()'))).toMatch(/showWaiting\(\);\s*setView\('terminal'\);/);
    document.body.dataset.view = 'files';
    showWaiting();
    setView('terminal');
    expect(document.body.dataset.view).toBe('terminal');
    expect(document.querySelector('.mobile-nav [data-view="terminal"]').getAttribute('aria-current')).toBe('true');
  });

  it('+ Agent starts on the only repo there is, rather than the home folder', () => {
    const app = readFileSync('public/app.js', 'utf8');
    expect(app).toContain("if (!repoInput.value.trim() && repos.size === 1) repoInput.value = [...repos.keys()][0];");
  });

  it("has no close control, and puts Agent007 first with one agent: Agent007's session has no tab of its own", () => {
    agents.set('w1', fakeAgent('viper'));
    agents.set('b1', fakeAgent('Agent007', { isBillion: true }));
    showWaiting();
    updateTabs();
    expect(tabNames()).toEqual(['Agent007', 'viper']);
    expect(document.querySelector('.waiting-tab').classList.contains('active')).toBe(true);
    expect(document.querySelector('.waiting-tab .close-btn')).toBeNull();

    // What Agent007's explorer row calls: the Agent007 tab on its Terminal pill.
    switchToSession('w1');
    switchToSession('b1');
    expect(tabNames()).toEqual(['Agent007', 'viper']);
    expect([activeSessionId, waitingActive, billionTermOn, subTab()]).toEqual(['b1', true, true, 'terminal']);
    expect(document.querySelectorAll('.station.active').length).toBe(1);
    expect(document.querySelector('.waiting-tab').classList.contains('active')).toBe(true);
    // The same session's terminal, moved under the pill bar and shown there.
    const { termEl } = agents.get('b1');
    expect(termEl.parentNode.id).toBe('billion-term');
    expect(termEl.style.display).toBe('block');
    expect(agents.get('w1').termEl.style.display).toBe('none');
    expect(document.getElementById('waiting-board').dataset.sub).toBe('terminal');
    // The terminal's own mic shows there; the chat's is for the chat.
    expect(document.body.classList.contains('billion-chat')).toBe(false);

    // Chat again: the terminal hides, the session stays.
    setSubTab('chat');
    expect([termEl.style.display, billionTermOn, agents.has('b1')]).toEqual(['none', false, true]);
    expect(document.body.classList.contains('billion-chat')).toBe(true);
    // Another tab: the Agent007 tab and its terminal are out of sight.
    setSubTab('terminal');
    switchToSession('w1');
    expect([activeSessionId, waitingActive, billionTermOn, termEl.style.display]).toEqual(['w1', false, false, 'none']);
  });

  it('a stopped Agent007 shows Start under the Terminal pill, not a dead terminal', () => {
    setBillionEnabled(true);
    agents.set('b1', fakeAgent('Agent007', { isBillion: true, state: 'DISCONNECTED' }));
    showWaiting();
    setSubTab('terminal');
    const off = () => document.getElementById('billion-term-off');
    expect(off().hidden).toBe(false);
    expect(off().textContent).toBe('Agent007 is not running.Start Agent007');
    expect(agents.get('b1').termEl.style.display).toBe('none');
    off().querySelector('button').click();
    expect(send).toHaveBeenLastCalledWith({ type: 'billion-start' });
    // Starting… until its terminal arrives: a second tap sends nothing more.
    expect([off().querySelector('button').disabled, off().querySelector('button').textContent]).toEqual([true, 'Starting…']);
    // Its CLI missing: the reason, and still Start.
    setBillionNotice('b1', 'Agent007 runs on Claude Code, which is not installed.');
    expect(off().textContent).toBe('Agent007 runs on Claude Code, which is not installed.Start Agent007');
    setBillionNotice('b1', null);
    // Running again: the terminal, and Start goes.
    agents.get('b1').state = 'IDLE';
    updateTabs();
    expect([off().hidden, agents.get('b1').termEl.style.display, activeSessionId]).toEqual([true, 'block', 'b1']);
    expect(off().querySelector('button').textContent).toBe('Start Agent007');
    setBillionEnabled(undefined);
  });

  it("with Agent007 stopped, the Terminal pill leaves no hidden terminal behind it for the mic or a paste", () => {
    setBillionEnabled(true);
    agents.set('w1', fakeAgent('viper'));
    agents.set('b1', fakeAgent('Agent007', { isBillion: true, state: 'DISCONNECTED' }));
    switchToSession('w1');
    setSubTab('terminal');
    showWaiting();
    // Start shows; the agent behind it is not a target any more.
    expect(document.getElementById('billion-term-off').hidden).toBe(false);
    expect(activeSessionId).toBeNull();
    setBillionEnabled(undefined);
  });

  it('leaving the Terminal pill for the chat lets go of Agent007 as the active terminal', () => {
    agents.set('b1', fakeAgent('Agent007', { isBillion: true }));
    switchToSession('b1');
    expect(activeSessionId).toBe('b1');
    setSubTab('chat');
    expect(activeSessionId).toBeNull();
  });

  it('a restarted Agent007 comes back under the Terminal pill, in place of the stopped one', async () => {
    agents.set('b1', fakeAgent('Agent007', { isBillion: true }));
    document.body.insertAdjacentHTML('beforeend', '<div id="status-bar"></div>');
    switchToSession('b1');
    const { handleSessionCreated } = await import('../public/modules/terminal.js');
    globalThis.Terminal = class { open(el) { this.el = el; } loadAddon() {} attachCustomKeyEventHandler() {} onData() {} focus() {} scrollToBottom() {} dispose() {} };
    await handleSessionCreated({ sessionId: 'b2', name: 'Agent007', isBillion: true, state: 'WORKING', focus: true });
    expect(agents.has('b1')).toBe(false);
    expect(agents.get('b2').termEl.parentNode.id).toBe('billion-term');
    expect([activeSessionId, waitingActive, agents.get('b2').termEl.style.display]).toEqual(['b2', true, 'block']);
    delete globalThis.Terminal;
  });

  it("lands on the chat, not a hidden Agent007, when the last shown terminal closes", () => {
    agents.set('b1', fakeAgent('Agent007', { isBillion: true }));
    agents.set('w1', fakeAgent('viper', { state: 'DISCONNECTED' }));
    document.body.insertAdjacentHTML('beforeend', '<div id="status-bar"></div>');
    switchToSession('w1');
    removeSession('w1');
    expect([activeSessionId, waitingActive]).toEqual([null, true]);
    expect(tabNames()).toEqual(['Agent007']);
  });
});

describe('closing an agent keeps the tab in view', () => {
  const fakeAgent = (name, extra = {}) => {
    const termEl = document.createElement('div');
    termEl.style.display = 'none';
    return { name, state: 'DISCONNECTED', termEl, term: { dispose: vi.fn(), focus() {}, scrollToBottom() {} }, ...extra };
  };
  // Close from the tab's right-click menu: any tab, in view or not.
  const close = (id) => {
    setupTabRow();
    document.querySelector(`.terminal-tab[data-session-id="${id}"]`)
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    document.querySelector('#tab-menu [data-act="close"]').click();
  };
  beforeEach(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="status-bar"></div>');
    for (const [id, name] of [['w1', 'viper'], ['w2', 'cobra'], ['w3', 'mamba']]) agents.set(id, fakeAgent(name));
  });

  it('closing the terminal last viewed, from the chat, leaves the chat up', () => {
    switchToSession('w2');
    showWaiting();
    updateTabs();
    close('w2');
    expect([activeSessionId, waitingActive]).toEqual([null, true]);
    expect(agents.get('w1').termEl.style.display).toBe('none');
    expect(agents.get('w3').termEl.style.display).toBe('none');
    expect(document.querySelector('.waiting-tab').classList.contains('active')).toBe(true);
  });

  it('closing another terminal, from the chat, leaves the chat up', () => {
    switchToSession('w1');
    showWaiting();
    updateTabs();
    close('w3');
    expect([activeSessionId, waitingActive]).toEqual(['w1', true]);
    expect(agents.get('w1').termEl.style.display).toBe('none');
  });

  it('closing a terminal not in view leaves the one in view', () => {
    switchToSession('w1');
    close('w3');
    expect([activeSessionId, waitingActive]).toEqual(['w1', false]);
  });

  it('closing the one in view moves to its right-hand neighbour, else its left, else the chat', () => {
    switchToSession('w2');
    close('w2');
    expect([activeSessionId, waitingActive]).toEqual(['w3', false]);
    close('w3');
    expect([activeSessionId, waitingActive]).toEqual(['w1', false]);
    close('w1');
    expect([activeSessionId, waitingActive]).toEqual([null, true]);
  });

  it('closing the terminal behind the job board leaves the board up', () => {
    switchToSession('w2');
    setBoardActive(true);
    updateTabs();
    close('w2');
    expect([activeSessionId, waitingActive]).toEqual([null, false]);
    expect(agents.get('w3').termEl.style.display).toBe('none');
    // A reload does not look for the closed one.
    expect(localStorage.getItem('agent007-active-tab')).toBeNull();
  });

  it('a session the server closes behind the chat does not take it over', async () => {
    const { handleSessionRemoved } = await import('../public/modules/terminal.js');
    switchToSession('w2');
    showWaiting();
    handleSessionRemoved({ type: 'session-removed', sessionId: 'w2' });
    expect([activeSessionId, waitingActive]).toEqual([null, true]);
  });
});

describe('closeLanding', () => {
  it('stays unless the closing tab is in view; then right, left, or the chat', async () => {
    const { closeLanding } = await import('../public/modules/state.js');
    const tabs = ['a', 'b', 'c'];
    expect(closeLanding({ tabs, closing: 'b', active: 'b', chatActive: true })).toEqual({ to: 'stay' });
    expect(closeLanding({ tabs, closing: 'b', active: 'b', boardActive: true })).toEqual({ to: 'stay' });
    expect(closeLanding({ tabs, closing: 'c', active: 'a' })).toEqual({ to: 'stay' });
    expect(closeLanding({ tabs, closing: 'b', active: 'b' })).toEqual({ to: 'tab', id: 'c' });
    expect(closeLanding({ tabs, closing: 'c', active: 'c' })).toEqual({ to: 'tab', id: 'b' });
    expect(closeLanding({ tabs: ['a'], closing: 'a', active: 'a' })).toEqual({ to: 'chat' });
  });
});

describe('the thread', () => {
  beforeEach(() => showWaiting());

  it('puts the owner on the right and Agent007 on the left, in time order, text never as HTML, voice marked', () => {
    setChatMessages([
      { id: 'a', at: new Date().toISOString(), from: 'owner', via: 'app', text: '<b>hi</b>' },
      { id: 'b', at: new Date().toISOString(), from: 'agent007', text: 'Hello.' },
      { id: 'c', at: new Date().toISOString(), from: 'owner', via: 'telegram', voice: true, text: 'from the phone' },
    ]);
    renderWaiting();
    const rows = [...document.querySelectorAll('.chat-msg')];
    expect(rows.map(r => [r.classList.contains('mine'), r.querySelector('.chat-text').textContent])).toEqual([
      [true, '<b>hi</b>'], [false, 'Hello.'], [true, 'from the phone'],
    ]);
    expect(document.querySelector('.chat-text b')).toBeNull();
    expect(rows[2].querySelector('.chat-meta').textContent).toMatch(/^\(voice\) · Telegram · /);
    // A broadcast adds to the end.
    upsertChatMessage({ id: 'd', at: new Date().toISOString(), from: 'agent007', text: 'Got it.' });
    renderWaiting();
    expect(document.querySelector('.chat-msg:last-child .chat-text').textContent).toBe('Got it.');
  });

  it('shows a question with its choices, recommended first, and a tap answers it', () => {
    questions(open(1, { text: 'Buy?', choices: ['no', 'yes'], recommended: 'yes' }));
    const b = bubbleOf('w1');
    expect(b.querySelector('.waiting-card-n').textContent).toBe('Q1');
    const choices = [...b.querySelectorAll('.waiting-choice')];
    expect(choices.map(c => c.textContent)).toEqual(['yesrecommended', 'no']);
    choices[1].click();
    expect(send).toHaveBeenCalledWith({ type: 'waiting-answer', id: 'w1', answer: 'no' });
    // Held until the server answers: no double send.
    bubbleOf('w1').querySelector('.waiting-choice').click();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('collapses the buttons to "you answered" once answered, and keeps it as history', () => {
    questions({ ...open(1, { choices: ['yes', 'no'] }), status: 'answered', answer: 'yes', answeredVia: 'app' },
      { ...open(2), status: 'answered', answer: 'later', answeredVia: 'telegram' });
    expect(bubbleOf('w1').querySelector('.waiting-choice')).toBeNull();
    expect(bubbleOf('w1').querySelector('.chat-answered').textContent).toBe('you answered: yes');
    expect(bubbleOf('w2').querySelector('.chat-answered').textContent).toBe('you answered: later (on Telegram)');
  });

  it('shows a refused tap on the question, which stays open, and dismisses with Dismiss', () => {
    questions(open(5, { choices: ['yes', 'no'] }));
    send.mockReturnValueOnce(false);
    bubbleOf('w5').querySelector('.waiting-choice').click();
    expect(bubbleOf('w5').querySelector('.waiting-error').textContent).toMatch(/Not connected/);
    expect(bubbleOf('w5').querySelector('.waiting-choice').disabled).toBe(false);
    bubbleOf('w5').querySelector('.waiting-choice').click();
    handleWaitingError({ id: 'w5', error: 'Agent007 is not running' });
    expect(bubbleOf('w5').querySelector('.waiting-error').textContent).toBe('Agent007 is not running');
    bubbleOf('w5').querySelector('.waiting-dismiss').click();
    expect(send).toHaveBeenLastCalledWith({ type: 'waiting-dismiss', id: 'w5' });
  });
});

describe('the text box', () => {
  beforeEach(() => showWaiting());

  it('has the phone button between the mic and Send, and the call bar beside the row', () => {
    const row = document.getElementById('chat-compose-row');
    const ids = [...row.children].map(c => c.id);
    expect(ids.slice(-3)).toEqual(['chat-mic', 'chat-talk', 'chat-send']);
    expect(document.getElementById('talk-bar').nextElementSibling).toBe(row);
    expect(document.querySelector('.talk-bar:not(#chat-compose *)')).not.toBeNull();
  });

  it('sends on Enter, not on Shift+Enter, and empties only once the server took it', () => {
    type('hello', { shiftKey: true });
    expect(send).not.toHaveBeenCalled();
    type('  hello Agent007 ');
    expect(send).toHaveBeenCalledWith({ type: 'chat-send', nonce: expect.any(String), text: 'hello Agent007' });
    const { nonce } = send.mock.calls[0][0];
    expect(input().value).toBe('  hello Agent007 ');
    expect(document.getElementById('chat-send').disabled).toBe(true);
    handleChatSent({ nonce });
    expect(input().value).toBe('');
    expect(document.getElementById('chat-send').disabled).toBe(false);
  });

  it('keeps the text and says why when refused, and says when Agent007 is not running', () => {
    expect(input().placeholder).toBe('Start Agent007 to send');
    type('are you there?');
    handleChatSent({ nonce: send.mock.calls[0][0].nonce, error: 'Agent007 is not running; start it, then send again.' });
    expect(input().value).toBe('are you there?');
    expect(document.getElementById('chat-error').textContent).toBe('Agent007 is not running; start it, then send again.');
    agents.set('b', { isBillion: true });
    renderWaiting();
    expect(input().placeholder).toBe('Message Agent007, or /command to run one');
    // A phone's box is too narrow for the /command hint.
    const matchMedia = window.matchMedia;
    window.matchMedia = (q) => ({ matches: q === '(max-width: 700px)' });
    renderWaiting();
    expect(input().placeholder).toBe('Message Agent007');
    window.matchMedia = matchMedia;
    agents.delete('b');
  });

  it('counts a stopped Agent007 as not running', () => {
    agents.set('b', { isBillion: true, state: 'DISCONNECTED' });
    renderWaiting();
    expect(input().placeholder).toBe('Start Agent007 to send');
    agents.delete('b');
  });

  it('says above the box why Agent007 cannot talk, with the button past it', () => {
    const bar = () => document.getElementById('chat-notice');
    setBillionEnabled(true);
    renderWaiting();
    // Never started: Start.
    expect(bar().hidden).toBe(false);
    expect(bar().textContent).toBe('Agent007 is not running.Start Agent007');
    bar().querySelector('button').click();
    expect(send).toHaveBeenLastCalledWith({ type: 'billion-start' });
    // Its CLI missing: the reason, and still Start.
    agents.set('b', { isBillion: true, state: 'DISCONNECTED' });
    setBillionNotice('b', 'Agent007 runs on Claude Code, which is not installed.');
    expect(bar().textContent).toBe('Agent007 runs on Claude Code, which is not installed.Start Agent007');
    // Running but logged out: its terminal, where the sign-in is.
    agents.set('b', { isBillion: true, state: 'IDLE', termEl: document.createElement('div'), term: { scrollToBottom() {}, focus() {} } });
    setBillionNotice('b', 'Claude Code says it is not logged in.');
    expect(bar().querySelector('button').textContent).toBe("Open Agent007's terminal");
    bar().querySelector('button').click();
    // The Agent007 tab's Terminal pill, its one home.
    expect([activeSessionId, subTab(), billionTermOn]).toEqual(['b', 'terminal', true]);
    expect(document.body.dataset.view).toBe('terminal');
    setSubTab('chat');
    // Ready: gone.
    showWaiting();
    setBillionNotice('b', null);
    expect(bar().hidden).toBe(true);
    agents.delete('b');
    setBillionEnabled(undefined);
  });

  it('hides the empty thread line while a notice says Agent007 cannot hear', () => {
    const empty = () => document.querySelector('#waiting-list .waiting-empty');
    agents.set('b', { isBillion: true, state: 'IDLE' });
    renderWaiting();
    expect(empty().hidden).toBe(false);
    setBillionNotice('b', 'Claude Code says it is not logged in.');
    expect(empty().hidden).toBe(true);
    renderWaiting();
    expect(empty().hidden).toBe(true);
    setBillionNotice('b', null);
    expect(empty().hidden).toBe(false);
    agents.delete('b');
  });

  it('sends a plain message with questions open; only Reply makes it an answer, and × leaves it', () => {
    questions(open(1), open(2, { urgency: 'blocking', choices: ['yes', 'no'] }));
    expect(answerTarget()).toBeNull();
    expect(document.getElementById('chat-target').hidden).toBe(true);
    expect(input().placeholder).toBe('Start Agent007 to send');
    type('not about Q2');
    expect(send).toHaveBeenLastCalledWith({ type: 'chat-send', nonce: expect.any(String), text: 'not about Q2' });
    handleChatSent({ nonce: send.mock.calls.at(-1)[0].nonce });

    // Reply sits beside the choices, and alone on a question without them.
    expect([...bubbleOf('w1').querySelector('.chat-q-foot').children].map(c => c.textContent)).toEqual(['Reply', 'Dismiss']);
    bubbleOf('w2').querySelector('.chat-reply').click();
    expect(answerTarget().id).toBe('w2');
    expect(document.getElementById('chat-target').textContent).toMatch(/^Answers Q2: /);
    type('go ahead');
    expect(send).toHaveBeenLastCalledWith({ type: 'chat-send', nonce: expect.any(String), text: 'go ahead', answers: 'w2' });
    handleChatSent({ nonce: send.mock.calls.at(-1)[0].nonce });

    bubbleOf('w1').querySelector('.chat-reply').click();
    expect(answerTarget().id).toBe('w1');
    document.querySelector('.chat-target-x').click();
    expect(document.getElementById('chat-target').hidden).toBe(true);
    type('just chatting');
    expect(send).toHaveBeenLastCalledWith({ type: 'chat-send', nonce: expect.any(String), text: 'just chatting' });
    handleChatSent({ nonce: send.mock.calls.at(-1)[0].nonce });
  });

  it('drops the Reply once its question is answered elsewhere', () => {
    questions(open(1));
    bubbleOf('w1').querySelector('.chat-reply').click();
    questions({ ...open(1), status: 'answered', answer: 'yes', answeredVia: 'telegram', answeredAt: new Date().toISOString() });
    expect(answerTarget()).toBeNull();
    expect(document.getElementById('chat-target').hidden).toBe(true);
  });
});

describe('Undo', () => {
  beforeEach(() => showWaiting());
  const answered = (n, msAgo, via = 'app') => ({ ...open(n), status: 'answered', answer: 'yes', answeredVia: via, answeredAt: new Date(Date.now() - msAgo).toISOString() });

  it('shows for a minute after answering and reopens the question', () => {
    questions(answered(1, 10e3), answered(2, 61e3), answered(3, 5e3, 'terminal'));
    expect(bubbleOf('w2').querySelector('.chat-undo')).toBeNull();
    expect(bubbleOf('w3').querySelector('.chat-undo')).toBeNull();
    bubbleOf('w1').querySelector('.chat-undo').click();
    expect(send).toHaveBeenLastCalledWith({ type: 'waiting-reopen', id: 'w1' });
    expect(bubbleOf('w1').querySelector('.chat-undo').disabled).toBe(true);
    handleWaitingError({ id: 'w1', error: 'Agent007 is not running' });
    expect(bubbleOf('w1').querySelector('.waiting-error').textContent).toBe('Agent007 is not running');
    expect(bubbleOf('w1').querySelector('.chat-undo').disabled).toBe(false);
    // Reopened by the server: open again, with its Reply.
    questions(open(1));
    expect(bubbleOf('w1').querySelector('.waiting-error')).toBeNull();
    expect(bubbleOf('w1').querySelector('.chat-reply')).not.toBeNull();
  });

  it('goes when its minute is up', () => {
    vi.useFakeTimers();
    try {
      questions(answered(1, 0));
      expect(bubbleOf('w1').querySelector('.chat-undo')).not.toBeNull();
      vi.advanceTimersByTime(61e3);
      expect(bubbleOf('w1').querySelector('.chat-undo')).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe('the open questions chip', () => {
  beforeEach(() => { setQuestionsOpen(false, { focus: false }); localStorage.clear(); showWaiting(); });

  it('counts the open questions, "!" when one is blocking, and hides when none are open', () => {
    questions(open(1, { urgency: 'low' }), open(2), { ...open(3), status: 'answered', answer: 'a' });
    const strip = document.getElementById('chat-strip');
    expect([strip.hidden, strip.textContent, strip.classList.contains('blocking')]).toEqual([false, '2open questions', false]);
    expect(strip.querySelector('.chat-wide').textContent).toBe(' questions');   // a phone shows "2 open"
    questions(open(1), open(2, { urgency: 'blocking' }));
    expect([strip.textContent, strip.classList.contains('blocking')]).toEqual(['!2open questions', true]);
    expect(strip.getAttribute('aria-label')).toBe('2 open questions, blocking: show them by project');
    questions(open(1));
    expect(strip.textContent).toBe('1open question');
    questions({ ...open(7), status: 'answered', answer: 'a' });
    expect(strip.hidden).toBe(true);
    expect(strip.children.length).toBe(0);
  });

  it('is a button in the bar that opens and closes the panel, saying which', () => {
    document.body.innerHTML = '<div id="terminal-empty"></div><div id="job-board"></div><div id="waiting-board" style="display:none"><div id="billion-bar"><div id="billion-subtabs"></div><div id="billion-status"></div></div><div id="waiting-list"></div></div>';
    _resetComposer();
    showWaiting();
    questions(open(1), open(2), open(3));
    const strip = document.getElementById('chat-strip');
    expect(strip.closest('#billion-bar')).not.toBeNull();
    expect([strip.tagName, strip.type, strip.getAttribute('aria-controls'), strip.getAttribute('aria-expanded')]).toEqual(['BUTTON', 'button', 'chat-questions', 'false']);
    expect(strip.getAttribute('aria-label')).toBe('3 open questions: show them by project');
    strip.click();
    expect(document.getElementById('chat-questions').hidden).toBe(false);
    expect([strip.getAttribute('aria-expanded'), strip.getAttribute('aria-label')]).toEqual(['true', '3 open questions: hide them by project']);
    strip.click();
    expect(document.getElementById('chat-questions').hidden).toBe(true);
  });

  it('marks blocking with a bold "!", leaves normal plain, and dims low', () => {
    questions(open(1, { urgency: 'blocking' }), open(2, { urgency: 'normal' }), open(3, { urgency: 'low' }));
    const n = (id) => bubbleOf(id).querySelector('.waiting-card-n');
    expect(n('w1').textContent).toBe('! Q1');
    expect(n('w1').querySelector('b.waiting-urgent').textContent).toBe('!');
    expect(n('w1').title).toBe('blocking: a worker or merge is waiting');
    expect([n('w2').textContent, n('w2').title, n('w2').className]).toEqual(['Q2', '', 'waiting-card-n']);
    expect([n('w3').textContent, n('w3').title, n('w3').classList.contains('low')]).toEqual(['Q3', 'optional', true]);
  });
});

describe('read aloud and dictation in the tab', () => {
  // Kokoro and whisper.cpp on the server, the audio element and the voice
  // detector in the page: all stand-ins. spoken: each piece the page played.
  let spoken, audio, vadOpts, heard, voiceState;
  const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
  const texts = new WeakMap();
  const urls = new Map();
  class FakeAudio {
    constructor() { audio = this; this.paused = true; }
    set src(u) { this._src = u; }
    get src() { return this._src; }
    // The silent clip a tap plays to unlock the element is not speech.
    play() { this.paused = false; if (urls.get(this._src)) spoken.push(urls.get(this._src)); return Promise.resolve(); }
    pause() { this.paused = true; }
    end() { this.onended?.(); }
  }
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

  beforeEach(() => {
    spoken = [];
    heard = [];
    voiceState = { stt: 'whisper', tts: 'kokoro', voices: [{ id: 'af_heart', name: 'Heart' }], defaultVoice: 'af_heart', speeds: [1], defaultSpeed: 1 };
    localStorage.clear();
    window.Audio = FakeAudio;
    URL.createObjectURL = (blob) => { const u = `blob:${urls.size}`; urls.set(u, texts.get(blob) ?? ''); return u; };
    URL.revokeObjectURL = () => {};
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      if (url === '/api/voice') return json(voiceState);
      if (url === '/api/voice/speak') {
        if (!voiceState.tts) return json({ error: voiceState.ttsMissing, noTts: true }, 503);
        const blob = new Blob(['RIFF']);
        texts.set(blob, JSON.parse(init.body).text);
        return { ok: true, status: 200, blob: async () => blob };
      }
      if (url === '/api/voice/transcribe') return json(voiceState.stt ? { text: heard.shift() ?? '' } : { error: voiceState.sttMissing, noWhisper: true }, voiceState.stt ? 200 : 503);
      return json({});
    }));
    window.ort = {};
    window.vad = { MicVAD: { new: vi.fn(async (opts) => { vadOpts = opts; await opts.getStream(); return { start: vi.fn(async () => {}), pause: vi.fn(async () => {}), destroy: vi.fn(async () => {}) }; }) } };
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [] })) }, configurable: true });
    _resetReadAloud();
    // The composer is built on the first render; rebuild it with the stubs in place.
    document.body.innerHTML += '<span id="voice-status"></span>';
    showWaiting();
  });
  afterEach(() => { vi.unstubAllGlobals(); stopVoice(); });

  // The owner says something into the mic; whisper.cpp hears `words`.
  async function say(words) {
    heard.push(words);
    vadOpts.onSpeechEnd(new Float32Array(160));
    await flush();
  }

  const billion = (id, text) => ({ id, at: new Date().toISOString(), from: 'agent007', text });

  it('lays a reply\'s footer out in one row: Work details left, then Quote, the time and the speaker', () => {
    setChatMessages([
      { id: 'o1', at: new Date().toISOString(), from: 'owner', via: 'app', text: 'go' },
      { id: 'r1', at: new Date().toISOString(), from: 'agent007', replyTo: 'o1', text: 'Done.', workDetails: [{ text: 'Reading', at: new Date().toISOString(), kind: 'status' }] },
      billion('r2', 'No details here.'),
    ]);
    renderWaiting();
    const foot = document.querySelector('.chat-msg[data-id="r1"] .chat-foot');
    expect(foot.parentElement.lastElementChild).toBe(foot);
    expect([...foot.children].map(c => c.className)).toEqual(['chat-work-details', 'chat-foot-end']);
    expect([...foot.querySelector('.chat-foot-end').children].map(c => c.className)).toEqual(['chat-quote', 'chat-meta', 'chat-speak']);
    expect(foot.querySelector('summary').textContent).toBe('Work details (1 step)');
    // Without steps, only Quote, the time and the speaker, still on the right.
    const bare = document.querySelector('.chat-msg[data-id="r2"] .chat-foot');
    expect([...bare.children].map(c => c.className)).toEqual(['chat-foot-end']);
    // The owner's bubble keeps its plain time line.
    expect(document.querySelector('.chat-msg[data-id="o1"] .chat-foot')).toBeNull();
  });

  it('renders Agent007\'s words as markdown, safely, and the owner\'s as typed', () => {
    setChatMessages([
      { id: 'o1', at: new Date().toISOString(), from: 'owner', via: 'app', text: '**mine** <i>x</i>' },
      billion('b1', '**Merged** [PR](https://e.com/3) <img src=x onerror=alert(1)>'),
    ]);
    renderWaiting();
    const theirs = document.querySelector('.chat-msg[data-id="b1"] .chat-text');
    expect(theirs.querySelector('strong').textContent).toBe('Merged');
    expect([theirs.querySelector('a').target, theirs.querySelector('a').rel]).toEqual(['_blank', 'noopener noreferrer']);
    expect(theirs.querySelector('img')).toBeNull();
    const mine = document.querySelector('.chat-msg[data-id="o1"] .chat-text');
    expect([mine.textContent, mine.querySelector('strong, i')]).toEqual(['**mine** <i>x</i>', null]);
  });

  it('puts a speaker on Agent007\'s messages only, which reads it (Kokoro, on the server) and turns into Stop', async () => {
    setChatMessages([billion('m1', 'Merged **PR 3**: https://x.y/3'), { id: 'm2', at: new Date().toISOString(), from: 'owner', via: 'app', text: 'ok' }]);
    renderWaiting();
    const speakers = document.querySelectorAll('.chat-speak');
    expect(speakers.length).toBe(1);
    const btn = speakers[0];
    expect([btn.getAttribute('aria-label'), btn.getAttribute('aria-pressed')]).toEqual(['Read aloud', 'false']);
    btn.click();
    await flush();
    expect(spoken).toEqual(['Merged PR 3: link.']);
    expect(fetch).toHaveBeenCalledWith('/api/voice/speak', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'X-Agent007-Voice': '1' }) }));
    expect([btn.getAttribute('aria-label'), btn.getAttribute('aria-pressed'), btn.classList.contains('speaking')]).toEqual(['Stop reading', 'true', true]);
    btn.click();
    expect(speakingMessage()).toBeNull();
    expect(btn.getAttribute('aria-label')).toBe('Read aloud');
  });

  it('reads a question with its choices, the first piece short so the voice starts at once, each next piece fetched while one plays', async () => {
    questions(open(51, { choices: ['Not yet', 'Done'], recommended: 'Done', text: 'Is Q50 done? The release notes and the changelog both need it before we tag.' }));
    bubbleOf('w51').querySelector('.chat-speak').click();
    await flush();
    expect(spoken).toEqual(['Question 51. Is question 50 done?']);
    expect(fetch.mock.calls.filter(([u]) => u === '/api/voice/speak')).toHaveLength(2);   // the next, already asked for
    audio.end();
    await flush();
    expect(spoken).toEqual(['Question 51. Is question 50 done?', 'The release notes and the changelog both need it before we tag. Choices: Not yet, Done; recommended: Done.']);
  });

  it('without Kokoro on the server, a tap says so in one line with the setup command, and nothing plays', async () => {
    const line = 'Speaking needs the Kokoro voice model on the computer running Agent 007: run `agent007 start --voice` there.';
    voiceState = { stt: 'whisper', tts: null, ttsMissing: line };
    setChatMessages([billion('m1', 'Merged.')]);
    renderWaiting();
    document.querySelector('.chat-speak').click();
    await flush();
    expect(spoken).toEqual([]);
    expect(speakingMessage()).toBeNull();
    expect(document.querySelector('#talk-bar .talk-detail').textContent).toBe(line);
    // Turning on reading new messages aloud says the same, and stays off.
    document.getElementById('chat-autoread').click();
    await flush();
    expect(autoReadOn()).toBe(false);
    expect(spoken).toEqual([]);
  });

  it('reads new Agent007 messages aloud only with the header toggle on, and remembers it', async () => {
    const toggle = document.getElementById('chat-autoread');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    handleChatMessage(billion('m1', 'First.'));
    await flush();
    expect(spoken).toEqual([]);
    toggle.click();
    expect([toggle.getAttribute('aria-pressed'), localStorage.getItem('agent007-read-aloud')]).toEqual(['true', '1']);
    await flush();
    audio.end();                                    // the "Reading new messages aloud" confirmation
    await flush();
    handleChatMessage(billion('m2', 'Second.'));
    handleChatMessage({ id: 'm3', at: new Date().toISOString(), from: 'owner', via: 'app', text: 'mine' });
    handleChatMessage(billion('m2', 'Second, edited.'));   // not new
    await flush();
    expect(spoken).toEqual(['Reading new messages aloud.', 'Second.']);
  });

  it('after a reload, shows Resume reading instead of failing silently', async () => {
    localStorage.setItem('agent007-read-aloud', '1');
    renderWaiting();
    handleChatMessage(billion('m1', 'First.'));
    const resume = document.getElementById('chat-resume');
    expect([resume.hidden, resume.textContent]).toEqual([false, 'Resume reading (1 new)']);
    await flush();
    expect(spoken).toEqual([]);
    resume.click();
    await flush();
    expect(spoken).toEqual(['First.']);
    expect(resume.hidden).toBe(true);
  });

  it('leaving the tab stops reading', () => {
    setChatMessages([billion('m1', 'Long.')]);
    renderWaiting();
    document.querySelector('.chat-speak').click();
    hideWaiting();
    expect(speakingMessage()).toBeNull();
    stopReading();
  });

  it('the bar\'s speaker is the read-aloud switch itself: one tap on, one off, named, labelled and accent', () => {
    const toggle = document.getElementById('chat-autoread');
    expect(toggle.closest('#chat-head')).not.toBeNull();
    expect(document.querySelector('[popover]')).toBeNull();
    expect([toggle.type, toggle.querySelector('svg') !== null, toggle.querySelector('.chat-autoread-label').textContent]).toEqual(['button', true, 'Read aloud']);
    expect([toggle.getAttribute('aria-label'), toggle.title]).toEqual(['Read new messages aloud', 'Read new messages aloud']);
    expect([toggle.getAttribute('aria-pressed'), toggle.classList.contains('on')]).toEqual(['false', false]);
    toggle.click();
    expect([toggle.getAttribute('aria-pressed'), toggle.classList.contains('on'), localStorage.getItem('agent007-read-aloud')]).toEqual(['true', true, '1']);
    expect(toggle.getAttribute('aria-label')).toBe('Read new messages aloud');   // the name stays; aria-pressed carries the state
    toggle.click();
    expect([toggle.getAttribute('aria-pressed'), toggle.classList.contains('on'), localStorage.getItem('agent007-read-aloud')]).toEqual(['false', false, null]);
    // The voice is picked in Settings, not here.
    expect(document.querySelector('#waiting-board select')).toBeNull();
    // The word shows only where the bar has room.
    const css = readFileSync('public/style.css', 'utf8');
    expect(css).toMatch(/@container billion \(max-width: 720px\) \{\s*\.chat-autoread \{[^}]*\}\s*\.chat-autoread-label \{ display: none; \}/);
  });

  it('a tap on the speaker while something is read stops it and leaves reading off; the next tap turns it on', async () => {
    const toggle = document.getElementById('chat-autoread');
    const note = document.getElementById('chat-toast');
    expect(document.getElementById('chat-stop-reading')).toBeNull();   // no Stop in the bar
    // Off, with one message being read from its own speaker.
    setChatMessages([billion('m1', 'Long.')]);
    renderWaiting();
    document.querySelector('.chat-speak').click();
    expect(speakingMessage()).toBe('m1');
    toggle.click();
    expect([speakingMessage(), toggle.getAttribute('aria-pressed'), note.textContent]).toEqual([null, 'false', 'Read aloud: off']);
    expect(audio.paused).toBe(true);
    // On, and reading a new message as it arrives.
    toggle.click();
    expect([toggle.getAttribute('aria-pressed'), note.textContent]).toEqual(['true', 'Read aloud: on']);
    await flush();
    audio.end();                                    // the confirmation
    await flush();
    handleChatMessage(billion('m2', 'Second.'));
    expect(speakingMessage()).toBe('m2');
    toggle.click();
    expect([speakingMessage(), toggle.getAttribute('aria-pressed'), autoReadOn(), note.textContent]).toEqual([null, 'false', false, 'Read aloud: off']);
    toggle.click();
    expect([toggle.getAttribute('aria-pressed'), note.textContent]).toEqual(['true', 'Read aloud: on']);
  });

  it('each tap on the speaker says the new state in a toast, which goes after a moment', () => {
    vi.useFakeTimers();
    try {
      const note = document.getElementById('chat-toast');
      expect([note.hidden, note.getAttribute('role')]).toEqual([true, 'status']);
      renderWaiting();
      expect(note.hidden).toBe(true);   // a render alone says nothing
      document.getElementById('chat-autoread').click();
      expect([note.hidden, note.textContent]).toEqual([false, 'Read aloud: on']);
      vi.advanceTimersByTime(1000);
      document.getElementById('chat-autoread').click();
      expect([note.hidden, note.textContent]).toEqual([false, 'Read aloud: off']);
      vi.advanceTimersByTime(1500);
      expect(note.hidden).toBe(false);   // the second tap restarted the clock
      vi.advanceTimersByTime(400);
      expect(note.hidden).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('the box is not a login field to a password manager', () => {
    for (const id of ['chat-input']) {
      expect(document.getElementById(id).getAttribute('autocomplete'), id).toBe('off');
    }
  });

  it('the box, mic and Send share one control height token, the bar\'s controls another', () => {
    for (const id of ['chat-input', 'chat-mic', 'chat-send']) {
      expect(document.getElementById(id).classList.contains('chat-control'), id).toBe(true);
    }
    for (const id of ['chat-strip', 'chat-resume', 'chat-autoread']) {
      expect(document.getElementById(id).classList.contains('billion-bar-control'), id).toBe(true);
    }
    const css = readFileSync('public/style.css', 'utf8');
    expect(css).toMatch(/\.chat-control \{ min-height: var\(--chat-control-h\); \}/);
    expect(css).toMatch(/\.billion-bar-control \{ min-height: var\(--bar-control-h\); \}/);
    expect(css).toMatch(/\.chat-mic \{[^}]*width: var\(--chat-control-h\);/);
    // No rule anywhere, media queries included, gives one of them its own
    // height to drift from the token.
    const controls = /(#chat-input|\.chat-mic|\.waiting-send|\.chat-autoread|\.chat-resume|\.chat-strip)(?![-\w])/;
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => controls.test(sel));
    expect(rules.length).toBeGreaterThan(5);
    for (const [, sel, body] of rules) expect(body, sel.trim()).not.toMatch(/(^|[\s;])(min-|max-)?height:/);
    expect(css).toMatch(/\.chat-compose-row \{[^}]*gap: var\(--chat-gap\);/);
    expect(css).toMatch(/\.chat-head \{[^}]*gap: var\(--chat-gap\);/);
  });

  it('the mic beside the box dictates into it, each stretch of speech transcribed by whisper.cpp on the server, nothing sent', async () => {
    const mic = document.getElementById('chat-mic');
    expect(mic.getAttribute('aria-label')).toBe('Dictate a reply');
    input().value = 'Done';
    mic.click();
    await flush();
    expect(voiceTarget()).toBe('chat');
    expect([mic.getAttribute('aria-pressed'), mic.classList.contains('listening')]).toEqual(['true', true]);
    const live = document.getElementById('chat-voice');
    expect([live.style.display, live.textContent]).toEqual(['flex', 'Listening…']);
    await say('and merge it');
    const [, init] = fetch.mock.calls.find(([u]) => u === '/api/voice/transcribe');
    expect(init.headers).toMatchObject({ 'X-Agent007-Voice': '1', 'Content-Type': 'audio/wav' });
    expect(new TextDecoder().decode(new Uint8Array(init.body, 0, 4))).toBe('RIFF');
    expect(input().value).toBe('Done and merge it ');
    expect(send).not.toHaveBeenCalled();
    mic.click();
    expect([voiceTarget(), mic.getAttribute('aria-pressed'), live.style.display]).toEqual([null, 'false', 'none']);
  });

  it('dictated text answers the question the box is set to, like typed text', async () => {
    questions(open(3));
    replyToQuestion('w3');
    document.getElementById('chat-mic').click();
    await flush();
    await say('not yet');
    stopVoice();
    type(input().value);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'chat-send', text: 'not yet', answers: 'w3' }));
  });

  it('without whisper.cpp on the server, the mic says so in one line with the setup command and never opens', async () => {
    const line = 'Voice input needs whisper.cpp on the computer running Agent 007: run `agent007 start --voice` there.';
    voiceState = { stt: null, sttMissing: line, tts: 'kokoro' };
    const mic = document.getElementById('chat-mic');
    mic.click();
    await flush();
    expect(voiceTarget()).toBeNull();
    expect(mic.getAttribute('aria-pressed')).toBe('false');
    expect(window.vad.MicVAD.new).not.toHaveBeenCalled();
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    const live = document.getElementById('chat-voice');
    expect([live.style.display, live.textContent, live.classList.contains('error')]).toEqual(['flex', line, true]);
  });

  it('stops after a minute with nothing heard, and at the session cap', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      document.getElementById('chat-mic').click();
      await vi.advanceTimersByTimeAsync(10);
      expect(voiceTarget()).toBe('chat');
      await vi.advanceTimersByTimeAsync(60 * 1000);
      expect(voiceTarget()).toBeNull();
      expect(document.getElementById('chat-voice').textContent).toBe('Voice input paused — no speech detected');
    } finally { vi.useRealTimers(); }
  });

  it('the terminal\'s mic button is still wired up by setupVoice', () => {
    document.body.insertAdjacentHTML('beforeend', '<button id="btn-voice"></button>');
    setupVoice();
    expect(typeof document.getElementById('btn-voice').onclick).toBe('function');
  });

  it('a refused chat mic leaves the terminal\'s own stops working', async () => {
    agents.set('s1', { ownerId: null, state: 'IDLE', term: { focus() {} } });
    setActiveSession('s1');
    document.body.insertAdjacentHTML('beforeend', '<button id="btn-voice"></button><div id="voice-indicator"><span class="voice-indicator-text"></span></div>');
    setupVoice();
    document.getElementById('btn-voice').onclick();
    await flush();
    expect(voiceTarget()).toBe('terminal');
    setWaitingActive(false);                       // the chat mic is refused: no Agent007 tab
    document.getElementById('chat-mic').click();
    expect(voiceTarget()).toBeNull();              // pressing another mic stopped the terminal's
    stopVoice({ only: 'terminal' });
    setWaitingActive(true);
  });

  it('the terminal\'s stops leave the box\'s mic alone; leaving the tab stops it', async () => {
    document.getElementById('chat-mic').click();
    await flush();
    stopVoice({ only: 'terminal', notice: 'switched agents' });
    expect(voiceTarget()).toBe('chat');
    hideWaiting();
    expect(voiceTarget()).toBeNull();
  });

  it('switching to the Terminal pill stops the box\'s mic, the box being out of sight', async () => {
    document.getElementById('chat-mic').click();
    await flush();
    expect(voiceTarget()).toBe('chat');
    setSubTab('terminal');
    expect(voiceTarget()).toBeNull();
    setSubTab('chat');
  });
});

// Pasted, dropped or picked files: chips above the box, sent with the message.
describe('attachments', () => {
  beforeEach(() => {
    _resetComposer();
    agents.set('b1', { isBillion: true, state: 'WAITING', termEl: document.createElement('div') });
    showWaiting();
  });
  // Module state: a send an earlier test left in flight, or files it left attached.
  afterEach(() => _resetComposer());

  URL.createObjectURL ??= () => 'blob:x';
  URL.revokeObjectURL ??= () => {};
  const png = (name = 'image.png') => new File(['PNG'], name, { type: 'image/png' });
  const pdf = (name = 'notes.pdf', size = 3) => new File(['x'.repeat(size)], name, { type: 'application/pdf' });
  const chips = () => [...document.querySelectorAll('#chat-files .chat-file-chip')];
  const read = () => vi.waitFor(() => expect(document.getElementById('chat-send').disabled).toBe(false));
  const dataTransfer = (files) => ({ files, types: ['Files'], items: [], dropEffect: '' });
  const fire = (target, type, init) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(e, init);
    target.dispatchEvent(e);
    return e;
  };

  it("under the Terminal pill a pasted or dropped file is the terminal's, not the box's", () => {
    setSubTab('terminal');
    const e = fire(document.getElementById('waiting-board'), 'paste', { clipboardData: { files: [png()], items: [] } });
    expect(e.defaultPrevented).toBe(false);
    const drop = fire(document.getElementById('waiting-board'), 'drop', { dataTransfer: dataTransfer([pdf()]) });
    expect(drop.defaultPrevented).toBe(false);
    setSubTab('chat');
    expect(chips()).toHaveLength(0);
  });

  it('a pasted screenshot becomes a thumbnail chip, named so a second one does not replace it', async () => {
    // The terminal's paste handler (an upload to the selected agent) stays out of it.
    setupUpload();
    agents.set('a1', { name: 'Viper', repoPath: '/r', termEl: document.createElement('div') });
    setActiveSession('a1');
    const blob = png();
    const e = fire(input(), 'paste', { clipboardData: { files: [blob], items: [{ type: 'image/png', getAsFile: () => blob }] } });
    expect(e.defaultPrevented).toBe(true);
    await new Promise(r => setTimeout(r, 30));   // the upload would go once its FileReader is done
    expect(send).not.toHaveBeenCalled();
    expect(chips()).toHaveLength(1);
    expect(chips()[0].querySelector('img.chat-file-thumb').alt).toMatch(/^screenshot-\d+\.png$/);
  });

  it('a screenshot pasted into a review note is not uploaded to the agent on screen', () => {
    setupUpload();
    agents.set('a1', { name: 'Viper', repoPath: '/r', termEl: document.createElement('div') });
    setActiveSession('a1');
    const review = document.createElement('div');
    review.id = 'review';
    const note = review.appendChild(document.createElement('textarea'));
    document.body.append(review);
    const e = fire(note, 'paste', { clipboardData: { files: [png()], items: [{ type: 'image/png', getAsFile: png }] } });
    expect(e.defaultPrevented).toBe(false);
  });

  it('files dropped on the tab light it while dragged and become chips; the paperclip picks too', () => {
    const board = document.getElementById('waiting-board');
    fire(board, 'dragenter', { dataTransfer: dataTransfer([]) });
    expect(board.classList.contains('dropping')).toBe(true);
    const drop = fire(board, 'drop', { dataTransfer: dataTransfer([pdf('a.pdf'), pdf('b.pdf', 2048)]) });
    expect(drop.defaultPrevented).toBe(true);
    expect(board.classList.contains('dropping')).toBe(false);
    expect(chips().map(c => c.textContent)).toEqual(['a.pdf3 B×', 'b.pdf2 KB×']);

    const pick = document.getElementById('chat-attach-input');
    const click = vi.spyOn(pick, 'click').mockImplementation(() => {});
    document.getElementById('chat-attach').click();
    expect(click).toHaveBeenCalled();
    Object.defineProperty(pick, 'files', { value: [pdf('c.pdf')], configurable: true });
    pick.dispatchEvent(new Event('change'));
    expect(chips()).toHaveLength(3);
    chips()[0].querySelector('.chat-file-remove').click();
    expect(chips().map(c => c.querySelector('.chat-file-name').textContent)).toEqual(['b.pdf', 'c.pdf']);
  });

  it('refuses past the job-attachment limits with a line under the box', () => {
    const big = pdf('big.pdf');
    Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 });
    fire(document.getElementById('waiting-board'), 'drop', { dataTransfer: dataTransfer([big]) });
    expect(chips()).toHaveLength(0);
    expect(document.getElementById('chat-error').textContent).toBe('big.pdf is too large (max 10MB)');
  });

  it('sends files with no text, and clears the chips once the server took them', async () => {
    fire(document.getElementById('waiting-board'), 'drop', { dataTransfer: dataTransfer([pdf('a.pdf')]) });
    await vi.waitFor(() => {
      type('');
      expect(send).toHaveBeenCalledWith({ type: 'chat-send', nonce: expect.any(String), text: '', files: [{ name: 'a.pdf', type: 'application/pdf', data: btoa('xxx') }] });
    });
    handleChatSent({ nonce: send.mock.calls.at(-1)[0].nonce });
    expect(chips()).toHaveLength(0);
    await read();
  });

  it('shows the owner\'s files in the bubble: images open full size, others download', () => {
    setChatMessages([{ id: 'm1', at: new Date().toISOString(), from: 'owner', via: 'app', text: '', files: [
      { name: 'shot.png', size: 3, type: 'image/png' }, { name: 'notes.pdf', size: 2048, type: 'application/pdf' },
    ] }]);
    renderWaiting();
    const image = document.querySelector('.chat-msg .chat-file-image');
    expect([image.getAttribute('href'), image.target, image.querySelector('img').getAttribute('src')])
      .toEqual(['/api/chat/m1/files/shot.png', '_blank', '/api/chat/m1/files/shot.png']);
    const file = document.querySelector('.chat-msg a.chat-file-chip');
    expect([file.getAttribute('href'), file.download, file.textContent]).toEqual(['/api/chat/m1/files/notes.pdf', 'notes.pdf', 'notes.pdf2 KB']);
    expect(document.querySelector('.chat-msg .chat-text')).toBeNull();
  });
});

describe('the Open questions panel', () => {
  beforeEach(() => { localStorage.clear(); _reloadQuestionPrefs(); setQuestionsOpen(false, { focus: false }); showWaiting(); });
  const at = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600e3).toISOString();
  const panel = () => document.getElementById('chat-questions');
  const sections = () => [...panel().querySelectorAll('.chat-questions-group')].map(g => [
    g.querySelector('.chat-questions-name').textContent, g.querySelector('.chat-questions-count').textContent,
    [...g.querySelectorAll('.waiting-card-n')].map(n => n.textContent).join(' '),
  ]);
  const header = (name) => panel().querySelector(`.chat-questions-project[data-name="${name}"]`);
  // Sections start closed: tap each one open.
  const expand = () => {
    for (const name of questionGroups().map(g => g.name)) if (header(name).getAttribute('aria-expanded') === 'false') header(name).click();
  };
  const seed = () => questions(
    open(1, { project: 'finnamon', type: 'finance', at: at(30) }),
    open(2, { project: 'agent-007', type: 'engineering', at: at(2) }),
    open(3, { project: 'agent-007', type: 'engineering', urgency: 'blocking', at: at(1) }),
    open(4, { at: at(50), text: 'First line\nsecond line' }),   // no project: general; no type: other
    open(5, { project: 'finnamon', type: 'finance', urgency: 'low', at: at(60) }),
    open(6, { project: 'finnamon', type: 'outreach', at: at(40), choices: ['yes', 'no'], recommended: 'no' }),
    { ...open(7, { project: 'mirage', type: 'marketing' }), status: 'answered', answer: 'a' },
  );

  it('groups open questions by project: blocking first by their most urgent, then oldest; rows urgency then oldest', () => {
    seed();
    setQuestionsOpen(true);
    expand();
    expect(sections()).toEqual([
      ['agent-007', '2', '! Q3 Q2'],
      ['general', '1', 'Q4'],
      ['finnamon', '3', 'Q6 Q1 Q5'],
    ]);
    // Rows: the first line of the text and its age.
    const row = panel().querySelector('[data-q="w4"]');
    expect(row.querySelector('.chat-questions-text').textContent).toBe('First line');
    expect(row.querySelector('.chat-questions-age').textContent).toBe('2d');
    expect(panel().querySelector('[data-q="w3"] .chat-questions-age').textContent).toBe('1h');
    // A project with nothing open has no section; none at all, no panel.
    expect(questionGroups().map(g => g.name)).not.toContain('mirage');
    questions({ ...open(7), status: 'answered', answer: 'a' });
    expect(panel().hidden).toBe(true);
  });

  it('answers from a row: the choices (recommended first) and Reply, which arms the box', () => {
    seed();
    setQuestionsOpen(true);
    expand();
    const row = panel().querySelector('[data-q="w6"]');
    expect([...row.querySelectorAll('.waiting-choice')].map(b => b.firstChild.textContent)).toEqual(['no', 'yes']);
    row.querySelector('.waiting-choice').click();
    expect(send).toHaveBeenCalledWith({ type: 'waiting-answer', id: 'w6', answer: 'no' });
    panel().querySelector('[data-q="w2"] .chat-reply').click();
    expect(answerTarget().id).toBe('w2');
    expect(panel().hidden).toBe(false);   // the box sits below it on a desktop
    expect(document.activeElement).toBe(input());
  });

  it('tapping a row\'s text jumps to its bubble and closes the panel', () => {
    seed();
    setQuestionsOpen(true);
    expand();
    expect(document.getElementById('waiting-board').classList.contains('questions-open')).toBe(true);
    const scroll = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scroll;
    panel().querySelector('[data-q="w5"] .chat-questions-line').click();
    expect(panel().hidden).toBe(true);
    expect(document.getElementById('waiting-board').classList.contains('questions-open')).toBe(false);
    expect(scroll).toHaveBeenCalled();
    expect(bubbleOf('w5').classList.contains('flash')).toBe(true);
  });

  it('closes with × and with Esc, and remembers open or closed in this browser', () => {
    seed();
    setQuestionsOpen(true);
    expect(localStorage.getItem('agent007-questions-open')).toBe('1');
    expect(document.activeElement.id).toBe('chat-questions-close');
    document.getElementById('chat-questions-close').click();
    expect(panel().hidden).toBe(true);
    expect(localStorage.getItem('agent007-questions-open')).toBe('0');
    expect(document.activeElement.id).toBe('chat-strip');
    setQuestionsOpen(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel().hidden).toBe(true);
  });

  it('opens from the tab\'s badge, which still counts every open question', () => {
    seed();
    hideWaiting();
    updateTabs();
    const badge = document.querySelector('.waiting-tab .station-badge');
    expect(badge.textContent).toBe('6');
    badge.click();
    expect(waitingActive).toBe(true);
    expect(panel().hidden).toBe(false);
  });
  it('groups by type with the switch, which this browser remembers across a reload', () => {
    seed();
    setQuestionsOpen(true);
    const by = () => [...panel().querySelectorAll('.chat-questions-by button')].map(b => [b.textContent, b.getAttribute('aria-pressed')]);
    expect(by()).toEqual([['by project', 'true'], ['by type', 'false']]);
    panel().querySelectorAll('.chat-questions-by button')[1].click();
    expect(by()).toEqual([['by project', 'false'], ['by type', 'true']]);
    expect(localStorage.getItem('agent007-questions-by')).toBe('type');
    // The strip's label names the grouping.
    expect(document.getElementById('chat-strip').getAttribute('aria-label')).toBe('6 open questions, blocking: hide them by type');
    expand();
    // The same rows, regrouped; a question with no type is "other".
    expect(sections()).toEqual([
      ['engineering', '2', '! Q3 Q2'],
      ['other', '1', 'Q4'],
      ['outreach', '1', 'Q6'],
      ['finance', '2', 'Q1 Q5'],
    ]);
    _reloadQuestionPrefs();
    renderWaiting();
    expect(by()[1][1]).toBe('true');
    expect(questionGroups().map(g => g.name)).toEqual(['engineering', 'other', 'outreach', 'finance']);
    expect(questionGroups(undefined, 'project').map(g => g.name)).toEqual(['agent-007', 'general', 'finnamon']);
    // Anything else stored reads as by project.
    localStorage.setItem('agent007-questions-by', 'bogus');
    _reloadQuestionPrefs();
    renderWaiting();
    expect(by()[0][1]).toBe('true');
  });

  it('starts every section closed, with its count and a "!" when a blocking question is inside; a tap opens it, kept across a reload', () => {
    seed();
    setQuestionsOpen(true);
    expect(sections()).toEqual([['agent-007', '2', ''], ['general', '1', ''], ['finnamon', '3', '']]);
    expect(panel().querySelectorAll('.chat-questions-row')).toHaveLength(0);
    const urgent = (name) => !!header(name).querySelector('.chat-questions-urgent');
    expect([urgent('agent-007'), urgent('general'), urgent('finnamon')]).toEqual([true, false, false]);
    // The "!" is hidden from screen readers; the header's name says it.
    expect(['agent-007', 'finnamon'].map(name => header(name).getAttribute('aria-label'))).toEqual(['agent-007, 2 open, blocking', 'finnamon, 3 open']);
    expect(header('agent-007').tagName).toBe('BUTTON');
    // A heading wraps the button; the button controls the body, hidden while closed.
    expect(header('agent-007').parentElement.tagName).toBe('H3');
    const body = () => document.getElementById(header('finnamon').getAttribute('aria-controls'));
    expect(body().hidden).toBe(true);
    expect(header('agent-007').getAttribute('aria-expanded')).toBe('false');
    header('finnamon').click();
    expect(header('finnamon').getAttribute('aria-expanded')).toBe('true');
    expect(body().hidden).toBe(false);
    expect(document.activeElement).toBe(header('finnamon'));
    expect(sections()[2]).toEqual(['finnamon', '3', 'Q6 Q1 Q5']);
    expect(localStorage.getItem('agent007-questions-section:project:finnamon')).toBe('1');
    // A refresh: the same sections open and closed.
    _reloadQuestionPrefs();
    showWaiting();
    expect(sections().map(g => g[2])).toEqual(['', '', 'Q6 Q1 Q5']);
    // Kept per grouping: by type, finance starts closed.
    setGroupBy('type');
    expect(panel().querySelectorAll('.chat-questions-row')).toHaveLength(0);
    setGroupBy('project');
    header('finnamon').click();
    expect(sections()[2]).toEqual(['finnamon', '3', '']);
    expect(localStorage.getItem('agent007-questions-section:project:finnamon')).toBe('0');
  });
});

describe('Telegram in the Agent007 tab', () => {
  beforeEach(() => { setWaitingActive(true); setTelegramState({ offers: [] }); });

  it('names the group member who answered, and who wrote a Telegram message', () => {
    const q = { id: 'w1', n: 1, urgency: 'normal', status: 'answered', answer: 'Merge', answeredVia: 'telegram', answeredBy: 'Alice', answeredAt: new Date(0).toISOString() };
    setChatMessages([
      { id: 'm1', at: new Date().toISOString(), from: 'agent007', text: 'Merge?', q },
      { id: 'm2', at: new Date().toISOString(), from: 'owner', via: 'telegram', name: 'Alice', text: 'done' },
    ]);
    renderWaiting();
    expect(bubbleOf('w1').querySelector('.chat-answered').textContent).toBe('Alice answered: Merge (on Telegram)');
    expect(document.querySelector('.chat-msg[data-id="m2"] .chat-meta').textContent).toMatch(/^Alice on Telegram · /);
  });

  it('offers a chat with "Use this chat" and Dismiss, then says it is connected', () => {
    renderWaiting();
    setTelegramState({ type: 'telegram-state', on: true, connected: false, offers: [{ chatId: '-5', name: 'Team' }] });
    const bar = document.getElementById('chat-telegram');
    expect(bar.hidden).toBe(false);
    expect(bar.textContent).toContain('Telegram: a message from Team (chat -5). Use it for Agent007?');
    [...bar.querySelectorAll('button')].find(b => b.textContent === 'Use this chat').click();
    expect(send).toHaveBeenCalledWith({ type: 'telegram-use', chatId: '-5' });
    [...bar.querySelectorAll('button')].find(b => b.textContent === 'Dismiss').click();
    expect(send).toHaveBeenCalledWith({ type: 'telegram-dismiss', chatId: '-5' });
    setTelegramState({ type: 'telegram-state', on: true, connected: true, connectedTo: 'Team', offers: [] });
    expect(bar.textContent).toBe('Telegram connected: Team');
  });
});

describe('Telegram in Settings', async () => {
  const { renderTelegramSettings } = await import('../public/modules/settings.js');
  beforeEach(() => { document.body.innerHTML = '<div id="telegram-settings" hidden></div>'; });
  const box = () => document.getElementById('telegram-settings');

  it('names the connected chat, and Change forgets it', () => {
    renderTelegramSettings({ on: true, connected: true, chat: { chatId: '-5', name: 'Team', fromEnv: false } });
    expect(box().hidden).toBe(false);
    expect(box().querySelector('.settings-telegram').textContent).toBe('Team');
    expect(box().querySelector('.info-tip').textContent).toContain('Chat -5.');
    [...box().querySelectorAll('button')].find(b => b.textContent === 'Change').click();
    expect(send).toHaveBeenCalledWith({ type: 'telegram-forget' });
  });

  it('has no Change for a chat set by TELEGRAM_CHAT_ID, and gives the steps when none is connected', () => {
    renderTelegramSettings({ on: true, connected: true, chat: { chatId: '42', name: '', fromEnv: true } });
    expect(box().querySelector('.settings-telegram').textContent).toBe('Chat 42');
    expect(box().querySelector('.info-tip').textContent).toBe('Chat 42, set by TELEGRAM_CHAT_ID.');
    expect(box().querySelector('.settings-refresh')).toBeNull();
    renderTelegramSettings({ on: true, connected: false, offers: [] });
    expect(box().querySelector('.settings-telegram').textContent).toBe('Not connected');
    expect(box().querySelector('.info-tip').textContent).toContain('Press "Use this chat" in the Agent007 tab');
    renderTelegramSettings({ on: false });
    expect(box().querySelector('.settings-telegram').textContent).toBe('Off');
    expect(box().querySelector('.info-tip').textContent).toContain('TELEGRAM_BOT_TOKEN');
  });
});

// Quote on any bubble: "re: “…”" over the box, sent as quotes: <id>, and the
// sent bubble's re: line that leads back to the quoted one.
describe('quoting a message', () => {
  const at = new Date().toISOString();
  const thread = [
    { id: 'm1', at, from: 'owner', via: 'app', text: 'Is the nightly backup for the garden-planner repo fixed?' },
    { id: 'm2', at, from: 'agent007', replyTo: 'm1', text: `Yes: the **build box** ran out of disk.\n\n${'Cleared old artifacts. '.repeat(10)}` },
    { id: 'm3', at, from: 'agent007', notice: true, text: 'Agent 007 was updated.' },
    { id: 'm4', at, from: 'owner', via: 'app', text: 'gone', cancelled: true },
  ];
  const quoteOf = (id) => document.querySelector(`.chat-msg[data-id="${id}"] .chat-quote`);
  const chip = () => document.getElementById('chat-target');
  beforeEach(() => {
    showWaiting();
    setChatMessages(thread.map(m => ({ ...m })));
    renderWaiting();
  });
  afterEach(() => _resetComposer());

  it('puts a quiet Quote on every bubble, in its one footer row, and none on a cancelled one', () => {
    expect(quoteOf('m1').parentElement.className).toBe('chat-own-foot');
    expect([...quoteOf('m1').parentElement.children].map(c => c.className)).toEqual(['chat-quote', 'chat-meta']);
    expect(quoteOf('m2').parentElement.className).toBe('chat-foot-end');
    expect(quoteOf('m3')).not.toBeNull();
    expect(quoteOf('m4')).toBeNull();
    expect(quoteOf('m2').tagName).toBe('BUTTON');
    expect(quoteOf('m2').getAttribute('aria-label')).toMatch(/^Quote Agent007's message: Yes: the build box/);
  });

  it('shows the chip with the first 120 characters, focuses the box, and × drops it', () => {
    quoteOf('m2').click();
    expect(chip().hidden).toBe(false);
    const words = chip().querySelector('.chat-target-text').textContent;
    expect(chip().textContent).toMatch(/^re: “Yes: the build box ran out of disk\. Cleared/);
    expect(words.endsWith('…”')).toBe(true);
    expect(words.length).toBe(120 + 3);
    expect(document.activeElement).toBe(input());
    chip().querySelector('.chat-target-x').click();
    expect(chip().hidden).toBe(true);
    type('no quote now');
    expect(send).toHaveBeenLastCalledWith({ type: 'chat-send', nonce: expect.any(String), text: 'no quote now' });
  });

  it('sends what it quotes, and the box is clear of it once the server took the message', () => {
    quoteOf('m1').click();
    quoteOf('m2').click();   // another quote replaces the first
    type('and the other box?');
    expect(send).toHaveBeenLastCalledWith({ type: 'chat-send', nonce: expect.any(String), text: 'and the other box?', quotes: 'm2' });
    handleChatSent({ nonce: send.mock.calls.at(-1)[0].nonce });
    expect(chip().hidden).toBe(true);
    type('plain');
    expect(send.mock.calls.at(-1)[0]).not.toHaveProperty('quotes');
  });

  it('answering a question and quoting are one at a time: picking one drops the other', () => {
    const q = open(1);
    setWaitingItems([q]);
    setChatMessages([...thread.map(m => ({ ...m })), qMsg(q)]);
    renderWaiting();
    quoteOf('m2').click();
    bubbleOf('w1').querySelector('.chat-reply').click();
    expect(chip().textContent).toMatch(/^Answers Q1: /);
    type('yes');
    expect(send).toHaveBeenLastCalledWith({ type: 'chat-send', nonce: expect.any(String), text: 'yes', answers: 'w1' });
    handleChatSent({ nonce: send.mock.calls.at(-1)[0].nonce });
    bubbleOf('w1').querySelector('.chat-reply').click();
    quoteOf('m1').click();
    expect(answerTarget()).toBeNull();
    expect(chip().textContent).toMatch(/^re: “Is the nightly/);
    type('this one');
    expect(send).toHaveBeenLastCalledWith({ type: 'chat-send', nonce: expect.any(String), text: 'this one', quotes: 'm1' });
  });

  it('keeps a quote picked while the last message was still sending', () => {
    quoteOf('m1').click();
    type('first');
    const { nonce } = send.mock.calls.at(-1)[0];
    quoteOf('m2').click();
    handleChatSent({ nonce });
    expect(chip().textContent).toMatch(/^re: “Yes: the build box/);
  });

  it('says a slash command with a quote goes as a message', () => {
    quoteOf('m2').click();
    input().value = '/compact';
    input().dispatchEvent(new Event('input'));
    const hint = document.getElementById('chat-slash-hint');
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toMatch(/as a message with the quote/);
    chip().querySelector('.chat-target-x').click();
    expect(hint.textContent).toMatch(/^Runs in Agent007's terminal/);
  });

  it('shows the sent message\'s re: line, which scrolls to and flashes the quoted bubble while it is there', () => {
    handleChatMessage({ id: 'm5', at, from: 'owner', via: 'app', text: 'and the other box?', quotes: 'm2', quoted: 'Yes: the build box ran out of disk.' });
    const line = document.querySelector('.chat-msg[data-id="m5"] .chat-re-line');
    expect(line.textContent).toBe('re: “Yes: the build box ran out of disk.”');
    expect(line.tagName).toBe('BUTTON');
    const target = document.querySelector('.chat-msg[data-id="m2"]');
    target.scrollIntoView = vi.fn();
    line.click();
    expect(target.scrollIntoView).toHaveBeenCalled();
    expect(target.classList.contains('flash')).toBe(true);
    // The quoted message has left the thread: the words stay, as a plain line.
    setChatMessages(chatAfter(['m2']));
    renderWaiting();
    const still = document.querySelector('.chat-msg[data-id="m5"] .chat-re-line');
    expect(still.tagName).toBe('SPAN');
    expect(still.textContent).toBe('re: “Yes: the build box ran out of disk.”');
  });
});

function chatAfter(dropped) {
  return [...document.querySelectorAll('#waiting-list .chat-msg[data-id]')].map(row => row.dataset.id)
    .filter(id => !dropped.includes(id))
    .map(id => ({ id, at: new Date().toISOString(), from: id === 'm5' ? 'owner' : 'agent007', text: id, ...(id === 'm5' ? { quotes: 'm2', quoted: 'Yes: the build box ran out of disk.' } : {}) }));
}
