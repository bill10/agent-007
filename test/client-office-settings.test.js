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

  it('is the join form until joined, and shows a refusal under the form with nothing kept', async () => {
    await open(state({ joined: false, connection: 'off', url: null, name: '' }));
    expect(box.hidden).toBe(false);
    expect(box.querySelector('#office-line')).not.toBeNull();
    expect(box.querySelector('#office-members')).toBeNull();
    globalThis.fetch = vi.fn(async () => ({ status: 409, json: async () => ({ error: 'The name "Mara" is taken in this office. Pick another.', code: 'name-taken', state: state({ joined: false, connection: 'off' }) }) }));
    box.querySelector('#office-line').value = 'wss://office.example/#a007o_x';
    box.querySelector('#office-join-name').value = 'Mara';
    // The question about Live has no answer picked, and joining waits for one.
    expect(box.querySelector('.office-live legend').textContent).toBe('Let teammates at your desk watch your Agent007 screen?');
    expect(box.querySelector('.office-live').textContent).toContain('it cannot promise to catch every secret');
    expect([...box.querySelectorAll('.office-live input[type="radio"]')].map(r => r.checked)).toEqual([false, false]);
    box.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await flush(); await flush();
    expect(fetch).not.toHaveBeenCalled();
    expect(box.querySelector('#office-join-problem').textContent).toBe('Answer the question about your Agent007 screen: yes or no.');
    box.querySelector('.office-live input[value="off"]').checked = true;
    box.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await flush(); await flush();
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ line: 'wss://office.example/#a007o_x', name: 'Mara', live: false });
    expect(box.querySelector('#office-join-problem').textContent).toBe('The name "Mara" is taken in this office. Pick another.');
    expect(box.querySelector('#office-join-name').getAttribute('aria-invalid')).toBe('true');
    expect(box.querySelector('#office-line').value).toBe('wss://office.example/#a007o_x');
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
    expect(box.querySelector('#office-out').checked).toBe(true);
    expect(box.querySelector('#office-name').disabled).toBe(true);
    expect(box.querySelector('#office-out-note').textContent).toMatch(/^You are out: nothing is shared/);
    setOfficeState(state({ connection: 'stopped', error: { code: 'replaced', message: 'This member connected from somewhere else.' } }));
    expect(box.querySelector('#office-stopped').textContent).toBe('This member connected from somewhere else.Try again');
    setOfficeState(state({ connection: 'stopped', error: { code: 'removed', message: 'You were removed from this office.' } }));
    expect(box.querySelector('#office-stopped button')).toBeNull();
  });

  it('says whether this app answers teammates\' questions, and why not', async () => {
    globalThis.fetch = vi.fn(async () => ({ status: 200, json: async () => state({ sideAnswers: { ok: true } }) }));
    loadOffice();
    await flush();
    const note = () => box.querySelector('#office-side-note').textContent;
    expect(note()).toMatch(/^Teammates can ask your Agent007 questions\. A separate copy answers, and it can only read/);
    // A project registered inside a folder of keys or logins is named as not read (8.2); a value that is not a path list says nothing.
    setOfficeState(state({ sideAnswers: { ok: true, keptOut: ['/home/owner/.ssh/work'] } }));
    expect(note()).toMatch(/your own chat never shows it\..* It does not read this project, because it is inside a folder of keys, logins or the app’s own files, which no answer may read: \/home\/owner\/\.ssh\/work\.$/);
    setOfficeState(state({ sideAnswers: { ok: true, keptOut: ['/a/.aws/x', '/a/.codex/sessions', { toString: () => '<img>' }] } }));
    expect(note()).toMatch(/ It does not read these projects, because they are inside .*: \/a\/\.aws\/x, \/a\/\.codex\/sessions\.$/);
    // And one with a name that is never read in its own path.
    setOfficeState(state({ sideAnswers: { ok: true, named: ['/home/owner/secret-santa'] } }));
    expect(note()).toMatch(/Teammates list\. It does not read this project, because a folder on the way to it has a name that is never read \(like “secret”, “credentials” or “\.env”\); rename that folder to have it read: \/home\/owner\/secret-santa\.$/);
    setOfficeState(state({ sideAnswers: { ok: true, keptOut: '<img>' } }));
    expect(note()).toMatch(/Teammates list\.$/);
    setOfficeState(state({ sideAnswers: { ok: false, why: 'on Windows there is no sandbox to hold a read-only run to (WSL has one)' } }));
    expect(note()).toBe('Teammates’ questions are not answered here: on Windows there is no sandbox to hold a read-only run to (WSL has one).');
    setOfficeState(state({ sideAnswers: { ok: false, why: { toString: () => '<img>' } } }));
    expect(note()).toBe('Teammates’ questions are not answered here: this app cannot give read-only answers.');
    setOfficeState(state());
    expect(note()).toBe('');
    // Pause questions: the switch, and what it means.
    setOfficeState(state({ sideAnswers: { ok: true }, pauseAsks: true }));
    expect(box.querySelector('#office-pause-asks').checked).toBe(true);
    expect(note()).toMatch(/^Paused: a teammate who asks your agent is told it is not taking questions, and nothing runs\./);
    box.querySelector('#office-pause-asks').click();
    // Not disabled while it saves: a disabled switch would drop the keyboard's focus.
    expect(box.querySelector('#office-pause-asks').disabled).toBe(false);
    expect(box.querySelector('#office-pause-asks').getAttribute('aria-busy')).toBe('true');
    await flush();
    expect(box.querySelector('#office-pause-asks').hasAttribute('aria-busy')).toBe(false);
    expect(fetch.mock.calls.at(-1)[0]).toBe('/api/office/pause-asks');
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({ on: false });
  });

  it('Live: the question unanswered is off, then the switch, Pause, who is watching, and the block list', async () => {
    const members = [member({ id: 'm_0', name: 'Sam' }), member({ id: 'm_1', name: 'Mara' }), member({ id: 'm_2', name: 'Priya' })];
    await open(state({ members, live: null, livePaused: false, blocked: [], watching: [] }));
    const live = box.querySelector('#office-live'), radios = [...live.querySelectorAll('input[type="radio"]')], pause = box.querySelector('#office-live-pause');
    // Asked, and not answered for the owner: neither is picked, and that is off.
    expect(live.querySelector('legend').textContent).toBe('Let teammates at your desk watch your Agent007 screen?');
    expect(radios.map(r => r.checked)).toEqual([false, false]);
    expect(box.querySelector('#office-live-now').textContent).toMatch(/^Not answered yet, so it is off/);
    expect(pause.disabled).toBe(true);
    // The filter is never said to catch everything.
    expect(live.textContent).toContain('a net, not a wall');
    expect(live.textContent).toContain('Assume a teammate may see what is on that screen');

    globalThis.fetch = vi.fn(async () => ({ status: 200, json: async () => ({ ok: true, state: state({ members, live: true, livePaused: false, blocked: [], watching: [] }) }) }));
    radios[0].checked = true;
    radios[0].dispatchEvent(new Event('change'));
    await flush(); await flush();
    expect(fetch.mock.calls[0][0]).toBe('/api/office/live');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ live: true });
    expect(pause.disabled).toBe(false);
    expect(box.querySelector('#office-live-now').textContent).toBe('On. Nobody is watching right now.');

    setOfficeState(state({ members, live: true, livePaused: false, blocked: ['m_2'], watching: ['m_1'] }));
    expect(box.querySelector('#office-live-now').textContent).toBe('Watching now: Mara.');
    const rows = [...box.querySelectorAll('.office-member')];
    expect(rows.map(r => r.querySelector('.office-member-name').textContent)).toEqual(['Sam (you)', 'Mara · watching', 'Priya · blocked']);
    expect(rows.map(r => r.querySelector('.office-block')?.textContent)).toEqual([undefined, 'Block', 'Unblock']);
    rows[1].querySelector('.office-block').click();
    await flush(); await flush();
    expect(fetch.mock.calls.at(-1)[0]).toBe('/api/office/block');
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({ id: 'm_1', blocked: true });

    pause.checked = true;
    pause.dispatchEvent(new Event('change'));
    await flush(); await flush();
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({ paused: true });
    setOfficeState(state({ members, live: true, livePaused: true, blocked: [], watching: [] }));
    expect(box.querySelector('#office-live-now').textContent).toBe('Paused: teammates see no screen until you turn this off.');
    setOfficeState(state({ members, live: false, livePaused: false, blocked: [], watching: [] }));
    expect(box.querySelector('#office-live-now').textContent).toBe('Off: nothing about your agent’s screen leaves this app.');
    expect(radios.map(r => r.checked)).toEqual([false, true]);
  });

  it('is not there at all with user accounts on', async () => {
    globalThis.fetch = vi.fn(async () => ({ status: 403, json: async () => ({ error: 'no' }) }));
    loadOffice();
    await flush();
    expect(box.hidden).toBe(true);
    expect(box.children.length).toBe(0);
  });
});
