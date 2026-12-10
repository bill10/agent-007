// @vitest-environment happy-dom
// Questions in the team office, in the page (public/modules/office-chat.js,
// and its parts in office-panel.js and office-room.js): the Chat page at a
// teammate's desk, the read-only thread of what a teammate asked my agent,
// the row's button and the unread counts. Everything from another app is text.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setOfficeState } from '../public/modules/office-settings.js';
import { setupOfficePanel } from '../public/modules/office-panel.js';
import { setRoomState, walkTo } from '../public/modules/office-room.js';
import { cleanItem, countText, setOfficeThread, timeText } from '../public/modules/office-chat.js';

const PAGE = `
  <header class="app-topbar"><button id="btn-job-board"></button></header>
  <div class="main">
    <button class="explorer-reopen-btn" id="btn-reopen-explorer" style="display:none"><svg></svg></button>
    <div class="explorer" id="explorer-panel"><div class="explorer-header"><span class="explorer-label">Projects</span><span class="explorer-header-actions"><button id="btn-toggle-explorer"></button></span></div><div class="explorer-content" id="explorer-content"></div></div>
    <div id="divider-explorer"></div>
    <div id="terminal-panel"><div class="tabs-wrap"><div id="terminal-tabs"></div></div></div>
  </div>
  <nav class="mobile-nav" id="mobile-nav"><button data-view="files"><svg></svg>Projects</button><button data-view="terminal">Agents</button></nav>`;
const EVIL = '<img src=x onerror=alert(1)>';
const member = (id, name, over = {}) => ({ id, name, seat: 0, character: 1, online: true, lastSeen: null, status: { line: 'Idle', by: 'server', state: 'idle', workers: 0, at: null }, ...over });
const office = (over = {}) => ({ type: 'office-state', joined: true, url: 'wss://office.example/', name: 'Sam', out: false, connection: 'online', error: null, you: 'me',
  members: [member('me', 'Sam'), member('mara', 'Mara', { position: { desk: 'mara' } }), member('jonas', 'Jonas', { online: false })], asks: {}, sideAnswers: { ok: true }, ...over });
const set = (s) => { setRoomState(s); setOfficeState(s); };       // as app.js hands a state to both
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };
const $ = (s) => document.querySelector(s);
const panel = () => $('#office-visit');
const bubbles = () => [...panel().querySelectorAll('.chat-msg')].map(b => `${b.classList.contains('mine') ? 'mine' : 'theirs'}: ${b.querySelector('.chat-text').textContent}`);
const calls = (path) => fetch.mock.calls.filter(c => c[0].startsWith(`/api/office${path}`));

let threads;
setupOfficePanel();

beforeEach(() => {
  set({ type: 'office-state', joined: false, connection: 'off', members: [] });
  document.body.className = '';
  document.body.innerHTML = PAGE;
  localStorage.clear();
  window.innerWidth = 1200;
  window.matchMedia = () => ({ matches: true, addEventListener() {} });
  threads = {};
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = new URL(url, 'http://x');
    const body = init?.body ? JSON.parse(init.body) : null;
    let data = { ok: true };
    if (u.pathname === '/api/office/thread') data = { items: threads[`${u.searchParams.get('dir')}:${u.searchParams.get('member')}`] || [] };
    if (u.pathname === '/api/office/ask' && body.text === 'refuse me') data = { error: 'One question at a time: wait for the answer to the last one.' };
    return { status: 200, json: async () => data };
  });
});

describe('with no office', () => {
  it('nothing is added: no badge, no button, no panel', () => {
    const before = document.body.innerHTML;
    set({ type: 'office-state', joined: false, connection: 'off', members: [], asks: { mara: { asked: 3, unread: 3 } } });
    expect(document.body.innerHTML).toBe(before);
    // In, and out again: as it was.
    set(office({ asks: { mara: { asked: 3, unread: 3 } } }));
    expect(document.querySelectorAll('.asked-count').length).toBe(3);
    set({ type: 'office-state', joined: false, connection: 'off', members: [] });
    expect(document.querySelector('.asked-count, .team-asked, #office-visit')).toBeNull();
  });
});

describe('the Chat page at a teammate\'s desk', () => {
  it('shows my thread with their agent: question, answer, one being looked up, a refusal', async () => {
    threads['out:mara'] = [
      { id: 'q-0000001', q: 'Which branch has the export fix?', at: '2026-01-05T10:00:00Z', state: 'answered', a: 'billing-export, not merged yet.', aAt: '2026-01-05T10:00:20Z' },
      { id: 'q-0000002', q: 'What is the deploy password?', at: '2026-01-05T10:01:00Z', state: 'refused', refused: 'failed', message: 'The agent could not answer this one.', aAt: '2026-01-05T10:01:05Z' },
      { id: 'q-0000003', q: 'And who reviews it?', at: '2026-01-05T10:02:00Z', state: 'waiting', sentAt: 1 },
    ];
    set(office());
    walkTo('mara');
    await vi.waitFor(() => expect(document.body.classList.contains('office-visit-open')).toBe(true), { timeout: 8000 });
    await flush();
    expect(panel().querySelector('.ask-note').textContent).toMatch(/^You can ask, not instruct\. Mara’s agent answers on the side, reading only/);
    expect(bubbles()).toEqual([
      'mine: Which branch has the export fix?', 'theirs: billing-export, not merged yet.',
      'mine: What is the deploy password?', 'theirs: The agent could not answer this one.',
      'mine: And who reviews it?', 'theirs: Looking it up',
    ]);
    expect(panel().querySelectorAll('.ask-refused').length).toBe(1);
    expect(panel().querySelector('.ask-compose').hidden).toBe(false);
    expect(panel().querySelector('.ask-withdraw')).toBeNull();          // sent, and their app is there: not mine to take back

    // Asking: one call to my own app, and the box empties.
    const input = panel().querySelector('textarea');
    input.value = '  Is main green?  ';
    panel().querySelector('form').requestSubmit();
    await flush();
    expect(JSON.parse(calls('/ask')[0][1].body)).toEqual({ member: 'mara', text: 'Is main green?' });
    expect(input.value).toBe('');
    // Refused by my own app: its sentence under the box, and my words kept.
    input.value = 'refuse me';
    panel().querySelector('form').requestSubmit();
    await flush();
    expect(panel().querySelector('.ask-problem').textContent).toBe('One question at a time: wait for the answer to the last one.');
    expect(input.value).toBe('refuse me');

    // The answer arrives over the socket.
    setOfficeThread({ type: 'office-thread', dir: 'out', member: 'mara', items: [{ id: 'q-0000003', q: 'And who reviews it?', at: '2026-01-05T10:02:00Z', state: 'answered', a: 'Aiko.', aAt: '2026-01-05T10:02:09Z' }] });
    expect(bubbles()).toEqual(['mine: And who reviews it?', 'theirs: Aiko.']);
    // Another thread's, or the other direction's, is not this page's.
    setOfficeThread({ type: 'office-thread', dir: 'in', member: 'mara', items: [] });
    setOfficeThread({ type: 'office-thread', dir: 'out', member: 'jonas', items: [] });
    expect(bubbles()).toHaveLength(2);
    expect(calls('/read')).toHaveLength(0);       // reading my own questions marks nothing
  }, 15_000);

  it('an Away agent: the question waits, says so, and can be withdrawn', async () => {
    threads['out:jonas'] = [{ id: 'q-0000009', q: 'Where is the runbook?', at: '2026-01-05T10:00:00Z', state: 'waiting' }];
    set(office());
    walkTo('jonas');
    await vi.waitFor(() => expect(document.body.classList.contains('office-visit-open')).toBe(true), { timeout: 8000 });
    await flush();
    expect(panel().querySelector('.ask-note').textContent).toMatch(/^Jonas’s app is not connected\. You can still ask/);
    expect(panel().querySelector('textarea').placeholder).toBe('Ask Jonas’s agent; it answers when its app is back');
    expect(bubbles()).toEqual(['mine: Where is the runbook?']);
    expect(panel().querySelector('.chat-meta').textContent).toMatch(/waiting for Jonas’s app · Withdraw$/);
    panel().querySelector('.ask-withdraw').click();
    await flush();
    expect(JSON.parse(calls('/withdraw')[0][1].body)).toEqual({ member: 'jonas', id: 'q-0000009' });
  }, 15_000);

  it('whatever another app sent is text, checked again here', async () => {
    threads['out:mara'] = [
      { id: 'q-0000001', q: EVIL, at: EVIL, state: EVIL, a: `<script>alert(1)</script> the key is [hidden] ok`, aAt: 'never' },
      { id: 'q-0000002', q: 'x'.repeat(5000), at: '2026-01-05T10:00:00Z', state: 'answered', a: 'y'.repeat(9000) },
      { id: 7, q: 'no id' }, null, 'text', { id: 'q-0000003', q: { toString: () => EVIL } },
    ];
    set(office({ members: [member('me', 'Sam'), member('mara', EVIL)] }));
    walkTo('mara');
    await vi.waitFor(() => expect(document.body.classList.contains('office-visit-open')).toBe(true), { timeout: 8000 });
    await flush();
    expect(panel().querySelector('img, script, iframe, a')).toBeNull();
    const texts = [...panel().querySelectorAll('.chat-text')].map(p => p.textContent);
    expect(texts).toHaveLength(4);
    expect(texts[0]).toBe(EVIL);
    // What the host's app hid is a mark, not a gap (8.4).
    expect(texts[1]).toBe(`<script>alert(1)</script> the key is hidden by ${EVIL}’s app ok`);
    expect(panel().querySelector('.ask-hidden').textContent).toBe(`hidden by ${EVIL}’s app`);
    expect(texts[2]).toHaveLength(1000);
    expect(texts[3]).toHaveLength(4000);
    expect(cleanItem({ id: 'q', q: 'x', state: 'nonsense', message: 5, a: [] })).toMatchObject({ state: 'answered', a: '', message: '' });
    expect(timeText('nonsense')).toBe('');
  }, 15_000);
});

describe('what a teammate asked my agent', () => {
  it('a button on their row with the count, the unread total where the list is out of sight, and a read-only thread', async () => {
    threads['in:mara'] = [{ id: 'q-0000001', q: 'Is the migration done?', at: '2026-01-05T10:00:00Z', state: 'answered', a: 'Yes, since this morning.', aAt: '2026-01-05T10:00:12Z' },
      { id: 'q-0000002', q: 'And the backfill?', at: '2026-01-05T10:01:00Z', state: 'pending' }];
    set(office({ asks: { mara: { asked: 2, unread: 2 }, jonas: { asked: 1, unread: 0 }, me: { asked: 9, unread: 9 }, ghost: { asked: 4, unread: 4 }, __proto__: { asked: 1, unread: 1 } } }));
    const row = (id) => $(`.team-row[data-id="${id}"]`);
    expect(row('mara').querySelector('.team-asked').textContent).toBe('2new, asked your agent');
    expect(row('mara').querySelector('.team-asked').getAttribute('aria-label')).toBe('Mara asked your agent 2 questions, 2 unread. Open the thread');
    expect(row('jonas').querySelector('.team-asked').textContent).toBe('asked your agent · 1');
    expect(row('me').querySelector('.team-asked')).toBeNull();
    expect(row('me').querySelector('.team-rename')).not.toBeNull();
    // The total: on the reopen strip and the phone's Team button; not on the Teammates tab while its list shows.
    const [tab, strip, phone] = [$('.team-tab[data-side="team"] .asked-count'), $('#btn-reopen-explorer .asked-count'), $('#mobile-nav [data-view="files"] .asked-count')];
    expect([tab.hidden, strip.hidden, phone.hidden]).toEqual([true, false, false]);
    expect(strip.textContent).toBe('2');
    $('.team-tab[data-side="projects"]').click();
    expect(tab.hidden).toBe(false);
    $('.team-tab[data-side="team"]').click();
    expect(document.querySelector('[class*="toast"]')).toBeNull();

    // Opening it: no walking, no box, and it is read.
    row('mara').querySelector('.team-asked').click();
    await flush();
    expect(document.body.classList.contains('office-visit-open')).toBe(true);
    expect(document.querySelector('.or-walker')).toBeNull();
    expect(panel().querySelector('.ov-name').textContent).toBe('Mara asked your agent');
    expect(panel().querySelector('.ask-dir').textContent).toBe('Mara asks your agent. Read-only: Mara’s questions and your Agent007’s answers. None of this is in your own chat.');
    expect(panel().querySelector('.ask-compose').hidden).toBe(true);
    expect(panel().querySelector('.billion-status').hidden).toBe(true);
    expect(bubbles()).toEqual(['theirs: Is the migration done?', 'mine: Yes, since this morning.', 'theirs: And the backfill?', 'mine: Looking it up']);
    expect([...panel().querySelectorAll('.ask-who')].map(w => w.textContent)).toEqual(['Mara', 'Your agent', 'Mara', 'Your agent']);
    expect(JSON.parse(calls('/read')[0][1].body)).toEqual({ member: 'mara' });
    expect(row('mara').querySelector('.team-asked').getAttribute('aria-pressed')).toBe('true');
    expect(row('mara').classList.contains('is-active')).toBe(false);       // I am not at her desk
    // My app says it is read: the counts go.
    set(office({ asks: { mara: { asked: 2, unread: 0 } } }));
    expect(row('mara').querySelector('.team-asked').textContent).toBe('asked your agent · 2');
    expect([tab.hidden, strip.hidden, phone.hidden]).toEqual([true, true, true]);
    expect(row('jonas').querySelector('.team-asked')).toBeNull();
    // The button again puts it away.
    row('mara').querySelector('.team-asked').click();
    expect(document.body.classList.contains('office-visit-open')).toBe(false);
  });

  it('counts past nine read "9+", and nonsense counts show nothing', () => {
    expect(countText(9)).toBe('9');
    expect(countText(10)).toBe('9+');
    set(office({ asks: { mara: { asked: 40, unread: 12 }, jonas: { asked: '<b>', unread: -3 } } }));
    expect($('#btn-reopen-explorer .asked-count').textContent).toBe('9+');
    expect($('.team-row[data-id="mara"] .team-asked b').textContent).toBe('9+');
    expect($('.team-row[data-id="jonas"] .team-asked')).toBeNull();
    set(office({ asks: 'nonsense' }));
    expect(document.querySelector('.team-asked')).toBeNull();
  });
});
