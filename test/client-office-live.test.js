// @vitest-environment happy-dom
// The Live page (public/modules/office-live.js, docs/office-spec.md 3.6 and
// 8.3): a teammate's screen drawn as plain text with colour runs. Whatever a
// host's app sends, the page makes text nodes and spans from it and nothing else.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const sent = [];
vi.mock('../public/modules/ws.js', () => ({ send: (m) => { sent.push(m); return true; }, connected: () => true }));

const { setRoomState, walkTo } = await import('../public/modules/office-room.js');
const { setOfficeState } = await import('../public/modules/office-settings.js');
const { setupOfficeLive, onLiveMessage, liveReconnected, rowNodes, frameColor, liveSentence } = await import('../public/modules/office-live.js');
const { F_BOLD, F_HIDDEN, F_INVERSE, F_UNDERLINE } = await import('../public/modules/office-frame.js');

const PAGE = `
  <header class="app-topbar"><button id="btn-job-board"></button></header>
  <div class="main">
    <div class="explorer" id="explorer-panel"></div>
    <div id="terminal-panel"><div class="tabs-wrap"><div id="terminal-tabs"></div></div>
      <div class="billion-bar" id="billion-bar"><span id="billion-cli"></span></div></div>
  </div>
  <nav class="mobile-nav" id="mobile-nav"><button data-view="files"></button><button data-view="terminal"></button></nav>`;
const member = (id, name, extra = {}) => ({ id, name, seat: 0, character: 1, online: true, lastSeen: null, position: { desk: id }, status: { line: 'Idle', by: 'server', state: 'idle', workers: 0, at: null }, ...extra });
const office = (extra = {}) => ({ type: 'office-state', joined: true, connection: 'online', you: 'me', name: 'Sam', out: false, live: null, livePaused: false, blocked: [], watching: [],
  members: [member('me', 'Sam', { position: { desk: 'mara', spot: 0 } }), member('mara', 'Mara')], ...extra });
const set = (s) => { setRoomState(s); setOfficeState(s); };
const panel = () => document.getElementById('office-visit');
const tab = (name) => [...panel().querySelectorAll('.ov-tabs [role="tab"]')].find(b => b.textContent === name);
const frame = (lines, cols = 40) => ({ cols, rows: lines.length, lines });

let ready = false;
beforeEach(() => {
  vi.useFakeTimers();
  document.body.className = '';
  document.body.innerHTML = PAGE;
  document.body.dataset.view = 'terminal';
  window.innerWidth = 1440;
  sent.length = 0;
  globalThis.fetch = vi.fn(async () => ({ status: 200, json: async () => ({ ok: true }) }));
  setupOfficeLive();      // adds the page once; the Pause button each time, into this test's bar
  ready = true;
  set(office());          // I am standing at Mara's desk: her panel is out
});
afterEach(() => {
  set({ type: 'office-state', joined: false, connection: 'off', members: [] });
  vi.useRealTimers();
});

describe('a row of a frame', () => {
  it('is text nodes and spans, whatever the text says', () => {
    const hostile = '<img src=x onerror=alert(1)><script>alert(2)</script>\x1b[31m&amp;';
    const row = document.createElement('div');
    row.append(...rowNodes(hostile, [5, 1, -1, F_BOLD], 'Mara'));
    expect(row.textContent).toBe(hostile);
    expect(row.querySelector('img, script, a, iframe, style')).toBeNull();
    expect([...row.querySelectorAll('*')].every(n => n.tagName === 'SPAN')).toBe(true);
    expect(row.firstChild.style.fontWeight).toBe('700');
  });

  it('colours come from numbers only: the palette, the cube, greys and rgb', () => {
    expect(frameColor(-1)).toBe('');
    expect(frameColor(1)).toMatch(/^#[0-9a-f]{6}$/);
    expect(frameColor(9)).toMatch(/^#[0-9a-f]{6}$/);
    expect(frameColor(16)).toBe('rgb(0,0,0)');
    expect(frameColor(196)).toBe('rgb(255,0,0)');
    expect(frameColor(232)).toBe('rgb(8,8,8)');
    expect(frameColor(256 + 0x102030)).toBe('rgb(16,32,48)');
    for (const bad of ['red', 'url(x)', 1.5, null, undefined, {}]) expect(frameColor(bad)).toBe('');
    const [span] = rowNodes('ab', [2, 256, 256 + 0xff0000, F_INVERSE | F_UNDERLINE]);
    expect(span.style.color).toMatch(/255, ?0, ?0|#ff0000/);
    expect(span.style.textDecoration).toContain('underline');
  });

  it('what the host hid is a mark as wide as what was there, saying whose app hid it', () => {
    const [before, mark, after] = rowNodes(`KEY=${' '.repeat(30)} ok`, [4, -1, -1, 0, 30, -1, -1, F_HIDDEN], 'Mara');
    expect(before).toBe('KEY=');
    expect(mark.className).toBe('ol-hid');
    expect(mark.style.width).toBe('30ch');
    expect(mark.textContent).toBe('hidden by Mara’s app');
    expect(after).toBe(' ok');
    expect(rowNodes('        ', [8, -1, -1, F_HIDDEN], 'Mara')[0].textContent).toBe('hidden');
    const small = rowNodes('    ', [4, -1, -1, F_HIDDEN], 'Mara')[0];
    expect(small.textContent).toBe('');
    expect(small.title).toBe('hidden by Mara’s app');
  });
});

describe('the Live page', () => {
  it('is a tab in the teammate panel; the panel opens on the first page and asks for nothing', () => {
    expect([...panel().querySelectorAll('.ov-tabs [role="tab"]')].map(b => b.textContent)).toEqual(['Status', 'Live']);
    expect(tab('Status').getAttribute('aria-selected')).toBe('true');
    expect(panel().querySelector('.ol-page').hidden).toBe(true);
    expect(sent).toEqual([]);      // standing at the desk is not watching
  });

  it('asks its app when opened, draws what comes, and stops the moment it is closed', () => {
    tab('Live').click();
    expect(sent).toEqual([{ type: 'office-live', open: true }]);
    const page = panel().querySelector('.ol-page');
    expect(page.hidden).toBe(false);
    expect(panel().querySelector('.ov-body').hidden).toBe(true);
    expect(page.querySelector('.ol-bar').textContent).toBe('LiveMara’s Agent007 screen, right now. Read-only, no history.');
    expect(page.querySelector('.ol-note').textContent).toBe('Opening Mara’s screen…');
    // Nothing on the page takes input.
    expect(page.querySelector('input, textarea, select, button, form, [contenteditable], a')).toBeNull();

    onLiveMessage({ type: 'office-live', from: 'mara', frame: frame([['$ npm test', [1, 3, -1, 0]], [`TOKEN=${' '.repeat(12)}`, [6, -1, -1, 0, 12, -1, -1, F_HIDDEN]], ['']]) });
    const rows = [...page.querySelectorAll('.ol-row')];
    expect(rows.map(r => r.textContent)).toEqual(['$ npm test', 'TOKEN=hidden', '']);
    expect(page.querySelector('.ol-screen').style.width).toBe('40ch');
    expect(page.querySelector('.ol-note').hidden).toBe(true);
    expect(page.querySelector('.ol-legend').textContent).toBe('Grey blocks were hidden by Mara’s app.');
    expect(page.dataset.live).toBe('on');

    // Only rows that changed are redrawn.
    const first = rows[0].firstChild;
    onLiveMessage({ type: 'office-live', from: 'mara', frame: frame([['$ npm test', [1, 3, -1, 0]], ['done'], ['']]) });
    expect(page.querySelectorAll('.ol-row')[0].firstChild).toBe(first);
    expect(page.querySelectorAll('.ol-row')[1].textContent).toBe('done');
    expect(page.querySelector('.ol-legend').hidden).toBe(true);

    tab('Status').click();
    expect(sent.at(-1)).toEqual({ type: 'office-live', open: false });
    expect(page.querySelectorAll('.ol-row')).toHaveLength(0);      // the screen is not kept behind the other page
    // A frame that arrives late is not drawn.
    onLiveMessage({ type: 'office-live', from: 'mara', frame: frame([['late']]) });
    expect(page.querySelectorAll('.ol-row')).toHaveLength(0);
  });

  it('draws a hostile frame as inert text, or not at all', () => {
    tab('Live').click();
    const page = panel().querySelector('.ol-page');
    onLiveMessage({ type: 'office-live', from: 'mara', frame: frame([['<img src=x onerror=alert(1)>\x1b]0;x\x07\x1b[2J', [4, 2, -1, 0]], ['<script>alert(1)</script>']]) });
    expect(page.querySelector('img, script, iframe, a')).toBeNull();
    expect(page.querySelectorAll('.ol-row')[0].textContent).toBe('<img src=x onerror=alert(1)> ]0;x  [2J');
    expect(page.querySelectorAll('.ol-row')[1].textContent).toBe('<script>alert(1)</script>');
    // Wrong shapes, colours that are not numbers, a frame from someone else: the screen stays as it was.
    const before = page.querySelector('.ol-screen').innerHTML;
    for (const bad of [
      { cols: 40, rows: 2, lines: [['a']] },
      { cols: 9999, rows: 1, lines: [['a']] },
      { cols: 40, rows: 1, lines: [['a', [1, 'red;background:url(//x)', -1, 0]]] },
      { cols: 40, rows: 1, lines: [['a', [1, -1, -1, 4096]]] },
      { cols: 40, rows: 1, lines: ['<b>'] },
      'frame', null,
    ]) onLiveMessage({ type: 'office-live', from: 'mara', frame: bad });
    onLiveMessage({ type: 'office-live', from: 'priya', frame: frame([['not the desk I am at']]) });
    expect(page.querySelector('.ol-screen').innerHTML).toBe(before);
  });

  it('says in one sentence why there is no screen, and keeps none behind the sentence', () => {
    tab('Live').click();
    const page = panel().querySelector('.ol-page'), note = page.querySelector('.ol-note');
    onLiveMessage({ type: 'office-live', from: 'mara', frame: frame([['secret-looking text']]) });
    for (const [off, says] of [['off', 'Mara is not sharing their Agent007 screen.'], ['paused', 'Mara has paused Live.'], ['not-running', 'Mara’s Agent007 is not running.'], ['<b>x', 'Mara is not sharing their Agent007 screen.']]) {
      onLiveMessage({ type: 'office-live', from: 'mara', off });
      expect(note.textContent).toBe(says);
      expect(note.hidden).toBe(false);
      expect(page.querySelectorAll('.ol-row')).toHaveLength(0);
      expect(page.textContent).not.toContain('secret-looking');
    }
    // It asks again while it is open, so the screen is back when the host turns it back on.
    sent.length = 0;
    vi.advanceTimersByTime(5100);
    expect(sent).toEqual([{ type: 'office-live', open: true }]);
    onLiveMessage({ type: 'office-live', from: 'mara', frame: frame([['back']]) });
    expect(page.querySelector('.ol-row').textContent).toBe('back');
    // With a screen showing it does not ask again; after the socket came back, it does once.
    sent.length = 0;
    vi.advanceTimersByTime(11_000);
    expect(sent).toEqual([]);
    liveReconnected();
    expect(sent).toEqual([{ type: 'office-live', open: true }]);
  });

  it('an Away teammate has no screen, and is not asked for one', () => {
    set(office({ members: [member('me', 'Sam', { position: { desk: 'mara', spot: 0 } }), member('mara', 'Mara', { online: false })] }));
    sent.length = 0;
    tab('Live').click();
    expect(panel().querySelector('.ol-note').textContent).toBe('Mara’s app is not connected, so there is no screen to show.');
    expect(sent).toEqual([]);
    expect(liveSentence('quiet', 'Mara')).toBe('No screen from Mara’s app yet.');
  });

  it('walking away closes it', () => {
    tab('Live').click();
    onLiveMessage({ type: 'office-live', from: 'mara', frame: frame([['on screen']]) });
    sent.length = 0;
    vi.setSystemTime(Date.now() + 5000);
    set(office({ members: [member('me', 'Sam'), member('mara', 'Mara')] }));      // back at my own desk
    expect(sent).toEqual([{ type: 'office-live', open: false }]);
    expect(panel().querySelectorAll('.ol-row')).toHaveLength(0);
  });
});

describe('the host’s side', () => {
  it('a visitor with Live open is marked watching on its name tag', () => {
    set(office({ live: true, watching: ['mara'], members: [member('me', 'Sam'), member('mara', 'Mara', { position: { desk: 'me', spot: 0 } })] }));
    expect([...document.querySelectorAll('.or-tag')].map(t => t.textContent).filter(t => t !== 'You')).toEqual(['Mara · watching']);
    set(office({ live: true, watching: [], members: [member('me', 'Sam'), member('mara', 'Mara', { position: { desk: 'me', spot: 0 } })] }));
    expect([...document.querySelectorAll('.or-tag')].map(t => t.textContent).filter(t => t !== 'You')).toEqual(['Mara']);
  });

  it('Pause Live is in my own bar only while Live is on, and says who it is for', async () => {
    const pause = document.getElementById('live-pause');
    expect(pause.hidden).toBe(true);                    // not answered: off
    set(office({ live: false }));
    expect(pause.hidden).toBe(true);
    set(office({ live: true }));
    expect(pause.hidden).toBe(false);
    expect(pause.textContent).toBe('Pause Live');
    expect(pause.getAttribute('aria-pressed')).toBe('false');
    set(office({ live: true, watching: ['mara'] }));
    expect(pause.textContent).toBe('Pause Live · 1 watching');
    pause.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch.mock.calls.at(-1)[0]).toBe('/api/office/live');
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({ paused: true });
    set(office({ live: true, livePaused: true }));
    expect(pause.textContent).toBe('Live paused');
    expect(pause.getAttribute('aria-pressed')).toBe('true');
    set(office({ live: true, out: true }));
    expect(pause.hidden).toBe(true);
  });
});

describe('ink the viewer could not read', () => {
  it('falls back to the page’s own text colour; readable ink is kept', async () => {
    const { readable } = await import('../public/modules/office-live.js');
    expect(readable('rgb(10,10,10)', '#0d1117')).toBe(false);
    expect(readable('rgb(255,0,0)', '#0d1117')).toBe(true);
    const [dark] = rowNodes('x', [1, 256 + 0x0a0a0a, -1, F_BOLD]);
    expect(dark.style.color).toBe('');
    const [red] = rowNodes('x', [1, 256 + 0xff0000, -1, 0]);
    expect(red.style.color).not.toBe('');
  });
});
