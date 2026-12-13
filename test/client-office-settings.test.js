// @vitest-environment happy-dom
// Settings → Office (public/modules/office-settings.js): what each state shows,
// and that nothing a teammate's app sent is ever read as HTML.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { awayLine, memberLine, connectionLine, setOfficeState, loadOffice } from '../public/modules/office-settings.js';

const member = (over = {}) => ({ id: 'm_1', name: 'Mara', online: true, lastSeen: null, status: { line: 'Idle', by: 'server', state: 'idle', workers: 0, at: null }, ...over });
const state = (over = {}) => ({ type: 'office-state', joined: true, url: 'wss://office.example/', name: 'Sam', out: false, connection: 'online', error: null, you: 'm_0', limit: 12, members: [], ...over });
const flush = () => new Promise(r => setTimeout(r, 0));

describe('a member\'s line', () => {
  it('is the agent\'s own, or the fallback drawn dimmer', () => {
    expect(memberLine(member({ status: { line: 'Shipping the fix', by: 'agent', state: 'working' } }))).toEqual({ state: 'working', text: 'Shipping the fix', fallback: false });
    expect(memberLine(member())).toEqual({ state: 'idle', text: 'Idle', fallback: true });
    expect(memberLine(member({ status: { line: '', by: 'server', state: 'sideways' } }))).toEqual({ state: 'idle', text: 'Idle', fallback: true });
  });

  it('says Away since when, in this browser\'s time, with the date once it is another day', () => {
    const now = new Date(2026, 0, 5, 20, 0);
    const today = awayLine(new Date(2026, 0, 5, 18, 40).toISOString(), now);
    expect(today).toMatch(/^Away since \S*6:40\S*( PM)?\. Questions wait until its app is back\.$/);
    expect(awayLine(new Date(2026, 0, 2, 18, 40).toISOString(), now)).toMatch(/^Away since .*2.*, .*6:40/);
    expect(awayLine(null, now)).toBe('Away. Questions wait until its app is back.');
    expect(memberLine(member({ online: false, lastSeen: 'nonsense' }))).toEqual({ state: 'away', text: 'Away. Questions wait until its app is back.', fallback: true });
  });

  it('counts who is in', () => {
    expect(connectionLine(state({ members: [member(), member({ id: 'm_2', online: false })] }))).toBe('Connected · 1 of 2 in');
    expect(connectionLine(state({ connection: 'retrying' }))).toBe('Office unreachable, retrying');
    expect(connectionLine(state({ connection: 'out' }))).toBe('Out of the office');
  });
});

describe('the Office section', () => {
  let box;
  beforeEach(() => {
    document.body.innerHTML = '<div id="office-settings" hidden></div>';
    box = document.getElementById('office-settings');
  });
  const open = async (first) => {
    globalThis.fetch = vi.fn(async () => ({ status: 200, json: async () => first }));
    loadOffice();
    await flush();
  };

  it('not joined, points at the room\'s two ways in and holds no join form of its own', async () => {
    await open(state({ joined: false, allowed: true, connection: 'off', url: null, name: '' }));
    expect(box.hidden).toBe(false);
    expect(box.querySelector('input')).toBeNull();
    expect(box.querySelector('#office-members')).toBeNull();
    expect(box.querySelector('p')).toBeNull();
    expect(box.querySelector('.info-tip').textContent).toContain('Invite teammates, or join');
    const asked = [];
    document.addEventListener('office-action', (e) => asked.push(e.detail.what));
    box.querySelector('[data-office="join"]').click();
    expect(asked).toEqual(['join']);
    // Invite teammates is office-invite.js's own dialog.
    box.querySelector('[data-office="invite"]').click();
    expect(document.getElementById('office-invite')?.open).toBe(true);
    document.getElementById('office-invite').close();
  });

  it('lists the members as text, own row marked, and keeps a half-typed name through updates', async () => {
    const hostile = member({ id: 'm_2', name: '<img src=x onerror=alert(1)>', status: { line: '<script>alert(2)</script>', by: 'agent', state: 'working' } });
    await open(state({ members: [member({ id: 'm_0', name: 'Sam' }), hostile] }));
    const rows = [...box.querySelectorAll('.office-member')];
    expect(rows.map(r => r.textContent.replace(/Block$/, ''))).toEqual(['Sam (you)Idle', '<img src=x onerror=alert(1)><script>alert(2)</script>']);
    expect(box.querySelector('img, script')).toBeNull();
    expect(rows[1].dataset.state).toBe('working');
    expect(rows[1].querySelector('.office-dot').getAttribute('aria-label')).toBe('Working');
    expect(box.querySelector('#office-conn').textContent).toBe('Connected · 2 of 2 in');

    const name = box.querySelector('#office-name');
    expect(name.value).toBe('Sam');
    name.value = 'Samm';
    name.dispatchEvent(new Event('input'));
    setOfficeState(state({ members: [member({ id: 'm_0', name: 'Sam' })] }));      // a status arrives
    expect(name.value).toBe('Samm');
    expect(box.querySelector('#office-rename').disabled).toBe(false);
  });

  it('stepped out or unreachable shows no members, and a refusal says why', async () => {
    await open(state({ out: true, connection: 'out' }));
    expect(box.querySelector('#office-members').hidden).toBe(true);
    expect(box.querySelector('#office-conn').textContent).toBe('Out of the office');
    expect(box.querySelector('#office-name').disabled).toBe(true);
    setOfficeState(state({ connection: 'stopped', error: { code: 'replaced', message: 'This member connected from somewhere else.' } }));
    expect(box.querySelector('#office-stopped').textContent).toBe('This member connected from somewhere else.Try again');
    for (const code of ['removed', 'bad-token', 'closed']) {
      setOfficeState(state({ connection: 'stopped', error: { code, message: 'Gone.' } }));
      expect(box.querySelector('#office-stopped').textContent).toBe('Gone. Leave this office, then ask for a new team link to join again.Leave this office');
      expect(box.querySelector('#office-stopped .office-leave-dead')).not.toBeNull();
      expect(box.querySelector('#office-leave').hidden).toBe(true);
    }
  });

  it('says whether this app answers teammates\' questions, and why not', async () => {
    globalThis.fetch = vi.fn(async () => ({ status: 200, json: async () => state({ sideAnswers: { ok: true } }) }));
    loadOffice();
    await flush();
    const problem = () => { const p = box.querySelector('#office-unanswered'); return p.hidden ? null : p.textContent; };
    const note = () => box.querySelector('.settings-section-head .info-tip').textContent;
    // Answered is the normal case: explained behind the section's (i), no row for it.
    expect(problem()).toBeNull();
    expect(box.textContent).not.toContain('Answered');
    expect(note()).toMatch(/\n\nTeammates can ask your Agent007 questions\. A separate copy answers, and it can only read/);
    // A project registered inside a folder of keys or logins is named as not read (8.2); a value that is not a path list says nothing.
    setOfficeState(state({ sideAnswers: { ok: true, keptOut: ['/home/owner/.ssh/work'] } }));
    expect(note()).toMatch(/your own chat never shows it\..* It does not read this project, because it is inside a folder of keys, logins or the app’s own files, which no answer may read: \/home\/owner\/\.ssh\/work\.$/);
    expect(problem()).toBeNull();
    setOfficeState(state({ sideAnswers: { ok: true, keptOut: ['/a/.aws/x', '/a/.codex/sessions', { toString: () => '<img>' }] } }));
    expect(note()).toMatch(/ It does not read these projects, because they are inside .*: \/a\/\.aws\/x, \/a\/\.codex\/sessions\.$/);
    // And one with a name that is never read in its own path.
    setOfficeState(state({ sideAnswers: { ok: true, named: ['/home/owner/secret-santa'] } }));
    expect(note()).toMatch(/Teammates list\. It does not read this project, because a folder on the way to it has a name that is never read \(like “secret”, “credentials” or “\.env”\); rename that folder to have it read: \/home\/owner\/secret-santa\.$/);
    setOfficeState(state({ sideAnswers: { ok: true, keptOut: '<img>' } }));
    expect(note()).toMatch(/Teammates list\.$/);
    setOfficeState(state({ sideAnswers: { ok: false, why: 'on Windows there is no sandbox to hold a read-only run to (WSL has one)' } }));
    expect(problem()).toBe('Teammates’ questions are not answered here: on Windows there is no sandbox to hold a read-only run to (WSL has one).');
    expect(note()).not.toContain('can ask your Agent007');
    setOfficeState(state({ sideAnswers: { ok: false, why: { toString: () => '<img>' } } }));
    expect(problem()).toBe('Teammates’ questions are not answered here: this app cannot give read-only answers.');
    setOfficeState(state());
    expect(problem()).toBeNull();
    expect(note()).not.toContain('can ask your Agent007');
  });

  it('has no pause and no step out: those are not settings', async () => {
    await open(state({ members: [member({ id: 'm_0', name: 'Sam' })], sideAnswers: { ok: true } }));
    expect(box.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(box.textContent).not.toMatch(/pause|step out/i);
    expect(box.querySelector('#office-leave').hidden).toBe(false);
  });

  it('marks who is watching on their own row, with no Live row, explains it behind the (i), and has the block list', async () => {
    const members = [member({ id: 'm_0', name: 'Sam' }), member({ id: 'm_1', name: 'Mara' }), member({ id: 'm_2', name: 'Priya' })];
    await open(state({ members, blocked: [], watching: [] }));
    expect(box.textContent).not.toContain('· watching');
    expect([...box.querySelectorAll('.settings-row')]).toHaveLength(0);
    // The filter is never said to catch everything.
    expect(box.querySelector('.settings-section-head .info-tip').textContent).toContain('assume they may see what is on it');

    globalThis.fetch = vi.fn(async () => ({ status: 200, json: async () => ({ ok: true, state: state({ members, blocked: [], watching: [] }) }) }));
    setOfficeState(state({ members, blocked: ['m_2'], watching: ['m_1'] }));
    const rows = [...box.querySelectorAll('.office-member')];
    expect(rows.map(r => r.querySelector('.office-member-name').textContent)).toEqual(['Sam (you)', 'Mara · watching', 'Priya · blocked']);
    expect(rows.map(r => r.querySelector('.office-block')?.textContent)).toEqual([undefined, 'Block', 'Unblock']);
    rows[1].querySelector('.office-block').click();
    await flush(); await flush();
    expect(fetch.mock.calls.at(-1)[0]).toBe('/api/office/block');
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({ id: 'm_1', blocked: true });
  });

  it('keeps the watching marks true while a button in the list has the keyboard', async () => {
    const members = [member({ id: 'm_0', name: 'Sam' }), member({ id: 'm_1', name: 'Mara' }), member({ id: 'm_2', name: 'Priya' })];
    await open(state({ members, blocked: [], watching: ['m_2'] }));
    const button = box.querySelector('.office-block[data-member="m_2"]');
    button.focus();
    const names = () => [...box.querySelectorAll('.office-member-name')].map(n => n.textContent);
    setOfficeState(state({ members, blocked: [], watching: ['m_1'] }));
    setOfficeState(state({ members, blocked: [], watching: ['m_1'] }));
    expect(names()).toEqual(['Sam (you)', 'Mara · watching', 'Priya']);
    expect(document.activeElement).toBe(button);
  });

  it('is not there at all with user accounts on', async () => {
    globalThis.fetch = vi.fn(async () => ({ status: 403, json: async () => ({ error: 'no' }) }));
    loadOffice();
    await flush();
    expect(box.hidden).toBe(true);
    expect(box.children.length).toBe(0);
    // Nor from the socket's state, which says the app may not be in one.
    setOfficeState(state({ joined: false, allowed: false, connection: 'off' }));
    expect(box.hidden).toBe(true);
  });
});
