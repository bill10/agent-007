// @vitest-environment happy-dom
// The (i) beside a setting (public/modules/info.js): described without opening,
// opened by click or hover, and closed without taking the window behind it along.
import { describe, it, expect, beforeEach } from 'vitest';
import { infoHtml, infoNode, setupInfo } from '../public/modules/info.js';

document.body.innerHTML = '<div id="fixed"><span data-info="Accounts">Why <b>this</b></span></div><div id="box"></div>';
setupInfo();
setupInfo();      // once is enough: a second call must not toggle twice
const box = document.getElementById('box');
const btn = () => box.querySelector('.info-btn'), tip = () => box.querySelector('.info-tip');
const esc = () => btn().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
const over = (el, pointerType = 'mouse') => el.dispatchEvent(Object.assign(new Event('pointerover', { bubbles: true }), { pointerType }));

describe('the info icon', () => {
  beforeEach(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); box.innerHTML = `${infoHtml('<Live>', 'What it is')}<button id="other"></button>`; });

  it('is a named button, described by its text, hidden until asked for', () => {
    expect(btn().getAttribute('aria-label')).toBe('About <Live>');
    expect(btn().getAttribute('aria-describedby')).toBe(tip().id);
    expect(btn().getAttribute('aria-expanded')).toBe('false');
    expect(tip().hidden).toBe(true);
    expect(document.querySelector('#fixed .info-tip').innerHTML).toBe('Why <b>this</b>');
  });

  it('a click opens it and a second closes it; Esc closes it alone, then is the window\'s again', () => {
    btn().click();
    expect([tip().hidden, btn().getAttribute('aria-expanded')]).toEqual([false, 'true']);
    btn().click();
    expect(tip().hidden).toBe(true);
    let heard = 0;
    const window_ = () => { heard++; };
    document.addEventListener('keydown', window_);
    btn().click();
    esc();
    expect([tip().hidden, heard]).toEqual([true, 0]);
    esc();
    expect(heard).toBe(1);
    document.removeEventListener('keydown', window_);
  });

  it('hover shows it until the pointer leaves, a click keeps it, a press elsewhere closes it', () => {
    over(btn());
    expect(tip().hidden).toBe(false);
    over(tip());
    expect(tip().hidden).toBe(false);
    over(box);
    expect(tip().hidden).toBe(true);
    over(btn(), 'touch');
    expect(tip().hidden).toBe(true);
    btn().click();
    over(box);
    expect(tip().hidden).toBe(false);
    document.getElementById('other').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(tip().hidden).toBe(true);
  });

  it('a press on its text keeps it, so it can be copied; focus moving on closes it', () => {
    const out = (relatedTarget) => btn().dispatchEvent(Object.assign(new Event('focusout', { bubbles: true }), { relatedTarget }));
    btn().click();
    tip().dispatchEvent(new Event('pointerdown', { bubbles: true }));
    out(null);
    expect(tip().hidden).toBe(false);
    out(document.getElementById('other'));
    expect(tip().hidden).toBe(true);
  });

  it('drawn again while open, it does not hold on to Esc or hover', () => {
    btn().click();
    box.innerHTML = infoHtml('Live', 'New');
    over(btn());
    expect(tip().hidden).toBe(false);
    btn().click();
    box.innerHTML = infoHtml('Live', 'Newer');
    let heard = 0;
    const window_ = () => { heard++; };
    document.addEventListener('keydown', window_);
    esc();
    document.removeEventListener('keydown', window_);
    expect(heard).toBe(1);
  });

  it('as a node, is not there without text, and takes it as text', () => {
    const i = infoNode('questions');
    expect(i.node.hidden).toBe(true);
    i.say('<img src=x>');
    expect(i.node.hidden).toBe(false);
    expect(i.node.querySelector('.info-tip').textContent).toBe('<img src=x>');
    expect(i.node.querySelector('img')).toBeNull();
  });
});
