// @vitest-environment happy-dom
// The solo room's ways in (public/modules/office-onboard.js, docs/office-spec.md
// 3.11): the Join my team dialog and its refusals, and a team link handed over
// in the page's address, which fills the dialog and joins nothing by itself.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { takeJoinLink, officeAddress, openJoin, openInvite } from '../public/modules/office-onboard.js';
import { setRoomState } from '../public/modules/office-room.js';

const flush = () => new Promise(r => setTimeout(r, 0));
const solo = { type: 'office-state', joined: false, allowed: true, connection: 'off', url: null, you: null, members: [] };
const dialog = () => document.querySelector('dialog.office-dialog');
const answer = (body, status = 200) => vi.fn(async () => ({ status, json: async () => body }));

beforeEach(() => {
  document.body.innerHTML = '<header><button id="btn-job-board"></button></header><div class="main"><div id="terminal-panel"><div class="tabs-wrap"></div></div></div>';
  document.body.className = '';
  window.innerWidth = 1440;
  globalThis.fetch = answer({});
});
afterEach(() => {
  dialog()?.close();
  setRoomState({ type: 'office-state', joined: false, connection: 'off', members: [] });
});

describe('a team link in the address', () => {
  it('is taken out of the address bar at once, and decoded', () => {
    const link = 'https://mac.tail.ts.net/office/join#a007t_secret';
    const loc = { hash: `#office-join=${encodeURIComponent(link)}`, pathname: '/', search: '?x=1' };
    const hist = { state: null, replaceState: vi.fn() };
    expect(takeJoinLink(loc, hist)).toBe(link);
    expect(hist.replaceState).toHaveBeenCalledWith(null, '', '/?x=1');
    expect(takeJoinLink({ hash: '#other', pathname: '/', search: '' }, hist)).toBeNull();
    expect(takeJoinLink({ hash: '#office-join=%E0%A4%A', pathname: '/', search: '' }, hist)).toBe('');
  });

  it('opens Join with the link and its office\'s address, joins nothing until Join is pressed, and leaves no token in the address', async () => {
    const link = 'wss://office.example.ts.net#a007o_secret';
    location.hash = `#office-join=${encodeURIComponent(link)}`;
    window.dispatchEvent(new Event('hashchange'));
    expect(location.hash).toBe('');
    expect(dialog()).toBeNull();                 // waits for the app to say whether it is in an office
    setRoomState(solo);
    const dlg = dialog();
    expect(dlg.open).toBe(true);
    expect(dlg.querySelector('#office-join-line').value).toBe(link);
    expect(dlg.querySelector('#office-join-where').textContent).toBe('Office at office.example.ts.net');
    expect(document.activeElement).toBe(dlg.querySelector('#office-join-name'));
    await flush();
    expect(fetch).not.toHaveBeenCalled();

    globalThis.fetch = answer({ ok: true, state: { ...solo, joined: true, connection: 'online', you: 'me', name: 'Bill', members: [{ id: 'me', name: 'Bill', seat: 0, online: true, status: { state: 'idle' } }] } });
    dlg.querySelector('#office-join-name').value = 'Bill';
    dlg.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await flush(); await flush();
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ line: link, name: 'Bill' });
    expect(dialog()).toBeNull();
    // The room is the joined room, without a reload.
    expect(document.querySelector('.or-solo').hidden).toBe(true);
    expect(document.querySelector('.or-plate-name').textContent).toBe('Bill (you)');
  });

  it('in an office already: says so, and offers nothing that would leave it', () => {
    location.hash = `#office-join=${encodeURIComponent('wss://other.example#a007o_x')}`;
    window.dispatchEvent(new Event('hashchange'));
    setRoomState({ ...solo, joined: true, connection: 'out', url: 'wss://office.example/', office: 'Acme' });
    const dlg = dialog();
    expect(dlg.querySelector('h2').textContent).toBe('You are in an office already');
    expect(dlg.textContent).toContain('Acme (office.example)');
    expect(dlg.querySelector('input')).toBeNull();
    expect([...dlg.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Close']);
  });
});

describe('the Join my team dialog', () => {
  it('shows each refusal under the box it is about, keeps what was typed, and returns the keyboard on close', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const dlg = openJoin(solo, { from: opener });
    const line = dlg.querySelector('#office-join-line'), name = dlg.querySelector('#office-join-name');
    expect(document.activeElement).toBe(line);
    expect(dlg.getAttribute('aria-labelledby')).toBe('office-dialog-title');
    // No question about Live (decided 12/10): one sentence says it is on.
    expect(dlg.querySelector('input[type="radio"]')).toBeNull();
    expect(dlg.textContent).toContain('Teammates standing at your desk can watch your Agent007 screen');

    dlg.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    expect(fetch).not.toHaveBeenCalled();
    expect(dlg.querySelector('#office-join-line-problem').textContent).toBe('Paste the team link you were sent.');

    line.value = 'wss://office.example/#a007o_x';
    line.dispatchEvent(new Event('input'));
    expect(dlg.querySelector('#office-join-line-problem').textContent).toBe('');
    name.value = 'Mara';
    globalThis.fetch = answer({ error: 'The name "Mara" is taken in this office. Pick another.', code: 'name-taken', state: solo }, 409);
    dlg.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await flush(); await flush();
    expect(dlg.querySelector('#office-join-name-problem').textContent).toBe('The name "Mara" is taken in this office. Pick another.');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(name.getAttribute('aria-describedby')).toBe('office-join-name-problem');
    expect(document.activeElement).toBe(name);
    expect(line.value).toBe('wss://office.example/#a007o_x');

    globalThis.fetch = answer({ error: 'Could not reach the office at wss://office.example/.', code: 'unreachable', state: solo }, 409);
    dlg.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await flush(); await flush();
    expect(dlg.querySelector('#office-join-line-problem').textContent).toBe('Could not reach the office at wss://office.example/.');
    expect(dlg.querySelector('#office-join-name-problem').textContent).toBe('');
    expect(line.getAttribute('aria-invalid')).toBe('true');

    dlg.close();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('shows where a link goes, and nothing for what is not a link', () => {
    expect(officeAddress('https://mac.tail.ts.net/office/join#a007t_x')).toBe('mac.tail.ts.net');
    expect(officeAddress(' wss://10.0.0.5:7100#a007o_x ')).toBe('10.0.0.5:7100');
    expect(officeAddress('a007o_x')).toBe('');
  });

  it('Invite teammates says what is coming and closes', () => {
    const dlg = openInvite();
    expect(dlg.querySelector('h2').textContent).toBe('Invite teammates');
    expect(document.activeElement.textContent).toBe('Close');
    document.activeElement.click();
    expect(dialog()).toBeNull();
  });
});
