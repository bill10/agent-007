// @vitest-environment happy-dom
// The top bar's Job Board button is pressed only while the board is on screen:
// over the office the board is in a panel that can be shut with the board still
// its view. The page's own markup, wired as app.js wires it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

const state = await import('../public/modules/state.js');
const { agents, jobs, setBoardActive, setView } = state;
const { updateTabs, setOnViewSwitch } = await import('../public/modules/terminal.js');
const { setupJobBoard } = await import('../public/modules/jobs.js');
const { setRoomState, officeViewSwitched, walkTo } = await import('../public/modules/office-room.js');

const html = readFileSync(join(__dirname, '..', 'public', 'index.html'), 'utf8');
const BODY = html.slice(html.indexOf('<body'), html.indexOf('</body>')).replace(/^<body[^>]*>/, '').replace(/<script[\s\S]*?<\/script>/g, '');

const member = (id, name) => ({ id, name, seat: 0, character: 1, online: true, lastSeen: null, status: { line: 'Idle', by: 'server', state: 'idle', workers: 0, at: null } });
const office = (extra = {}) => ({ type: 'office-state', joined: true, connection: 'online', you: 'me', name: 'Sam', members: [member('me', 'Sam'), member('b', 'Mara')], ...extra });
const gone = { type: 'office-state', joined: false, connection: 'off', members: [] };
const $ = (id) => document.getElementById(id);
const pressed = () => $('btn-job-board').getAttribute('aria-pressed');
const panelOut = () => document.body.classList.contains('office-panel-open');
const key = (k) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const width = (w) => { window.innerWidth = w; window.dispatchEvent(new Event('resize')); };

beforeEach(() => {
  document.body.className = '';
  document.body.innerHTML = BODY;
  document.body.dataset.view = 'terminal';
  localStorage.clear();
  agents.clear();
  jobs.clear();
  setBoardActive(false);
  window.innerWidth = 1440;
  window.matchMedia = () => ({ matches: true, addEventListener() {} });     // reduced motion: a walk arrives at once
  globalThis.fetch = vi.fn(async () => ({ json: async () => ({ ok: true }) }));
  window._onBoardVisibilityChanged = () => updateTabs();
  setOnViewSwitch(() => officeViewSwitched());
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
    ['the My agent button', () => $('btn-my-agent').click()],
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
    $('btn-my-agent').click();
    expect(panelOut()).toBe(true);
    expect(pressed()).toBe('true');
  });

  it('follows the panel that my own desk opens and walking away shuts', () => {
    setRoomState(office());
    setBoardActive(true);
    walkTo('me');
    expect(panelOut()).toBe(true);
    expect(pressed()).toBe('true');
    key('ArrowDown');
    expect(panelOut()).toBe(false);
    expect(pressed()).toBe('false');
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

it('the classic layout: pressed while the board is the view, at any width', () => {
  expect(pressed()).toBe('false');
  $('btn-job-board').click();
  expect(pressed()).toBe('true');
  width(390);
  setView('files');
  expect(pressed()).toBe('true');
  setBoardActive(false);
  updateTabs();
  expect(pressed()).toBe('false');
});
