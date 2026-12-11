// The lock an app that hosts the office puts on itself (server/office-lock.js,
// docs/office-spec.md 6.6): another machine gets the office's routes only,
// unless it is the owner. Real sockets, with the headers a proxy on this machine sets.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer, request } from 'http';
import WebSocket, { WebSocketServer } from 'ws';
import { LOCKED, callerLogin, createOfficeLock, fromOutside, ownAddresses, ownerList } from '../server/office-lock.js';
import { networkInterfaces } from 'os';
import { selfLogin } from '../server/office-host.js';

const req = (remoteAddress, headers) => ({ socket: { remoteAddress }, headers: { host: '127.0.0.1:7007', ...headers } });

describe('who is outside, and who they are', () => {
  it('a request on this machine with nothing a proxy adds is inside; anything else is outside', () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect(fromOutside(req(peer, {}))).toBe(false);
    expect(fromOutside(req('127.0.0.1', { host: 'localhost:7007' }))).toBe(false);
    expect(fromOutside(req('192.168.1.20', {}))).toBe(true);
    expect(fromOutside(req('100.64.0.7', {}))).toBe(true);
    for (const h of [{ 'x-forwarded-for': '10.99.99.4' }, { 'x-forwarded-proto': 'https' }, { forwarded: 'for=10.99.99.4' }, { 'tailscale-user-login': 'a@b' }, { 'tailscale-user-name': 'A' },
      { 'cf-access-authenticated-user-email': 'a@b' }, { host: 'mini.tail1.ts.net' }, { 'x-real-ip': '10.99.99.4' }, { via: '1.1 nginx' }, { 'cf-connecting-ip': '10.99.99.4' }]) {
      expect(fromOutside(req('127.0.0.1', h))).toBe(true);
    }
  });

  it('this machine\'s own addresses are this machine (HOST on a LAN or tailnet address)', () => {
    const mine = Object.values(networkInterfaces()).flat().find(a => a && !a.internal && (a.family === 'IPv4' || a.family === 4));
    if (!mine) return;
    expect(ownAddresses().has(mine.address)).toBe(true);
    expect(fromOutside(req(mine.address, { host: `${mine.address}:7007` }))).toBe(false);
    expect(fromOutside(req(mine.address, { host: `${mine.address}:7007`, 'x-forwarded-for': '10.99.99.4' }))).toBe(true);
  });

  it('believes one identity source per front, from a proxy on this machine, for the name that proxy serves', () => {
    const serveOnly = { serve: 'mini.tail1.ts.net', publicUrl: null };
    const behindProxy = { serve: 'mini.tail1.ts.net', publicUrl: 'https://agent.example.com' };
    const ts = (h) => req('127.0.0.1', { host: 'mini.tail1.ts.net', ...h });
    const pub = (h) => req('127.0.0.1', { host: 'agent.example.com', ...h });
    // No PUBLIC_URL: the front is tailscale serve, and only its login header counts.
    expect(callerLogin(ts({ 'tailscale-user-login': ' Ann@Example.com ' }), serveOnly)).toBe('ann@example.com');
    expect(callerLogin(ts({ 'cf-access-authenticated-user-email': 'ann@example.com' }), serveOnly)).toBe(null);
    expect(callerLogin(pub({ 'cf-access-authenticated-user-email': 'ann@example.com' }), serveOnly)).toBe(null);
    // PUBLIC_URL: another proxy is in front, and only the Access email for its name counts.
    expect(callerLogin(pub({ 'cf-access-authenticated-user-email': 'Ann@example.com' }), behindProxy)).toBe('ann@example.com');
    expect(callerLogin(pub({ 'tailscale-user-login': 'ann@example.com' }), behindProxy)).toBe(null);
    expect(callerLogin(ts({ 'tailscale-user-login': 'ann@example.com' }), behindProxy)).toBe(null);
    // Another proxy on this machine (nginx for WireGuard) serves another name: not believed.
    expect(callerLogin(req('127.0.0.1', { host: 'agent.wg.example', 'tailscale-user-login': 'ann@example.com' }), serveOnly)).toBe(null);
    expect(callerLogin(req('127.0.0.1', { host: 'agent.wg.example', 'cf-access-authenticated-user-email': 'ann@example.com' }), behindProxy)).toBe(null);
    // No serve name found: no Tailscale identity.
    expect(callerLogin(ts({ 'tailscale-user-login': 'ann@example.com' }))).toBe(null);
    const names = serveOnly;
    // A peer elsewhere reached the app past any proxy (HOST on a LAN address): its headers are its own words.
    expect(callerLogin({ ...ts({ 'tailscale-user-login': 'ann@example.com' }), socket: { remoteAddress: '10.99.99.7' } }, names)).toBe(null);
    expect(callerLogin(ts({}), names)).toBe(null);
    expect(ownerList(' A@Example.com, ,b@EXAMPLE.org ')).toEqual(['a@example.com', 'b@example.org']);
    expect(selfLogin({ Self: { UserID: 7 }, User: { 7: { LoginName: 'Ann@Example.com' } } })).toBe('ann@example.com');
    expect(selfLogin({ Self: {} })).toBe(null);
  });
});

// The app calling itself with HOST on a real address (WireGuard, a LAN): agents'
// MCP calls, hooks and `agent007 status` arrive from this machine's own address.
describe('an app that hosts, called at this machine\'s own non-loopback address', () => {
  const mine = Object.values(networkInterfaces()).flat().find(a => a && !a.internal && (a.family === 'IPv4' || a.family === 4));
  it.skipIf(!mine)('is this machine, as long as nothing a proxy adds is there', async () => {
    const lock = createOfficeLock({ hosting: () => true, owners: () => [] });
    const app = express();
    app.use(lock.middleware);
    app.use((q, r) => r.send('app'));
    const server = createServer(app);
    await new Promise(r => server.listen(0, mine.address, r));
    const { port } = server.address();
    const get = (headers = {}) => new Promise((resolve, reject) => {
      const q = request({ host: mine.address, port, path: '/mcp', method: 'POST', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      q.on('error', reject);
      q.end();
    });
    try {
      expect(await get()).toBe(200);
      expect(await get({ 'x-forwarded-for': '10.99.99.4' })).toBe(403);
      expect(await get({ host: 'mini.tail1.ts.net' })).toBe(403);
    } finally { await new Promise(r => server.close(r)); }
  });
});

describe('an app that hosts, from another machine', () => {
  let server, port, hosting = true;
  const owners = ['ann@example.com'];
  beforeAll(async () => {
    const lock = createOfficeLock({ hosting: () => hosting, owners: () => owners, names: () => ({ serve: 'mini.tail1.ts.net' }) });
    const app = express();
    app.use(lock.middleware);
    app.get('/office/join', (q, r) => r.send('page'));
    app.get('/office-join.js', (q, r) => r.send('script'));
    app.use((q, r) => r.send(`app ${q.method} ${q.path}`));      // everything else: static files, the API, the board
    server = createServer(app);
    const pages = new WebSocketServer({ noServer: true }), office = new WebSocketServer({ noServer: true });
    server.on('upgrade', (q, socket, head) => {
      if (!lock.upgrade(q, socket)) return;
      const to = q.url.startsWith('/office-server') ? office : pages;
      to.handleUpgrade(q, socket, head, (ws) => ws.send(to === office ? 'office' : 'pages'));
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  });
  afterAll(() => new Promise(r => server.close(r)));

  const get = (path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const q = request({ host: '127.0.0.1', port, path, method, headers }, (res) => { let body = ''; res.on('data', d => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, body, type: res.headers['content-type'] })); });
    q.on('error', reject);
    q.end();
  });
  const socket = (path, headers = {}) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    ws.on('message', (d) => { resolve(String(d)); ws.close(); });
    ws.on('unexpected-response', (q, r) => resolve(r.statusCode));
    ws.on('error', () => {});
  });
  // As `tailscale serve` passes a tailnet caller on: the ts.net Host and the caller's login.
  const via = (login) => ({ host: 'mini.tail1.ts.net', 'x-forwarded-for': '100.64.0.9', ...(login ? { 'tailscale-user-login': login } : {}) });

  it('with no identity, or another login: the three office routes and nothing else', async () => {
    for (const who of [null, 'bea@example.com']) {
      expect(await get('/office/join', via(who))).toMatchObject({ status: 200, body: 'page' });
      expect(await get('/office-join.js', via(who))).toMatchObject({ status: 200, body: 'script' });
      expect(await socket('/office-server', via(who))).toBe('office');
      // `\..\` and `%2e` resolve to /office/join for a URL parser but not for Express's router: the raw path counts.
      for (const path of ['/', '/index.html', '/app.js', '/office/join/x', '/api/office', '/api/jobs', '/control/status', '/mcp',
        '/api/jobs/x\\..\\..\\..\\office\\join', '/x/../office/join', '/%2e%2e/office/join', '//office/join', '/OFFICE/JOIN']) {
        const res = await get(path, via(who));
        expect(res.status).toBe(403);
        expect(res.body).toContain('Only its owner can open the app from another machine');
      }
      expect((await get('/api/office', via(who))).body).toBe(JSON.stringify({ error: LOCKED }));
      expect((await get('/api/office/host', via(who), 'POST')).status).toBe(403);
      expect((await get('/office/join', via(who), 'POST')).status).toBe(403);
      for (const path of ['/', '/junk', '/office-serverx']) expect(await socket(path, via(who))).toBe(403);
    }
  });

  it('the owner passes, and so does this machine; an app that hosts nothing is not locked', async () => {
    expect(await get('/api/jobs', via('Ann@example.com'))).toMatchObject({ status: 200, body: 'app GET /api/jobs' });
    expect(await socket('/', via('ann@example.com'))).toBe('pages');
    expect(await get('/api/jobs')).toMatchObject({ status: 200 });
    expect(await socket('/')).toBe('pages');
    // A local program that writes a Tailscale header is outside, and passes only as the owner it names:
    // on this machine it could open the app plainly anyway.
    expect((await get('/', { 'tailscale-user-login': 'bea@example.com' })).status).toBe(403);
    hosting = false;
    try {
      expect(await get('/api/jobs', via(null))).toMatchObject({ status: 200 });
      expect(await socket('/', via(null))).toBe('pages');
    } finally { hosting = true; }
  });
});
