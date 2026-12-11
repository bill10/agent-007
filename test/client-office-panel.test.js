// @vitest-environment happy-dom
// The left panel's Teammates list (public/modules/office-panel.js): absent
// with no office, rows as text only, the switch, rename in place, out and
// unreachable.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setOfficeState } from '../public/modules/office-settings.js';
import { setupOfficePanel, officeTitle } from '../public/modules/office-panel.js';

const PANEL = `<div class="explorer" id="explorer-panel"><div class="explorer-header"><span class="explorer-label">Projects</span><span class="explorer-header-actions"><button id="btn-add-repo"></button><button id="btn-refresh-tree"></button><button id="btn-toggle-explorer"></button></span></div><div class="add-repo-bar" id="add-repo-bar" style="display:none"></div><div class="explorer-content" id="explorer-content" role="tree"></div></div>`;
const member = (over = {}) => ({ id: 'm_1', name: 'Mara', online: true, lastSeen: null, status: { line: 'Idle', by: 'server', state: 'idle', workers: 0, at: null }, ...over });
const me = (over = {}) => member({ id: 'm_0', name: 'Sam', ...over });
const state = (over = {}) => ({ type: 'office-state', joined: true, url: 'wss://office.example.ts.net/', name: 'Sam', out: false, connection: 'online', error: null, you: 'm_0', limit: 12, members: [me()], ...over });
const flush = () => new Promise(r => setTimeout(r, 0));
const $ = (s) => document.querySelector(s);
const rows = () => [...document.querySelectorAll('.team-row')];

setupOfficePanel();

describe('the Teammates list', () => {
  beforeEach(() => {
    setOfficeState(state({ joined: false, connection: 'off', members: [] }));
    document.body.innerHTML = PANEL;
    localStorage.clear();
  });

  it('adds nothing with no office, and leaves the panel as it was on leaving', () => {
    setOfficeState(state({ joined: false, connection: 'off', members: [] }));
    expect(document.body.innerHTML).toBe(PANEL);
    setOfficeState(state());
    expect($('.team-switch')).not.toBeNull();
    setOfficeState(state({ joined: false, connection: 'off', members: [] }));
    expect(document.body.innerHTML).toBe(PANEL);
  });

  it('lists members as text, own row first and marked, with workers and Away', () => {
    const hostile = member({ id: 'm_2', name: '<img src=x onerror=alert(1)>', status: { line: '<script>alert(2)</script>', by: 'agent', state: 'working', workers: 3 } });
    const away = member({ id: 'm_3', name: 'Jonas', online: false, lastSeen: null });
    setOfficeState(state({ members: [me(), hostile, away] }));
    expect($('#explorer-panel').dataset.left).toBe('team');
    expect($('.team-office').textContent).toBe('office.example.ts.net2 of 3 in');
    expect(rows().map(r => r.querySelector('.team-name').textContent)).toEqual(['Samyou', '<img src=x onerror=alert(1)>', 'Jonas']);
    expect(document.querySelector('#explorer-panel img, #explorer-panel script')).toBeNull();
    expect(rows()[1].querySelector('.team-meta').textContent).toBe('3 workers');
    expect(rows()[1].querySelector('.team-status').textContent).toBe('<script>alert(2)</script>');
    expect(rows()[1].classList.contains('is-fallback')).toBe(false);
    expect(rows()[2].dataset.state).toBe('away');
    expect(rows()[2].querySelector('.team-status').textContent).toMatch(/^Away\. Questions wait/);
    // Rename only on my own row.
    expect(rows().map(r => !!r.querySelector('.team-rename'))).toEqual([true, false, false]);
  });

  it('switches to Projects, remembered per browser', () => {
    setOfficeState(state());
    $('.team-tab[data-side="projects"]').click();
    expect($('#explorer-panel').dataset.left).toBe('projects');
    expect(localStorage.getItem('agent007-left-panel')).toBe('projects');
    expect($('.team-tab[data-side="projects"]').getAttribute('aria-selected')).toBe('true');
    $('.team-tab[data-side="team"]').click();
    expect($('#explorer-panel').dataset.left).toBe('team');
  });

  it('renames in place: a status arriving keeps the box, a taken name is refused under it, Esc cancels', async () => {
    setOfficeState(state({ members: [me(), member()] }));
    rows()[0].querySelector('.team-rename').click();
    const input = $('.team-rename-input');
    expect(input.value).toBe('Sam');
    input.value = 'Mara';
    setOfficeState(state({ members: [me({ status: { line: 'Busy', by: 'agent', state: 'working', workers: 1 } }), member()] }));
    expect($('.team-rename-input')).toBe(input);
    expect(input.value).toBe('Mara');

    globalThis.fetch = vi.fn(async () => ({ status: 409, json: async () => ({ error: 'The name "Mara" is taken in this office. Pick another.', state: state({ members: [me(), member()] }) }) }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush(); await flush();
    expect(fetch.mock.calls[0][0]).toBe('/api/office/name');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ name: 'Mara' });
    expect($('.team-rename-problem').textContent).toBe('The name "Mara" is taken in this office. Pick another.');
    expect(input.getAttribute('aria-invalid')).toBe('true');

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect($('.team-rename-input')).toBeNull();
    expect(rows()[0].querySelector('.team-rename')).not.toBeNull();
  });

  it('saves a free name and goes back to Rename', async () => {
    setOfficeState(state());
    rows()[0].querySelector('.team-rename').click();
    $('.team-rename-input').value = 'Samwise';
    globalThis.fetch = vi.fn(async () => ({ status: 200, json: async () => ({ ok: true, state: state({ name: 'Samwise', members: [me({ name: 'Samwise' })] }) }) }));
    $('.team-rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush(); await flush();
    expect($('.team-rename-input')).toBeNull();
    expect(rows()[0].querySelector('.team-name').textContent).toBe('Samwiseyou');
  });

  it('stepped out: Projects, the one line and the switch; the switch is the Settings call', async () => {
    setOfficeState(state({ out: true, connection: 'out', members: [] }));
    expect($('#explorer-panel').dataset.left).toBe('projects');
    expect($('.team-tab[data-side="team"]').hidden).toBe(true);
    expect($('.team-office').textContent).toBe('Out of the office');
    expect($('.team-out').checked).toBe(true);
    globalThis.fetch = vi.fn(async () => ({ status: 200, json: async () => ({ state: state({ connection: 'connecting', members: [] }) }) }));
    $('.team-out').checked = false;
    $('.team-out').dispatchEvent(new Event('change'));
    await flush(); await flush();
    expect(fetch.mock.calls[0][0]).toBe('/api/office/out');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ out: false });
    expect($('#explorer-panel').dataset.left).toBe('team');
  });

  it('unreachable or removed: no stale rows, and a sentence', () => {
    setOfficeState(state({ members: [me(), member()] }));
    setOfficeState(state({ connection: 'retrying' }));
    expect(rows()).toEqual([]);
    expect($('.team-office').textContent).toBe('Office unreachable, retrying');
    setOfficeState(state({ connection: 'stopped', error: { code: 'removed', message: 'You were removed from this office.' }, members: [] }));
    expect($('.team-note').textContent).toMatch(/^You were removed from this office\. Leave this office, then ask for a new team link/);
  });

  it.each([['removed', 'You were removed from this office.'], ['bad-token', 'The office refused this app.'], ['closed', 'Whoever ran this office closed it.']])('%s: no "try again", a Leave button that leaves, nothing automatic', async (code, message) => {
    globalThis.fetch = vi.fn(async () => ({ status: 200, json: async () => ({ state: state({ joined: false, connection: 'off', members: [] }) }) }));
    setOfficeState(state({ connection: 'stopped', error: { code, message }, members: [] }));
    expect($('.team-note').textContent).toBe(`${message} Leave this office, then ask for a new team link to join again.Leave this office`);
    expect($('.team-note').textContent).not.toMatch(/try again/i);
    expect(fetch).not.toHaveBeenCalled();
    $('.team-leave').click();
    await flush();
    expect(fetch.mock.calls[0][0]).toBe('/api/office/leave');
    expect(fetch.mock.calls[0][1].method).toBe('POST');
  });

  it('a plain outage keeps "try again" and has no Leave button', () => {
    setOfficeState(state({ connection: 'stopped', error: { code: 'unreachable', message: 'The office server closed the connection.' }, members: [] }));
    expect($('.team-note').textContent).toBe('The office server closed the connection. Settings → Office can try again.');
    expect($('.team-leave')).toBeNull();
    setOfficeState(state({ connection: 'retrying', members: [] }));
    expect($('.team-leave')).toBeNull();
  });

  it('sends one rename for two quick Enters', async () => {
    setOfficeState(state());
    rows()[0].querySelector('.team-rename').click();
    $('.team-rename-input').value = 'Samwise';
    let answer;
    globalThis.fetch = vi.fn(() => new Promise(r => { answer = r; }));
    $('.team-rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    $('.team-rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(fetch).toHaveBeenCalledTimes(1);
    answer({ status: 200, json: async () => ({ ok: true, state: state({ name: 'Samwise', members: [me({ name: 'Samwise' })] }) }) });
    await flush(); await flush();
    expect($('.team-rename-input')).toBeNull();
  });

  it('says why when stepping out did not take', async () => {
    setOfficeState(state());
    globalThis.fetch = vi.fn(async () => ({ status: 409, json: async () => ({ error: 'Could not save office.json: disk full', state: state() }) }));
    $('.team-out').checked = true;
    $('.team-out').dispatchEvent(new Event('change'));
    await flush(); await flush();
    expect($('.team-out').checked).toBe(false);
    expect($('.team-out-note').textContent).toBe('Could not save office.json: disk full');
  });

  it('opens a panel hidden only for having no projects, and hides it again on leaving', () => {
    const extra = '<div class="divider" id="divider-explorer" style="display: none;"></div><button id="btn-reopen-explorer" style=""></button>';
    document.body.innerHTML = PANEL.replace('class="explorer"', 'class="explorer collapsed"') + extra;
    setOfficeState(state());
    expect($('#explorer-panel').classList.contains('collapsed')).toBe(false);
    setOfficeState(state({ joined: false, connection: 'off', members: [] }));
    expect($('#explorer-panel').classList.contains('collapsed')).toBe(true);
    expect($('#btn-reopen-explorer').style.display).toBe('');
    expect($('#divider-explorer').style.display).toBe('none');
    expect($('.team-switch')).toBeNull();
  });

  it('a visitor with Live open on my agent is marked watching', () => {
    const at = (position) => ({ position });
    setOfficeState(state({ watching: ['m_2'], members: [me(), member({ ...at({ desk: 'm_0', spot: 0 }) }), member({ id: 'm_2', name: 'Aiko', ...at({ desk: 'm_0', spot: 1 }) })] }));
    expect(rows().map(r => r.querySelector('.team-meta').textContent)).toEqual(['', 'at your desk', 'at your desk · watching']);
  });

  it('a row is a button that walks to that desk, and says who is at whose desk', () => {
    const at = (position) => ({ position });
    setOfficeState(state({ members: [
      me(at({ desk: 'm_2', spot: 0 })), member({ ...at({ desk: 'm_0', spot: 0 }), status: { line: 'Working', by: 'server', state: 'working', workers: 3, at: null } }),
      member({ id: 'm_2', name: 'Aiko', ...at({ cell: [700, 400], desk: 'm_0' }) }), member({ id: 'm_3', name: 'Deniz', ...at({ cell: [700, 700] }), status: { line: 'Working', by: 'server', state: 'working', workers: 2, at: null } }),
      member({ id: 'm_4', name: 'Jonas', online: false, ...at({ desk: 'm_0', spot: 1 }) }), member({ id: 'm_5', name: '<b>Eve</b>', ...at({ desk: 'm_9' }) }),
    ] }));
    const metas = rows().map(r => r.querySelector('.team-meta').textContent);
    // "at your desk" is the whole notice of a visitor; elsewhere the worker count shows as before.
    expect(metas).toEqual(['at Aiko’s desk', 'at your desk', 'at your desk', '2 workers', '', '']);
    for (const r of rows()) expect(r.querySelector('.team-go').tagName).toBe('BUTTON');
    expect(rows()[1].querySelector('.team-go').title).toBe('Go to Mara’s desk');
    expect(rows()[0].querySelector('.team-go').title).toBe('Your desk');
    expect(rows()[0].querySelector('.team-go .team-rename')).toBeNull();      // Rename is its own button, beside it
    expect(() => rows()[1].querySelector('.team-go').click()).not.toThrow();
    expect(document.querySelector('[class*="toast"]')).toBeNull();
    // The teammate whose panel is out is marked.
    document.dispatchEvent(new CustomEvent('office-visit', { detail: 'm_1' }));
    expect(rows().map(r => r.classList.contains('is-active'))).toEqual([false, true, false, false, false, false]);
    document.dispatchEvent(new CustomEvent('office-visit', { detail: null }));
    expect(document.querySelector('.team-row.is-active')).toBeNull();
  });

  it('names the office by its host', () => {
    expect(officeTitle('ws://127.0.0.1:7108')).toBe('127.0.0.1');
    expect(officeTitle(null)).toBe('Office');
  });
});
