// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

import { send } from '../public/modules/ws.js';
import { handleFileDiff, closeDiffViewer } from '../public/modules/explorer.js';

const html = readFileSync('public/index.html', 'utf8');
const css = readFileSync('public/style.css', 'utf8');
const frame = () => new Promise(r => requestAnimationFrame(r));

// The diff is a drawer beside the terminal, not a layer over it: both are
// flex children of .main, so opening it halves the terminal and closing it
// gives the width back. Either way the terminal refits its columns.
describe('diff drawer', () => {
  beforeEach(() => {
    document.body.innerHTML = html.slice(html.indexOf('<body'), html.lastIndexOf('</body>'));
    send.mockClear();
  });

  it('sits in .main just left of the terminal panel, outside it', () => {
    const viewer = document.getElementById('diff-viewer');
    expect(viewer.parentElement.classList.contains('main')).toBe(true);
    expect(viewer.nextElementSibling.id).toBe('terminal-panel');
    expect(document.getElementById('terminal-panel').contains(viewer)).toBe(false);
  });

  it('splits the width with the terminal instead of covering it', () => {
    const rule = css.slice(css.indexOf('\n.diff-viewer {'), css.indexOf('}', css.indexOf('\n.diff-viewer {')));
    expect(rule).toContain('flex: 1 1 0');
    expect(rule).not.toContain('position: absolute');
  });

  it('marks the body while open and refits the terminal on open and on close', async () => {
    handleFileDiff({ sessionId: 's1', filePath: 'src/a.js', diff: '+b' });
    expect(document.body.classList.contains('diff-open')).toBe(true);
    await frame();
    expect(send).toHaveBeenCalledWith({ type: 'pty-resize', sessionId: null });
    send.mockClear();
    closeDiffViewer();
    expect(document.body.classList.contains('diff-open')).toBe(false);
    await frame();
    expect(send).toHaveBeenCalledWith({ type: 'pty-resize', sessionId: null });
  });
});
