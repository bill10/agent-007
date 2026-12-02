// @vitest-environment happy-dom
// Agent007's chat replies as markdown (public/modules/markdown.js): what it
// renders, and that nothing in a message ever becomes HTML of its own.
import { describe, it, expect } from 'vitest';
import { renderMarkdown, inline, safeHref } from '../public/modules/markdown.js';

const dom = (md) => {
  const box = document.createElement('div');
  box.innerHTML = renderMarkdown(md);
  return box;
};

describe('markdown rendering', () => {
  it('bold, italic, struck, inline code, and snake_case left alone', () => {
    expect(inline('**b** *i* _i_ ~~s~~ `x < y` a_b_c')).toBe('<strong>b</strong> <em>i</em> <em>i</em> <del>s</del> <code>x &lt; y</code> a_b_c');
    expect(inline('`**not bold**`')).toBe('<code>**not bold**</code>');
    expect(inline('2 * 3 * 4')).toBe('2 * 3 * 4');
  });

  it('headings, paragraphs with their line breaks, rules and quotes', () => {
    expect(renderMarkdown('# Top\n## Sub\nline one\nline two\n\n---\n> said')).toBe(
      '<h3 class="md-h">Top</h3><h4 class="md-h">Sub</h4><p>line one<br>line two</p><hr><blockquote><p>said</p></blockquote>');
  });

  it('lists, nested by indent, ordered with their start, checkboxes', () => {
    expect(renderMarkdown('- a\n- b\n  - c\n- [x] d')).toBe('<ul><li>a</li><li>b<ul><li>c</li></ul></li><li>☑ d</li></ul>');
    expect(renderMarkdown('3. three\n4. four')).toBe('<ol start="3"><li>three</li><li>four</li></ol>');
    expect(renderMarkdown('1. one\n\n2. two')).toBe('<ol><li>one</li><li>two</li></ol>');
  });

  it('fenced code blocks keep their text exactly, escaped', () => {
    expect(renderMarkdown('```js\nconst a = "<b>" && **x**;\n```')).toBe(
      '<pre class="md-pre"><code>const a = &quot;&lt;b&gt;&quot; &amp;&amp; **x**;</code></pre>');
    // An unclosed fence runs to the end.
    expect(renderMarkdown('```\nopen')).toBe('<pre class="md-pre"><code>open</code></pre>');
  });

  it('tables with alignment, in a wrapper that scrolls sideways', () => {
    const t = dom('| PR | State |\n|---|:-:|\n| #4 | **merged** |').querySelector('.md-table table');
    expect([...t.querySelectorAll('th')].map(th => th.textContent)).toEqual(['PR', 'State']);
    expect(t.querySelector('td:nth-child(2) strong').textContent).toBe('merged');
    expect(t.querySelector('td:nth-child(2)').style.textAlign).toBe('center');
  });
});

describe('markdown edge cases', () => {
  it('a link whose text is code, and code right after a bare URL', () => {
    const a = dom('[`npm test`](https://x.com)').querySelector('a');
    expect([a.getAttribute('href'), a.querySelector('code').textContent]).toEqual(['https://x.com', 'npm test']);
    const box = dom('see https://example.com/`code`');
    expect(box.querySelector('a').getAttribute('href')).toBe('https://example.com/');
    expect(box.querySelector('code').textContent).toBe('code');
    expect(box.innerHTML).not.toContain('\u0000');
  });

  it('a code block indented under a list item is code inside it', () => {
    const box = dom('1. Run:\n   ```bash\n   npm i **x**\n     deeper\n   ```\n2. Next');
    const pre = box.querySelector('ol > li:first-child pre code');
    expect(pre.textContent).toBe('npm i **x**\n  deeper');
    expect(box.querySelectorAll('ol > li').length).toBe(2);
    expect(box.textContent).not.toContain('```');
  });

  it('a fence with any info string', () => {
    for (const info of ['python3.11', 'js title=x', 'c#']) {
      expect(renderMarkdown(`\`\`\`${info}\nprint(1)\n\`\`\`\nafter`)).toBe('<pre class="md-pre"><code>print(1)</code></pre><p>after</p>');
    }
  });

  it('a link address with balanced brackets', () => {
    const box = dom('[Foo](https://en.wikipedia.org/wiki/Foo_(bar))');
    expect(box.querySelector('a').getAttribute('href')).toBe('https://en.wikipedia.org/wiki/Foo_(bar)');
    expect(box.textContent).toBe('Foo');
  });

  it('a heading ending in # keeps it; a spaced closing run goes', () => {
    expect(renderMarkdown('## Using C#\n## Closed ##')).toBe('<h4 class="md-h">Using C#</h4><h4 class="md-h">Closed</h4>');
  });

  it('a pipe in prose over a --- rule is no table', () => {
    expect(renderMarkdown('Totals a | b\n---')).toBe('<p>Totals a | b</p><hr>');
  });
});

describe('markdown safety', () => {
  it('raw HTML shows as text: no element of the message’s own', () => {
    const box = dom('<script>alert(1)</script> <img src=x onerror=alert(1)> **<b>x</b>**\n\n- <iframe src="https://e.com">');
    expect(box.querySelector('script, img, iframe, b')).toBeNull();
    expect(box.textContent).toContain('<script>alert(1)</script>');
    expect(box.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(box.querySelector('strong').textContent).toBe('<b>x</b>');
  });

  it('only http(s) and mailto links, each in a new tab with rel=noopener', () => {
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', '/relative', '//evil.com']) {
      expect(safeHref(bad)).toBeNull();
      expect(dom(`[click](${bad})`).querySelector('a')).toBeNull();
    }
    const a = dom('[the board](https://example.com/b?x=1&y=2)').querySelector('a');
    expect([a.getAttribute('href'), a.target, a.rel, a.textContent]).toEqual(['https://example.com/b?x=1&y=2', '_blank', 'noopener noreferrer', 'the board']);
    expect(dom('[mail](mailto:a@b.c)').querySelector('a').getAttribute('href')).toBe('mailto:a@b.c');
  });

  it('a link cannot break out of its attribute', () => {
    const box = dom('[x](https://e.com/"onmouseover="alert(1)) https://e.com/a"onclick="alert(1)');
    for (const a of box.querySelectorAll('a')) {
      expect(a.getAttributeNames().sort()).toEqual(['href', 'rel', 'target']);
    }
  });

  it('bare URLs link, less the sentence’s punctuation', () => {
    const a = dom('See https://github.com/acme/shop/pull/42.').querySelector('a');
    expect([a.getAttribute('href'), a.target, a.rel]).toEqual(['https://github.com/acme/shop/pull/42', '_blank', 'noopener noreferrer']);
    expect(dom('(https://e.com/wiki/Foo_(bar))').querySelector('a').getAttribute('href')).toBe('https://e.com/wiki/Foo_(bar)');
  });

  it('a NUL in the message cannot forge a placeholder', () => {
    const box = dom('`<b>` \u00000\u0000 text');
    expect(box.querySelector('b')).toBeNull();
    expect(box.textContent).toBe('<b> 0 text');
  });
});
