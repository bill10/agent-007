// @vitest-environment happy-dom
// The office's drawer (public/modules/office-drawer.js): how wide a pull-out
// panel may be, what is remembered, and its left edge by pointer and keys.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const fit = vi.fn();
vi.mock('../public/modules/terminal.js', () => ({ fitActiveTerminal: () => fit() }));

const { DRAWER_KEY, DRAWER_MIN, DRAWER_ROOM, clampDrawer, savedDrawer, applyDrawer, drawerHandle } = await import('../public/modules/office-drawer.js');

const width = () => document.body.style.getPropertyValue('--drawer-w');

describe('how wide the drawer may be', () => {
  it('keeps to 480px at least and leaves 160px of the room, past the left panel', () => {
    expect([DRAWER_MIN, DRAWER_ROOM]).toEqual([480, 160]);
    expect(clampDrawer(100, 1440)).toBe(480);
    expect(clampDrawer(900.4, 1440)).toBe(900);
    expect(clampDrawer(5000, 1440)).toBe(1280);
    expect(clampDrawer(5000, 1440, 225)).toBe(1055);
  });

  it('holds 480px where the window has no room for both', () => {
    expect(clampDrawer(700, 600, 225)).toBe(480);
  });

  it('the stylesheet shows the same default and limits', () => {
    const css = readFileSync('public/office-room.css', 'utf8');
    expect(css).toContain('width: clamp(480px, var(--drawer-w, 70vw), calc(100vw - var(--office-left, 0px) - 160px));');
  });
});

describe('the saved width', () => {
  beforeEach(() => { localStorage.clear(); applyDrawer(null); });

  it('reads a width back, and nothing from rubbish', () => {
    expect(savedDrawer()).toBe(null);
    for (const bad of ['wide', '-20', '0', 'Infinity']) {
      localStorage.setItem(DRAWER_KEY, bad);
      expect(savedDrawer()).toBe(null);
    }
    localStorage.setItem(DRAWER_KEY, '812');
    expect(savedDrawer()).toBe(812);
  });

  it('is put on the page, and taken off for the default', () => {
    applyDrawer(812);
    expect(width()).toBe('812px');
    applyDrawer(null);
    expect(width()).toBe('');
  });
});

describe('the left edge', () => {
  let handle, resized;
  const press = (key, opts = {}) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts });
    handle.dispatchEvent(e);
    return e;
  };
  const point = (type, x, more) => handle.dispatchEvent(Object.assign(new Event(type), { clientX: x, button: 0, buttons: 1, pointerId: 1, ...more }));

  beforeEach(() => {
    localStorage.clear();
    applyDrawer(null);
    document.body.className = '';
    document.body.innerHTML = '<div id="panel"></div>';
    window.innerWidth = 1440;
    fit.mockClear();
    resized = vi.fn();
    handle = drawerHandle(resized);
    const panel = document.getElementById('panel');
    panel.append(handle);
    // As the stylesheet would draw it: the set width, or the 70% default.
    Object.defineProperty(panel, 'offsetWidth', { get: () => parseFloat(width()) || 1008 });
  });

  it('is a focusable separator that says its width', () => {
    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.tabIndex).toBe(0);
    handle.dispatchEvent(new Event('focus'));
    expect([...['min', 'max', 'now'].map(k => handle.getAttribute(`aria-value${k}`))]).toEqual(['480', '1280', '1008']);
  });

  it('a drag to the left widens it, saves at the end and refits the terminal once', () => {
    point('pointerdown', 432);
    point('pointermove', 332);
    expect(width()).toBe('1108px');
    expect(document.body.classList.contains('office-drawer-dragging')).toBe(true);
    expect(localStorage.getItem(DRAWER_KEY)).toBe(null);
    expect(fit).not.toHaveBeenCalled();
    point('pointerup', 332);
    point('lostpointercapture', 332);
    expect(document.body.classList.contains('office-drawer-dragging')).toBe(false);
    expect(localStorage.getItem(DRAWER_KEY)).toBe('1108');
    expect(fit).toHaveBeenCalledTimes(1);
    expect(resized).toHaveBeenCalledTimes(1);
  });

  it('a drag stops at the limits, and a plain click changes nothing', () => {
    point('pointerdown', 432);
    point('pointerup', 432);
    expect([width(), localStorage.getItem(DRAWER_KEY), fit.mock.calls.length]).toEqual(['', null, 0]);
    point('pointerdown', 432);
    point('pointermove', 2000);
    point('pointercancel', 2000);
    expect(localStorage.getItem(DRAWER_KEY)).toBe('480');
  });

  it('arrows move the edge, Home and End go to the limits, Enter goes back to the default', () => {
    expect(press('ArrowLeft').defaultPrevented).toBe(true);
    expect(width()).toBe('1032px');
    press('ArrowRight', { shiftKey: true });
    expect(width()).toBe('936px');
    expect(handle.getAttribute('aria-valuenow')).toBe('936');
    press('Home');
    expect(width()).toBe('480px');
    press('End');
    expect(localStorage.getItem(DRAWER_KEY)).toBe('1280');
    press('Enter');
    expect([width(), localStorage.getItem(DRAWER_KEY)]).toEqual(['', null]);
    expect(fit).toHaveBeenCalledTimes(5);
    for (const e of [press('Escape'), press('ArrowLeft', { metaKey: true })]) expect(e.defaultPrevented).toBe(false);
  });

  it('up and down are held, so they do not walk the agent', () => {
    expect([press('ArrowUp').defaultPrevented, press('ArrowDown').defaultPrevented, width()]).toEqual([true, true, '']);
  });

  it('pressing the edge gives it the keyboard, unless a box is being typed in', () => {
    point('pointerdown', 432);
    point('pointerup', 432);
    expect(document.activeElement).toBe(handle);
    const box = document.body.appendChild(document.createElement('textarea'));
    box.focus();
    point('pointerdown', 432);
    point('pointerup', 432);
    expect(document.activeElement).toBe(box);
  });

  it('a button let go out of sight ends the drag instead of following the mouse', () => {
    point('pointerdown', 432);
    point('pointermove', 332);
    point('pointermove', 100, { buttons: 0 });
    expect(width()).toBe('1108px');
    expect(document.body.classList.contains('office-drawer-dragging')).toBe(false);
  });

  it('a double-click forgets the chosen width', () => {
    press('ArrowLeft');
    handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect([width(), localStorage.getItem(DRAWER_KEY)]).toEqual(['', null]);
  });
});
