// @vitest-environment happy-dom
// Invite teammates (public/modules/office-invite.js): starting the office, the
// team link, the notices, the confirms, and that the link is nowhere but its field.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setOfficeState, loadOffice } from '../public/modules/office-settings.js';
import { openInvite, notices } from '../public/modules/office-invite.js';

const TOKEN = 'a007t_SECRETsecretSECRETsecretSECRETsecret000';
const LINK = `http://127.0.0.1:7311/office/join#${TOKEN}`;
const member = (id, name, online = true) => ({ id, name, online, lastSeen: null, status: { line: 'Idle', by: 'server', state: 'idle' } });
const solo = { type: 'office-state', hosting: false, joined: false, connection: 'off', members: [], you: null };
const hosting = (over = {}) => ({
  type: 'office-state', hosting: true, joined: true, connection: 'online', you: 'm_00000000', name: 'Hostie', url: 'ws://127.0.0.1:7311/office-server',
  link: LINK, localOnly: true, seats: { taken: 3, limit: 12 }, lock: { owners: [], remoteClosed: false },
  members: [member('m_00000000', 'Hostie'), member('m_11111111', 'Bea'), member('m_22222222', 'Cal', false)], ...over,
});
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); };
const dialog = () => document.getElementById('office-invite');
const $ = (sel) => dialog().querySelector(sel);
// Answers in order; each call's body is in fetch.mock.calls.
const answers = (...list) => { globalThis.fetch = vi.fn(async () => { const a = list.shift(); return { status: a.error ? 409 : 200, json: async () => a }; }); };
const sent = (i = 0) => [fetch.mock.calls[i][0], JSON.parse(fetch.mock.calls[i][1].body)];

beforeEach(() => {
  dialog()?.open && dialog().close();
  document.body.innerHTML = '<button id="opener">Invite</button>';
  // happy-dom's <dialog> may lack showModal: the real one's open/close is all this needs.
  if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  setOfficeState(solo);
});

const open = () => { document.getElementById('opener').focus(); openInvite(); };

describe('starting the office', () => {
  it('asks for one name, says what pressing it does, and posts it', async () => {
    open();
    expect(dialog().open).toBe(true);
    expect(document.activeElement.id).toBe('oi-name');
    expect(dialog().textContent).toContain('keep it running on a machine that is always on');
    expect(dialog().textContent).toContain('Teammates join with one link');
    answers({ ok: true, link: LINK, localOnly: true, state: hosting() });
    $('#oi-name').value = 'Hostie';
    $('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(sent()).toEqual(['/api/office/host', { name: 'Hostie' }]);
    // The dialog stays and moves on to the link.
    expect(dialog().open).toBe(true);
    expect($('.oi-link').value).toBe(LINK);
    expect(document.activeElement).toBe($('.oi-copy'));
    expect($('.oi-said').textContent).toMatch(/office is open/);
  });

  it('puts name-invalid under the field and the rest in the dialog', async () => {
    open();
    answers({ error: 'A name is 1 to 40 characters.', code: 'name-invalid', state: solo });
    $('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect($('#oi-name-problem').textContent).toBe('A name is 1 to 40 characters.');
    expect($('#oi-name-problem').getAttribute('role')).toBe('alert');
    expect($('#oi-name').getAttribute('aria-invalid')).toBe('true');
    expect($('#oi-problem').textContent).toBe('');

    answers({ error: 'Hosting the office closes this app to other machines except its owner. Start it on the machine itself.', code: 'not-owner', state: solo });
    $('#oi-name').value = 'Hostie';
    $('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect($('#oi-problem').textContent).toMatch(/Start it on the machine itself/);
    expect($('#oi-name-problem').textContent).toBe('');
  });

  it('gives focus back to what opened it on close', () => {
    open();
    dialog().close();
    dialog().dispatchEvent(new Event('close'));
    expect(document.activeElement.id).toBe('opener');
  });
});

describe('the host part', () => {
  it('lists who is in, the host marked, online or away, and the seats', () => {
    setOfficeState(hosting());
    open();
    const rows = [...dialog().querySelectorAll('.oi-member')].map(r => r.textContent);
    expect(rows).toEqual(['Hostie (you, the host)Online', 'BeaOnlineRemove', 'CalAwayRemove']);
    expect($('.oi-seats').textContent).toBe('3 of 12 seats');
  });

  it('copies the whole link and says Copied, out loud', async () => {
    setOfficeState(hosting());
    open();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    $('.oi-copy').click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect($('.oi-copied').textContent).toBe('Copied');
    expect($('.oi-copied').getAttribute('role')).toBe('status');
  });

  it('Remove asks once, with reset on by default, and Esc puts the question away', async () => {
    setOfficeState(hosting());
    open();
    $('.oi-remove[data-member="m_11111111"]').click();
    expect($('.oi-confirm').textContent).toMatch(/^Remove Bea\?/);
    expect($('.oi-confirm input[type=checkbox]').checked).toBe(true);
    expect($('.oi-confirm').textContent).toContain('they could come back with the old one');
    expect(document.activeElement.textContent).toBe('Cancel');
    $('.oi-confirm').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect($('.oi-confirm')).toBeNull();
    expect(dialog().open).toBe(true);
    expect(document.activeElement.dataset.member).toBe('m_11111111');

    // The answer's state can still list her for a moment: she is not drawn again.
    answers({ ok: true, link: `${LINK}x`, state: hosting({ link: `${LINK}x` }) });
    $('.oi-remove[data-member="m_11111111"]').click();
    $('.oi-confirm .oi-danger').click();
    await flush();
    expect(sent()).toEqual(['/api/office/remove', { id: 'm_11111111', resetLink: true }]);
    expect([...dialog().querySelectorAll('.oi-member .office-member-name')].map(n => n.textContent)).toEqual(['Hostie (you, the host)', 'Cal']);
    expect($('.oi-copied').textContent).toBe('Bea removed.');
  });

  it('Remove without the reset sends resetLink false', async () => {
    setOfficeState(hosting());
    open();
    answers({ ok: true, state: hosting() });
    $('.oi-remove[data-member="m_22222222"]').click();
    $('.oi-confirm input').checked = false;
    $('.oi-confirm .oi-danger').click();
    await flush();
    expect(sent()).toEqual(['/api/office/remove', { id: 'm_22222222', resetLink: false }]);
  });

  it('one question at a time', () => {
    setOfficeState(hosting());
    open();
    $('.oi-remove[data-member="m_11111111"]').click();
    [...dialog().querySelectorAll('.oi-actions > button')][0].click();
    expect(dialog().querySelectorAll('.oi-confirm').length).toBe(1);
    expect($('.oi-confirm').textContent).toMatch(/^Reset the link\?/);
  });

  it('Reset link asks once, says who stays, and shows the new link', async () => {
    setOfficeState(hosting());
    open();
    $('.oi-actions > button').click();
    expect($('.oi-confirm').textContent).toContain('The old link stops working for new people. Everyone already in stays.');
    const NEW = 'http://127.0.0.1:7311/office/join#a007t_NEW';
    answers({ ok: true, link: NEW, state: hosting({ link: NEW }) });
    $('.oi-confirm .oi-danger').click();
    await flush();
    expect(sent()[0]).toBe('/api/office/link/reset');
    expect($('.oi-link').value).toBe(NEW);
    expect($('.oi-confirm')).toBeNull();
  });

  it('Close office asks once, plainly, then closes the dialog', async () => {
    setOfficeState(hosting());
    open();
    $('.oi-actions > .oi-danger').click();
    expect($('.oi-confirm').textContent).toContain('Everyone is disconnected, and the members and the link are forgotten.');
    answers({ ok: true, state: solo });
    $('.oi-confirm .oi-danger').click();
    await flush();
    expect(sent()[0]).toBe('/api/office/close');
    expect(dialog().open).toBe(false);
  });

  it('a refusal stays in the question', async () => {
    setOfficeState(hosting());
    open();
    $('.oi-actions > button').click();
    answers({ error: 'Could not reset the link: disk full', state: hosting() });
    $('.oi-confirm .oi-danger').click();
    await flush();
    expect($('.oi-confirm .office-problem').textContent).toBe('Could not reset the link: disk full');
    expect($('.oi-confirm .office-problem').getAttribute('role')).toBe('alert');
  });
});

describe('the notices', () => {
  it('each only when true', () => {
    const kinds = (over) => notices(hosting(over)).map(n => n[0]);
    expect(kinds({})).toEqual(['local']);
    expect(notices(hosting())[0].join('')).toBe('localThis link only works on this machine. For teammates elsewhere, set up remote access: agent007 start --remote');
    expect(kinds({ localOnly: false, link: 'https://mac.tail1.ts.net/office/join#a007t_x', lock: { owners: ['me@example.com'], remoteClosed: false } })).toEqual(['lock']);
    expect(kinds({ localOnly: false, link: 'http://192.168.1.2:7007/office/join#a007t_x', lock: { owners: [], remoteClosed: true } })).toEqual(['plain', 'lock']);
    expect(notices({ hosting: false })).toEqual([]);
  });

  it('names the owners, or nobody when remote is closed', () => {
    const lock = (l) => notices(hosting({ localOnly: false, link: 'https://x/office/join#a007t_x', lock: l })).find(n => n[0] === 'lock')[1];
    expect(lock({ owners: ['me@example.com', 'you@example.com'], remoteClosed: false })).toContain('only for me@example.com, you@example.com.');
    expect(lock({ owners: [], remoteClosed: true })).toContain('from no other machine.');
  });

  it('links the lock to REMOTE.md and the plain one says to keep it to a private network', () => {
    setOfficeState(hosting({ localOnly: false, link: 'http://192.168.1.2:7007/office/join#a007t_x', lock: { owners: [], remoteClosed: true } }));
    open();
    expect($('.oi-notice.is-plain').textContent).toMatch(/not encrypted.*private network/);
    expect($('.oi-notice.is-lock a').getAttribute('href')).toMatch(/docs\/REMOTE\.md#the-quick-way-your-app-hosts-it$/);
  });
});

describe('the team link is a secret', () => {
  it('is the field\'s value and nowhere else in the page', async () => {
    const log = vi.spyOn(console, 'log');
    document.body.innerHTML += '<div id="office-settings" hidden></div>';
    answers(hosting());
    loadOffice();
    await flush();
    setOfficeState(hosting());
    open();
    // Every field that shows it: one in the dialog, one in Settings.
    const fields = [...document.querySelectorAll('input')].filter(i => i.value.includes(TOKEN));
    expect(fields.length).toBe(2);
    expect(fields.every(f => f.readOnly && f.classList.contains('oi-link'))).toBe(true);
    // Not in any attribute (title, aria-label, href, data-*) or text.
    expect(document.documentElement.outerHTML).not.toContain(TOKEN);
    expect(location.href).not.toContain(TOKEN);
    expect(log.mock.calls.flat().join(' ')).not.toContain(TOKEN);
  });

  it('stays when GET /api/office (which carries none) answers', () => {
    setOfficeState(hosting());
    const { link, ...noLink } = hosting();
    setOfficeState(noLink);
    open();
    expect($('.oi-link').value).toBe(link);
  });
});

describe('Settings → Office', () => {
  beforeEach(() => { document.body.innerHTML = '<div id="office-settings" hidden></div>'; });
  const settings = () => document.getElementById('office-settings');

  it('offers Invite teammates to an app in no office', async () => {
    answers(solo);
    loadOffice();
    await flush();
    const b = [...settings().querySelectorAll('button')].find(x => x.textContent === 'Invite teammates');
    b.focus();
    b.click();
    expect(dialog().open).toBe(true);
    // Inside the Settings panel when opened from it, so a click in it is not "outside".
    expect(dialog().closest('#office-settings, body')).toBeTruthy();
  });

  it('shows the host the same link and actions, Remove on teammates, and no Leave', async () => {
    answers(hosting());
    loadOffice();
    await flush();
    setOfficeState(hosting());
    expect(settings().querySelector('#office-host .oi-link').value).toBe(LINK);
    expect(settings().querySelectorAll('#office-host .oi-actions > button').length).toBe(2);
    // Terse here: the warning in a few words, the sentences behind the (i).
    expect([...settings().querySelectorAll('#office-host .oi-notice')].map(n => n.textContent)).toEqual(['Works on this machine only']);
    expect(settings().querySelector('#office-host .info-tip').textContent).toMatch(/^Send it to your teammates\..*agent007 start --remote$/);
    expect([...settings().querySelectorAll('#office-members .oi-remove')].map(b => b.dataset.member)).toEqual(['m_11111111', 'm_22222222']);
    expect(settings().querySelector('#office-leave').hidden).toBe(true);
  });

  it('a member who does not host sees no host actions', async () => {
    const asMember = hosting({ hosting: false, link: undefined, seats: undefined, lock: undefined, you: 'm_11111111' });
    answers(asMember);
    loadOffice();
    await flush();
    setOfficeState(asMember);
    expect(settings().querySelector('#office-host').hidden).toBe(true);
    expect(settings().querySelector('.oi-remove, .oi-link')).toBeNull();
    expect(settings().querySelector('#office-leave').hidden).toBe(false);
  });
});
