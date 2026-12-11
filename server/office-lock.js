// The lock an app that hosts the team office puts on itself (docs/office-spec.md 6.6).
//
// Teammates reach the office at the app's own address, and an app with user
// accounts off gives a terminal to whoever reaches it. So while it hosts, a
// request from another machine gets the office's three routes and nothing
// else, unless it is the owner's. A request on this machine, to 127.0.0.1 or
// localhost with nothing a proxy adds, is as before. An app that hosts nothing
// is not locked at all.

const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
// What the outside may have, with no identity: the join page, its script, the office's socket.
export const OPEN_PATHS = new Set(['/office/join', '/office-join.js']);
export const OPEN_SOCKET = '/office-server';
export const LOCKED = 'This Agent 007 hosts a team office. Only its owner can open the app from another machine; teammates use the join link.';

const pathOf = (req) => { try { return new URL(req.url, 'http://x').pathname; } catch { return null; } };
const hostname = (req) => { try { return new URL(`http://${req.headers.host}`).hostname; } catch { return ''; } };
const peerIsLocal = (req) => LOOPBACK_PEERS.has(req.socket?.remoteAddress);

// From another machine: a peer that is not this one, or anything a proxy on
// this one adds (`tailscale serve` keeps the ts.net Host and adds
// Tailscale-User-*; nginx, caddy and cloudflared add X-Forwarded-*).
export function fromOutside(req) {
  if (!peerIsLocal(req)) return true;
  const h = req.headers;
  if (h['x-forwarded-for'] || h['x-forwarded-proto'] || h['x-forwarded-host'] || h.forwarded || h['cf-access-authenticated-user-email']) return true;
  if (Object.keys(h).some(k => k.startsWith('tailscale-'))) return true;
  return !LOOPBACK_HOSTS.has(hostname(req));
}

// Who the proxy on this machine says it let in, or null. Only from a proxy on
// this machine: a peer elsewhere reached the app directly, past any proxy, and
// writes whatever headers it likes (Tailscale's own docs say as much).
export function callerLogin(req) {
  if (!peerIsLocal(req)) return null;
  const login = String(req.headers['tailscale-user-login'] || req.headers['cf-access-authenticated-user-email'] || '').trim().toLowerCase();
  return login || null;
}

// OFFICE_OWNER, as a list.
export const ownerList = (raw) => String(raw || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

// hosting(): whether the lock is on. owners(): who may pass it from outside.
export function createOfficeLock({ hosting, owners }) {
  // null when the request may go on; else why not.
  const refusal = (req) => {
    if (!hosting() || !fromOutside(req)) return null;
    const login = callerLogin(req);
    return login && owners().includes(login) ? null : LOCKED;
  };
  const isApi = (path) => /^\/(api|mcp|control)(\/|$)/.test(path || '');
  return {
    refusal,
    // Express, before anything else.
    middleware(req, res, next) {
      const path = pathOf(req);
      if (['GET', 'HEAD'].includes(req.method) && OPEN_PATHS.has(path)) return next();
      const why = refusal(req);
      if (!why) return next();
      res.set('Cache-Control', 'no-store');
      return isApi(path) ? res.status(403).json({ error: why }) : res.status(403).type('text/plain').send(why);
    },
    // An upgrade: true when it may go on; else answered 403 here, before any handshake.
    upgrade(req, socket) {
      if (pathOf(req) === OPEN_SOCKET || !refusal(req)) return true;
      socket.end(`HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(LOCKED)}\r\n\r\n${LOCKED}`);
      return false;
    },
  };
}
