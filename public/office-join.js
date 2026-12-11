// The team link's page (server/http.js joinPage): the button opens the
// visitor's own Agent 007 with the whole link, token and all, in the fragment,
// which no browser sends to any server. That app only fills in its Join
// dialog; nothing joins until its owner presses Join.
document.getElementById('open').href = `http://localhost:7007/#office-join=${encodeURIComponent(location.href)}`;

// The app may run on another port, which a page cannot find: Copy link puts
// this page's own address (the link the visitor already holds) on the clipboard,
// for the Join my team box. Where the clipboard is not offered (plain http from
// another address) the link is shown in a read-only field, selected.
const copy = document.getElementById('copy');
if (copy) copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    copy.textContent = 'Copied';
  } catch {
    let box = document.getElementById('link');
    if (!box) {
      box = document.createElement('input');
      box.id = 'link';
      box.readOnly = true;
      box.setAttribute('aria-label', 'Team link');
      copy.parentNode.append(box);
    }
    box.value = location.href;
    box.select();
    copy.textContent = 'Copy it from here';
  }
};
