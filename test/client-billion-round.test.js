// @vitest-environment happy-dom
// The Agent007 tab's "Briefing" view and status line (public/modules/round.js):
// the round's brief, one section per project with its cards, answered cards
// folding where they stand, the "3 of 7 done" counter, Earlier closed by
// default, a typed draft and the scroll kept through an update, the Chat /
// Briefing switch, and the status line's words.
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

import { send } from '../public/modules/ws.js';
import { setWaitingItems, setRoundInfo, setBillionStatus, setWaitingActive, setChatMessages } from '../public/modules/state.js';
import { renderRound, renderBillionStatus, roundModel, statusLine, setSubTab, subTab, subTabFromKey, initSubTabs, handleRoundError, _resetRound, doneNumbers } from '../public/modules/round.js';
import { renderWaiting, _resetStepTimers } from '../public/modules/waiting.js';

const ROUND = { id: '2026-10-01 15:30', label: '10/1 pm', name: 'Afternoon briefing', at: '2026-10-01T15:30:00Z', releasedAt: '2026-10-01T15:30:05Z' };
const INFO = { type: 'round-state', on: true, max: 2, current: { ...ROUND, brief: 'Billing fix shipped. Two pricing calls below.' }, next: { id: '2026-10-02 08:30', label: '10/2 am', at: Date.parse('2026-10-02T08:30:00Z') } };
const q = (n, extra = {}) => ({ id: `q${n}`, n, text: `Question ${n}?`, at: `2026-10-01T10:0${n % 10}:00Z`, status: 'open', urgency: 'normal', project: 'general', round: ROUND.id, pos: n, ...extra });
const cards = () => [...document.querySelectorAll('.round-card')].map(c => c.dataset.q);
const show = (items, info = INFO) => { setWaitingItems(items); setRoundInfo(info); renderRound(); };

beforeEach(() => {
  document.body.innerHTML = '<div id="waiting-board" data-sub="round"><div id="billion-status"></div>'
    + '<div id="billion-subtabs"><button data-sub="chat" role="tab"></button><button data-sub="round" role="tab"></button><button data-sub="terminal" role="tab"></button></div>'
    + '<div id="round-view"></div><div id="waiting-list"></div></div>';
  localStorage.clear();
  _resetRound();
  setWaitingActive(true);
  setChatMessages([]);
  setBillionStatus(null);
  vi.clearAllMocks();
});

describe('Briefing', () => {
  it('shows the brief, then one section per project with its cards, in the order the round released them', () => {
    show([q(1, { project: 'beta', pos: 1 }), q(2, { project: 'alpha', pos: 0 }), q(3, { project: 'beta', pos: 2 }),
      q(4, { round: '2026-10-01 08:30', status: 'consolidated' }), q(5, { status: 'queued', round: undefined })]);
    expect(document.querySelector('.round-title').textContent).toBe('Afternoon briefing · 10/1');
    expect(document.querySelector('.round-brief').textContent).toBe('Billing fix shipped. Two pricing calls below.');
    expect([...document.querySelectorAll('.round-dept-title')].map(h => h.textContent)).toEqual(['alpha', 'beta']);
    expect(cards()).toEqual(['q2', 'q1', 'q3']);
    expect(document.querySelector('.round-count').textContent).toBe('0 of 3 done');
  });

  it('puts a question sent outside the round first, as Needs you now', () => {
    show([q(1), q(2, { round: undefined, urgency: 'blocking', outside: true })]);
    expect([...document.querySelectorAll('.round-dept-title')].map(h => h.textContent)).toEqual(['Needs you now', 'general']);
    expect(document.querySelector('.round-dept.urgent .waiting-urgent').textContent).toBe('!');
  });

  it('answers with a tap or a typed reply, and folds an answered card where it stands', () => {
    show([q(1, { choices: ['yes', 'no'], recommended: 'no' }), q(2)]);
    const choices = [...document.querySelectorAll('[data-q="q1"] .waiting-choice')];
    expect(choices.map(b => b.firstChild.textContent)).toEqual(['no', 'yes']);
    choices[0].click();
    expect(send).toHaveBeenCalledWith({ type: 'waiting-answer', id: 'q1', answer: 'no' });
    expect(choices[1].disabled).toBe(true);

    const box = document.querySelector('[data-q="q2"] .round-reply-input');
    box.value = 'Ship it Friday';
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(send).toHaveBeenLastCalledWith({ type: 'waiting-answer', id: 'q2', answer: 'Ship it Friday' });

    const before = document.querySelector('[data-q="q1"]');
    show([q(1, { choices: ['yes', 'no'], status: 'answered', answer: 'no', answeredVia: 'app', answeredAt: new Date().toISOString() }), q(2)]);
    const after = document.querySelector('[data-q="q1"]');
    expect(after).toBe(before);   // the same node: nothing moved
    expect(after.classList.contains('done')).toBe(true);
    expect(after.querySelector('.round-card-answer').textContent).toMatch(/^✓ you answered: no/);
    expect(document.querySelector('.round-count').textContent).toBe('1 of 2 done');
    after.querySelector('.chat-link').click();
    expect(send).toHaveBeenLastCalledWith({ type: 'waiting-reopen', id: 'q1' });
  });

  it('keeps a draft, its focus and the scroll through an update that adds a card', () => {
    show([q(1), q(2)]);
    const view = document.getElementById('round-view');
    const box = document.querySelector('[data-q="q2"] .round-reply-input');
    box.value = 'half typed';
    box.dispatchEvent(new Event('input'));
    box.focus();
    view.scrollTop = 40;
    const scrolled = view.scrollTop;
    show([q(1), q(2), q(3, { round: undefined, urgency: 'blocking' })]);
    const again = document.querySelector('[data-q="q2"] .round-reply-input');
    expect(again.value).toBe('half typed');
    expect(document.activeElement).toBe(again);
    expect(view.scrollTop).toBe(scrolled);
  });

  it('shows why a tap did not go through on its card', () => {
    show([q(1, { choices: ['yes', 'no'] })]);
    document.querySelector('.waiting-choice').click();
    handleRoundError({ id: 'q1', error: 'Agent007 is not running' });
    expect(document.querySelector('[data-q="q1"] .waiting-error').textContent).toBe('Agent007 is not running');
    expect(document.querySelector('.waiting-choice').disabled).toBe(false);
  });

  it('keeps Earlier closed until asked, with what past rounds consolidated or got answered', () => {
    show([q(1), q(4, { round: 'old', status: 'consolidated', consolidatedAt: '2026-10-01T15:30:05Z' }), q(5, { round: 'old', status: 'answered', answer: 'ok', answeredAt: '2026-10-01T09:00:00Z' })]);
    const toggle = document.querySelector('.round-earlier-toggle');
    expect([toggle.textContent, toggle.getAttribute('aria-expanded'), document.getElementById('round-earlier').hidden]).toEqual(['Earlier (2)', 'false', true]);
    toggle.click();
    expect([...document.querySelectorAll('.round-earlier-what')].map(r => r.textContent)).toEqual(['consolidated', 'answered: ok']);
  });

  it('says when the next briefing is when there is nothing for the owner', () => {
    show([], { ...INFO, current: null });
    expect(document.querySelector('.round-title').textContent).toBe('No briefing yet');
    expect(document.querySelector('.round-empty').textContent).toMatch(/^Agent007's questions come in briefings, twice a day\. Next briefing .* Until then they show here as soon as Agent007 asks\.$/);
  });

  it('before the first round, shows each question as Open questions rather than an emergency', () => {
    show([q(1, { round: undefined })], { ...INFO, current: null });
    expect([...document.querySelectorAll('.round-dept-title')].map(h => h.textContent)).toEqual(['Open questions']);
  });

  it('with rounds off, shows every open question by project', () => {
    const model = roundModel([q(1, { round: undefined }), q(2, { round: undefined, project: 'x' }), q(3, { status: 'answered', round: undefined })], { on: false });
    expect(model.sections.map(s => [s.title, s.items.map(i => i.id)])).toEqual([['general', ['q1']], ['x', ['q2']]]);
  });
});

describe('the switch between Chat, This round and the terminal', () => {
  const view = () => document.getElementById('waiting-board').dataset.sub;
  const tab = (sub) => document.querySelector(`#billion-subtabs [data-sub="${sub}"]`);
  const key = (k) => document.getElementById('billion-subtabs').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  it('lists Chat first in the page, selected and on show before any script runs', () => {
    const page = new DOMParser().parseFromString(readFileSync('public/index.html', 'utf8'), 'text/html');
    expect([...page.querySelectorAll('#billion-subtabs [role="tab"]')].map(b => [b.textContent, b.dataset.sub, b.getAttribute('aria-selected')]))
      .toEqual([['Chat', 'chat', 'true'], ['Briefing', 'round', 'false'], ['Terminal', 'terminal', 'false']]);
    // Each pill controls its own panel.
    expect([...page.querySelectorAll('#billion-subtabs [role="tab"]')].map(b => page.getElementById(b.getAttribute('aria-controls'))?.id))
      .toEqual(['waiting-list', 'round-view', 'billion-term']);
    expect(page.getElementById('billion-term').getAttribute('aria-labelledby')).toBe('billion-sub-terminal');
    expect(page.getElementById('waiting-board').dataset.sub).toBe('chat');
  });

  it('opens on Chat when nothing is saved, before and after a briefing is released', () => {
    initSubTabs(vi.fn());
    show([], { ...INFO, current: null });
    expect(view()).toBe('chat');
    show([], INFO);
    initSubTabs(vi.fn());
    expect([view(), subTab(), localStorage.getItem('agent007-billion-sub')]).toEqual(['chat', 'chat', null]);
    expect([tab('chat').getAttribute('aria-selected'), tab('chat').tabIndex, tab('round').tabIndex]).toEqual(['true', 0, -1]);
  });

  it('keeps a saved Briefing pick', () => {
    localStorage.setItem('agent007-billion-sub', 'round');
    initSubTabs(vi.fn());
    expect([view(), tab('round').getAttribute('aria-selected')]).toEqual(['round', 'true']);
  });

  it('remembers a tap, and draws the thread when Chat is shown', () => {
    const chat = vi.fn();
    initSubTabs(chat);
    tab('round').click();
    expect([view(), localStorage.getItem('agent007-billion-sub')]).toEqual(['round', 'round']);
    tab('chat').click();
    expect([view(), localStorage.getItem('agent007-billion-sub')]).toEqual(['chat', 'chat']);
    expect(tab('chat').getAttribute('aria-selected')).toBe('true');
    expect(chat).toHaveBeenCalled();
    setSubTab('round');
    expect(view()).toBe('round');
  });

  it('still switches where the browser refuses to save the pick', () => {
    const full = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    initSubTabs(vi.fn());
    tab('round').click();
    expect([view(), subTab()]).toEqual(['round', 'round']);
    full.mockRestore();
  });

  it('moves along the three with the arrow keys, wrapping, and Home/End, focus following', () => {
    const onSwitch = vi.fn();
    initSubTabs(vi.fn(), onSwitch);
    key('ArrowRight');
    expect([view(), document.activeElement]).toEqual(['round', tab('round')]);
    key('ArrowRight');
    expect([view(), document.activeElement]).toEqual(['terminal', tab('terminal')]);
    // The arrows keep focus on the pills: the terminal does not take it.
    expect(onSwitch).toHaveBeenLastCalledWith('terminal', { focus: false });
    key('ArrowRight');
    expect([view(), document.activeElement]).toEqual(['chat', tab('chat')]);
    key('ArrowLeft');
    expect(view()).toBe('terminal');
    key('Home');
    expect(view()).toBe('chat');
    key('End');
    expect([view(), tab('terminal').tabIndex, tab('chat').tabIndex]).toEqual(['terminal', 0, -1]);
    expect(subTabFromKey('Enter')).toBeNull();
  });

  it('remembers the Terminal pick across a reload, and a click hands the terminal focus', () => {
    const onSwitch = vi.fn();
    initSubTabs(vi.fn(), onSwitch);
    tab('terminal').click();
    expect([view(), localStorage.getItem('agent007-billion-sub')]).toEqual(['terminal', 'terminal']);
    expect(onSwitch).toHaveBeenLastCalledWith('terminal', { focus: true });
    _resetRound();
    initSubTabs(vi.fn());
    expect([view(), subTab()]).toEqual(['terminal', 'terminal']);
    // Anything else saved reads as Chat.
    localStorage.setItem('agent007-billion-sub', 'nonsense');
    _resetRound();
    expect(subTab()).toBe('chat');
  });
});

describe('the status line', () => {
  it('says what Agent007 is doing and how many workers run, not when the next briefing is', () => {
    expect(statusLine({ running: true, working: true, text: 'reviewing PR #120', workers: 3, nextRoundAt: Date.now() + 36e5 }))
      .toBe('Working: reviewing PR #120 · 3 workers running');
    expect(statusLine({ running: true, working: true, workers: 1 })).toBe('Thinking… · 1 worker running');
    expect(statusLine({ running: true, working: false })).toBe('Idle');
    expect(statusLine({ running: true, working: false, awaitingReply: true, text: 'x' })).toBe('Replying shortly…');
    // The owner's message still queued: what Agent007 is busy with instead.
    expect(statusLine({ running: true, working: true, awaitingReply: true, requestQueued: true, text: 'Reviewing PR #120' })).toBe('Working: Reviewing PR #120');
    expect(statusLine({ running: false })).toBe('Agent007 is not running');
  });

  it('draws once per change, pulsing while Agent007 works', () => {
    setBillionStatus({ running: true, working: true, text: 'reviewing PR #120', workers: 0 });
    setRoundInfo({ on: false });
    renderBillionStatus();
    const line = document.getElementById('billion-status');
    expect([line.dataset.mood, line.textContent]).toEqual(['busy', 'Working: reviewing PR #120']);
    const dot = line.querySelector('.billion-status-dot');
    renderBillionStatus();
    expect(line.querySelector('.billion-status-dot')).toBe(dot);
    setBillionStatus({ running: true, working: false, awaitingReply: true, pending: ['m1'] });
    renderBillionStatus();
    expect([line.dataset.mood, line.textContent]).toEqual(['idle', 'Replying shortly…']);
  });
});

describe('numbered items, Done and "1d"', () => {
  it('shows each item\'s number, sends Done for it, and reads "1d 3d" typed in any card\'s box', () => {
    show([q(1, { num: 1, numRound: ROUND.id }), q(2, { num: 2, numRound: ROUND.id })]);
    expect([...document.querySelectorAll('.round-card-num')].map(n => n.textContent)).toEqual(['1', '2']);
    document.querySelector('[data-q="q2"] .round-done').click();
    expect(send).toHaveBeenLastCalledWith({ type: 'round-done', id: 'q2', nums: [2] });
    const box = document.querySelector('[data-q="q1"] .round-reply-input');
    box.value = '1d 2d';
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(send).toHaveBeenLastCalledWith({ type: 'round-done', id: 'q1', nums: [1, 2] });
    show([q(1, { num: 1, status: 'answered', answer: 'done', done: true, answeredVia: 'app', answeredAt: '2026-10-01T15:40:00Z' }), q(2, { num: 2 })]);
    expect(document.querySelector('[data-q="q1"] .round-card-answer').textContent).toBe('✓ done');
  });

  it('reads "1d" the way the server does (test/owner-rounds.test.js has the same cases)', () => {
    expect(['1d', '1d 3d', '1d, 3D', '2 d', '1', 'done', '1d3d', '12 dogs'].map(doneNumbers)).toEqual([[1], [1, 3], [1, 3], [2], null, null, null, null]);
  });
});

describe('Start the round now', () => {
  it('shows while questions wait for the next briefing, and asks the server to release it', () => {
    show([q(1)], { ...INFO, queued: 0 });
    expect(document.querySelector('.round-start')).toBeNull();
    show([q(1)], { ...INFO, queued: 4 });
    const btn = document.querySelector('.round-start');
    expect(btn.textContent).toBe('Start the briefing now (4 waiting)');
    btn.click();
    expect(send).toHaveBeenLastCalledWith({ type: 'round-start' });
    expect(document.querySelector('.round-start').disabled).toBe(true);
    show([q(1)], { ...INFO, queued: 1, current: { ...ROUND, id: 'next' } });
    expect(document.querySelector('.round-start').disabled).toBe(false);
  });
});

describe('the placeholder reply', () => {
  const owner = (id, extra = {}) => ({ id, at: new Date().toISOString(), from: 'owner', text: `Question ${id}?`, awaitsReply: true, ...extra });
  const row = id => document.querySelector(`.chat-msg[data-id="${id}"]`);
  const placeholder = () => document.querySelector('.chat-msg.placeholder');
  const placeholders = () => document.querySelectorAll('.chat-msg.placeholder');
  const said = () => placeholder().querySelector('.chat-typing-text').textContent;
  const keys = () => [...document.getElementById('waiting-list').children].map(c => c.dataset.key);
  const ago = (s) => new Date(Date.now() - s * 1000).toISOString();

  it('appears on Agent007\'s side as soon as the message is sent, a polite live region, with no box in the owner\'s bubble', () => {
    setChatMessages([owner('m1', { deliveredAt: ago(5) })]);
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: [] } });
    renderWaiting();
    const p = placeholder();
    expect(p.classList.contains('theirs')).toBe(true);
    expect(p.dataset.for).toBe('m1');
    expect(keys()).toEqual(['m1', 'turn:m1']);
    expect(said()).toBe('Working on it');
    const live = p.querySelector('.chat-typing');
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('Agent007: Working on it');
    expect(p.querySelector('.chat-dots').getAttribute('aria-hidden')).toBe('true');
    // The timer sits outside the live region, so it is never read out each second.
    expect(live.querySelector('.chat-step-timer')).toBeNull();
    expect(p.querySelector('.chat-typing-meta').getAttribute('aria-hidden')).toBe('true');
    expect(p.querySelector('.chat-typing-meta').textContent).toBe('5 s');
    expect(p.classList.contains('active')).toBe(true);
    expect(p.querySelector('.chat-work-details').hidden).toBe(true);
    expect(row('m1').querySelector('.chat-typing, .chat-step')).toBeNull();
    expect(row('m1').querySelector('.chat-meta').textContent).not.toMatch(/waiting/);
  });

  it('says the newest step, updated in place, with the steps so far as Work details', () => {
    setChatMessages([owner('m1', { deliveredAt: ago(20) })]);
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: [{ text: 'Listing the folder', at: ago(3), kind: 'tool' }] } });
    renderWaiting();
    const p = placeholder();
    const live = p.querySelector('.chat-typing');
    expect(said()).toBe('Listing the folder');
    expect(p.querySelector('.chat-work-details summary').textContent).toBe('Work details (1 step)');
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: [
      { text: 'Listing the folder', at: ago(3), kind: 'tool' },
      { text: 'Reading …/billion/STATE.md', at: ago(1), kind: 'tool' },
    ] } });
    renderWaiting();
    // The same node and the same live region: only its words changed.
    expect(placeholder()).toBe(p);
    expect(p.querySelector('.chat-typing')).toBe(live);
    expect(said()).toBe('Reading …/billion/STATE.md');
    expect(p.querySelector('.chat-typing-text wbr')).not.toBeNull();
    const items = [...p.querySelectorAll('.chat-step')];
    expect(items.map(li => li.querySelector('.chat-step-text').textContent)).toEqual(['Listing the folder', 'Reading …/billion/STATE.md']);
    expect(items.map(li => li.classList.contains('current'))).toEqual([false, true]);
    expect(items.every(li => li.querySelector('time'))).toBe(true);
    expect(p.querySelectorAll('.chat-step-timer')).toHaveLength(1);
    // The whole turn's time, from when Agent007 was given it, beside the live line.
    expect(p.querySelector('.chat-typing-meta .chat-step-timer').textContent).toBe('20 s');
    expect(p.querySelector('.chat-typing-row').contains(p.querySelector('.chat-typing-meta'))).toBe(true);
    expect(p.querySelector('.chat-typing').contains(p.querySelector('.chat-typing-meta'))).toBe(false);
  });

  it('ticks its timer once a second in place', () => {
    _resetStepTimers();
    vi.useFakeTimers();
    try {
      setChatMessages([owner('m1', { deliveredAt: ago(12) })]);
      setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: [{ text: 'Found two failed jobs', at: ago(2), kind: 'status' }] } });
      renderWaiting();
      const timer = placeholder().querySelector('.chat-step-timer');
      expect(timer.textContent).toBe('12 s');
      vi.advanceTimersByTime(3000);
      expect(timer.textContent).toBe('15 s');
    } finally { _resetStepTimers(); vi.useRealTimers(); }
  });

  it('keeps Work details open through an update, and its log follows the newest step', () => {
    setChatMessages([owner('m1')]);
    const steps = Array.from({ length: 30 }, (_, i) => ({ text: `Step ${i}`, at: ago(60 - i), kind: 'status' }));
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: steps } });
    renderWaiting();
    const details = placeholder().querySelector('details');
    details.open = true;
    const log = details.querySelector('.chat-step-log');
    Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 900 });
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: [...steps, { text: 'Step 30', at: ago(0), kind: 'status' }] } });
    renderWaiting();
    expect(placeholder().querySelector('details')).toBe(details);
    expect(details.open).toBe(true);
    expect(log.scrollTop).toBe(900);
  });

  it('becomes the reply where it stands, with Work details closed (or still open if the owner opened them)', () => {
    const steps = [{ text: 'Listing the folder', at: ago(9), kind: 'tool' }, { text: 'Reading STATE.md', at: ago(4), kind: 'tool' }];
    setChatMessages([owner('m1', { workDetails: steps })]);
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: steps } });
    renderWaiting();
    setChatMessages([owner('m1', { workDetails: steps }), { id: 'a1', at: new Date().toISOString(), from: 'agent007', text: 'Seven files; STATE.md says not started.', replyTo: 'm1', workDetails: steps }]);
    setBillionStatus({ running: true, working: false, pending: [], currentRequest: null, progress: {} });
    renderWaiting();
    expect(placeholders()).toHaveLength(0);
    expect(keys()).toEqual(['m1', 'turn:m1']);
    expect(row('m1').classList.contains('pending')).toBe(false);
    const details = row('a1').querySelector('details.chat-work-details');
    expect(details.open).toBe(false);
    expect(details.querySelector('summary').textContent).toBe('Work details (2 steps)');
    expect(details.querySelector('.chat-step-timer')).toBeNull();
    expect(details.querySelector('.current')).toBeNull();
    details.open = true;
    renderWaiting();
    expect(row('a1').querySelector('details')).toBe(details);

    // Opened while Agent007 worked: still open on the reply.
    setChatMessages([owner('m2')]);
    setBillionStatus({ running: true, working: true, pending: ['m2'], currentRequest: 'm2', progress: { m2: steps } });
    renderWaiting();
    placeholder().querySelector('details').open = true;
    setChatMessages([owner('m2'), { id: 'a2', from: 'agent007', text: 'Done.', replyTo: 'm2', workDetails: steps }]);
    setBillionStatus({ running: true, working: false, pending: [], progress: {} });
    renderWaiting();
    expect(row('a2').querySelector('details').open).toBe(true);
  });

  it('never duplicates a tell_owner shown mid-turn: that bubble stays, the placeholder stays last, and when it binds as the reply the placeholder goes', () => {
    setChatMessages([owner('m1'), { id: 't1', from: 'agent007', text: 'Looking now, one sec.' }]);
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: [] } });
    renderWaiting();
    expect(keys()).toEqual(['m1', 't1', 'turn:m1']);
    // The closing text said the same words: that bubble becomes the reply (owner.js turnReply).
    setChatMessages([owner('m1'), { id: 't1', from: 'agent007', text: 'Looking now, one sec.', replyTo: 'm1' }]);
    setBillionStatus({ running: true, working: false, pending: [], progress: {} });
    renderWaiting();
    expect(keys()).toEqual(['m1', 'turn:m1']);
    expect(placeholders()).toHaveLength(0);
    expect(document.querySelectorAll('.chat-msg.theirs')).toHaveLength(1);
    expect(row('t1')).not.toBeNull();
  });

  it('goes when the turn closes with no reply, and the message reads "no reply"', () => {
    setChatMessages([owner('m1')]);
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: [] } });
    renderWaiting();
    expect(placeholders()).toHaveLength(1);
    setChatMessages([owner('m1', { noReply: true })]);
    setBillionStatus({ running: true, working: false, pending: ['m1'], currentRequest: 'm1', progress: { m1: [] } });
    renderWaiting();
    expect(placeholders()).toHaveLength(0);
    expect(row('m1').classList.contains('pending')).toBe(true);
    expect(row('m1').querySelector('.chat-meta').textContent).toContain('no reply');
  });

  it('shows one placeholder for the message being answered; a queued or later message waits quietly in its own meta line', () => {
    setChatMessages([owner('m1', { deliveredAt: ago(5) }), owner('m2', { deliveredAt: ago(2) }), owner('m3', { queued: true })]);
    setBillionStatus({ running: true, working: true, pending: ['m1', 'm2', 'm3'], currentRequest: 'm1', progress: { m1: ['Checking first'], m2: [], m3: [] } });
    renderWaiting();
    expect(placeholders()).toHaveLength(1);
    expect(placeholder().dataset.for).toBe('m1');
    expect(keys()).toEqual(['m1', 'm2', 'm3', 'turn:m1']);
    expect(said()).toBe('Checking first');
    expect(row('m2').querySelector('.chat-meta').textContent).toContain('waiting for Agent007…');
    expect(row('m3').querySelector('.chat-meta').textContent).toContain('queued');
    expect(row('m3').classList.contains('queued')).toBe(true);
    expect(document.body.textContent).not.toMatch(/finish its current step|answering your earlier message/);
    // m1 answered: the placeholder moves on to m2, after the reply.
    setChatMessages([owner('m1'), owner('m2', { deliveredAt: ago(2) }), owner('m3', { queued: true }), { id: 'a1', from: 'agent007', text: 'First answer', replyTo: 'm1' }]);
    setBillionStatus({ running: true, working: true, pending: ['m2', 'm3'], currentRequest: 'm2', progress: { m2: ['Checking second'], m3: [] } });
    renderWaiting();
    expect(keys()).toEqual(['m1', 'm2', 'm3', 'turn:m1', 'turn:m2']);
    expect(said()).toBe('Checking second');
  });

  it('stands for the oldest queued message while Agent007 is busy, says what it must finish first, live, and becomes the working placeholder in place', () => {
    setChatMessages([owner('m1', { queued: true }), owner('m2', { queued: true })]);
    setBillionStatus({ running: true, working: true, text: 'Reviewing PR #120', pending: ['m1', 'm2'], currentRequest: 'm1', requestQueued: true, progress: { m1: [], m2: [] } });
    renderWaiting();
    expect(placeholders()).toHaveLength(1);
    const p = placeholder();
    expect(p.dataset.key).toBe('turn:m1');
    expect(said()).toBe('Waiting for Agent007 to finish: Reviewing PR #120');
    expect(row('m1').querySelector('.chat-meta').textContent).toContain('queued');
    expect(row('m2').querySelector('.chat-meta').textContent).toContain('queued');
    expect(row('m1').querySelector('.chat-cancel')).not.toBeNull();
    // The status changes: so does the bubble, the same node.
    setBillionStatus({ running: true, working: true, text: 'Merging PR #120', pending: ['m1', 'm2'], currentRequest: 'm1', requestQueued: true, progress: { m1: [], m2: [] } });
    renderWaiting();
    expect(placeholder()).toBe(p);
    expect(said()).toBe('Waiting for Agent007 to finish: Merging PR #120');
    // Agent007 takes m1: the same bubble now works on it.
    setChatMessages([owner('m1', { deliveredAt: ago(1) }), owner('m2', { queued: true })]);
    setBillionStatus({ running: true, working: true, text: 'Reading the message', pending: ['m1', 'm2'], currentRequest: 'm1', progress: { m1: ['Checking first'], m2: [] } });
    renderWaiting();
    expect(placeholder()).toBe(p);
    expect(said()).toBe('Checking first');
    // m1 cancelled while queued: the bubble moves on to m2.
    setChatMessages([owner('m1', { cancelled: true, awaitsReply: false }), owner('m2', { queued: true })]);
    setBillionStatus({ running: true, working: true, text: 'Reviewing PR #120', pending: ['m2'], currentRequest: 'm2', requestQueued: true, progress: { m2: [] } });
    renderWaiting();
    expect(placeholders()).toHaveLength(1);
    expect(placeholder().dataset.key).toBe('turn:m2');
  });

  it('shows none for an expired earlier request, a cancelled message or a stopped Agent007', () => {
    setChatMessages([owner('m1'), owner('m2')]);
    setBillionStatus({ running: true, working: true, pending: ['m2'], currentRequest: 'm1', progress: { m1: ['Checking first'], m2: [] } });
    renderWaiting();
    expect(placeholders()).toHaveLength(0);
    expect(row('m2').querySelector('.chat-meta').textContent).toContain('waiting for Agent007…');
    setChatMessages([owner('m1', { cancelled: true, awaitsReply: false })]);
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: {} });
    renderWaiting();
    expect(placeholders()).toHaveLength(0);
    setChatMessages([owner('m1')]);
    setBillionStatus({ running: false, working: false, pending: [], currentRequest: 'm1', progress: { m1: ['Evidence'] } });
    renderWaiting();
    expect(placeholders()).toHaveLength(0);
    setBillionStatus(null);
    renderWaiting();
    expect(placeholders()).toHaveLength(0);
  });

  it('comes back after a reload with the steps kept in chat.json, still and not pulsing while Agent007 is not working', () => {
    setChatMessages([owner('m1', { workDetails: ['Evidence found'] })]);
    setBillionStatus({ running: true, working: false, pending: ['m1'], currentRequest: 'm1' });
    renderWaiting();
    expect(said()).toBe('Evidence found');
    expect(placeholder().classList.contains('active')).toBe(false);
  });

  it('says which message it answers when another of the owner\'s came after it, and the reply keeps that line', () => {
    setChatMessages([owner('m1')]);
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: [] } });
    renderWaiting();
    expect(placeholder().querySelector('.chat-re-line')).toBeNull();
    const before = placeholder();
    setChatMessages([owner('m1', { text: 'Check the   Fernway inbox' }), owner('m2', { queued: true })]);
    setBillionStatus({ running: true, working: true, pending: ['m1', 'm2'], currentRequest: 'm1', progress: { m1: [] } });
    renderWaiting();
    expect(placeholder()).not.toBe(before);
    expect(placeholder().querySelector('.chat-re-line').textContent).toBe('re: \u201cCheck the Fernway inbox\u201d');
    expect(placeholders()).toHaveLength(1);
    setChatMessages([owner('m1', { text: 'Check the Fernway inbox' }), owner('m2', { queued: true }), { id: 'a1', from: 'agent007', text: 'Three files.', replyTo: 'm1' }]);
    setBillionStatus({ running: true, working: true, pending: ['m2'], currentRequest: 'm2', progress: {} });
    renderWaiting();
    expect(row('a1').querySelector('.chat-re-line').textContent).toBe('re: \u201cCheck the Fernway inbox\u201d');
    // A reply straight under its message needs no such line, even when the
    // owner wrote again afterwards.
    setChatMessages([owner('m3'), { id: 'a3', from: 'agent007', text: 'Done.', replyTo: 'm3' }, owner('m4', { awaitsReply: false })]);
    renderWaiting();
    expect(row('a3').querySelector('.chat-re-line')).toBeNull();
  });

  it('moves keyboard focus on its Work details to the reply\'s own Work details when the reply replaces it', () => {
    const steps = [{ text: 'Listing the folder', at: ago(5), kind: 'tool' }];
    setChatMessages([owner('m1', { workDetails: steps })]);
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', progress: { m1: steps } });
    renderWaiting();
    placeholder().querySelector('summary').focus();
    expect(document.activeElement).toBe(placeholder().querySelector('summary'));
    setChatMessages([owner('m1', { workDetails: steps }), { id: 'a1', from: 'agent007', text: 'Done.', replyTo: 'm1', workDetails: steps }]);
    setBillionStatus({ running: true, working: false, pending: [], progress: {} });
    renderWaiting();
    expect(document.activeElement).toBe(row('a1').querySelector('.chat-work-details summary'));
  });

  it('ignores legacy raw steps and blank entries, and keeps step text inert', () => {
    const text = '<img src=x onerror=alert(1)>';
    setChatMessages([owner('m1')]);
    setBillionStatus({ running: true, working: true, pending: ['m1'], currentRequest: 'm1', steps: ['SECRET_RAW_TOOL_OUTPUT'], progress: { m1: [null, '', '  ', 42, text] } });
    renderWaiting();
    expect(document.body.textContent).not.toContain('SECRET_RAW_TOOL_OUTPUT');
    expect(said()).toBe(text);
    expect(placeholder().querySelectorAll('.chat-step')).toHaveLength(1);
    expect(document.querySelector('.chat-msg img')).toBeNull();
    setChatMessages([owner('m2', { awaitsReply: false }), { id: 'a2', from: 'agent007', replyTo: 'm2', text: 'Done', workDetails: [null, '', '  ', 42] }]);
    setBillionStatus({ running: true, working: false, pending: [], progress: {} });
    renderWaiting();
    expect(row('a2').querySelector('details')).toBeNull();
  });
});

describe('cancelling a queued message', () => {
  const owner = (id, extra = {}) => ({ id, at: new Date().toISOString(), from: 'owner', text: `Question ${id}?`, ...extra });
  const row = id => document.querySelector(`.chat-msg[data-id="${id}"]`);

  it('offers Cancel on a queued message only, and sends chat-cancel on the second tap', () => {
    setChatMessages([owner('m1', { queued: true, awaitsReply: true }), owner('m2', { awaitsReply: true })]);
    setBillionStatus({ running: true, working: true, pending: ['m1', 'm2'], progress: {} });
    renderWaiting();
    expect(row('m2').querySelector('.chat-cancel')).toBeNull();
    expect(row('m1').querySelector('.chat-meta').textContent).toContain('queued');
    row('m1').querySelector('.chat-cancel').click();
    expect(send).not.toHaveBeenCalled();
    expect(row('m1').querySelector('.chat-cancel').textContent).toBe('Tap again to cancel');
    row('m1').querySelector('.chat-cancel').click();
    expect(send).toHaveBeenCalledWith({ type: 'chat-cancel', id: 'm1' });
    expect(row('m1').querySelector('.chat-cancel').disabled).toBe(true);
  });

  it('shows a cancelled message struck through, with no progress box and no Cancel', () => {
    setChatMessages([owner('m1', { cancelled: true, awaitsReply: false })]);
    setBillionStatus({ running: true, working: true, pending: ['m1'], progress: {} });
    renderWaiting();
    expect(row('m1').classList.contains('cancelled')).toBe(true);
    expect(row('m1').classList.contains('pending')).toBe(false);
    expect(row('m1').querySelector('.chat-progress')).toBeNull();
    expect(row('m1').querySelector('.chat-cancel')).toBeNull();
    expect(row('m1').querySelector('.chat-meta').textContent).toContain('Cancelled');
  });

  it('says "Already sent to Agent007" when delivery won the race', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div id="chat-toast" hidden></div>');
    const { handleChatCancelled } = await import('../public/modules/waiting.js');
    handleChatCancelled({ id: 'm1', delivered: true, error: 'Already sent to Agent007.' });
    expect(document.getElementById('chat-toast').textContent).toBe('Already sent to Agent007');
  });
});
