// agent007 office serve | invite | remove | list: the office server and its
// member list (docs/office-spec.md, sections 6.1 to 6.3). Run on the machine
// that hosts the office; the app itself is not involved and does not change.

import {
  MEMBER_LIMIT, OfficeError, findMember, invite, joinLine, joined, officePath, officeUrl, readOffice, updateOffice,
} from '../server/office-members.js';

const USAGE = `Usage: agent007 office serve [--port <n>] [--host <address>] [--limit <n>]
       agent007 office invite "Name" [--url <wss://address>]
       agent007 office remove "Name" (or the id list shows)
       agent007 office list`;

// Returns the exit code. `serve` returns once it is listening and stays up.
export async function runOffice([command, ...rest], values = {}, { env = process.env, log = console.log, error = console.error } = {}) {
  const path = officePath(env);
  const name = rest.join(' ').trim();
  try {
    if (command === 'serve' && !name) {
      const limit = values.limit === undefined ? MEMBER_LIMIT : Number(values.limit);
      if (!Number.isInteger(limit) || limit < 1) {
        error(`--limit must be a whole number from 1, not "${values.limit}"`);
        return 2;
      }
      // Its own port and interface: PORT and HOST are the app's, one machine may
      // run both, and a HOST opened up for the app must not open this up too.
      const { startOfficeServer, OFFICE_PORT } = await import('../server/office.js');
      const host = values.host || '127.0.0.1';
      const count = readOffice(path).members.length;      // before listening: a member list that cannot be read stops here
      const server = await startOfficeServer({ port: values.port === undefined ? OFFICE_PORT : Number(values.port), host, path, limit });
      log(`Office server on ws://${host.includes(':') ? `[${host}]` : host}:${server.port}, ${count} members, seats ${limit}`);
      log(`Members: ${path}`);
      log('Keep it inside a private network (a tailnet) or behind a TLS proxy: see docs/REMOTE.md, "Office server".');
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close().then(() => process.exit(0)));
      return 0;
    }
    if (command === 'invite' && name) {
      let asked = null;
      if (values.url !== undefined && !(asked = officeUrl(values.url))) {
        error(`--url must be the office server's address (wss://, ws://, https:// or http://), not "${values.url}"`);
        return 2;
      }
      const { office, result } = updateOffice(path, (o) => {
        if (asked) o.url = asked;
        return o.url ? invite(o, name) : false;
      });
      if (!result) {
        error('Say where the apps reach this office server, once: --url wss://office.example.ts.net (later invites reuse it).');
        return 2;
      }
      log(`\n  Invited "${result.member.name}". Their join line (shown once, copy it now):\n`);
      log(`      ${joinLine(office.url, result.token)}\n`);
      log('  It holds their token: send it privately. They paste it into their own Agent 007.');
      if (office.url.startsWith('ws:')) log('  This address is not encrypted (ws://): use it only inside a private network.');
      log('');
      return 0;
    }
    if (command === 'remove' && name) {
      const { result } = updateOffice(path, (o) => {
        const member = findMember(o.members, name);
        if (!member) return false;
        o.members.splice(o.members.indexOf(member), 1);
        return member;
      });
      if (!result) {
        error(`No member named "${name}". See: agent007 office list`);
        return 1;
      }
      log(`Removed "${result.name}". Their token no longer works; a running office server drops them now.`);
      return 0;
    }
    if (command === 'list' && !name) {
      const { url, members } = readOffice(path);
      if (!members.length) {
        log('No members yet. Invite one: agent007 office invite "Name" --url wss://<this server>');
        return 0;
      }
      log(`${members.length} ${members.length === 1 ? 'member' : 'members'}${url ? ` of ${url}` : ''}`);
      const width = Math.max(...members.map(m => m.name.length));
      // Last seen is when its app last connected or disconnected.
      for (const m of [...joined(members), ...members.filter(m => !m.joinedAt)]) {
        log(`  ${m.name.padEnd(width)}  ${m.id}  ${m.joinedAt ? `last seen ${m.lastSeen}` : `invited ${m.invitedAt}, has not joined`}`);
      }
      return 0;
    }
  } catch (err) {
    // A name that breaks the rules, a port in use, a member file that cannot be read or written.
    error(err instanceof OfficeError ? err.message : `office ${command}: ${err.message}`);
    return 1;
  }
  error(USAGE);
  return 2;
}
