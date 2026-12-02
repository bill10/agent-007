// @vitest-environment happy-dom
// A step's line in the Agent007 tab's step log (public/modules/waiting.js,
// stepText): the hooks' step lines can name a path, so a line break is allowed
// after each slash, and the text stays text (never HTML).
import { describe, it, expect, vi } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn() }));
const { stepText } = await import('../public/modules/waiting.js');

describe('stepText', () => {
  it('lets a path break after each slash and keeps the words as they were', () => {
    const span = stepText('Reading ~/projects/lantern/CHANGELOG.md');
    expect(span.className).toBe('chat-step-text');
    expect(span.textContent).toBe('Reading ~/projects/lantern/CHANGELOG.md');
    expect(span.querySelectorAll('wbr')).toHaveLength(3);
  });

  it('never reads the line as HTML', () => {
    const span = stepText('Run <b>the</b> tests');
    expect(span.querySelector('b')).toBeNull();
    expect(span.textContent).toBe('Run <b>the</b> tests');
    expect(stepText('Checking the job board').querySelectorAll('wbr')).toHaveLength(0);
  });
});
