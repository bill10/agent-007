// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

import { send } from '../public/modules/ws.js';
import { agents, setSelf, setActiveSession } from '../public/modules/state.js';
import { updateTabs, updateTopbarAgent, setupTabRow, startRename } from '../public/modules/terminal.js';

const MENU = '<div id="tab-menu" hidden><div class="tab-menu-title"></div>'
  + '<button role="menuitem" data-act="rename"><span>Rename</span></button>'
  + '<button role="menuitem" data-act="close"><span>Close agent</span></button></div>';

// Renaming happens on the tab's own name, inline: from the tab's menu, F2,
// a double-click or the agent bar's pencil, and only for tabs the viewer owns.
describe('rename an agent from its tab', () => {
  const tabFor = (agent) => {
    document.body.innerHTML = '<div id="terminal-tabs"></div>' + MENU;
    agents.clear();
    agents.set('s1', { name: 'viper', state: 'IDLE', ...agent });
    updateTabs();
    setupTabRow();
    return document.querySelector('.terminal-tab[data-session-id="s1"]');
  };
  const nameOf = () => document.querySelector('.terminal-tab[data-session-id="s1"] .station-name');
  const typeName = (text, key = 'Enter') => {
    const el = nameOf();
    el.textContent = text;
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    el.blur();
  };

  beforeEach(() => { send.mockClear(); setSelf('u1', true); });

  it('sends the trimmed new name for the owner, from the menu', () => {
    const tab = tabFor({ ownerId: 'u1' });
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    document.querySelector('#tab-menu [data-act="rename"]').click();
    expect(nameOf().contentEditable).toBe('true');
    typeName('  cobra  ');
    expect(send).toHaveBeenCalledWith({ type: 'rename-session', sessionId: 's1', name: 'cobra' });
    expect(nameOf().contentEditable).not.toBe('true');
  });

  it('starts from F2 and a double-click too', () => {
    const tab = tabFor({ ownerId: 'u1' });
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true }));
    expect(nameOf().contentEditable).toBe('true');
    typeName('mamba');
    expect(send).toHaveBeenLastCalledWith({ type: 'rename-session', sessionId: 's1', name: 'mamba' });
    document.querySelector('.terminal-tab[data-session-id="s1"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(nameOf().contentEditable).toBe('true');
  });

  it('sends nothing on Escape, a blank name or the same name', () => {
    tabFor({ ownerId: 'u1' });
    for (const [text, key] of [['cobra', 'Escape'], ['   ', 'Enter'], ['viper', 'Enter'], [' viper ', 'Enter']]) {
      startRename('s1');
      typeName(text, key);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('holds the row still while a name is being typed', () => {
    tabFor({ ownerId: 'u1' });
    startRename('s1');
    nameOf().textContent = 'half-typ';
    updateTabs();   // a state change arriving mid-rename
    expect(nameOf().textContent).toBe('half-typ');
    typeName('half-typed');
    expect(send).toHaveBeenCalledWith({ type: 'rename-session', sessionId: 's1', name: 'half-typed' });
  });

  it('offers a button in the agent bar as another path, for the owner only', () => {
    document.body.innerHTML = '<div id="terminal-tabs"></div><span id="topbar-agent-info"></span><div id="agent-bar" hidden></div><div id="terminal-panel"></div>' + MENU;
    agents.clear();
    agents.set('s1', { name: 'viper', state: 'IDLE', ownerId: 'u1' });
    setActiveSession('s1');
    updateTabs();
    updateTopbarAgent();
    const btn = document.querySelector('#agent-bar .agent-bar-rename');
    expect(btn.getAttribute('aria-label')).toBe('Rename agent');
    btn.click();
    typeName('cobra');
    expect(send).toHaveBeenCalledWith({ type: 'rename-session', sessionId: 's1', name: 'cobra' });

    agents.get('s1').ownerId = 'u2';
    updateTopbarAgent();
    expect(document.querySelector('#agent-bar .agent-bar-rename')).toBeNull();
  });

  it("gives another user's tab no menu and no rename", () => {
    const tab = tabFor({ ownerId: 'u2' });
    expect(tab.hasAttribute('aria-haspopup')).toBe(false);
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    expect(document.getElementById('tab-menu').hidden).toBe(true);
    startRename('s1');
    expect(nameOf().contentEditable).not.toBe('true');
    expect(tab.classList.contains('readonly')).toBe(true);
  });
});
