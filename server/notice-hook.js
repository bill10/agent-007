#!/usr/bin/env node
// A board worker's Notification and Stop hooks (Claude Code's; Codex has no
// Notification hook). Notification is Claude Code's word that the worker waits
// on a question, Stop that its turn ended (server/asks.js). This posts the
// few fields the server uses to /hook/notice, with the worker's own agent
// token, which only ever reaches that worker's own session and card.
//
//   node server/notice-hook.js <the worker's MCP config>
//
// The token is read from the worker's MCP config (server/agent-mcp.js, 0600),
// as server/permission-hook.js reads it, never from the command line or the
// environment. It must never get in a turn's way: it prints nothing, always
// exits 0, and gives up after POST_TIMEOUT_MS. Nothing is spooled: a notice
// from before a server restart is about a worker that restart ended.
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';

export const NOTICE_HOOK = fileURLToPath(import.meta.url);
export const NOTICE_EVENTS = ['Notification', 'Stop'];
export const POST_TIMEOUT_MS = 2000;
// Claude Code's own limit for the hook; past POST_TIMEOUT_MS.
export const NOTICE_HOOK_TIMEOUT_S = 5;
const MAX_STDIN = 1024 * 1024;
const MESSAGE_CHARS = 300;
// The board server's entry in the MCP config. The same name as
// agent-mcp.js MCP_SERVER_NAME, kept here so this script, which runs on every
// notice and turn end, loads none of the server's modules.
const SERVER_NAME = 'agent-007-board';

// What goes to the server: which hook, a Notification's type and message, and
// whether a Stop is a subagent's. Nothing else of the payload.
export function trimNotice(p = {}) {
  const out = { hook_event_name: p.hook_event_name };
  if (typeof p.notification_type === 'string') out.notification_type = p.notification_type.slice(0, 64);
  if (typeof p.message === 'string') out.message = p.message.slice(0, MESSAGE_CHARS);
  if (p.agent_id !== undefined && p.agent_id !== null) out.agent_id = String(p.agent_id).slice(0, 128);
  return out;
}

// The fields a cut-short payload still shows, or null.
export function headOf(text) {
  const event = text.match(/"hook_event_name"\s*:\s*"(\w+)"/)?.[1];
  if (!event) return null;
  const agent = text.match(/"agent_id"\s*:\s*"([^"\\]{1,128})"/)?.[1];
  return { hook_event_name: event, ...(agent ? { agent_id: agent } : {}) };
}

export function noticeTarget(configPath) {
  try {
    const server = JSON.parse(readFileSync(configPath, 'utf8')).mcpServers[SERVER_NAME];
    return { url: server.url.replace(/\/mcp$/, '/hook/notice'), auth: server.headers.Authorization };
  } catch {
    return null;
  }
}

export async function runNoticeHook(argv, stdin, { timeoutMs = POST_TIMEOUT_MS } = {}) {
  let payload;
  try { payload = trimNotice(JSON.parse(stdin.subarray(0, MAX_STDIN).toString('utf8'))); } catch {
    // Past MAX_STDIN (a Stop's long closing text): its event and agent id
    // still say whether the turn ended.
    payload = stdin.length > MAX_STDIN ? headOf(stdin.subarray(0, 64 * 1024).toString('utf8')) : null;
    if (!payload) return 'unreadable';
  }
  if (!NOTICE_EVENTS.includes(payload.hook_event_name)) return 'ignored';
  const target = noticeTarget(argv[0]);
  if (!target) return 'no config';
  try {
    const res = await fetch(target.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: target.auth },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok ? 'posted' : 'refused';
  } catch {
    return 'dropped';
  }
}

if (process.argv[1] && resolve(process.argv[1]) === NOTICE_HOOK) {
  let stdin = Buffer.alloc(0);
  try { stdin = readFileSync(0); } catch {}
  runNoticeHook(process.argv.slice(2), stdin).catch(() => {}).finally(() => process.exit(0));
}
