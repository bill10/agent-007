// @vitest-environment happy-dom
// The top bar's My Agent and Job Board: two toggles, each pressed only while its
// own view is on screen. Over the office both views are in one panel, which can
// be shut with either still its view. The page's own markup, wired as app.js wires it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

const state = await import('../public/modules/state.js');
const { agents, jobs, setActiveSession, setBillionEnabled, setBoardActive, setBoardBehind, setView, setWaitingActive } = state;
const { updateTabs, setOnViewSwitch, switchToSession, removeSession } = await import('../public/modules/terminal.js');
const { setupJobBoard } = await import('../public/modules/jobs.js');
const { closeDiffViewer } = await import('../public/modules/explorer.js');
const { showWaiting } = await import('../public/modules/waiting.js');
const { setRoomState, officeViewSwitched, walkTo } = await import('../public/modules/office-room.js');

const html = readFileSync(join(__dirname, '..', 'public', 'index.html'), 'utf8');
const BODY = html.slice(html.indexOf('<body'), html.indexOf('</body>')).replace(/^<body[^>]*>/, '').replace(/<script[\s\S]*?<\/script>/g, '');

const member = (id, name) => ({ id, name, seat: 0, character: 1, online: true, lastSeen: null, status: { line: 'Idle', by: 'server', state: 'idle', workers: 0, at: null } });
const office = (extra = {}) => ({ type: 'office-state', joined: true, connection: 'online', you: 'me', name: 'Sam', members: [member('me', 'Sam'), member('b', 'Mara')], ...extra });
const gone = { type: 'office-state', joined: false, connection: 'off', members: [] };
const $ = (id) => document.getElementById(id);
const pressed = () => $('btn-job-board').getAttribute('aria-pressed');
const lit = () => ['btn-my-agent', 'btn-job-board'].filter(id => $(id)?.getAttribute('aria-pressed') === 'true').join();
const panelOut = () => document.body.classList.contains('office-panel-open');
const key = (k) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
// What the panel holds, out or not: the board, the chat, or an agent's terminal by name.
const view = () => [
  ...[['job-board', 'board'], ['waiting-board', 'chat']].filter(([id]) => $(id).style.display === 'flex').map(([, name]) => name),
  ...[...agents.values()].filter(a => a.termEl.style.display === 'block').map(a => a.name),
].join();
const addAgent = (id, name) => {
  const termEl = document.createElement('div');
  termEl.style.display = 'none';
  $('terminal-viewport').append(termEl);
  agents.set(id, { name, state: 'IDLE', color: '#888', conflicts: [], termEl, term: { scrollToBottom() {}, focus: vi.fn(), dispose() {} } });
};
const openDiff = () => { $('diff-viewer').style.display = 'flex'; document.body.classList.add('diff-open'); setView('terminal'); };
const width = (w) => { window.innerWidth = w; window.dispatchEvent(new Event('resize')); };

beforeEach(() => {
  document.body.className = '';
  document.body.innerHTML = BODY;
  document.body.dataset.view = 'terminal';
  localStorage.clear();
  agents.clear();
  jobs.clear();
  setBoardActive(false);
  setBoardBehind({ chat: false, view: 'terminal' });
  setActiveSession(null);
  setWaitingActive(false);
  window.innerWidth = 1440;
  window.matchMedia = () => ({ matches: true, addEventListener() {} });     // reduced motion: a walk arrives at once
  globalThis.fetch = vi.fn(async () => ({ json: async () => ({ ok: true }) }));
  window._onBoardVisibilityChanged = () => updateTabs();
  setOnViewSwitch(() => { closeDiffViewer({ back: false }); officeViewSwitched(); });
  setupJobBoard();
  updateTabs();
});
afterEach(() => {
  setRoomState(gone);
  setOnViewSwitch(() => {});
  delete window._onBoardVisibilityChanged;
  delete window.matchMedia;
});

describe('the Job Board button over the office', () => {
  const openBoard = () => {
    setRoomState(office());
    $('btn-job-board').click();
    expect(panelOut()).toBe(true);
    expect(pressed()).toBe('true');
  };

  it.each([
    ['the ×', () => $('office-panel-close').click()],
    ['Esc', () => key('Escape')],
    ['the button itself', () => $('btn-job-board').click()],
    ["a teammate's page", () => walkTo('b')],
  ])('is not pressed once %s has closed the panel, and is again when the panel is back on the board', (_, close) => {
    openBoard();
    close();
    expect(panelOut()).toBe(false);
    expect(pressed()).toBe('false');
    expect(state.boardActive).toBe(true);                // still the panel's view
    expect($('job-board').style.display).toBe('flex');
    updateTabs();                                        // a later redraw does not light it
    expect(pressed()).toBe('false');
    $('btn-job-board').click();
    expect(panelOut()).toBe(true);
    expect(pressed()).toBe('true');
  });

  it('a page loaded with the panel shut, or out', () => {
    setBoardActive(true);
    updateTabs();
    setRoomState(office());
    expect(pressed()).toBe('false');
    setRoomState(gone);
    localStorage.setItem('agent007-office-panel', '1');
    setRoomState(office());
    expect(pressed()).toBe('true');
  });

  it('is pressed again on leaving the office, where the board is simply on screen', () => {
    openBoard();
    $('office-panel-close').click();
    setRoomState(gone);
    expect(pressed()).toBe('true');
  });

  it('on a phone is pressed in the Agents view only, and follows the window across the phone width', () => {
    window.innerWidth = 390;
    setRoomState(office());
    $('btn-job-board').click();
    expect(pressed()).toBe('true');
    for (const view of ['office', 'files']) {
      setView(view);
      expect(pressed(), view).toBe('false');
    }
    setView('terminal');
    expect(pressed()).toBe('true');
    width(1440);                                         // the panel is shut at this width
    expect(panelOut()).toBe(false);
    expect(pressed()).toBe('false');
    width(390);
    expect(pressed()).toBe('true');
  });

  it('is not pressed while a diff covers the panel in a narrow window', () => {
    openBoard();
    document.body.classList.add('diff-open');
    width(800);
    expect(pressed()).toBe('false');
    width(1440);                                         // beside the panel here
    expect(pressed()).toBe('true');
  });
});

describe('My Agent and Job Board over the office: two toggles on one panel', () => {
  const mine = () => $('btn-my-agent').click(), board = () => $('btn-job-board').click();
  beforeEach(() => {
    addAgent('a1', 'Wren');
    addAgent('a2', 'Ivo');
    showWaiting();
    switchToSession('a1');
    setRoomState(office());
  });
  const shut = () => { expect(panelOut()).toBe(false); expect(lit()).toBe(''); };
  const shows = (what) => {
    expect(panelOut()).toBe(true);
    expect(view()).toBe(what);
    expect(lit()).toBe(what === 'board' ? 'btn-job-board' : 'btn-my-agent');
  };

  it('are named alike', () => {
    expect($('btn-my-agent').textContent).toBe('My Agent');
    expect($('btn-job-board').querySelector('.topbar-btn-label').textContent).toBe('Job Board');
  });

  it('each opens its own view and closes it again', () => {
    shut();
    mine(); shows('Wren');
    mine(); shut();
    board(); shows('board');
    board(); shut();
    board(); shows('board');
  });

  it.each([
    ['the ×', () => $('office-panel-close').click()],
    ['Esc', () => key('Escape')],
    ['the Job Board button', () => board()],
  ])('My Agent, Job Board, closed with %s, My Agent again: my agent, not the board', (_, close) => {
    mine(); board(); shows('board');
    close(); shut();
    mine(); shows('Wren');
    mine(); shut();
    board(); shows('board');
  });

  it('either one switches the view in one press, without shutting the panel between', () => {
    const away = vi.fn();
    document.addEventListener('office-panel-away', away);
    mine();
    board(); shows('board');
    mine(); shows('Wren');
    board(); shows('board');
    document.removeEventListener('office-panel-away', away);
    expect(away).not.toHaveBeenCalled();
    expect(localStorage.getItem('agent007-office-panel')).toBe('1');
  });

  it('My Agent is the chat when that was open last, though a terminal was before it', () => {
    showWaiting();
    board(); shows('board');
    board(); shut();
    mine(); shows('chat');
  });

  it('My Agent lands on another tab, or the chat, when the one last looked at has gone', () => {
    vi.stubGlobal('confirm', () => true);
    board();
    removeSession('a1');
    shows('board');
    mine(); shows('Ivo');
    board();
    removeSession('a2');
    mine(); shows('chat');
    vi.unstubAllGlobals();
  });

  it("my own desk opens the panel on my agent, not the board it was shut on; walking away shuts it", () => {
    board(); board(); shut();
    walkTo('me'); shows('Wren');
    key('ArrowDown'); shut();
  });

  it('a panel that my own desk opened stays once a button has switched it', () => {
    walkTo('me'); shows('Wren');
    board(); shows('board');
    key('ArrowDown'); shows('board');
  });

  it("either button puts a teammate's panel away", () => {
    for (const [press, what] of [[board, 'board'], [mine, 'Wren']]) {
      walkTo('b');
      expect(document.body.classList.contains('office-visit-open')).toBe(true);
      shut();
      press(); shows(what);
      expect(document.body.classList.contains('office-visit-open')).toBe(false);
    }
  });

  it('closing gives the keyboard back to the button whose view it was', () => {
    for (const [id, press] of [['btn-my-agent', mine], ['btn-job-board', board]]) {
      press();
      $('office-panel-close').focus();
      $('office-panel-close').click();
      expect(document.activeElement.id).toBe(id);
    }
  });

  it('switching leaves the keyboard on the button', async () => {
    board();
    $('btn-my-agent').focus();
    mine();
    await new Promise(r => setTimeout(r, 50));
    expect(agents.get('a1').term.focus).not.toHaveBeenCalled();
    expect(document.activeElement.id).toBe('btn-my-agent');
  });

  it.each([['my agent', mine, 'Wren'], ['the board', board, 'board']])('in a narrow window, %s behind a diff is brought up, not closed', (_, press, what) => {
    press(); shows(what);
    width(800);
    openDiff();
    expect(lit()).toBe('');
    press(); shows(what);
    expect(document.body.classList.contains('diff-open')).toBe(false);
    press(); shut();
  });

  it('in a wide window a diff stands beside the panel, so a button shuts the panel and leaves the diff', () => {
    mine();
    openDiff();
    shows('Wren');
    mine(); shut();
    mine(); shows('Wren');
    board();
    openDiff();
    shows('board');
    board(); shut();
    expect(document.body.classList.contains('diff-open')).toBe(true);
  });
});

describe.each([['over the office', true], ['with no office', false]])('a phone, %s', (_, inOffice) => {
  const at = () => document.body.dataset.view;
  beforeEach(() => {
    addAgent('a1', 'Wren');
    window.innerWidth = 390;
    switchToSession('a1');
    if (inOffice) setRoomState(office());
  });

  it.each(inOffice ? ['office', 'files', 'terminal'] : ['files', 'terminal'])('a second press goes back to the view it was opened from: %s', (from) => {
    setView(from);
    $('btn-job-board').click();
    expect([at(), view(), pressed()]).toEqual(['terminal', 'board', 'true']);
    $('btn-job-board').click();
    expect([at(), view(), pressed()]).toEqual([from, 'Wren', 'false']);
  });

  it('the board left for another view comes up again, and then goes back there', () => {
    $('btn-job-board').click();
    setView('files');
    expect(pressed()).toBe('false');
    $('btn-job-board').click();
    expect([at(), view(), pressed()]).toEqual(['terminal', 'board', 'true']);
    $('btn-job-board').click();
    expect(at()).toBe('files');
  });

  it('a diff over the board: the button brings the board up', () => {
    $('btn-job-board').click();
    openDiff();
    expect(pressed()).toBe('false');
    $('btn-job-board').click();
    expect([at(), view(), pressed()]).toEqual(['terminal', 'board', 'true']);
    expect(document.body.classList.contains('diff-open')).toBe(false);
    $('btn-job-board').click();
    expect([at(), view(), pressed()]).toEqual(['terminal', 'Wren', 'false']);
  });
});

it('a phone that left the office meanwhile does not go back to it', () => {
  window.innerWidth = 390;
  setRoomState(office());
  setView('office');
  $('btn-job-board').click();
  setRoomState(gone);
  $('btn-job-board').click();
  expect([document.body.dataset.view, pressed()]).toEqual(['terminal', 'false']);
});

it('a phone: my own desk shows my agent, not the board', () => {
  addAgent('a1', 'Wren');
  window.innerWidth = 390;
  switchToSession('a1');
  setRoomState(office());
  $('btn-job-board').click();
  setView('office');
  walkTo('me');
  expect([document.body.dataset.view, view()]).toEqual(['terminal', 'Wren']);
});

it.each([['an agent', 'Wren'], ['the chat', 'chat']])('with no office, a second press goes back to %s', (_, was) => {
  addAgent('a1', 'Wren');
  switchToSession('a1');
  if (was === 'chat') showWaiting();
  for (let i = 0; i < 2; i++) {
    $('btn-job-board').click();
    expect([view(), pressed()]).toEqual(['board', 'true']);
    $('btn-job-board').click();
    expect([view(), pressed()]).toEqual([was, 'false']);
  }
});

describe('Agent007 off and no agent running: there is no chat to go back to', () => {
  const empty = () => $('terminal-empty').style.display !== 'none';
  beforeEach(() => { setBillionEnabled(false); showWaiting(); });      // the page opens on the board
  afterEach(() => setBillionEnabled(undefined));

  it('with no office, a second press leaves the board for the empty page', () => {
    expect([view(), pressed()]).toEqual(['board', 'true']);
    $('btn-job-board').click();
    expect([view(), empty(), pressed()]).toEqual(['', true, 'false']);
    $('btn-job-board').click();
    expect([view(), empty(), pressed()]).toEqual(['board', false, 'true']);
  });

  it('over the office, My Agent and my own desk show the empty page, not the board, and My Agent closes it', () => {
    setRoomState(office());
    for (const open of [() => $('btn-my-agent').click(), () => walkTo('me')]) {
      $('btn-job-board').click();
      $('btn-job-board').click();
      open();
      expect([panelOut(), view(), empty(), lit()]).toEqual([true, '', true, 'btn-my-agent']);
      $('btn-my-agent').click();
      expect([panelOut(), lit()]).toEqual([false, '']);
    }
  });
});

it('the classic layout: pressed while the board is the view, on a phone in the Agents view only', () => {
  expect(pressed()).toBe('false');
  $('btn-job-board').click();
  expect(pressed()).toBe('true');
  width(390);
  expect(pressed()).toBe('true');
  setView('files');
  expect(pressed()).toBe('false');
  width(1440);
  expect(pressed()).toBe('true');
  setBoardActive(false);
  updateTabs();
  expect(pressed()).toBe('false');
});
