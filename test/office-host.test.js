// The office hosted in the app, and the team link (docs/office-spec.md 6.6):
// real HTTP servers, real office clients, scratch config folders.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'http';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import WebSocket from 'ws';
import { removeTempDir } from './temp-dir.js';
import { createOfficeClient, officeFile, readOfficeFile } from '../server/office-client.js';
import { createOfficeHost, outsideBase } from '../server/office-host.js';
import { OFFICE_PROTOCOL, OFFICE_WS_PATH, TEAM_PREFIX, admitByTeam, invite, isTeamToken, mintOfficeToken, officePath, parseJoinLine, readOffice } from '../server/office-members.js';
import { startOfficeServer } from '../server/office.js';

const until = async (check, what = 'the condition') => {
  for (let i = 0; i < 500; i++) { if (check()) return; await new Promise(r => setTimeout(r, 10)); }
  throw new Error(`timed out waiting for ${what}`);
};

describe('the team link', () => {
  it('reads as a join line: the page address becomes the app\'s office socket', () => {
    const team = mintOfficeToken(TEAM_PREFIX);
    expect(team).toMatch(/^a007t_[A-Za-z0-9_-]{43}$/);
    expect(parseJoinLine(`https://mini.tail1.ts.net/office/join#${team}`)).toEqual({ url: 'wss://mini.tail1.ts.net/office-server', token: team });
    expect(parseJoinLine(`http://127.0.0.1:7007/office/join?x=1#${team}`)).toEqual({ url: 'ws://127.0.0.1:7007/office-server', token: team });
    // Old join lines are as they were.
    const own = mintOfficeToken();
    expect(parseJoinLine(`wss://office.example/#${own}`)).toEqual({ url: 'wss://office.example/', token: own });
    for (const bad of ['https://x/office/join#a007t_', 'https://x/office/join#nope', 'https://x/office/join']) expect(parseJoinLine(bad)).toBe(null);
  });

  it('admits a new member with its own token, and only while it is the team token', () => {
    const o = { members: [], teamToken: mintOfficeToken(TEAM_PREFIX) };
    expect(isTeamToken(o, o.teamToken)).toBe(true);
    for (const wrong of [mintOfficeToken(TEAM_PREFIX), o.teamToken.replace('a007t_', 'a007o_'), '', undefined]) expect(isTeamToken(o, wrong)).toBe(false);
    const { member, token, first } = admitByTeam(o, 'Bea');
    expect(first).toBe(true);
    expect(token).toMatch(/^a007o_/);
    expect(member).toMatchObject({ name: 'Bea', seat: 0 });
    expect(() => admitByTeam(o, 'bea')).toThrow(/taken/);
    expect(() => admitByTeam({ members: o.members, teamToken: o.teamToken }, 'Cy', { limit: 1 })).toThrow(/full/);
    expect(o.members).toHaveLength(1);
  });

  it('carries the outside address: PUBLIC_URL, then tailscale serve, then a real HOST, else this machine only', () => {
    expect(outsideBase({ publicUrl: 'https://agent.example.com', serveName: 'mini.ts.net', host: '127.0.0.1', port: 7007 })).toEqual({ base: 'https://agent.example.com', localOnly: false });
    expect(outsideBase({ serveName: 'mini.ts.net:8443', host: '127.0.0.1', port: 7007 })).toEqual({ base: 'https://mini.ts.net:8443', localOnly: false });
    expect(outsideBase({ host: '100.64.0.9', port: 7007 })).toEqual({ base: 'http://100.64.0.9:7007', localOnly: false });
    expect(outsideBase({ host: '0.0.0.0', port: 7007 })).toEqual({ base: 'http://127.0.0.1:7007', localOnly: true });
    expect(outsideBase({ host: '127.0.0.1', port: 9 })).toEqual({ base: 'http://127.0.0.1:9', localOnly: true });
  });
});

describe('an app that hosts the office', () => {
  let dirs, apps;

  // One app: its HTTP server (the office on /office-server, as server.js routes it), its office client, its host.
  async function app(label) {
    const dir = mkdtempSync(join(tmpdir(), `a007-host-${label}-`));
    dirs.push(dir);
    const env = { AGENT007_CONFIG_DIR: dir };
    const http = createServer((req, res) => res.end());
    const a = { dir, env, http, file: officeFile(env), path: officePath(env), views: [] };
    http.on('upgrade', (req, socket, head) => (req.url === OFFICE_WS_PATH ? a.host.upgrade(req, socket, head) : socket.destroy()));
    await new Promise(r => http.listen(0, '127.0.0.1', r));
    a.port = http.address().port;
    a.make = () => {
      a.client = createOfficeClient({ file: a.file, onChange: v => a.views.push(v), retryMs: 20, maxRetryMs: 80, tickMs: 20, answerMs: 3000, extra: () => a.host.view() });
      a.host = createOfficeHost({ office: a.client, port: a.port, host: "127.0.0.1", path: a.path, file: a.file, serve: async () => null, self: async () => null });
    };
    a.make();
    apps.push(a);
    return a;
  }

  beforeEach(() => { dirs = []; apps = []; });
  afterEach(async () => {
    for (const a of apps) { a.client.stop(); await a.host.stop(); await new Promise(r => a.http.close(r)); a.http.closeAllConnections?.(); }
    for (const d of dirs) removeTempDir(d);
  });

  it('hosts, seats itself, lets the team in by one link, resets it, and comes back after a restart', async () => {
    const ann = await app('ann');
    expect(ann.host.view()).toEqual({ hosting: false });
    const started = await ann.host.start('Ann');
    expect(started).toEqual({ ok: true, link: expect.stringMatching(new RegExp(`^http://127\\.0\\.0\\.1:${ann.port}/office/join#a007t_`)), localOnly: true });
    // The host's own office.json: its own loopback address and its own token, not the team's.
    const own = readOfficeFile(ann.file);
    expect(own).toMatchObject({ url: `ws://127.0.0.1:${ann.port}/office-server`, name: 'Ann' });
    expect(own.token).toMatch(/^a007o_/);
    const kept = JSON.parse(readFileSync(ann.path, 'utf8'));
    expect(kept).toMatchObject({ hosted: true, name: "Ann's office", teamToken: started.link.split('#')[1] });
    if (process.platform !== 'win32') expect(statSync(ann.path).mode & 0o777).toBe(0o600);
    await until(() => ann.client.view().connection === 'online', 'the host online');
    expect(ann.client.view()).toMatchObject({ hosting: true, link: started.link, localOnly: true, seats: { taken: 1, limit: 12 }, office: "Ann's office" });
    expect(await ann.host.start('Ann')).toMatchObject({ error: expect.stringMatching(/already/) });

    // Two teammates join with the same link; each keeps a token of its own.
    const bea = await app('bea'), cy = await app('cy');
    // Without a name the app asks for one before it even connects.
    expect(await bea.client.join(started.link, '  ')).toEqual({ error: 'Give your agent a name to join (1 to 40 characters).', code: 'name-invalid' });
    expect(await bea.client.join(started.link, 'Bea')).toEqual({ ok: true });
    expect(await cy.client.join(started.link, 'Cy')).toEqual({ ok: true });
    const beaToken = readOfficeFile(bea.file).token, cyToken = readOfficeFile(cy.file).token;
    for (const t of [beaToken, cyToken]) expect(t).toMatch(/^a007o_/);
    expect(beaToken).not.toBe(cyToken);
    expect(readFileSync(bea.file, 'utf8')).not.toContain('a007t_');
    await until(() => ann.client.view().members.length === 3, 'three members');
    expect(ann.client.view().seats).toEqual({ taken: 3, limit: 12 });
    expect(bea.client.view().connection).toBe('online');

    // Reset: the old link admits nobody, the seated stay.
    const reset = await ann.host.resetLink();
    expect(reset.link).not.toBe(started.link);
    const dee = await app('dee');
    expect(await dee.client.join(started.link, 'Dee')).toMatchObject({ code: 'bad-token' });
    expect(existsSync(dee.file)).toBe(false);
    expect(bea.client.view().connection).toBe('online');

    // Restart the host: the office comes back, and both teammates reconnect by themselves.
    ann.client.stop(); await ann.host.stop();
    await until(() => bea.client.view().connection === 'retrying', 'bea retrying');
    ann.make();
    await ann.host.boot();
    ann.client.start();
    await until(() => [ann, bea, cy].every(a => a.client.view().connection === 'online'), 'everyone back');
    expect(ann.host.view().link).toBe(reset.link);

    // Remove Cy and reset the link in one call: Cy is out for good, the link is new.
    const cyId = cy.client.view().you;
    const removed = ann.host.remove(cyId, true);
    expect(removed).toEqual({ ok: true, link: expect.stringContaining('#a007t_') });
    expect(removed.link).not.toBe(reset.link);
    await until(() => cy.client.view().connection === 'stopped', 'cy removed');
    expect(cy.client.view().error.code).toBe('removed');
    const annId = ann.client.view().you;
    expect(ann.host.remove(annId)).toMatchObject({ error: expect.stringMatching(/you/) });
    // Not even while the host's own app is disconnected and so knows no id of its own.
    ann.client.setOut(true);
    expect(ann.client.view().you).toBe(null);
    expect(ann.host.remove(annId)).toMatchObject({ error: expect.stringMatching(/you/) });
    ann.client.setOut(false);

    // Close: the members are told, and nothing of the office is left on the host.
    expect(await ann.host.close()).toEqual({ ok: true });
    await until(() => bea.client.view().connection === 'stopped', 'bea told');
    expect(bea.client.view().error).toMatchObject({ code: 'closed', message: 'Whoever ran this office closed it.' });
    expect(existsSync(ann.path)).toBe(false);
    expect(existsSync(ann.file)).toBe(false);
    expect(ann.client.view()).toMatchObject({ joined: false, hosting: false });
  });

  it('starts from another machine only for the owner, and says how the lock stands', async () => {
    const ann = await app('ann');
    const remote = (login) => ({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'mini.tail1.ts.net', ...(login ? { 'tailscale-user-login': login } : {}) } });
    ann.host = createOfficeHost({ office: ann.client, port: ann.port, host: '127.0.0.1', path: ann.path, file: ann.file, serve: async () => 'mini.tail1.ts.net', self: async () => 'ann@example.com', officeOwner: 'Ops@Example.com' });
    for (const who of [null, 'bea@example.com']) {
      expect(await ann.host.start('Ann', remote(who))).toMatchObject({ code: 'not-owner', error: expect.stringContaining(who ? 'signed in as bea@example.com' : 'cannot be told apart') });
      expect(existsSync(ann.path)).toBe(false);
    }
    expect(await ann.host.start('Ann', remote('ANN@example.com'))).toMatchObject({ ok: true, localOnly: false, link: expect.stringMatching(/^https:\/\/mini\.tail1\.ts\.net\/office\/join#a007t_/) });
    expect(ann.host.view().lock).toEqual({ owners: ['ann@example.com', 'ops@example.com'], remoteClosed: false });
    expect(ann.host.owners()).toEqual(['ann@example.com', 'ops@example.com']);
    // No owner known and a link that leaves this machine: the app is closed to everyone else out there.
    const bea = await app('bea');
    bea.host = createOfficeHost({ office: bea.client, port: bea.port, host: '100.64.0.9', path: bea.path, file: bea.file, serve: async () => null, self: async () => null, officeOwner: '' });
    expect(await bea.host.start('Bea')).toMatchObject({ ok: true, localOnly: false });
    expect(bea.host.view().lock).toEqual({ owners: [], remoteClosed: true });
    // Behind PUBLIC_URL's proxy this machine's Tailscale login is no owner: only OFFICE_OWNER, by the Access email.
    const cy = await app('cy');
    const behind = (email) => ({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'agent.example.com', 'x-forwarded-for': '10.99.99.4', 'cf-access-authenticated-user-email': email, 'tailscale-user-login': 'ann@example.com' } });
    cy.host = createOfficeHost({ office: cy.client, port: cy.port, host: '127.0.0.1', path: cy.path, file: cy.file, publicUrl: 'https://agent.example.com', serve: async () => null, self: async () => 'ann@example.com', officeOwner: 'ops@example.com' });
    expect(await cy.host.start('Cy', behind('ann@example.com'))).toMatchObject({ code: 'not-owner' });
    expect(await cy.host.start('Cy', behind('ops@example.com'))).toMatchObject({ ok: true });
    expect(cy.host.view().lock.owners).toEqual(['ops@example.com']);
  });

  it('stops hosting at once when user accounts are turned on', async () => {
    const ann = await app('ann');
    let accounts = false;
    ann.host = createOfficeHost({ office: ann.client, port: ann.port, host: '127.0.0.1', path: ann.path, file: ann.file, serve: async () => null, self: async () => null, allowed: () => !accounts });
    const { link } = await ann.host.start('Ann');
    accounts = true;
    expect(ann.host.view()).toEqual({ hosting: false });
    expect(ann.host.officeName()).toBe('');
    const bea = await app('bea');
    expect(await bea.client.join(link, 'Bea')).toMatchObject({ error: expect.any(String) });
    expect(readOffice(ann.path).hosted).toBe(true);      // back when accounts are off and the app restarts
  });

  it('will not host from an app that is in an office, nor under a bad name', async () => {
    const ann = await app('ann');
    expect(await ann.host.start('')).toMatchObject({ code: 'name-invalid' });
    expect(existsSync(ann.path)).toBe(false);
    expect(existsSync(ann.file)).toBe(false);
    const { writeOfficeFile } = await import('../server/office-client.js');
    writeOfficeFile({ url: 'ws://127.0.0.1:1/', token: mintOfficeToken(), name: 'Ann' }, ann.file);
    ann.client.start();
    expect(await ann.host.start('Ann')).toMatchObject({ error: expect.stringMatching(/in an office already/) });
    expect(existsSync(ann.path)).toBe(false);
  });

  it('refuses an office.json holding a team token: one never comes back with it', async () => {
    const ann = await app('ann');
    const { writeOfficeFile } = await import('../server/office-client.js');
    writeOfficeFile({ url: 'ws://127.0.0.1:1/', token: mintOfficeToken(TEAM_PREFIX), name: 'Ann' }, ann.file);
    expect(readOfficeFile(ann.file)).toBe(null);
  });
});

describe('team-token hellos at the relay', () => {
  let dir, server;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'a007-team-')); });
  afterEach(async () => { await server?.close(); server = null; removeTempDir(dir); });

  const hello = (port, token, name) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const got = [];
    ws.on('error', () => {});
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', version: OFFICE_PROTOCOL, token, name })));
    ws.on('message', (d) => { got.push(JSON.parse(d)); if (got[0].type === 'welcome') { ws.terminate(); resolve(got[0]); } });
    ws.on('close', (code) => resolve({ ...got[0], closeCode: code }));
  });

  it('need a name, a full office writes nothing, and the welcome carries the token once', async () => {
    const path = officePath({ AGENT007_CONFIG_DIR: dir });
    const { updateOffice } = await import('../server/office-members.js');
    const team = mintOfficeToken(TEAM_PREFIX);
    updateOffice(path, (o) => { o.teamToken = team; invite(o, 'Host'); });
    server = await startOfficeServer({ port: 0, path, limit: 1 });

    const welcome = await hello(server.port, team, 'Bea');
    expect(welcome).toMatchObject({ type: 'welcome', token: expect.stringMatching(/^a007o_/) });
    expect(readFileSync(path, 'utf8')).not.toContain(welcome.token);      // only its hash is kept
    expect(await hello(server.port, team, 'Cy')).toMatchObject({ code: 'office-full', closeCode: 4400 });
    expect(readOffice(path).members).toHaveLength(2);
    for (let i = 0; i < 15; i++) expect(await hello(server.port, mintOfficeToken(TEAM_PREFIX), 'Dee')).toMatchObject({ code: 'bad-token', closeCode: 4401 });
    // Junk cannot lock the team out: the right token still gets as far as the seat check.
    expect(await hello(server.port, team, 'Eve')).toMatchObject({ code: 'office-full' });
    // No name: one sentence asking for one, under the name field (name-invalid), and no seat.
    for (const name of [undefined, '', '   ']) {
      expect(await hello(server.port, team, name)).toMatchObject({ code: 'name-invalid', message: 'Give your agent a name to join (1 to 40 characters).', closeCode: 4400 });
    }
    expect(readOffice(path).members).toHaveLength(2);
  });
});
