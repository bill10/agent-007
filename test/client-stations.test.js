// @vitest-environment happy-dom
// The tab row as stations (public/modules/stations.js + terminal.js
// updateTabs): each agent at its desk in the office's own art, Agent007 in the
// middle, the agents alternating either side; close and rename in a right-click menu.
import { existsSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

const { send } = await import('../public/modules/ws.js');
const { charVariant, deskVariant, CHAR_VARIANTS, CHAR_COL_SIT, CHAR_COL_STAND, stationPose, stationFrame, drawStation, MAT, STATION_W, STATION_H, SPRITE_PATHS, SPRITES,
  PERSON_SHEETS, PERSON_CELL, ownFrame, ownBox, ownSheet, setOwnCharacter } =
  await import('../public/modules/stations.js');
const { agents, jobs, stationOrder, agentOrderFromRow, setActiveSession, setBoardActive, setWaitingActive, setWaitingItems, setSelf } = await import('../public/modules/state.js');
const { updateTabs, setupTabRow, mainStationState, stateLabel } = await import('../public/modules/terminal.js');

// A 2D context that records what was drawn, enough for drawStation.
function recorder() {
  const calls = [];
  const ctx = new Proxy({ calls }, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return () => ({ width: 30 });
      return (...args) => calls.push([k, ...args]);
    },
    set(t, k, v) { calls.push(['set', k, v]); return true; },
  });
  return ctx;
}
describe('character and desk per agent', () => {
  it('is deterministic and stays within the six sheets and two desks', () => {
    for (const id of ['sess-a', 'sess-b', '', 'a-very-long-session-id-0123456789', '日本語']) {
      const v = charVariant(id);
      expect(v).toBe(charVariant(id));
      expect(Number.isInteger(v) && v >= 0 && v < CHAR_VARIANTS).toBe(true);
      expect([0, 1]).toContain(deskVariant(id));
    }
  });

  it('has every sprite it draws on disk', () => {
    for (const path of Object.values(SPRITE_PATHS)) expect(existsSync(`public/${path}`), path).toBe(true);
    expect(CHAR_VARIANTS).toBe(6);
  });

  it('spreads different ids across sheets', () => {
    const seen = new Set();
    for (let i = 0; i < 50; i++) seen.add(charVariant(`session-${i}`));
    expect(seen.size).toBeGreaterThan(1);
  });

  it('never shrinks the art: the desk at 3x, 96px wide', () => {
    expect(MAT.w - 12).toBe(96);
  });

  it('gives each desk a gold mat that holds the monitor and the character whole', () => {
    const ctx = recorder();
    drawStation(ctx, { id: 'a1', state: 'IDLE' });
    // The monitor's bezel: 14x9 at 3x, 3 art px below the workstation's top.
    const [, mx, my, mw, mh] = ctx.calls.find(([k, , , w, h]) => k === 'fillRect' && w === 42 && h === 27);
    expect(mx).toBeGreaterThan(MAT.x);
    expect(mx + mw).toBeLessThan(MAT.x + MAT.w);
    expect(my).toBeGreaterThan(MAT.y + 6);
    expect(my + mh).toBeLessThan(MAT.y + MAT.h);
    expect([MAT.x + MAT.w, MAT.y + MAT.h]).toEqual([STATION_W - 1, STATION_H - 1]);
    // The rug's fill and double border.
    const golds = (c) => c.calls.filter(([k, p]) => k === 'set' && /^(fill|stroke)Style$/.test(p)).map(([, , v]) => v);
    expect(golds(ctx).slice(0, 3)).toEqual([0.1, 0.32, 0.16].map(a => `rgba(212, 168, 71, ${a})`));
  });

  it('draws the desk and the character inside the mat, on both desks', () => {
    for (const key of Object.keys(SPRITE_PATHS)) SPRITES[key] = { key };
    try {
      const ids = ['a', 'b', 'c', 'd'];
      expect(new Set(ids.map(deskVariant)).size).toBe(2);
      for (const id of ids) {
        for (const state of ['WORKING', 'MESSAGE', 'WAITING', 'IDLE']) {
          const ctx = recorder();
          drawStation(ctx, { id, state });
          const drawn = ctx.calls.filter(([k]) => k === 'drawImage');
          expect(drawn.map(([, img]) => img.key.replace(/\d+$/, ''))).toEqual(['desk', 'char']);
          for (const [, , , , , , x, y, w, h] of drawn) {
            expect(x).toBeGreaterThanOrEqual(MAT.x);
            expect(y).toBeGreaterThanOrEqual(MAT.y);
            expect(x + w).toBeLessThanOrEqual(MAT.x + MAT.w);
            expect(y + h).toBeLessThanOrEqual(MAT.y + MAT.h);
          }
        }
      }
    } finally {
      for (const key of Object.keys(SPRITE_PATHS)) delete SPRITES[key];
    }
  });
});

describe("Agent007's own tab: the office's art", () => {
  const people = [...Array(PERSON_SHEETS).keys()].map(n => `person${n}`);
  const withSprites = (fn) => {
    for (const key of [...Object.keys(SPRITE_PATHS), ...people]) SPRITES[key] = { key };
    try { fn(); } finally {
      for (const key of [...Object.keys(SPRITE_PATHS), ...people]) delete SPRITES[key];
      setOwnCharacter(0);
    }
  };

  it('has the office sheets it draws on disk', () => {
    for (let n = 0; n < PERSON_SHEETS; n++) expect(existsSync(`public/assets/office/person_${n}.png`)).toBe(true);
    expect(PERSON_SHEETS).toBe(6);
  });

  it('sits at work with its back to us, typing, and otherwise stands facing us', () => {
    expect(ownFrame('WORKING', 0, false)).toEqual({ col: 1, row: 4 });
    expect(ownFrame('WORKING', 300, false)).toEqual({ col: 2, row: 4 });
    expect(ownFrame('WORKING', 600, false)).toEqual({ col: 1, row: 4 });
    expect(ownFrame('WORKING', 300, true)).toEqual({ col: 1, row: 4 });
    for (const state of ['MESSAGE', 'WAITING', 'IDLE', 'SOMETHING-NEW']) expect(ownFrame(state, 300, false)).toEqual({ col: 1, row: 0 });
    expect(ownFrame('DISCONNECTED', 300, false)).toBeNull();
  });

  it('draws the office sheet whole, at half size on whole pixels, inside the mat', () => {
    withSprites(() => {
      for (const id of ['a', 'b', 'c', 'd']) {
        for (const state of ['WORKING', 'MESSAGE', 'WAITING', 'IDLE']) {
          const ctx = recorder();
          drawStation(ctx, { id, state, own: true });
          const drawn = ctx.calls.filter(([k]) => k === 'drawImage');
          expect(drawn.map(([, img]) => img.key)).toEqual([expect.stringMatching(/^desk/), 'person0']);
          const [, , sx, sy, sw, sh, x, y, w, h] = drawn[1];
          // Typing steps with the clock: either column, the row the pose names.
          const frame = ownFrame(state, 0, true);
          expect([PERSON_CELL.w, 2 * PERSON_CELL.w]).toContain(sx);
          expect([sy, sw, sh]).toEqual([frame.row * PERSON_CELL.h, PERSON_CELL.w, PERSON_CELL.h]);
          expect([w, h]).toEqual([PERSON_CELL.w / 2, PERSON_CELL.h / 2]);
          expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true);
          expect(x).toBeGreaterThanOrEqual(MAT.x);
          expect(y).toBeGreaterThanOrEqual(MAT.y);
          expect(x + w).toBeLessThanOrEqual(MAT.x + MAT.w);
          expect(y + h).toBeLessThanOrEqual(MAT.y + MAT.h);
        }
      }
    });
  });

  it('stands on the floor line the workers stand on', () => {
    const own = ownBox({ col: 1, row: 0 }, 50, 4), seated = ownBox({ col: 1, row: 4 }, 50, 4);
    // The old 2x character: 64 tall, from 13 art px below the workstation's top.
    expect(own.y + own.h).toBe(4 + 13 * 3 + 64);
    expect(seated.y).toBeLessThan(own.y);
  });

  it('wears the character my desk has in the office once its sheet loads, and the workers keep the old sheets', async () => {
    // Images that load at once, but person_5.png fails.
    vi.stubGlobal('Image', class {
      set src(path) {
        this.key = `person${path.match(/person_(\d)/)[1]}`;
        queueMicrotask(() => (path.includes('person_5') ? this.onerror() : this.onload()));
      }
    });
    const keys = [...Object.keys(SPRITE_PATHS), 'person0'];
    for (const key of keys) SPRITES[key] = { key };
    const own = () => {
      const ctx = recorder();
      drawStation(ctx, { id: 'billion', state: 'IDLE', own: true });
      return ctx.calls.filter(([k]) => k === 'drawImage').at(-1)[1].key;
    };
    const flush = () => new Promise(r => setTimeout(r, 0));
    try {
      expect(own()).toBe('person0');
      setOwnCharacter(3);
      // Until person_3.png is in, the tab keeps the sheet it has: never an empty desk.
      expect(own()).toBe('person0');
      await flush();
      expect(own()).toBe('person3');
      // A sheet that fails to load is not worn.
      setOwnCharacter(5);
      await flush();
      expect(own()).toBe('person3');
      // The workers keep the old sheets.
      const worker = recorder();
      drawStation(worker, { id: 'billion', state: 'IDLE' });
      expect(worker.calls.filter(([k]) => k === 'drawImage').at(-1)[1].key).toMatch(/^char\d$/);
      // No office sheet at all (still loading, or failed): the old character, not an empty desk.
      setOwnCharacter(0);
      await flush();
      for (const n of [0, 3]) delete SPRITES[`person${n}`];
      expect(own()).toMatch(/^char\d$/);
    } finally {
      for (const key of [...keys, 'person3']) delete SPRITES[key];
      vi.unstubAllGlobals();
    }
    for (const bad of [undefined, null, -1, 6, 1.5, '2']) expect(ownSheet(bad)).toBe(0);
    expect(ownSheet(5)).toBe(5);
  });
});

describe('status to pose', () => {
  it('maps each state as the office drew it', () => {
    expect(stationPose('WORKING')).toMatchObject({ row: 1, col: CHAR_COL_SIT, typing: true, bubble: false, ended: false });
    expect(stationPose('MESSAGE')).toMatchObject({ row: 0, col: CHAR_COL_SIT, typing: false, bubble: true });
    expect(stationPose('WAITING')).toMatchObject({ row: 0, col: CHAR_COL_SIT, typing: false, bubble: false });
    expect(stationPose('IDLE')).toMatchObject({ row: 0, col: CHAR_COL_STAND, typing: false, bubble: false });
    expect(stationPose('DISCONNECTED')).toMatchObject({ ended: true, bubble: false });
    expect(stationPose('SOMETHING-NEW')).toEqual(stationPose('IDLE'));
  });

  it('draws the frames the pose names, typing on a 300ms beat', () => {
    expect(stationFrame('WORKING', 0, false)).toEqual({ col: 3, row: 1 });
    expect(stationFrame('WORKING', 300, false)).toEqual({ col: 4, row: 1 });
    expect(stationFrame('WORKING', 600, false)).toEqual({ col: 3, row: 1 });
    // Reduced motion: seated at the keys, holding still.
    expect(stationFrame('WORKING', 300, true)).toEqual({ col: 3, row: 1 });
    expect(stationFrame('MESSAGE', 300, false)).toEqual({ col: 3, row: 0 });
    expect(stationFrame('WAITING', 300, false)).toEqual({ col: 3, row: 0 });
    expect(stationFrame('IDLE', 300, false)).toEqual({ col: 1, row: 0 });
    expect(stationFrame('DISCONNECTED', 300, false)).toBeNull();
  });

  it('puts the red X and the dark overlay on an ended desk, and the bubble on one that needs you', () => {
    const ended = recorder();
    drawStation(ended, { id: 'a1', state: 'DISCONNECTED' });
    expect(ended.calls.some(([k, p, v]) => k === 'set' && p === 'fillStyle' && v === '#ff4444')).toBe(true);
    const asks = recorder();
    drawStation(asks, { id: 'a1', state: 'MESSAGE' });
    expect(asks.calls.some(([k, p, v]) => k === 'set' && p === 'fillStyle' && v === 'rgba(255, 255, 255, 0.85)')).toBe(true);
    const idle = recorder();
    drawStation(idle, { id: 'a1', state: 'IDLE' });
    expect(idle.calls.some(([k, p, v]) => k === 'set' && v === '#ff4444')).toBe(false);
    expect(idle.calls.some(([k, p, v]) => k === 'set' && v === 'rgba(255, 255, 255, 0.85)')).toBe(false);
  });

  it('shows line counts on a ready screen, and the prompt when there are none', () => {
    const counted = recorder();
    drawStation(counted, { id: 'a1', state: 'WAITING', additions: 42, removals: 7 });
    const texts = counted.calls.filter(([k]) => k === 'fillText').map(([, t]) => t);
    expect(texts).toEqual(['+42', '-7']);
    const plain = recorder();
    drawStation(plain, { id: 'a1', state: 'WAITING' });
    expect(plain.calls.filter(([k]) => k === 'fillText')).toEqual([]);
  });

  it('labels each state in words for the tooltip and screen readers', () => {
    expect(['WORKING', 'MESSAGE', 'WAITING', 'IDLE', 'DISCONNECTED'].map(stateLabel))
      .toEqual(['Working', 'Needs you', 'Ready for you', 'Idle', 'Ended']);
  });

  it("draws Agent007 asking while it has open questions, else its session's state", () => {
    expect(mainStationState({ state: 'WORKING' }, 2)).toBe('MESSAGE');
    expect(mainStationState({ state: 'WORKING' }, 0)).toBe('WORKING');
    expect(mainStationState(undefined, 0)).toBe('DISCONNECTED');
  });
});

describe('tab order', () => {
  const entries = (...list) => list.map(([id, extra]) => [id, { name: id, ...extra }]);
  const ids = (list, opts) => stationOrder(list, opts).map(e => e.id || e.kind);

  it('puts Agent007 in the middle and the agents on both sides, alternating, newest at the ends', () => {
    expect(ids(entries())).toEqual(['main']);
    expect(ids(entries(['w1']))).toEqual(['main', 'w1']);
    expect(stationOrder(entries(['w1'], ['w2']))).toEqual([{ kind: 'agent', id: 'w2' }, { kind: 'main' }, { kind: 'agent', id: 'w1' }]);
    expect(ids(entries(['w1'], ['w2'], ['w3'], ['w4'], ['w5']))).toEqual(['w4', 'w2', 'main', 'w1', 'w3', 'w5']);
  });

  it("never gives Agent007's own session a tab: its terminal is the Agent007 tab's Terminal pill", () => {
    const list = entries(['w1'], ['b1', { isBillion: true }], ['w2']);
    expect(ids(list)).toEqual(['w2', 'main', 'w1']);
    // An option the old hidden tab took changes nothing.
    expect(ids(list, { billionTabOpen: true })).toEqual(['w2', 'main', 'w1']);
  });

  it('lists the agents in their own order when Agent007 is off, and no Jobs tab ever', () => {
    expect(ids(entries(['w1'], ['w2']), { billionOff: true })).toEqual(['w1', 'w2']);
    expect(ids(entries(), { billionOff: true })).toEqual([]);
  });

  it('reads a row back to the agents\' own order, for a drag', () => {
    for (const n of [0, 1, 2, 5, 6]) {
      const list = entries(...Array.from({ length: n }, (_, i) => [`w${i + 1}`]));
      expect(agentOrderFromRow(ids(list))).toEqual(list.map(([id]) => id));
      expect(agentOrderFromRow(ids(list, { billionOff: true }))).toEqual(list.map(([id]) => id));
    }
    // w3 dragged from the far right to the far left: it becomes the newest left one.
    expect(agentOrderFromRow(['w3', 'w2', 'main', 'w1'])).toEqual(['w1', 'w2', 'w3']);
    expect(agentOrderFromRow(['w4', 'w3', 'w2', 'main', 'w1'])).toEqual(['w1', 'w2', 'w3', 'w4']);
  });
});

describe('the station row', () => {
  const MENU = '<div id="tab-menu" hidden><div class="tab-menu-title"></div>'
    + '<button role="menuitem" data-act="rename"><span>Rename</span></button>'
    + '<button role="menuitem" data-act="close"><span>Close agent</span></button></div>';
  const fakeAgent = (name, extra = {}) => {
    const termEl = document.createElement('div');
    return { name, state: 'IDLE', termEl, term: { dispose: vi.fn(), focus() {}, scrollToBottom() {} }, ...extra };
  };
  const names = () => [...document.querySelectorAll('.station .station-name')].map(n => n.textContent);
  const tab = (id) => document.querySelector(`.station[data-session-id="${id}"]`);
  const rightClick = (el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 }));
  const menu = () => document.getElementById('tab-menu');

  beforeEach(() => {
    document.body.innerHTML = '<button id="btn-job-board" aria-pressed="false"><span class="topbar-badge" hidden></span></button>'
      + '<div><div id="terminal-tabs"></div></div><div id="terminal-empty"></div><div id="job-board"></div>'
      + '<div id="waiting-board"></div><div id="status-bar"></div>' + MENU;
    agents.clear();
    jobs.clear();
    setActiveSession(null);
    setBoardActive(false);
    setWaitingActive(false);
    setWaitingItems([]);
    setSelf(null, false);
    vi.clearAllMocks();
    agents.set('w1', fakeAgent('Viper', { state: 'WORKING', repoSlug: 'shop', branchName: 'agent/cart' }));
    agents.set('w2', fakeAgent('Raven', { state: 'MESSAGE', repoPath: '/x' }));
    updateTabs();
    setupTabRow();
  });

  it("draws Agent007's desk at a worker's size", () => {
    const main = document.querySelector('.station-main canvas');
    const worker = tab('w1').querySelector('canvas');
    expect([main.width, main.height]).toEqual([worker.width, worker.height]);
  });

  it('draws every tab as a station with its name under the art', () => {
    expect(names()).toEqual(['Raven', 'Agent007', 'Viper']);
    for (const s of document.querySelectorAll('.station')) {
      expect(s.querySelector('.station-art canvas')).not.toBeNull();
      expect(s.getAttribute('role')).toBe('tab');
    }
    expect(tab('w1').title).toBe('Viper · Working\nshop · agent/cart');
    expect(tab('w1').getAttribute('aria-label')).toBe('Viper, Working');
    expect(tab('w2').getAttribute('aria-label')).toBe('Raven, Needs you');
  });

  it("has no Jobs tab: the top bar's Job Board button badges the jobs that need the owner, pressed while the board is open", () => {
    expect(document.querySelector('.station-jobs')).toBeNull();
    jobs.set('j1', { id: 'j1', state: 'in-progress', agentSessionId: 'w2' });
    jobs.set('j2', { id: 'j2', state: 'in-progress', agentSessionId: 'w1' });
    jobs.set('j3', { id: 'j3', state: 'todo' });
    updateTabs();
    const btn = document.getElementById('btn-job-board');
    const badge = btn.querySelector('.topbar-badge');
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('1');
    expect(btn.title).toBe('Job Board · 1 needs you');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    jobs.delete('j1');
    setBoardActive(true);
    updateTabs();
    expect(badge.hidden).toBe(true);
    expect(btn.title).toBe('Job Board · 1 in progress');
    expect(btn.getAttribute('aria-pressed')).toBe('true');
  });

  it('opens a menu with Rename and Close on an agent tab, and none on Agent007', () => {
    rightClick(document.querySelector('.station-main'));
    expect(menu().hidden).toBe(true);
    rightClick(tab('w1'));
    expect(menu().hidden).toBe(false);
    expect(menu().querySelector('.tab-menu-title').textContent).toBe('Viper');
    expect([...menu().querySelectorAll('[role="menuitem"]')].filter(b => !b.hidden).map(b => b.textContent)).toEqual(['Rename', 'Close agent']);
    expect(tab('w1').classList.contains('menu-open')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    menu().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu().hidden).toBe(true);
  });

  it('opens the menu from the keyboard (Shift+F10 or the menu key) at the tab', () => {
    tab('w1').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(menu().hidden).toBe(false);
  });

  it('closes the agent from the menu', () => {
    rightClick(tab('w1'));
    menu().querySelector('[data-act="close"]').click();
    expect(send).toHaveBeenCalledWith({ type: 'kill', sessionId: 'w1' });
    expect(names()).toEqual(['Agent007', 'Raven']);
  });

  it('opens the menu on a long press with a finger', () => {
    vi.useFakeTimers();
    try {
      const t = tab('w2');
      t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 50, clientY: 50 }));
      vi.advanceTimersByTime(300);
      expect(menu().hidden).toBe(true);
      vi.advanceTimersByTime(300);
      expect(menu().hidden).toBe(false);
      expect(menu().querySelector('.tab-menu-title').textContent).toBe('Raven');
      // A finger that moves is a scroll, not a press.
      menu().hidden = true;
      t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 50, clientY: 50 }));
      t.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'touch', clientX: 90, clientY: 50 }));
      vi.advanceTimersByTime(800);
      expect(menu().hidden).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('gives only the open agent tab its small x', () => {
    expect(document.querySelectorAll('.station .close-btn').length).toBe(0);
    setActiveSession('w1');
    updateTabs();
    expect([...document.querySelectorAll('.station .close-btn')].map(b => b.closest('.station').dataset.sessionId)).toEqual(['w1']);
    // Agent007 never closes, nor does anything with the board open.
    setBoardActive(true);
    updateTabs();
    expect(document.querySelectorAll('.station .close-btn').length).toBe(0);
  });

  it('keeps the active tab focusable and moves with the arrow keys', () => {
    setActiveSession('w1');
    updateTabs();
    expect([...document.querySelectorAll('.station')].filter(s => s.tabIndex === 0).map(s => s.dataset.sessionId)).toEqual(['w1']);
    tab('w1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    expect(document.querySelector('.station.active').dataset.sessionId).toBe('w2');
  });

  it('keeps an open menu, and keyboard focus, across a re-render', () => {
    rightClick(tab('w2'));
    agents.get('w1').state = 'WAITING';   // a broadcast arrives meanwhile
    updateTabs();
    expect(menu().hidden).toBe(false);
    expect(tab('w2').classList.contains('menu-open')).toBe(true);
    // Its agent going away closes it.
    agents.delete('w2');
    updateTabs();
    expect(menu().hidden).toBe(true);

    tab('w1').focus();
    updateTabs();
    expect(document.activeElement).toBe(tab('w1'));
  });

  describe('where focus goes after a switch', () => {
    let frames;
    beforeEach(() => {
      frames = [];
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    });
    const flush = () => { while (frames.length) frames.shift()(); };
    const click = (el, detail) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));

    it('a click puts focus in the terminal; the arrow keys keep it on the row', () => {
      const focus = vi.spyOn(agents.get('w1').term, 'focus');
      click(tab('w1'), 1);
      flush();
      expect(focus).toHaveBeenCalledTimes(1);

      const focus2 = vi.spyOn(agents.get('w2').term, 'focus');
      tab('w1').focus();
      tab('w1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      flush();
      expect(focus2).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(tab('w2'));
    });

    it('a double-click rename is not ended by the first click\'s terminal focus', () => {
      setSelf('u1', true);
      agents.get('w1').ownerId = 'u1';
      const focus = vi.spyOn(agents.get('w1').term, 'focus');
      click(tab('w1'), 1);
      click(tab('w1'), 2);
      tab('w1').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      flush();
      expect(focus).not.toHaveBeenCalled();
      expect(tab('w1').querySelector('.station-name').contentEditable).toBe('true');
    });
  });

  it('lets the next tap through after a long-press that sent no click', () => {
    vi.useFakeTimers();
    try {
      const t = tab('w2');
      t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 50, clientY: 50 }));
      vi.advanceTimersByTime(600);
      expect(menu().hidden).toBe(false);
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
      // No click came; the next tap on a tab switches as usual.
      tab('w1').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 10, clientY: 10 }));
      tab('w1').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
      tab('w1').click();
      expect(document.querySelector('.station.active').dataset.sessionId).toBe('w1');
    } finally { vi.useRealTimers(); }
  });
});
