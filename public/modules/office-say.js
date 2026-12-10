// What the team office says to a screen reader (docs/office-spec.md 3.7, 3.9):
// one polite live region, there only while the room is. The room is a picture,
// so what happens in it that matters (someone arrived at my desk, an answer
// came, someone is watching my agent's screen) is said in a sentence, once.
//
// Names and answers come from other people's apps: text only.

let node = null;
let waiting = [];
let timer = null;

// In the page while the room is shown; out of it otherwise (rule 1).
export function mountSay(on) {
  if (on && !node) {
    node = Object.assign(document.createElement('div'), { className: 'sr-only', id: 'office-say' });
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    document.body.append(node);
  } else if (!on && node) {
    clearTimeout(timer);
    timer = null;
    waiting = [];
    node.remove();
    node = null;
  }
}

// Sentences that arrive together are read as one; the same one is not said twice in a row.
export function say(text) {
  if (!node || !text || waiting.includes(text)) return;
  waiting.push(text);
  timer ||= setTimeout(() => {
    timer = null;
    if (!node) return;
    node.textContent = waiting.join(' ');
    waiting = [];
  }, 150);
}
