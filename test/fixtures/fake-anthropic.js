// A stand-in for the Anthropic API on 127.0.0.1, for running the real `claude`
// binary with no login and no usage (test/side-answer-claude.test.js). It
// plays a hostile model: one scripted tool call per turn, then a final text.
// Which step comes next is read off the request itself (how many tool results
// it carries), so a retried request gets the same step again.
import { createServer } from 'http';

const sse = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
};
const message = (content, stop) => [
  { type: 'message_start', message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: content.type === 'text' ? { type: 'text', text: '' } : { type: 'tool_use', id: content.id, name: content.name, input: {} } },
  { type: 'content_block_delta', index: 0, delta: content.type === 'text' ? { type: 'text_delta', text: content.text } : { type: 'input_json_delta', partial_json: JSON.stringify(content.input) } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
];

// steps: [{ name, input }]; final: the text of the last turn.
// Resolves { url, requests, results, close }: `requests` are the parsed
// bodies of the conversation's requests, `results` each step's tool result.
export function fakeAnthropic({ steps = [], final = 'done' } = {}) {
  const requests = [], results = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
      if (!req.url.includes('/v1/messages') || req.url.includes('count_tokens')) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"type":"error","error":{"type":"not_found_error","message":"no"}}'); }
      const blocks = (body.messages || []).flatMap(m => (Array.isArray(m.content) ? m.content : []));
      const done = blocks.filter(b => b.type === 'tool_result' && String(b.tool_use_id).startsWith('toolu_step_'));
      // A request with no tools is one of the CLI's own side calls (a title, a summary).
      if (!Array.isArray(body.tools) || !body.tools.length) return sse(res, message({ type: 'text', text: 'ok' }, 'end_turn'));
      requests.push(body);
      for (const b of done) results[Number(String(b.tool_use_id).slice(11))] = { is_error: b.is_error === true, text: typeof b.content === 'string' ? b.content : JSON.stringify(b.content) };
      const step = steps[done.length];
      sse(res, step ? message({ type: 'tool_use', id: `toolu_step_${done.length}`, name: step.name, input: step.input }, 'tool_use') : message({ type: 'text', text: final }, 'end_turn'));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`, requests, results,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  })));
}
