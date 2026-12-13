// The team link's page (server/http.js joinPage): one extra line and a Copy
// link button for when the button does not open the app, and still no token in what is served.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { joinPage } from '../server/http.js';

function serve(name) {
  const out = { headers: {} };
  const res = { set: (h) => Object.assign(out.headers, h), status: (c) => { out.status = c; return res; }, type: () => res, send: (b) => { out.body = b; } };
  joinPage(res, name);
  return out;
}

describe('the team link page', () => {
  it('has the start step, the fallback line and a Copy link button, no inline script, no token', () => {
    const { body, headers, status } = serve('Acme');
    expect(status).toBe(200);
    expect(body).toContain('<li>Run <code>agent007 start</code></li>');
    expect(body).toContain('Button didn\'t open your app? Copy this link, then in Agent 007 open Settings → Office → Join my team and paste it.');
    expect(body).toMatch(/<button type="button" id="copy">Copy link<\/button>/);
    expect(body).toContain('http://localhost:7007/');
    expect(body).not.toMatch(/<script>|a007[to]_/);
    expect(body).toContain('<script src="/office-join.js"></script>');
    expect(headers['Content-Security-Policy']).toContain("script-src 'self'");
  });

  it('its script copies location.href to the clipboard only, falling back to a read-only field', async () => {
    const src = readFileSync(new URL('../public/office-join.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/a007[to]_|fetch|localStorage|console\./);
    const href = 'https://mac.ts.net/office/join#a007t_secret';
    const mk = () => { const n = { setAttribute() {}, select: vi.fn(), parentNode: { append(c) { n.child = c; } } }; return n; };
    for (const clip of [{ writeText: vi.fn(async () => {}) }, { writeText: vi.fn(async () => { throw new Error('no'); }) }]) {
      const copy = mk(), open = {}, made = [];
      globalThis.document = { getElementById: (id) => (id === 'copy' ? copy : id === 'open' ? open : null), createElement: () => { const i = mk(); made.push(i); return i; } };
      globalThis.location = { href };
      Object.defineProperty(globalThis, 'navigator', { value: { clipboard: clip }, configurable: true });
      new Function(src)();
      await copy.onclick();
      expect(clip.writeText).toHaveBeenCalledWith(href);
      if (made.length) { expect(made[0].readOnly).toBe(true); expect(made[0].value).toBe(href); expect(made[0].select).toHaveBeenCalled(); } else expect(copy.textContent).toBe('Copied');
    }
    delete globalThis.document; delete globalThis.location;
  });
});
