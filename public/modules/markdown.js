// Agent007's chat replies as markdown (public/modules/waiting.js): a small
// renderer for what a chat reply uses, written for this repo, with no
// dependency. Paragraphs (a single newline is kept as a line break), # to
// ###### headings, - * + and 1. lists nested by indent, > quotes, --- rules,
// ``` fenced code, | tables |, **bold**, *italic*, ~~struck~~, `code`,
// [links](https://…) and bare https:// URLs.
//
// Safe by construction: every character of the input is HTML-escaped before
// any tag is added, and the only tags are the fixed ones below, so raw HTML in
// a message shows as text. A link's address must be http(s) or mailto (no
// javascript: or data:), and every link opens in a new tab with
// rel="noopener noreferrer".

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c => ESC[c]);

// A link's address, if it is one we open: http(s) or mailto, nothing else.
export function safeHref(url) {
  const u = String(url).trim();
  return /^(https?:\/\/|mailto:)[^\s<>"']+$/i.test(u) ? u : null;
}

const anchor = (href, html) => `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${html}</a>`;

// Placeholders for pieces already rendered (code spans, links): NUL never
// survives from the input, so they cannot be forged.
const HOLD = '\u0000';

// One line (or a paragraph's lines) of inline markdown, as HTML.
export function inline(text) {
  const held = [];
  const hold = (html) => `${HOLD}${held.push(html) - 1}${HOLD}`;
  let s = String(text).replace(/\u0000/g, '');
  // `code` first: nothing inside it is markdown.
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _ticks, code) => hold(`<code>${escapeHtml(code.trim() || code)}</code>`));
  // [text](address), the text itself inline markdown, else left as written.
  // The address may hold balanced brackets: …/wiki/Foo_(bar)
  s = s.replace(/\[([^\]\n]+)\]\(\s*<?((?:[^\s()<>]|\([^\s()<>]*\))+)>?(?:\s+"[^"]*")?\s*\)/g, (whole, label, url) => {
    const href = safeHref(url);
    return href ? hold(anchor(href, emphasis(escapeHtml(label)))) : whole;
  });
  // A bare address, less the punctuation that ends the sentence around it.
  // It stops at a held piece (NUL), so a code span or link right after it stays out of the href.
  s = s.replace(/\bhttps?:\/\/[^\s<>"'`\u0000]+/gi, (url) => {
    const trail = url.match(/[.,;:!?)\]}*_~]+$/)?.[0] || '';
    let core = url.slice(0, url.length - trail.length);
    let rest = trail;
    // Keep a closing bracket that pairs with one inside: …/Foo_(bar)
    if (rest.startsWith(')') && (core.match(/\(/g) || []).length > (core.match(/\)/g) || []).length) { core += ')'; rest = rest.slice(1); }
    return hold(anchor(core, escapeHtml(core))) + rest;
  });
  s = emphasis(escapeHtml(s));
  // A held piece can hold others (a link whose text is `code`): swap until none is left.
  const placeholder = new RegExp(`${HOLD}(\\d+)${HOLD}`, 'g');
  while (placeholder.test(s)) s = s.replace(placeholder, (_, i) => held[Number(i)]);
  return s;
}

// **bold**, __bold__, *italic*, _italic_, ~~struck~~ over escaped text. An
// underscore inside a word (snake_case) is not emphasis.
function emphasis(html) {
  return html
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
}

const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
// Any info string after the opening fence (```python3.11, ```js title=x, ```c#).
const FENCE = /^\s{0,3}(```+|~~~+)([^`]*)$/;
const LIST_FENCE = /^(\s*)(```+|~~~+)([^`]*)$/;
const CLOSE_FENCE = /^\s*(```+|~~~+)\s*$/;
// A closing run of #s only after a space: "## Using C#" keeps its #.
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const indentOf = (s) => s.replace(/\t/g, '    ').length;
const cells = (line) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  .split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
const isTableAt = (lines, i) => lines[i].includes('|') && i + 1 < lines.length
  && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-') && lines[i + 1].includes('|');
const startsBlock = (lines, i) => FENCE.test(lines[i]) || HEADING.test(lines[i]) || RULE.test(lines[i])
  || QUOTE.test(lines[i]) || LIST_ITEM.test(lines[i]) || isTableAt(lines, i);

// A fenced code block from its opening line at `i`, its lines less the
// fence's own indent, up to the closing fence or the end: [html, next line].
function readFence(lines, i, fence, indent = 0) {
  const code = [];
  i++;
  const strip = new RegExp(`^ {0,${indent}}`);
  while (i < lines.length) {
    const close = lines[i].match(CLOSE_FENCE);
    if (close && close[1][0] === fence[0] && close[1].length >= fence.length) break;
    code.push(lines[i++].replace(/\t/g, '    ').replace(strip, ''));
  }
  return [`<pre class="md-pre"><code>${escapeHtml(code.join('\n'))}</code></pre>`, i + 1];
}

// A list item's text: a leading [ ] or [x] is a checkbox, drawn as text.
function itemText(text) {
  const box = text.match(/^\[([ xX])\]\s+(.*)$/);
  return box ? `${box[1] === ' ' ? '☐' : '☑'} ${inline(box[2])}` : inline(text);
}

function renderList(lines, i, out) {
  const stack = []; // { tag, indent }
  const close = () => out.push(`</li></${stack.pop().tag}>`);
  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(LIST_ITEM);
    if (m && !RULE.test(line)) {
      const indent = indentOf(m[1]);
      const ordered = /\d/.test(m[2]);
      while (stack.length && indent < stack.at(-1).indent) close();
      const top = stack.at(-1);
      if (top && indent === top.indent && top.tag !== (ordered ? 'ol' : 'ul')) close();
      const same = stack.at(-1);
      if (same && indent <= same.indent) out.push('</li>');
      else {
        const tag = ordered ? 'ol' : 'ul';
        const n = ordered ? parseInt(m[2], 10) : 1;
        out.push(ordered && n !== 1 ? `<ol start="${n}">` : `<${tag}>`);
        stack.push({ tag, indent });
      }
      out.push(`<li>${itemText(m[3])}`);
      i++;
    } else if (!line.trim()) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length && LIST_ITEM.test(lines[j]) && !RULE.test(lines[j])) i = j;
      else break;
    } else if (stack.length && LIST_FENCE.test(line) && /^\s+/.test(line)) {
      // A code block indented under the item: inside it, as code.
      const f = line.match(LIST_FENCE);
      const [html, next] = readFence(lines, i, f[2], indentOf(f[1]));
      out.push(html);
      i = next;
    } else if (/^\s+/.test(line) || !startsBlock(lines, i)) {
      // A continuation of the item: indented, or a lazy line of plain text.
      out.push(`<br>${inline(line.trim())}`);
      i++;
    } else break;
  }
  while (stack.length) close();
  return i;
}

function renderTable(lines, i, out) {
  const head = cells(lines[i]);
  const align = cells(lines[i + 1]).map(c => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
  const td = (tag, c, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(c)}</${tag}>`;
  const rows = [];
  i += 2;
  while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(cells(lines[i++]));
  out.push('<div class="md-table"><table><thead><tr>', ...head.map((c, k) => td('th', c, k)), '</tr></thead>');
  if (rows.length) {
    out.push('<tbody>');
    for (const r of rows) out.push('<tr>', ...head.map((_, k) => td('td', r[k] ?? '', k)), '</tr>');
    out.push('</tbody>');
  }
  out.push('</table></div>');
  return i;
}

// A whole message, as HTML.
export function renderMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { i++; continue; }
    if ((m = line.match(FENCE))) {
      const [html, next] = readFence(lines, i, m[1]);
      out.push(html);
      i = next;
    } else if ((m = line.match(HEADING))) {
      // Sized for a chat bubble: # and ## alike are a short bold line.
      const level = Math.min(Math.max(m[1].length + 2, 3), 6);
      out.push(`<h${level} class="md-h">${inline(m[2])}</h${level}>`);
      i++;
    } else if (RULE.test(line)) {
      out.push('<hr>');
      i++;
    } else if (QUOTE.test(line)) {
      const quoted = [];
      while (i < lines.length && (m = lines[i].match(QUOTE))) { quoted.push(m[1]); i++; }
      out.push(`<blockquote>${renderMarkdown(quoted.join('\n'))}</blockquote>`);
    } else if (LIST_ITEM.test(line)) {
      i = renderList(lines, i, out);
    } else if (isTableAt(lines, i)) {
      i = renderTable(lines, i, out);
    } else {
      const para = [];
      while (i < lines.length && lines[i].trim() && (!para.length || !startsBlock(lines, i))) para.push(lines[i++].trim());
      out.push(`<p>${inline(para.join('\n')).replace(/\n/g, '<br>')}</p>`);
    }
  }
  return out.join('');
}
