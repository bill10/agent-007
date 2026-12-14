// @vitest-environment happy-dom
// The project row's settings button and its Setup command dialog, and how an
// agent still in setup shows in the Projects panel.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));
vi.mock('../public/modules/terminal.js', () => ({ switchToSession: vi.fn(), restartAgent: vi.fn(), restartPending: () => false, updateTabs: vi.fn(), viewSwitched: vi.fn() }));

import { send } from '../public/modules/ws.js';
import { agents, repos, orphans, setSelf } from '../public/modules/state.js';
import { renderExplorer, handleProjectSetup } from '../public/modules/explorer.js';

const PATH = '/repos/shop';
const button = () => document.querySelector('.explorer-settings-btn');
const dialog = () => document.getElementById('project-settings-dialog');

beforeEach(() => {
  document.body.innerHTML = '<div id="explorer-content"></div>';
  agents.clear(); repos.clear(); orphans.clear();
  setSelf(null, false);
  repos.set(PATH, { slug: 'shop', exists: true, kind: 'git' });
  vi.clearAllMocks();
});

describe('project settings', () => {
  it('asks the server for the saved command, shows it, and sends the new one', () => {
    renderExplorer();
    button().click();
    expect(send).toHaveBeenCalledWith({ type: 'project-setup', path: PATH });
    handleProjectSetup({ path: PATH, command: 'npm ci', saved: false });
    const input = dialog().querySelector('input');
    expect(input.value).toBe('npm ci');
    expect(dialog().querySelector('label').textContent).toBe('Setup command');
    input.value = '';
    dialog().querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    expect(send).toHaveBeenLastCalledWith({ type: 'project-setup-set', path: PATH, command: '' });
    handleProjectSetup({ path: PATH, command: '', saved: true });
    expect(dialog()).toBeNull();
  });

  it('keeps the dialog and what was typed when the server refuses', () => {
    handleProjectSetup({ path: PATH, command: '', saved: false });
    dialog().querySelector('input').value = 'x';
    handleProjectSetup({ path: PATH, error: 'Use one line.' });
    expect(dialog().querySelector('[role="alert"]').textContent).toBe('Use one line.');
    expect(dialog().querySelector('[role="alert"]').hidden).toBe(false);
    expect(dialog().querySelector('input').value).toBe('x');
    expect(dialog().querySelector('[type="submit"]').disabled).toBe(false);
  });

  it('is not offered with user accounts on, nor for a plain folder', () => {
    setSelf('u1', true);
    renderExplorer();
    expect(button()).toBeNull();
    setSelf(null, false);
    repos.get(PATH).kind = 'folder';
    renderExplorer();
    expect(button()).toBeNull();
  });

  it('says Setting up on the agent row until its agent starts', () => {
    agents.set('s1', { name: 'Viper', state: 'SETUP', repoPath: PATH, branchName: 'me/fix', color: '#fff' });
    renderExplorer();
    expect(document.querySelector('.explorer-branch-label').textContent).toBe('Setting up');
    agents.get('s1').state = 'WORKING';
    renderExplorer();
    expect(document.querySelector('.explorer-branch-label').textContent).toBe('on me/fix');
  });
});
