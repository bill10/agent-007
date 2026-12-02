// @vitest-environment happy-dom
// The tab row as stations (public/modules/stations.js + terminal.js
// updateTabs): each agent at its desk in the office's own art, Agent007 first,
// Jobs second, then the agents; close and rename in a right-click menu.
import { existsSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

const { send } = await import('../public/modules/ws.js');
const { charVariant, deskVariant, CHAR_VARIANTS, CHAR_COL_SIT, CHAR_COL_STAND, stationPose, stationFrame, drawStation, drawJobsStation, boardPostPlan, BOARD_TITLE, ART_W, ART_H, MAT, STATION_W, STATION_H, SPRITE_PATHS, SPRITES } =
  await import('../public/modules/stations.js');
const { agents, jobs, stationOrder, setActiveSession, setBoardActive, setWaitingActive, setWaitingItems, setSelf } = await import('../public/modules/state.js');
const { updateTabs, setupTabRow, mainStationState, stateLabel } = await import('../public/modules/terminal.js');
const { COLUMNS } = await import('../public/modules/jobs.js');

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
    expect([ART_W, ART_H]).toEqual([96, 98]);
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
    expect(MAT.w).toBeGreaterThan(ART_W);
    expect([MAT.x + MAT.w, MAT.y + MAT.h]).toEqual([STATION_W - 1, STATION_H - 1]);
    // The rug's fill and double border; the Jobs board has none.
    const golds = (c) => c.calls.filter(([k, p]) => k === 'set' && /^(fill|stroke)Style$/.test(p)).map(([, , v]) => v);
    expect(golds(ctx).slice(0, 3)).toEqual([0.1, 0.32, 0.16].map(a => `rgba(212, 168, 71, ${a})`));
    const jobsCtx = recorder();
    drawJobsStation(jobsCtx, 2);
    expect(golds(jobsCtx)).not.toContain('rgba(212, 168, 71, 0.32)');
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

describe('the Jobs station', () => {
  it("is the board's In progress column", () => {
    expect(BOARD_TITLE).toBe(COLUMNS.find(c => c.state === 'in-progress').label.toUpperCase());
  });

  it('pins one post per job, capped, with the rest as a +N note', () => {
    const cap = boardPostPlan(100).shown;
    expect(cap).toBeGreaterThan(0);
    expect(boardPostPlan(0)).toEqual({ shown: 0, overflow: 0 });
    expect(boardPostPlan(3)).toEqual({ shown: 3, overflow: 0 });
    expect(boardPostPlan(cap + 2)).toEqual({ shown: cap, overflow: 2 });
    const ctx = recorder();
    drawJobsStation(ctx, cap + 2);
    expect(ctx.calls.filter(([k]) => k === 'fillText').map(([, t]) => t)).toEqual([BOARD_TITLE, '+2']);
  });
});

describe('the Jobs board art', () => {
  it('has no stand: only rectangles, filling the art and centered in it', () => {
    const ctx = recorder();
    drawJobsStation(ctx, 3);
    // The stand's legs were paths.
    expect(ctx.calls.filter(([k]) => k === 'beginPath' || k === 'lineTo')).toEqual([]);
    const rects = ctx.calls.filter(([k]) => k === 'fillRect').map(([, x, y, w, h]) => ({ x, y, w, h }));
    const left = Math.min(...rects.map(r => r.x)), right = Math.max(...rects.map(r => r.x + r.w));
    const top = Math.min(...rects.map(r => r.y)), bottom = Math.max(...rects.map(r => r.y + r.h));
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(ART_W);
    expect(right - left).toBeGreaterThanOrEqual(ART_W - 6);
    expect(bottom - top).toBeGreaterThanOrEqual(80);
    expect(Math.abs(top - (ART_H - bottom))).toBeLessThanOrEqual(1);
  });
});

describe('tab order', () => {
  const entries = (...list) => list.map(([id, extra]) => [id, { name: id, ...extra }]);

  it('puts the main agent first, Jobs second, then the agents in their own order', () => {
    expect(stationOrder(entries(['w1'], ['w2']))).toEqual([{ kind: 'main' }, { kind: 'jobs' }, { kind: 'agent', id: 'w1' }, { kind: 'agent', id: 'w2' }]);
  });

  it("never gives Agent007's own session a tab: its terminal is the Agent007 tab's Terminal pill", () => {
    const list = entries(['w1'], ['b1', { isBillion: true }], ['w2']);
    expect(stationOrder(list).map(e => e.id || e.kind)).toEqual(['main', 'jobs', 'w1', 'w2']);
    // An option the old hidden tab took changes nothing.
    expect(stationOrder(list, { billionTabOpen: true }).map(e => e.id || e.kind)).toEqual(['main', 'jobs', 'w1', 'w2']);
    expect(stationOrder(list, { billionOff: true }).map(e => e.id || e.kind)).toEqual(['jobs', 'w1', 'w2']);
  });

  it('starts with Jobs when Agent007 is off', () => {
    expect(stationOrder(entries(['w1']), { billionOff: true }).map(e => e.id || e.kind)).toEqual(['jobs', 'w1']);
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
    document.body.innerHTML = '<div><div id="terminal-tabs"></div></div><div id="terminal-empty"></div><div id="job-board"></div>'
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

  it('draws every tab as a station with its name under the art', () => {
    expect(names()).toEqual(['Agent007', 'Jobs', 'Viper', 'Raven']);
    for (const s of document.querySelectorAll('.station')) {
      expect(s.querySelector('.station-art canvas')).not.toBeNull();
      expect(s.getAttribute('role')).toBe('tab');
    }
    expect(tab('w1').title).toBe('Viper · Working\nshop · agent/cart');
    expect(tab('w1').getAttribute('aria-label')).toBe('Viper, Working');
    expect(tab('w2').getAttribute('aria-label')).toBe('Raven, Needs you');
  });

  it("badges Jobs with the jobs that need the owner and pins a post per job in progress", () => {
    jobs.set('j1', { id: 'j1', state: 'in-progress', agentSessionId: 'w2' });
    jobs.set('j2', { id: 'j2', state: 'in-progress', agentSessionId: 'w1' });
    jobs.set('j3', { id: 'j3', state: 'todo' });
    updateTabs();
    const jobsTab = document.querySelector('.station-jobs');
    expect(jobsTab.querySelector('.station-badge').textContent).toBe('1');
    expect(jobsTab.title).toBe('Jobs · 1 needs you');
    jobs.delete('j1');
    updateTabs();
    expect(document.querySelector('.station-jobs .station-badge')).toBeNull();
    expect(document.querySelector('.station-jobs').title).toBe('Jobs · 1 in progress');
  });

  it('opens a menu with Rename and Close on an agent tab, and none on Agent007 or Jobs', () => {
    rightClick(document.querySelector('.station-main'));
    rightClick(document.querySelector('.station-jobs'));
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
    expect(names()).toEqual(['Agent007', 'Jobs', 'Raven']);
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
    // Agent007 and Jobs never close.
    setBoardActive(true);
    updateTabs();
    expect(document.querySelectorAll('.station .close-btn').length).toBe(0);
  });

  it('keeps the active tab focusable and moves with the arrow keys', () => {
    setActiveSession('w1');
    updateTabs();
    expect([...document.querySelectorAll('.station')].filter(s => s.tabIndex === 0).map(s => s.dataset.sessionId)).toEqual(['w1']);
    tab('w1').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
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
      tab('w1').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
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
