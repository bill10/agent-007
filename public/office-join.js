// The team link's page (server/http.js joinPage): the button opens the
// visitor's own Agent 007 with the whole link, token and all, in the fragment,
// which no browser sends to any server. That app only fills in its Join
// dialog; nothing joins until its owner presses Join.
document.getElementById('open').href = `http://localhost:7007/#office-join=${encodeURIComponent(location.href)}`;
