// @vitest-environment happy-dom
// The explorer shows projects in the order repos-list sends them (newest
// change first), and only re-orders when a new repos-list arrives.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));
vi.mock('../public/modules/terminal.js', () => ({ switchToSession: vi.fn(), restartAgent: vi.fn(), restartPending: () => false, updateTabs: vi.fn(), viewSwitched: vi.fn() }));

import { agents, repos, orphans, setActiveSession } from '../public/modules/state.js';
import { renderExplorer, handleReposList, lastChangedText } from '../public/modules/explorer.js';

beforeEach(() => {
  document.body.innerHTML = '<div id="explorer-content" style="height:100px;overflow:auto"></div>';
  agents.clear(); repos.clear(); orphans.clear();
  setActiveSession(null);
});

const names = () => [...document.querySelectorAll('.explorer-repo .explorer-repo-name')].map(n => n.textContent);
const entry = (slug, modifiedAt, exists = true) => ({ path: `/demo/${slug}`, slug, exists, kind: 'git', modifiedAt });

describe('explorer project order', () => {
  it('keeps the order repos-list sends, through later re-renders', () => {
    handleReposList({ repos: [entry('harbor', 300), entry('aurora', 200), entry('ghost', null, false)] });
    expect(names()).toEqual(['harbor', 'aurora', 'ghost']);
    agents.set('s1', { name: 'Viper', state: 'WORKING', repoPath: '/demo/ghost', branchName: 'b', color: '#fff' });
    renderExplorer();
    expect(names()).toEqual(['harbor', 'aurora', 'ghost']);
    handleReposList({ repos: [entry('aurora', 400), entry('harbor', 300), entry('ghost', null, false)] });
    expect(names()).toEqual(['aurora', 'harbor', 'ghost']);
  });

  it('says when a project last changed on hover, and nothing for a missing one', () => {
    const now = Date.now();
    handleReposList({ repos: [entry('harbor', now - 3 * 36e5), entry('ghost', now, false)] });
    const [harbor, ghost] = document.querySelectorAll('.explorer-repo-name');
    expect(harbor.title).toMatch(/^harbor\nLast changed 3 hours ago$/);
    expect(ghost.title).toBe('ghost');
  });
});

describe('lastChangedText', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  it('words the gap in the largest whole unit', () => {
    expect(lastChangedText(now - 20e3, now)).toBe('just now');
    expect(lastChangedText(now - 5 * 6e4, now)).toBe('5 minutes ago');
    expect(lastChangedText(now - 26 * 36e5, now)).toBe('yesterday');
    expect(lastChangedText(now - 40 * 864e5, now)).toBe('last month');
    expect(lastChangedText(null, now)).toBe('');
  });
});
