// HTTP routes — Express static, /api/browse, /api/jobs, /mcp, origin + auth checks

import { existsSync, readdirSync, realpathSync, statSync } from 'fs';
import { dirname, join } from 'path';
import { homedir } from 'os';
import { resolve } from 'path';
import { isAllowedOrigin, sessions } from './state.js';
import { fromBrowser } from './ws.js';
import {
  authEnabled, resolveToken, resolveAgentToken,
  tokenFromRequest, tokenFromAuthHeader, userById,
} from './auth.js';
import {
  postJobForAgent, listJobsForAgent, readJobForAgent, readJobWithDiff, editJobForAgent, finishJobForAgent, closeJobForAgent, mergeLocalJob, attachmentPath, allJobs, posterId, noteCardAsk,
} from './jobs.js';
import { addRepo, createLocalRepo, folderIsGit } from './git.js';
import { expandHome } from '../lib/helpers.js';
import { requestApproval, answerApproval, readApproval } from './approvals.js';
import { noteNotice } from './asks.js';
import { mergeCheck } from './merge-check.js';
import { agentSummaries, sendMessage, sendPosterMessage, withdrawMessage, flushMessages, pendingMessages, readAgentScreen } from './messages.js';
import { handleMcpMessage } from './mcp.js';
import { notifyOwner, tellOwner, resolveQuestion, reopenQuestion, chatFilePath, roundQueue, dropQueued, roundView } from './owner.js';
import { comingRound, setRoundBrief } from './rounds.js';
import { setBillionStatus, publishStatus } from './billion-status.js';
import { receiveHook, hookTokenMatches } from './billion-turns.js';
import { availableModels } from './models.js';
import { setNextWake } from './billion-wake.js';
import { setBillionNotice } from './billion.js';
import { agentAccounts, refreshAgentAccounts } from './agent-accounts.js';
import { cliUpdates, startCliUpdate } from './cli-update.js';
import { talkSetup, voiceUtterance, voiceSegment, voiceSays, voiceAudio, MAX_UTTERANCE_BYTES } from './talk.js';
import { tts } from './tts.js';
import { whisperSetup } from './voice.js';
import { updateInfo, startUpdate, updateNotes } from './self-update.js';
import { readStoreState, writeStoreState, syncSkillStore, summarize, codexBusy } from './skill-store.js';
import { busyWorkers } from './control.js';
import { noteProxy, accessEmail } from './proxy.js';
import { createRequire } from 'module';
import { JOIN_PAGE_PATH } from './office-members.js';

// --- Origin Check Middleware (B2) ---
// Rejects cross-origin requests from disallowed origins. localhost is always
// allowed; add remote hostnames via ALLOWED_ORIGINS (see server/state.js).
// Requests with no Origin header are allowed through
// (covers same-origin browser requests and non-browser clients like curl).
export function checkOrigin(req, res, next) {
  if (isAllowedOrigin(req.headers.origin)) return next();
  return res.status(403).json({ error: 'Forbidden: cross-origin request' });
}

// --- Auth Middleware (phase 1) ---
//
// Two credentials reach this server, and they are not equals:
//
//   req.user          a person, from users.json. Can do anything.
//   req.agentSession  one live agent terminal this app spawned. Can post a job
//                     to the board, read the board back, and edit a To do card
//                     its own owner queued — and nothing else.
//
// Identity is resolved for every /api request; *authorisation* is then two
// separate gates, and the ordering in setupRoutes is what makes agent access
// opt-in. An agent token is deliberately never enough on its own for a route
// that has not been placed above the requireUser gate on purpose.

// Attach whoever is calling. Runs regardless of authEnabled(): with no users
// configured there is nothing to enforce, but an agent's token still says WHICH
// agent is calling, which is what defaults the repo and credits the card.
// Single-player is the default deployment, so identity has to work there too.
export function resolveIdentity(req, res, next) {
  const user = resolveToken(tokenFromRequest(req));
  if (user) req.user = user;
  // Header-only for the agent token — see tokenFromAuthHeader.
  const session = resolveAgentToken(tokenFromAuthHeader(req));
  if (session) req.agentSession = session;
  return next();
}

// No-op until the first user exists (keeps zero-config localhost working). Once
// users are configured, either credential gets you past this one.
export function requireIdentity(req, res, next) {
  if (!authEnabled()) return next();
  if (req.user || req.agentSession) return next();
  return res.status(401).json({ error: 'Unauthorized: valid token required' });
}

// The default gate for /api. Everything below it in setupRoutes is people-only,
// so a route added later without a thought about agents does not quietly become
// reachable by one.
//
// The two failures are different and stay different: no credential at all is
// 401 ("who are you"), while a valid agent token on a route meant for people is
// 403 ("I know who you are, and no"). Collapsing them would tell an agent to go
// and find a token when the one it has is the problem.
export function requireUser(req, res, next) {
  if (!authEnabled()) return next();
  if (req.user) return next();
  if (req.agentSession) {
    return res.status(403).json({ error: 'Forbidden: this endpoint needs a user token' });
  }
  return res.status(401).json({ error: 'Unauthorized: valid token required' });
}

// The MCP endpoint is agents only, and unlike /api it is not relaxed when auth
// is off: the token is not there to keep strangers out (it is loopback), it is
// the only thing that says which agent is calling. Without one there is no
// caller to attribute a card to, so there is nothing sensible to do.
export function requireAgent(req, res, next) {
  if (req.agentSession) return next();
  return res.status(401).json({ error: 'Unauthorized: this endpoint is for Agent 007 agent sessions' });
}

// The caller's posterId (server/jobs.js), and what a message or a sent-back
// note calls it.
const callerId = (req) => posterId({ user: req.user, session: req.agentSession, anonymous: !authEnabled() });
const callerName = (req) => req.user?.displayName || req.agentSession?.name || 'an HTTP client';

const require = createRequire(import.meta.url);
const VENDOR = [
  ['vad', '@ricky0123/vad-web', ['bundle.min.js', 'vad.worklet.bundle.min.js', 'silero_vad_v5.onnx']],
  ['ort', 'onnxruntime-web/wasm', ['ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']],
];

// --- Routes ---
export function setupRoutes(app, staticDir, { broadcast, killSession, respawnAgent, office, officeHost, officeLock } = {}) {
  // First of all: while this app hosts an office, another machine gets the office's routes only (server/office-lock.js).
  if (officeLock) app.use(officeLock.middleware);
  // The tab's "N waiting" follows the queue.
  const withView = (result) => { if (result.ok) broadcast?.(roundView()); return result; };
  app.use(noteProxy);
  app.use(express_static(staticDir));
  // The team link's page (docs/office-spec.md 6.6), for anyone the link
  // reaches, so before every gate: the office's name and a button, nothing
  // else. The token stays in the fragment; only office-join.js reads it.
  if (officeHost) app.get(JOIN_PAGE_PATH, (req, res) => joinPage(res, officeHost.officeName()));
  // Talk to Agent007's voice detector, served from this app, never a CDN: the
  // Silero VAD bundle, its worklet and model, and the onnxruntime-web build it runs on.
  for (const [route, file, names] of VENDOR) {
    let dir;
    try { dir = dirname(require.resolve(file)); } catch { continue; }
    app.get(`/vendor/${route}/:name`, (req, res, next) => (names.includes(req.params.name)
      ? res.sendFile(join(dir, req.params.name), { headers: { 'Cache-Control': 'public, max-age=86400' } })
      : next()));
  }

  // --- POST /mcp — the board's MCP server ---
  //
  // Mounted outside /api because it is a different audience with a different
  // credential: agents, never browsers. Origin-checked all the same, so a page
  // in the user's browser cannot reach it.
  // Async because finish_job waits on a PR lookup. Express 4 does not catch a
  // rejected handler, so the catch below is what keeps a throw from hanging it.
  app.post('/mcp', checkOrigin, express.json({ limit: '128kb' }), resolveIdentity, requireAgent, async (req, res) => {
    let reply;
    try {
      reply = await handleMcpMessage(req.body, {
        session: req.agentSession,
        models: availableModels(),
        postJob: (fields) => postJobForAgent({ ...fields, user: userById(req.agentSession.ownerId) }, broadcast),
        listJobs: listJobsForAgent,
        readJob: readJobWithDiff,
        // The session and its owner, like postJob: an edit is refused on another
        // person's card and stamped with the agent's name when it lands.
        editJob: (fields) => editJobForAgent({
          ...fields,
          session: req.agentSession,
          user: userById(req.agentSession.ownerId),
        }, broadcast),
        listAgents: () => agentSummaries(req.agentSession, sessions,
          (jobId) => allJobs().find(job => job.id === jobId)?.title),
        sendMessage: ({ to, text, replaces }) => sendMessage({ from: req.agentSession, to, text, replaces, sessions }),
        withdrawMessage: (id) => withdrawMessage({ from: req.agentSession, id, sessions }),
        finishJob: (fields) => finishJobForAgent({ ...fields, session: req.agentSession }, broadcast),
        // Agent007's own tools: toolsFor() lists them only for its session, and
        // each checks again here.
        addRepo: async (path, { create = false } = {}) => {
          if (!req.agentSession.isBillion) return { error: 'Only Agent007 can add repositories.' };
          const where = expandHome(String(path || ''));
          if (create) {
            const made = await createLocalRepo(where);
            if (made.error) return made;
          }
          const added = await addRepo(where, broadcast);
          return added.error ? added : { ...added, created: create };
        },
        closeJob: (fields) => closeJobForAgent({ ...fields, session: req.agentSession }, broadcast, { killSession }),
        mergeJob: ({ id }) => (req.agentSession.isBillion
          ? mergeLocalJob({ id, session: req.agentSession }, broadcast, { killSession })
          : { error: 'Only Agent007 merges cards.' }),
        answerPermission: ({ id, decision, reason }) => (req.agentSession.isBillion
          ? answerApproval(id, decision, reason)
          : { error: 'Only Agent007 answers permission requests.' }),
        readApproval: (id) => (req.agentSession.isBillion
          ? readApproval(id)
          : { error: 'Only Agent007 can read approval requests.' }),
        notifyOwner: async (text, { choices, recommended, urgency, project, type, telegram, rank } = {}) => (req.agentSession.isBillion
          ? { ...await notifyOwner(text, { choices, recommended, urgency, project, type, telegram, rank, broadcast }), nextRound: comingRound() }
          : { error: 'Only Agent007 can notify the owner.' }),
        listRoundQueue: () => (req.agentSession.isBillion
          ? { ...roundQueue(), nextRound: comingRound() }
          : { error: 'Only Agent007 has a briefing queue.' }),
        dropQueued: (ref) => (req.agentSession.isBillion
          ? withView(dropQueued(ref))
          : { error: 'Only Agent007 has a briefing queue.' }),
        setRoundBrief: (text, which) => {
          if (!req.agentSession.isBillion) return { error: 'Only Agent007 writes the brief.' };
          const result = setRoundBrief(text, which);
          if (result.ok && which === 'current') broadcast(roundView());
          return result;
        },
        setStatus: (text) => {
          if (!req.agentSession.isBillion) return { error: 'Only Agent007 has a status line.' };
          const result = setBillionStatus(text);
          if (result.ok) publishStatus(broadcast);
          return result;
        },
        tellOwner: (text, replyTo) => (req.agentSession.isBillion
          ? tellOwner(text, { broadcast, replyTo })
          : { error: 'Only Agent007 can message the owner.' }),
        resolveQuestion: (ref, answer) => (req.agentSession.isBillion
          ? resolveQuestion(ref, answer, { broadcast })
          : { error: 'Only Agent007 can resolve the owner\'s questions.' }),
        reopenQuestion: (ref) => (req.agentSession.isBillion
          ? reopenQuestion(ref, { broadcast })
          : { error: 'Only Agent007 can reopen the owner\'s questions.' }),
        // Never logged: a screen can hold a secret that scrolled by.
        readAgentScreen: ({ name, lines }) => readAgentScreen({
          from: req.agentSession, name, lines, sessions,
          isBillionCard: (jobId) => allJobs().some(job => job.id === jobId && job.postedByBillion),
        }),
        respawnAgent: ({ name }) => (respawnAgent
          ? respawnAgent(req.agentSession, name)
          : { error: 'Re-spawning is not available.' }),
        mergeCheck: (pr) => (req.agentSession.isBillion
          ? mergeCheck(pr)
          : { error: 'Only Agent007 checks merges.' }),
        setNextWake: (minutes) => (req.agentSession.isBillion
          ? setNextWake(req.agentSession, minutes)
          : { error: 'Only Agent007 has an operating loop.' }),
        billionReady: () => {
          const session = req.agentSession;
          if (!session.isBillion) return { error: 'Only Agent007 has an inbox to open.' };
          session.messagesHeld = false;
          setBillionNotice(session, null, broadcast);
          flushMessages(session);
          return { waiting: pendingMessages(session.id) };
        },
      });
    } catch (err) {
      console.error('MCP call failed:', err);
      return res.json({ jsonrpc: '2.0', id: req.body?.id ?? null, error: { code: -32603, message: 'Internal error' } });   // 200, as JSON-RPC errors are: the Codex bridge drops a non-2xx body. Detail stays in the log.
    }
    // A notification gets no body. 202 is what the MCP HTTP transport expects.
    if (!reply) return res.status(202).end();
    return res.json(reply);
  });

  // A worker's PermissionRequest hook (server/permission-hook.js), with that
  // worker's own agent token. Answers with the hook's output: Agent007's
  // decision, or {} for none — which is also what anything unexpected gets,
  // so the dialog falls back to a person.
  app.post('/hook/permission', checkOrigin, express.json({ limit: '256kb' }), resolveIdentity, requireAgent, async (req, res) => {
    try {
      const worker = req.agentSession;
      const jobTitle = worker.jobId ? allJobs().find(job => job.id === worker.jobId)?.title : null;
      res.json(await requestApproval(worker, req.body, { jobTitle }));
    } catch (err) {
      console.error('Permission hook failed:', err);
      res.json({});
    }
  });

  // A board worker's Notification and Stop hooks (server/notice-hook.js), with
  // that worker's own agent token: Claude Code's word that it waits on a
  // question, or that its turn ended (server/asks.js). The token names the
  // session, so a worker only ever reports on itself and its own card.
  // Agent007's own come through /billion-hook.
  app.post('/hook/notice', checkOrigin, express.json({ limit: '16kb' }), resolveIdentity, requireAgent, (req, res) => {
    try {
      const worker = req.agentSession;
      if (worker.isBillion || worker.exited) return res.json({ ok: false });
      const changed = noteNotice(worker, req.body || {});
      // The card now; the tab's state (MESSAGE, pty.js sessionState) on its next one-second check.
      if (changed) noteCardAsk(worker, broadcast);
      res.json({ ok: true, changed });
    } catch (err) {
      console.error('Notice hook failed:', err);
      res.json({ ok: false });
    }
  });

  // Agent007's Claude Code hooks (server/billion-hook.js), with the hooks' own
  // token: it reports Agent007's turns here and reaches nothing else, and no
  // agent token reaches this route. A wrong one is a 401, which the hook
  // takes as final (nothing to spool).
  app.post('/billion-hook', checkOrigin, express.json({ limit: '1mb' }), async (req, res) => {
    if (!hookTokenMatches(tokenFromAuthHeader(req))) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const result = await receiveHook(req.body || {}, { broadcast });
      publishStatus(broadcast);
      res.json({ ok: true, ...result });
    } catch (err) {
      console.error('Agent007: a hook could not be taken in:', err);
      res.json({ ok: false });
    }
  });

  // Gate the whole /api surface once, so new routes are origin- and auth-checked
  // by default (a per-route guard that someone forgets to add fails OPEN).
  app.use('/api', checkOrigin, resolveIdentity, express.json({ limit: '128kb' }));

  // --- Routes an agent token may reach ---
  //
  // These are ABOVE the requireUser gate, and that placement is the whole
  // access-control decision — keep it deliberate. Everything below is people
  // only.

  // The non-MCP door to the same action, available to clients with an agent
  // session token. MCP calls share this implementation through postJobForAgent.
  app.post('/api/jobs', requireIdentity, (req, res) => {
    const body = req.body || {};
    const session = req.agentSession || null;
    const result = postJobForAgent({
      title: body.title,
      detail: body.detail,
      repo: body.repo || body.repoPath,
      type: body.type,
      schedule: body.schedule,
      once: body.once,
      runAt: body.runAt ?? body.run_at,
      agent: body.agent,
      model: body.model,
      skills: body.skills,
      requiresPr: body.requiresPr ?? body.requires_pr,
      session,
      user: req.user || (session ? userById(session.ownerId) : null),
      poster: callerId(req),
    }, broadcast);
    if (result.error) return res.status(400).json({ error: result.error });
    return res.status(201).json(result);
  });

  // The card's poster, and only it, may read the card's state here, close it,
  // and type into its worker — a headless poller with no Agent007 to ask
  // (README, "Job board HTTP API"). Anyone else gets 403, an unknown id 404.
  const posterCard = (req, res) => {
    const job = allJobs().find(j => j.id === req.params.id);
    if (!job) { res.status(404).json({ error: `No card with id "${req.params.id}"` }); return null; }
    const caller = callerId(req);
    if (!caller || job.postedById !== caller) {
      res.status(403).json({ error: `"${job.title}" was not posted by you.` });
      return null;
    }
    return job;
  };
  const liveWorker = (job) => {
    const worker = job.agentSessionId ? sessions.get(job.agentSessionId) : null;
    return worker && !worker.exited ? worker : null;
  };

  app.get('/api/jobs/:id', requireIdentity, async (req, res) => {
    const job = posterCard(req, res);
    if (!job) return;
    return res.json({ ...await readJobWithDiff(job.id), workerAlive: !!liveWorker(job) });
  });

  app.post('/api/jobs/:id/close', requireIdentity, async (req, res) => {
    const body = req.body || {};
    if (typeof body.accept !== 'boolean') return res.status(400).json({ error: 'accept must be true or false' });
    try {
      const result = await closeJobForAgent({
        session: req.agentSession || null,
        poster: callerId(req),
        by: callerName(req),
        id: req.params.id,
        accept: body.accept,
        note: body.note,
      }, broadcast, { killSession });
      if (result.error) return res.status(result.forbidden ? 403 : result.notFound ? 404 : 400).json({ error: result.error });
      return res.json(result);
    } catch (err) {
      console.error('Close failed:', err);
      return res.status(500).json({ error: 'Close failed' });
    }
  });

  // A local job's branch merged into its base by whoever posted it, as
  // close_job is (server/jobs.js mergeLocalJob).
  app.post('/api/jobs/:id/merge', requireIdentity, async (req, res) => {
    try {
      const result = await mergeLocalJob({
        session: req.agentSession || null,
        poster: callerId(req),
        id: req.params.id,
      }, broadcast, { killSession });
      if (result.error) return res.status(result.forbidden ? 403 : result.notFound ? 404 : 409).json({ error: result.error });
      return res.json(result);
    } catch (err) {
      console.error('Merge failed:', err);
      return res.status(500).json({ error: 'Merge failed' });
    }
  });

  // Delivered as send_message delivers: queued until the worker rests at its
  // prompt, under the same length cap and pair limit. 409 when the card has no
  // live worker (To do, Done, or its terminal gone), so the poster can post a
  // new card instead.
  app.post('/api/jobs/:id/message', requireIdentity, (req, res) => {
    const job = posterCard(req, res);
    if (!job) return;
    const worker = (job.state === 'in-progress' || job.state === 'review') ? liveWorker(job) : null;
    if (!worker) return res.status(409).json({ error: 'no live worker', state: job.state });
    const result = sendPosterMessage({
      from: { id: callerId(req), name: callerName(req) },
      target: worker,
      text: req.body?.message,
    });
    if (result.error) return res.status(400).json({ error: result.error });
    // Never the session itself: `to` carries its pty and its token.
    return res.status(202).json({ queued: result.queued || 0, delivered: !!result.delivered, id: result.id });
  });

  // --- People only, from here down ---
  app.use('/api', requireUser);

  // Voice on this computer (server/voice.js, server/tts.js): what is set up,
  // the mic's speech transcribed by whisper.cpp, and Read aloud's pieces
  // spoken by Kokoro. The X-Agent007-Voice header is one no form or <audio>
  // can send, so only this app's own fetch reaches the POSTs.
  const voiceGate = (req, res, next) => (req.get('X-Agent007-Voice') === '1' ? next() : res.status(403).json({ error: 'Forbidden' }));
  app.get('/api/voice', (req, res) => {
    const hearing = whisperSetup();
    res.json({ stt: hearing.missing ? null : 'whisper', ...(hearing.missing ? { sttMissing: hearing.missing } : {}), ...tts().state() });
  });
  app.post('/api/voice/transcribe', voiceGate, express.raw({ type: 'audio/wav', limit: MAX_UTTERANCE_BYTES }), async (req, res) => {
    const result = await voiceSegment(Buffer.isBuffer(req.body) ? req.body : null, { segment: req.get('X-Segment-Id') });
    res.status(result.noWhisper ? 503 : result.error ? 400 : 200).json(result);
  });
  app.post('/api/voice/speak', voiceGate, async (req, res) => {
    const { text, voice, speed } = req.body || {};
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) gone = true; });
    const result = await tts().speak(text, { voice, speed, gone: () => gone });
    if (result.error) return res.status(result.status).json({ error: result.error, ...(result.noTts ? { noTts: true } : {}) });
    res.set({ 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.send(result.wav);
  });

  // A card's attached file, for the link on the card. Served sandboxed: an
  // uploaded HTML file must not run as this origin, where the token lives.
  // The link carries the token in its query, so no-referrer keeps a page
  // that loads an outside image from handing that URL on (sandbox alone does
  // not stop subresource loads or a <meta name=referrer>). dotfiles: 'allow'
  // is load-bearing: with no root, send checks EVERY segment of the absolute
  // path for a leading dot, and the default config dir is ~/.agent-007 — the
  // default 'ignore' would 404 every attachment in production (the test
  // config dir has no dot segment, so the suite cannot catch that). It also
  // lets a ".env" attachment through.
  app.get('/api/jobs/:id/attachments/:name', (req, res) => {
    const path = attachmentPath(req.params.id, req.params.name);
    if (!path) return res.status(404).json({ error: 'No such attachment' });
    res.sendFile(resolve(path), {
      dotfiles: 'allow',
      headers: {
        'Content-Security-Policy': 'sandbox',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    }, (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'Attachment missing on disk' }); });
  });

  // A file the owner attached in the Agent007 tab, for the thumbnail and the
  // link in their bubble. The chat is the owner's alone (ws.js mayAnswerOwner):
  // with user accounts on nobody has it, so nobody gets its files either.
  // Served like a card's attachment, for the same reasons.
  app.get('/api/chat/:id/files/:name', (req, res) => {
    if (authEnabled()) return res.status(403).json({ error: 'The Agent007 chat is the owner\'s alone' });
    const path = chatFilePath(req.params.id, req.params.name);
    if (!path) return res.status(404).json({ error: 'No such file' });
    res.sendFile(path, {
      dotfiles: 'allow',
      headers: {
        'Content-Security-Policy': 'sandbox',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    }, (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'File missing on disk' }); });
  });

  // "Talk to Agent007" (server/talk.js). The chat is the owner's alone, as
  // above. The X-Agent007-Talk header is one no form or <audio> can send, and
  // a page on another origin cannot add it without a CORS preflight this
  // server never answers, so only the tab's own fetch reaches these.
  const talkGate = (req, res, next) => {
    if (authEnabled()) return res.status(403).json({ error: 'The Agent007 chat is the owner\'s alone' });
    if (req.get('X-Agent007-Talk') !== '1') return res.status(403).json({ error: 'Forbidden' });
    return next();
  };
  app.get('/api/talk', talkGate, (req, res) => {
    const setup = talkSetup();
    // Talk is starting: load Kokoro now, so the first acknowledgment is quick.
    if (setup.tts) tts().warm();
    res.json(setup);
  });
  // One recorded utterance (WAV), transcribed here and sent to Agent007 once.
  app.post('/api/talk/utterance', talkGate, express.raw({ type: 'audio/wav', limit: MAX_UTTERANCE_BYTES }), async (req, res) => {
    const result = await voiceUtterance(Buffer.isBuffer(req.body) ? req.body : null, {
      utterance: req.get('X-Utterance-Id'), echoOf: req.get('X-Echo-Of') || undefined, broadcast,
    });
    res.status(result.error ? 400 : 200).json(result);
  });
  // One stretch of speech (WAV), transcribed here and sent nowhere: the page
  // gathers a turn's segments and sends the turn as text.
  app.post('/api/talk/segment', talkGate, express.raw({ type: 'audio/wav', limit: MAX_UTTERANCE_BYTES }), async (req, res) => {
    const result = await voiceSegment(Buffer.isBuffer(req.body) ? req.body : null, {
      segment: req.get('X-Segment-Id'), echoOf: req.get('X-Echo-Of') || undefined,
    });
    res.status(result.error ? 400 : 200).json(result);
  });
  // A whole turn's transcript (its segments', or the browser's own).
  app.post('/api/talk/text', talkGate, async (req, res) => {
    const { utterance, text, echoOf, continues } = req.body || {};
    const result = await voiceSays(text, { utterance, echoOf, continues, broadcast })
      .catch(err => ({ error: `Could not send that to Agent007: ${err.message}` }));
    res.status(result.error ? 400 : 200).json(result);
  });
  // One spoken piece of a voice reply (a WAV made by Kokoro here).
  app.get('/api/talk/audio/:id/:index', talkGate, async (req, res) => {
    const result = await voiceAudio(req.params.id, Number(req.params.index), { voice: req.query.voice || undefined, speed: req.query.speed || undefined });
    if (result.error) return res.status(result.status).json({ error: result.error, ...(result.noTts ? { noTts: true } : {}) });
    res.set({ 'Content-Type': result.type, 'X-Pieces': String(result.count), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.send(result.audio);
  });

  // Settings → Accounts: the last scan, or a fresh one on POST (Refresh).
  app.get('/api/agent-accounts', async (req, res) => res.json(await agentAccounts()));
  app.post('/api/agent-accounts', async (req, res) => res.json(await refreshAgentAccounts()));

  // Settings' version line and Update button (server/self-update.js). Restarting
  // the server is the owner's call, as switching the Claude account is.
  const ownerOnly = (req, res, next) => (authEnabled() ? res.status(403).json({ error: 'Only the owner can do this, and with user accounts on nobody can.' }) : next());
  // accessEmail: who Cloudflare Access let in, for the panel to show (server/proxy.js).
  app.get('/api/update', ownerOnly, async (req, res) => res.json({ ...await updateInfo({ workers: busyWorkers(sessions), fresh: req.query.fresh === '1' }), accessEmail: accessEmail(req) }));
  // What's new: the CHANGELOG sections between this version and the latest.
  app.get('/api/update/changelog', ownerOnly, async (req, res) => res.json(await updateNotes()));
  app.post('/api/update', ownerOnly, (req, res) => {
    const result = startUpdate();
    res.status(result.error ? 409 : 202).json(result);
  });
  // The agent CLIs' versions and Update, next to Agent 007's (server/cli-update.js).
  app.get('/api/cli-updates', ownerOnly, async (req, res) => res.json(await cliUpdates((await agentAccounts()).agents)));
  app.post('/api/cli-updates/:cli', ownerOnly, async (req, res) => {
    const result = startCliUpdate(req.params.cli, (await agentAccounts()).agents);
    res.status(result.error ? 409 : 202).json(result);
  });

  // Settings' One skill store (server/skill-store.js): the switch, its last
  // result, and a dry run to show before it is turned on. The owner's files.
  const storeView = (state, preview = null) => ({ ...state, summary: summarize(state.last), preview: preview && { ...preview, summary: summarize(preview) }, home: homedir() });
  const storeError = (res, err) => res.status(500).json({ error: `Skill store: ${err.message}` });
  app.get('/api/skill-store', ownerOnly, (req, res) => res.json(storeView(readStoreState())));
  app.post('/api/skill-store/preview', ownerOnly, async (req, res) => {
    try { res.json(storeView(readStoreState(), syncSkillStore({ dryRun: true, codexMoves: !await codexBusy() }))); } catch (err) { storeError(res, err); }
  });
  app.post('/api/skill-store', ownerOnly, async (req, res) => {
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'Send {"enabled": true} or false.' });
    try {
      const state = { ...readStoreState(), enabled: req.body.enabled };
      if (state.enabled) {
        const r = syncSkillStore({ codexMoves: !await codexBusy() });
        // Busy: on anyway, and the next agent start syncs.
        if (!r.busy) state.last = r;
      }
      writeStoreState(state);
      res.json(storeView(state));
    } catch (err) { storeError(res, err); }
  });

  // Settings → Office (server/office-client.js, docs/office-spec.md 6.3). The
  // join line carries the token in; no answer ever carries it out. With user
  // accounts on an app is in no office, so these are the owner's alone.
  if (office) {
    // Whether the screen is shared is the owner's answer, given in the page:
    // not an agent's with its token, nor any other local program's.
    const isPage = (req) => !req.agentSession && fromBrowser(req);
    const pageOnly = (req, res, next) => (isPage(req) ? next() : res.status(403).json({ error: 'This is set from the browser only.' }));
    // The team link goes to the owner's page and nowhere else: not to an agent, nor a local program.
    const stateFor = (req) => { const state = office.view(); if (!isPage(req)) delete state.link; return state; };
    const answer = (req, res, result) => res.status(result.error ? 409 : 200).json({ ...result, state: stateFor(req) });
    app.get('/api/office', ownerOnly, (req, res) => res.json(stateFor(req)));
    // Hosting the office in this app (section 6.6): the owner's page only, as Live is.
    if (officeHost) {
      app.post('/api/office/host', ownerOnly, pageOnly, async (req, res) => answer(req, res, await officeHost.start(req.body?.name, req)));
      app.post('/api/office/link/reset', ownerOnly, pageOnly, async (req, res) => answer(req, res, await officeHost.resetLink()));
      app.post('/api/office/remove', ownerOnly, pageOnly, (req, res) => answer(req, res, officeHost.remove(req.body?.id, req.body?.resetLink === true)));
      app.post('/api/office/close', ownerOnly, pageOnly, async (req, res) => answer(req, res, await officeHost.close()));
    }
    // Joining is the owner's act in the page (the Join dialog): a team link is shared widely, and an agent or
    // another local program that sees one must not enrol this app in that office (section 6.6).
    app.post('/api/office/join', ownerOnly, pageOnly, async (req, res) => answer(req, res, await office.join(req.body?.line, req.body?.name)));
    // Live (spec 8.3 and 8.5): the owner's switch, Pause, and the block list.
    app.post('/api/office/live', ownerOnly, pageOnly, (req, res) => answer(req, res, office.setLive(req.body || {})));
    app.post('/api/office/block', ownerOnly, pageOnly, (req, res) => answer(req, res, office.setBlocked(req.body?.id, req.body?.blocked)));
    app.post('/api/office/name', ownerOnly, async (req, res) => answer(req, res, await office.rename(req.body?.name)));
    app.post('/api/office/out', ownerOnly, (req, res) => (typeof req.body?.out === 'boolean'
      ? answer(req, res, office.setOut(req.body.out)) : res.status(400).json({ error: 'Send {"out": true} or false.' })));
    app.post('/api/office/pause-asks', ownerOnly, pageOnly, (req, res) => (typeof req.body?.on === 'boolean'
      ? answer(req, res, office.setPauseAsks(req.body.on)) : res.status(400).json({ error: 'Send {"on": true} or false.' })));
    // Walking (section 4): answered at once, without the state; `office-state` brings where everyone is.
    app.post('/api/office/move', ownerOnly, (req, res) => { const result = office.move(req.body); res.status(result.error ? 409 : 200).json(result); });
    // Questions (3.6, 3.7): my thread with a teammate's agent, and what a teammate asked mine.
    const mid = (v) => (typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : null);
    app.get('/api/office/thread', ownerOnly, (req, res) => {
      const member = mid(req.query.member), dir = req.query.dir === 'in' ? 'in' : 'out';
      if (!member) return res.status(400).json({ error: 'Send ?member=<member id>.' });
      res.json({ dir, member, items: office.thread(dir, member) });
    });
    const act = (fn) => (req, res) => { const result = mid(req.body?.member) ? fn(req.body) : { error: 'Send {"member": "<member id>"}.' }; res.status(result.error ? 409 : 200).json(result); };
    app.post('/api/office/ask', ownerOnly, act(b => office.ask(b.member, b.text)));
    app.post('/api/office/withdraw', ownerOnly, act(b => office.withdraw(b.member, b.id)));
    app.post('/api/office/read', ownerOnly, act(b => office.readThread(b.member)));
    app.post('/api/office/reconnect', ownerOnly, (req, res) => answer(req, res, office.reconnect()));
    app.post('/api/office/leave', ownerOnly, (req, res) => answer(req, res, office.leave()));
  }

  app.get('/api/browse', async (req, res) => {
    try {
      const dirPath = req.query.path ? resolve(req.query.path) : homedir();
      if (!existsSync(dirPath)) return res.status(400).json({ error: 'Directory does not exist' });
      let resolved;
      try { resolved = realpathSync(dirPath); } catch { return res.status(400).json({ error: 'Cannot resolve path' }); }
      let stat;
      try { stat = statSync(resolved); } catch { return res.status(400).json({ error: 'Cannot read path' }); }
      if (!stat.isDirectory()) return res.status(400).json({ error: 'Not a directory' });
      let entries;
      try {
        entries = readdirSync(resolved, { withFileTypes: true });
      } catch (err) {
        if (err.code === 'EACCES') return res.status(403).json({ error: 'Permission denied' });
        return res.status(500).json({ error: err.message });
      }
      const showHidden = req.query.showHidden === '1';
      const dirs = entries
        .filter(e => e.isDirectory() && (showHidden || !e.name.startsWith('.')))
        .map(e => {
          const fullPath = join(resolved, e.name);
          const isGitRepo = existsSync(join(fullPath, '.git'));
          return { name: e.name, isGitRepo };
        })
        .sort((a, b) => {
          if (a.isGitRepo !== b.isGitRepo) return a.isGitRepo ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
      // dirname() of a root is that same root ('/' on POSIX, 'C:\' on Windows),
      // so compare instead of hard-coding '/': the Windows drive root would
      // otherwise offer an "up" link that navigates to itself forever.
      const parentDir = dirname(resolved);
      const parent = parentDir === resolved ? null : parentDir;
      // As adding it would decide: a subfolder of a repo is part of that repo.
      const isGitRepo = existsSync(join(resolved, '.git')) || await folderIsGit(resolved) === true;
      res.json({ path: resolved, parent, isGitRepo, entries: dirs });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // JSON errors for the JSON APIs. Without this a malformed body falls through
  // to Express's default handler, which answers an API client with an HTML
  // error page. Registered last so it only sees errors from the routes above.
  const jsonErrors = (err, req, res, next) => {
    if (!err) return next();
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
    if (err.status === 400 || err instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON body' });
    console.error('API error:', err.message);
    return res.status(500).json({ error: 'Server error' });
  };
  app.use('/api', jsonErrors);
  app.use('/mcp', jsonErrors);
}

// Import express.static — passed as parameter to avoid coupling
import express from 'express';
const express_static = express.static;

// The team link's page: the office's name (escaped; the only data in it), one
// button, three lines on installing. Its script, /office-join.js, points the
// button at the visitor's own app with the whole link in the fragment. No
// cookie, no API call, no inline script; nothing loads from anywhere else.
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export function joinPage(res, officeName) {
  res.set({
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  const name = escapeHtml(officeName);
  res.status(officeName ? 200 : 404).type('html').send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${officeName ? `Join ${name}` : 'Agent 007'}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1d1d1f}
h1{font-size:1.6rem;margin:.2rem 0 1.5rem}.k{color:#6e6e73;margin:0}a.b{display:inline-block;background:#1d1d1f;color:#fff;padding:.7rem 1.3rem;border-radius:.6rem;text-decoration:none;font-weight:600}
ol{color:#6e6e73;padding-left:1.2rem;margin-top:1.5rem}#other{font-size:.9rem;margin-top:1rem}#other button{font:inherit;font-size:.85rem;margin-left:.3rem;padding:.15rem .6rem;border:1px solid #c7c7cc;border-radius:.4rem;background:none;color:#1d1d1f;cursor:pointer}#other input{display:block;box-sizing:border-box;width:100%;margin-top:.5rem;font:inherit;font-size:.8rem;padding:.3rem}code{background:#f2f2f2;padding:.1rem .3rem;border-radius:.3rem}
@media(prefers-color-scheme:dark){body{background:#1d1d1f;color:#f5f5f7}.k,ol{color:#a1a1a6}a.b{background:#f5f5f7;color:#1d1d1f}code{background:#2c2c2e}#other button{color:#f5f5f7;border-color:#48484a}}</style></head>
<body><main>${officeName ? `<p class="k">Agent 007 team office</p><h1>${name}</h1>
<a class="b" id="open" href="http://localhost:7007/">Open in Agent 007</a>
<ol><li>No Agent 007 yet? <code>npm i -g @bill10/agent-007</code></li><li>Run <code>agent007 start</code></li><li>Click the button again.</li></ol>
<p class="k" id="other">Button didn't open your app? Copy this link, then in Agent 007 open Settings → Office → Join my team and paste it. <button type="button" id="copy">Copy link</button></p>
<script src="/office-join.js"></script>` : '<h1>No office is open here.</h1><p class="k">Ask whoever shared the link for a new one.</p>'}</main></body></html>`);
}
