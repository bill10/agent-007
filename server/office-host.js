// The office, hosted by the app itself (docs/office-spec.md, section 6.6).
//
// "Invite teammate" starts it: the relay (server/office.js) runs inside the
// app's own HTTP server, on its path /office-server, so whatever address
// reaches the app reaches the office. The host is seated in the same step,
// straight in the member file, and its own office.json points at its own
// loopback address. `hosted: true` in the member file brings it back with the app.
//
// The team link is https://<the app's outside address>/office/join#<team token>.
// The token lives in the member file (0600) and goes out only in this
// module's view(), which the app gives to the owner's own pages.

import { execFile } from 'child_process';
import { rmSync } from 'fs';
import { startOfficeServer } from './office.js';
import {
  JOIN_PAGE_PATH, MEMBER_LIMIT, NAME_MAX, OFFICE_WS_PATH, OfficeError, TEAM_PREFIX,
  admit, cleanLine, cleanName, invite, joined, mintOfficeToken, officePath, readOffice, updateOffice,
} from './office-members.js';
import { officeFile, writeOfficeFile } from './office-client.js';
import { serveTargets, tailscaleBin } from './tailscale.js';
import { callerLogin, fromOutside, ownerList } from './office-lock.js';

const WILDCARD = ['0.0.0.0', '::', ''];
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'];
const hostPart = (h) => (h.includes(':') ? `[${h}]` : h);

// The address this app reaches itself at: HOST, unless HOST is every interface.
export const loopbackBase = (host, port) => `http://${hostPart(WILDCARD.includes(host) ? '127.0.0.1' : host)}:${port}`;

// Where teammates reach this app, in order: PUBLIC_URL, `tailscale serve`'s
// name for this port, HOST when it is a real address, else this machine only.
export function outsideBase({ publicUrl, serveName, host, port }) {
  if (publicUrl) return { base: publicUrl.replace(/\/$/, ''), localOnly: false };
  if (serveName) return { base: `https://${serveName}`, localOnly: false };
  if (!WILDCARD.includes(host) && !LOOPBACK.includes(host)) return { base: `http://${hostPart(host)}:${port}`, localOnly: false };
  return { base: loopbackBase(host, port), localOnly: true };
}

// `tailscale <args> --json`, parsed, or null.
function tailscaleJson(args, env = process.env) {
  return new Promise((done) => {
    const bin = tailscaleBin(env);
    if (!bin) return done(null);
    execFile(bin, [...args, '--json'], { timeout: 5000, encoding: 'utf8' }, (err, out) => {
      try { done(err ? null : JSON.parse(out)); } catch { done(null); }
    });
  });
}
// `tailscale serve`'s name for this port, or null.
const lookupServe = async (port) => { const cfg = await tailscaleJson(['serve', 'status']); return cfg ? [...serveTargets(cfg, port).names][0] || null : null; };
// This machine's own Tailscale user's login, from `tailscale status`: the owner, through serve.
export const selfLogin = (status) => { const id = status?.Self?.UserID; const login = id != null && status?.User?.[id]?.LoginName; return typeof login === 'string' && login ? login.toLowerCase() : null; };
const lookupSelf = async () => selfLogin(await tailscaleJson(['status']));

export function createOfficeHost({
  office,                          // the app's office client (server/office-client.js)
  port, host, publicUrl = null,
  path = officePath(), file = officeFile(),
  allowed = () => true,            // false with user accounts on (section 8.6)
  serve = (p) => lookupServe(p),   // `tailscale serve`'s name for the port
  self = () => lookupSelf(),       // this machine's own Tailscale login
  officeOwner = process.env.OFFICE_OWNER,      // more owners, by login or email (office-lock.js)
  limit = MEMBER_LIMIT,
} = {}) {
  let relay = null;
  let serveName = null;
  let selfName = null;
  // Who may open the app from another machine while it hosts (office-lock.js).
  // Behind PUBLIC_URL's proxy only OFFICE_OWNER, matched against the Access
  // email: this machine's Tailscale login is believed through serve only.
  const owners = () => [...new Set([...(selfName && !publicUrl ? [selfName] : []), ...ownerList(officeOwner)])];
  let teamToken = null;

  const address = () => outsideBase({ publicUrl, serveName, host, port });
  const link = () => `${address().base}${JOIN_PAGE_PATH}#${teamToken}`;
  const refreshAddress = async () => {
    const [name, login] = await Promise.all([publicUrl ? null : serve(port).catch(() => null), self().catch(() => null)]);
    serveName = name;
    selfName = login;
  };

  async function startRelay() {
    relay = await startOfficeServer({ attach: true, path, limit });
    teamToken = readOffice(path).teamToken || null;
  }

  // What the owner's pages are shown (merged into `office-state`). The link only here.
  // User accounts turned on while hosting (section 8.6): no office any more,
  // at once, not at the next start. Its file stays, so turning them off brings it back.
  function check() {
    if (!relay || allowed()) return;
    const old = relay;
    relay = null;
    old.close().catch(() => {});      // not `closed`: members retry, and are back when accounts are off
  }

  function view() {
    check();
    if (!relay) return { hosting: false };
    let taken = 0;
    try { taken = joined(readOffice(path).members).length; } catch {}
    // The lock (office-lock.js): who may still open the app from another machine. With
    // nobody known and a link that leaves this machine, only teammates' office traffic does.
    const who = owners();
    return {
      hosting: true, link: teamToken ? link() : null, localOnly: address().localOnly, seats: { taken, limit },
      lock: { owners: who, remoteClosed: !who.length && !address().localOnly },
    };
  }

  return {
    view,
    hosting: () => { check(); return !!relay; },
    owners,
    // Whose identity headers the lock believes, by the address each proxy serves (office-lock.js callerLogin).
    names: () => ({ serve: serveName, publicUrl }),
    // The office's name, for the link's page; '' when this app hosts none.
    officeName: () => { check(); if (!relay) return ''; try { return readOffice(path).name; } catch { return ''; } },

    // At startup: an app that hosted the office hosts it again.
    async boot() {
      let saved;
      try { saved = readOffice(path); } catch (err) { console.error(`office: ${err.message}`); return; }
      if (!saved.hosted || !allowed()) return;
      await startRelay();
      await refreshAddress();
    },

    // The app's HTTP server hands over the upgrades for OFFICE_WS_PATH.
    upgrade(req, socket, head) {
      check();
      if (relay) return relay.upgrade(req, socket, head);
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    },

    // POST /api/office/host { name }: hosting starts, the host is seated, and its app connects.
    // `req`, the request that asked: from another machine it must be the owner's,
    // or hosting would lock that very page out at once.
    async start(rawName, req = null) {
      if (relay) return { error: 'This app hosts the office already.' };
      if (req && fromOutside(req)) {
        await refreshAddress();
        const login = callerLogin(req, { serve: serveName, publicUrl });
        if (!login || !owners().includes(login)) {
          return { error: login
            ? `Hosting the office closes this app to other machines except its owner, and this page is signed in as ${login}, who is not. Start it on the machine itself, or add that login to OFFICE_OWNER in ~/.agent-007/.env and restart.`
            : 'Hosting the office closes this app to other machines except its owner, and this page cannot be told apart from anyone else. Start it on the machine itself.', code: 'not-owner' };
        }
      }
      if (office.joined) return { error: 'This app is in an office already. Leave it first.' };
      if (!allowed()) return { error: 'With user accounts on, an app cannot host an office.' };
      const name = cleanName(rawName);
      if (!name) return { error: `A name is 1 to ${NAME_MAX} characters.`, code: 'name-invalid' };
      try {
        if (readOffice(path).members.length) return { error: `${path} already lists an office's members (from agent007 office serve). Move it away to host the office in this app.` };
      } catch (err) { return { error: `Could not read ${path}: ${err.message}` }; }
      let token;
      try {
        ({ result: token } = updateOffice(path, (o) => {
          o.hosted = true;
          o.name = cleanLine(`${name}'s office`, NAME_MAX);
          o.url = `${loopbackBase(host, port).replace(/^http/, 'ws')}${OFFICE_WS_PATH}`;
          o.teamToken = mintOfficeToken(TEAM_PREFIX);
          const seat = invite(o, name);
          admit(o, seat.token, undefined, { limit });
          o.hostId = seat.member.id;      // the one member Remove never takes
          return seat.token;
        }));
        writeOfficeFile({ url: readOffice(path).url, token, name, out: false, livePaused: false, blocked: [] }, file);
        await startRelay();
      } catch (err) {
        // Nothing half made stays behind: no member list, no office.json.
        if (relay) { await relay.close(); relay = null; }
        rmSync(file, { force: true });
        rmSync(path, { force: true });
        return { error: err instanceof OfficeError ? err.message : `Could not start the office: ${err.message}` };
      }
      await refreshAddress();
      office.start();
      return { ok: true, link: link(), localOnly: address().localOnly };
    },

    // POST /api/office/link/reset: a new team token; the old one admits nobody from now on.
    async resetLink() {
      if (!relay) return { error: 'This app hosts no office.' };
      try { updateOffice(path, (o) => { o.teamToken = mintOfficeToken(TEAM_PREFIX); }); } catch (err) { return { error: `Could not reset the link: ${err.message}` }; }
      teamToken = readOffice(path).teamToken;
      await refreshAddress();
      return { ok: true, link: link() };
    },

    // POST /api/office/remove { id, resetLink }: their own token is gone, and
    // with resetLink the team link too, so they cannot come back with it.
    remove(id, resetLink = false) {
      if (!relay) return { error: 'This app hosts no office.' };
      if (typeof id !== 'string' || !/^m_[0-9a-f]{8}$/.test(id)) return { error: 'Send {"id": "<member id>"}.' };
      let hostId = null;
      try { hostId = readOffice(path).hostId; } catch {}
      if (id === hostId || id === office.view().you) return { error: 'That is you. To stop hosting, close the office.' };
      let removed;
      try {
        ({ result: removed } = updateOffice(path, (o) => {
          const at = o.members.findIndex(m => m.id === id);
          if (at < 0) return false;
          o.members.splice(at, 1);
          if (resetLink) o.teamToken = mintOfficeToken(TEAM_PREFIX);
          return true;
        }));
      } catch (err) { return { error: `Could not remove them: ${err.message}` }; }
      if (!removed) return { error: 'That member is not in this office.' };
      teamToken = readOffice(path).teamToken;
      relay.reload();      // dropped now, not at the next look at the file
      return { ok: true, ...(resetLink ? { link: link() } : {}) };
    },

    // POST /api/office/close: members are told the office closed and
    // disconnected; the member list, the link and this app's office.json are gone.
    async close() {
      if (!relay) return { error: 'This app hosts no office.' };
      await relay.close({ closed: true });
      relay = null;
      teamToken = null;
      try { rmSync(path, { force: true }); } catch (err) { return { error: `Could not remove ${path}: ${err.message}` }; }
      const left = office.leave();
      return left.error ? left : { ok: true };
    },

    async stop() { if (relay) { await relay.close(); relay = null; } },
  };
}
