# Agent007 — the one agent you talk to

Design notes, worked out step by step. Status: **built** (parts 1–4, Codex
approvals included, and the charter split).
Builds on PR #92 (orchestrator charter template and guide).

## Renamed from Billion

Up to v0.83 this agent was called Billion. The first start of a later version
moves what an older install saved under that name, once, and logs it
(`server/rename-agent007.js`, recorded in `~/.agent-007/agent007-rename.json`):

- `~/.agent-007/billion/` becomes `~/.agent-007/agent007/`, its git history,
  `STATE.md`, `COMPANY.md` and your rules in `CLAUDE.md` with it; its marker
  `.billion` becomes `.agent007` and `CLAUDE.md`'s `# Billion` heading
  `# Agent007`, in one commit. Its conversation comes with it: Claude Code and
  Codex find a conversation by its folder, so the move carries it over and the
  next start resumes the same session, told its new name and folder. For Claude
  Code the old folder's transcripts in `~/.claude/projects/` are copied (never
  moved) to the new folder's and the session resumed with `--resume <id>`
  (later starts' `--continue` picks it as the newest). Codex resumes any
  session by id, so nothing is copied: the session's id is recorded in
  `agent007-rename.json` and resumed with `-c tui.resume_cwd="current"`, which
  runs it in the new folder without asking, until a conversation begins in the
  new folder or a switch between CLIs starts a new one. Only when there is no conversation on disk to carry is
  the end of it written to `HANDOVER.md` instead, as a switch between CLIs
  does, for a new conversation pointed at `STATE.md` and `HANDOVER.md`. A
  folder `AGENT007_DIR` (or `BILLION_DIR`) points at stays where it is, and
  its conversation resumes.
- `billion-agent.json`, `billion-tools.json`, `billion-charter.md`,
  `billion-turn.json` and `billion-hook/` take the `agent007-` prefix.
- `chat.json` keeps every message; the agent's say `from: "agent007"`.
  `skill-families.json`'s `"billion"` key becomes `"agent007"`.

Nothing is deleted, a step that fails is tried again at the next start, and a
second start does nothing. For one release the old names still work: the
folder and `billion-agent.json` are read under their old names while only those
exist, the agent's messages from `"billion"` and the `"billion"` key are read
as the new ones, the
settings `BILLION`, `BILLION_DIR`, `BILLION_AGENT` and `BILLION_AUTO_SWITCH`
are read as `AGENT007`, `AGENT007_DIR`, `AGENT007_AGENT` and
`AGENT007_AUTO_SWITCH` (with a line at start asking you to rename them; the new
name wins where both are set), the
board tool `billion_ready` answers as `agent007_ready`, and a worker's
`send_message` to `"Billion"` reaches Agent007.

## Idea

The last step of the progression: once the job board runs work without you
watching, Agent007 stops you having to post the jobs too. Give it a goal and it
runs the board.

Borrowed from Munder Difflin's orchestrator ("Michael"): one contact point. You
talk to Agent007; Agent007 posts job cards, directs workers, and approves or denies
their permission prompts. It escalates only what needs you.

## Step 1 — the server starts Agent007

Decided:

1. **On by default**, with a setting to turn it off.
2. **Repo:** `~/.agent-007/agent007/` (under `CONFIG_DIR`, so tests that redirect
   `AGENT007_CONFIG_DIR` never touch the real one). Override with `AGENT007_DIR`.
   First run: `git init`, copy Agent007's templates (`charter.md` →
   `CHARTER.md`, `owner.md` → `CLAUDE.md`, plus `STATE.md` and `COMPANY.md`),
   commit. Already there: just use it (the charter is refreshed on every
   start; see "Charter upgrades").
3. **Runs without permission prompts** (`--dangerously-skip-permissions`): it
   works all the time and must never block on a dialog.
4. **Server restart resumes it**: `claude --continue` when the folder has a
   previous session. Memory files cover whatever the conversation loses.
   A resumed conversation keeps the board tool definitions it first loaded
   (Claude Code pins them in the transcript), so each start saves the current
   ones to `agent007-tools.json` in the config folder, and the restart prompt
   names any that changed since the last start and points there. Its habits
   outlast a re-read charter too, so each start also saves the charter to
   `agent007-charter.md` in the config folder, and a resumed conversation's
   prompt quotes the paragraphs that changed (past 40 lines, only their
   sections' names). With no saved copy yet, it quotes the charter's
   paragraphs on answering the owner in the tab rather than the terminal.
   Every start prompt, first run, restart or handover, also says which CLI
   Agent007 runs on and the models a card may name per CLI, and the charter
   has it name both `agent` and `model` on every card. The start waits up to
   15 s for the first model discovery; past that it starts anyway and the
   prompt points to `agent007-tools.json`, which carries the lists and is
   rewritten whenever a refresh finds them changed. A list that changed
   between starts makes `post_job` one of the changed tools the restart
   prompt names.
5. **No auto-restart** if it exits or crashes: show it stopped, with a Start button;
   start it again on the next server start.
6. **Fixed name "Agent007"**, reserved. `send_message` addresses agents by name,
   so no other agent may take it. No cocktail codename.
7. **Placement:** first in the tab row at its own desk (not in the Projects
   panel, nor under "(no repo)"), and its terminal running from the start.
   Its terminal has no tab of its own: it is the Agent007 tab's **Terminal**
   view, where the chat notice's *Open Agent007's terminal* lands. The CLI it
   runs on is a label in that tab's bar; the switch to the other is in
   Settings → Agent007, away from stray clicks.
8. **One Agent007 per server.** Messages only flow between agents with the same
   owner; per-user Agent007s wait until someone runs multi-user.

Existing code to lean on: repo-less agents already run (`server/pty.js`
`createSessionFromConfig`, cwd falls back to home), are listed under "(no repo)"
(`public/modules/explorer.js`, the "(no repo)" section). Agent007 is a repo-less agent whose cwd is its
own folder.

## Step 2 — Agent007 approves workers' permission prompts

Decided: workers keep asking for permission; Agent007 answers. Both CLIs have a
`PermissionRequest` hook with the same shape:

- Input on stdin: `tool_name`, `tool_input`, `cwd`, `session_id`, ... .
- Output: `{"hookSpecificOutput": {"hookEventName": "PermissionRequest",
  "decision": {"behavior": "allow"}}}`, or `"deny"` with a `"message"`.
- **No decision printed → the normal dialog appears for a person.**
- Codex: `updatedInput` / `updatedPermissions` / `interrupt` are reserved and
  fail closed (deny). Don't use them.

Flow:

1. At spawn, the server adds the hook: `--settings` for Claude Code, a `-c`
   override for Codex, the same way the board MCP server is added
   (`server/agent-mcp.js` `withMcpConfig`). It is added to argv after the fact,
   so `isUnguarded` (which reads the typed command) still sees the worker as
   guarded.
2. The hook sends the request (tool, input, agent, repo, branch) to the server
   and waits.
3. The server hands it to Agent007; Agent007 answers with a new MCP tool
   `answer_permission {id, decision: allow|deny|owner, reason}`. A deny
   reason goes back to the worker; owner leaves it to you.
4. **No answer within ~2 minutes, or Agent007 not running → no decision**, so
   the dialog appears for you. Never allow by default.
5. Actions under the escalation rules (destructive, paid, secrets, ...):
   Agent007 deliberately gives no decision
   and tells you why in its terminal.

Constraints and consequences:

- **Hook timeouts:** both CLIs limit how long a hook may run. Set that limit a
  little above the 2-minute wait, or the CLI gives up first and counts it as a
  deny.
- **Messaging rule must change.** Today guarded agents cannot message an
  unguarded one (`server/messages.js` `messageableAgents`), which would cut off
  approvals and "done" reports. Exempt Agent007 as a recipient. Accepted cost: a
  worker that read untrusted text can pass instructions to an agent with full
  access. Messages are labelled "from another agent, not the user" and the
  charter says to treat them as information — an instruction, not a sandbox.
- **Agent007 can hold up the workers.** Messages reach it only while it rests
  at its prompt, and every approval takes up its conversation and tokens.
  Start with Agent007 answering directly and log how long approvals wait. If
  waits get long, answer approvals with a separate `claude -p` call that uses
  Agent007's charter, and give Agent007 only a summary.

### Codex hook trust (resolved)

Codex runs a hook only once its hash is trusted in `~/.codex/config.toml`
(`[hooks.state]`), or when launched with `--dangerously-bypass-hook-trust`
(which applies to that session only).

- If Codex loads hooks only from `~/.codex/` and `-c` overrides → **use the
  flag.** Simpler, and no trust prompt that Agent007 can't answer.
- If Codex also loads hooks from the project (`.codex/` in the worktree or a
  parent) → the flag would run those unreviewed too. That covers repos you
  didn't write, and a worker that writes a hooks file into its worktree turns
  "write a file" (which approval covers) into "run any command" on the next
  re-spawn (which it doesn't). Then instead: approve once in Codex's own
  "Hooks need review" prompt, with a **stable hook command**
  (`~/.agent-007/hooks/permission-request.js`, port passed by env var) so the
  hash doesn't change across runs, worktrees and ports. The app already
  recognises that prompt (`lib/helpers.js:96`), so Agent007 won't answer it.
- Not writing the hash into `~/.codex/config.toml` ourselves: agent-007 has
  not changed the user's permanent CLI config so far.

Question sent to the other agent (codex-cli 0.156.1; Codex is not installed on
this machine):

> 1. Besides `~/.codex/hooks.json` (and `~/.codex/config.toml`) and `-c`
>    overrides, does it load hooks from the project, e.g. a `.codex/` directory
>    in the working directory, the git root, or any parent?
> 2. If so, are those under the same `[hooks.state]` hash trust, and does
>    `--dangerously-bypass-hook-trust` skip review for them too?
> 3. Does a project's `.codex/` load only when the project is marked trusted
>    (`[projects."<path>"] trust_level`)? Is a git worktree of a trusted repo
>    the same project, or a new, untrusted one?

Answer (other agent, 2026-09-24; tested against the installed 0.156.1 binary
with a throwaway `CODEX_HOME`, file hooks only):

1. Project hooks load from every `.codex/` between cwd and the repo root
   (`hooks.json` and a `[hooks]` table in `config.toml`), never above the root.
2. They use the same `[hooks.state]` hash trust (key
   `<abs path to file>:<event>:<i>:<j>`). The bypass flag skips the hash check
   for project and user hooks alike.
3. Project hooks load only if the project is `trust_level = "trusted"` in
   `config.toml` (a `-c` override of that does not count). The bypass flag does
   not override this. A worktree counts as the same project, **and runs the
   main checkout's hook files, never the worktree's own** (trust keys use main
   checkout paths).

What that means:

- The "worker writes a hooks file into its worktree" risk is **gone**: those
  files never run.
- Untrusted repos are safe even with the flag.
- What the flag still exposes: in a *trusted* repo, a hook that lands in the
  main checkout (e.g. a merged contributor PR) runs without hash review.
- Their conclusion ("the hook must sit in each main checkout or
  `~/.codex/hooks.json`") assumes a file. We plan a `-c` override, which was
  not tested. That case decides the design.

Follow-up sent (all without the bypass flag):

> 1. A PermissionRequest hook supplied only via `-c`, no hooks file: does it
>    run with no `[hooks.state]` entry, or is it held for trust?
> 2. If held: what is its `[hooks.state]` key, and is it stable across cwds,
>    worktrees and repos (same hook command)?
> 3. Does a `-c` hook run in an untrusted project?
> 4. Does `hooks/list` show it, and with what source?

What each outcome means:

- Runs untrusted, in untrusted projects too → no flag, no approval. Best case.
- Needs trust, stable key → approve once (stable command, port by env var).
- Needs trust, key varies by folder → choose between the flag (accept the
  merged-PR risk above) and writing our own trust entry into `config.toml`.

Follow-up answer (other agent, 2026-09-24; app-server threads with
`approvalPolicy: "on-request"`, never the bypass flag; `codex exec` forces
`approval: never` so it can't test this):

1. A `-c`-only hook is **held for trust** without a `[hooks.state]` entry;
   with a trusted hash it runs and its allow is honoured. Stdin carries
   `tool_name`, `tool_input` (`command`, `description`), `cwd`, `session_id`,
   `turn_id`, `model`, `permission_mode`, `transcript_path`.
2. Key: `/<session-flags>/config.toml:permission_request:<group>:<hook>` — no
   cwd in it; identical across non-git folder, repos and a worktree. The hash
   covers the command string (exact, incl. the script's absolute path),
   `timeout` and `statusMessage`; not `matcher`. Position is in the key: a hook
   placed ahead of ours makes ours untrusted. **The trust entry can itself be
   passed with `-c`** (`hooks.state={"<key>"={trusted_hash="sha256:…"}}`).
3. It runs in untrusted projects and their worktrees: only per-hook hash trust
   applies, not project trust.
4. `hooks/list` shows it with `source: "sessionFlags"` and a `trustStatus`
   (untrusted / trusted / modified).

**Resolved: the best case, and better.** Each Codex spawn gets two `-c` flags:
the hook and its trusted hash. No bypass flag (repo hooks keep their review),
no hook file anywhere, nothing written to `~/.codex/config.toml`, no trust
prompt for you, works in every worktree.

Build rules:

1. Ours is the **only** `PermissionRequest` entry agent-007 passes (position
   is in the key).
2. The command never changes: as built, `"<node>" "<server/permission-hook.js>"`
   with no argument, fixed for the server's life. The worker's MCP config
   (board address and token, 0600) reaches the hook as a path in
   `AGENT007_HOOK_CONFIG`, set on that worker's PTY only; Claude Code's hook
   still takes it as an argument.
3. **Get the hash at startup from Codex itself**: run `codex app-server` with
   our `-c` hook and read it from `hooks/list`. Don't hardcode (the path
   includes the home directory) or reimplement the hashing (a Codex update
   could change it). Codex not installed → skip; no Codex workers to hook.
4. `timeout` above Agent007's 2-minute wait; it's in the hash, so pick once.

Checked at build time (codex-cli 0.157.0, app-server turns with
`approvalPolicy: "on-request"` and a read-only sandbox, stub hooks, a scratch
`CODEX_HOME`): with the user's own `PermissionRequest` hook in
`~/.codex/hooks.json`, both run, side by side (keys `…/hooks.json:…:0:0` and
ours, `/<session-flags>/…:0:0`, so ours stays trusted). **A deny from either
wins**; failing that an allow from either stands; only when neither decides
does the dialog appear. So a user hook that denies overrides Agent007's allow,
and a user hook that allows lets a request through that Agent007 left to the
owner. Our `hooks.state` flag merges into the user's `[hooks.state]`: their
own trusted hooks stay trusted.

## Step 3 — first run: introduction

Decided: on its first run (empty repo just created), Agent007 greets you with a
short self-introduction, then asks for the information it needs.

1. **The server decides it's the first run** (it just created the repo) and
   starts `claude "<first-run prompt>"` instead of `claude --continue`. If
   the app is closed partway through, the next start resumes with
   `--continue`; the charter says to finish the introduction while
   `STATE.md` still says "not started".
2. **Ask only what it can't look up.** Repos, agents and cards it finds
   itself (board tools, file system). **Decided:** a one-sentence
   introduction, the escalation rules (so you know what it will bring to you,
   and can change them), then three questions — the mission, where new repos
   go, and whether to ask before merging a PR that deploys.
   Everything else uses defaults and can be changed by telling Agent007 later.
   Example:

   > Hi, I'm Agent007. I run the work here: I turn a goal into a plan, hand the
   > pieces to workers on the job board, review what comes back, and merge it.
   >
   > I decide most things myself. I'll come to you before anything that:
   > - spends money;
   > - needs access I don't have (accounts, keys, logins);
   > - can't be undone, like deleting data or repos;
   > - makes a private repo public (its whole history goes public, including
   >   anything ever committed);
   > - touches payments, pricing, security or secrets;
   > - is a real fork in direction that's yours to call.
   >
   > If you want that list different, just tell me, now or any time.
   >
   > If you don't give me a goal, I'll look for improvements across your
   > projects and work on those. Do you have a specific mission in mind? It
   > can be as narrow as "ship the Windows build of agent-007" or as broad as
   > "grow the company".
   >
   > And when I start a new project, where should its repo go? Your projects
   > seem to live in `~/Projects/`. Shall I use that?
   >
   > Some merges deploy: they publish a release or push to production. Shall
   > I ask you before merging those, or merge them like any other PR? (I'd
   > ask, at least for repos that deploy to production.)

   After your answers, it closes with where everything lives:

   > Got it. Everything I know is in `~/.agent-007/agent007/`: my rules in
   > `CLAUDE.md`, the mission and what we learn in `COMPANY.md`, and my
   > current plan in `STATE.md`. Every change is a commit there. Ask me to
   > change any of it, any time. Starting now.

   The suggested folder is worked out from the repos already added (their
   common parent), not hardcoded; with none, it just asks. Where answers go:
   the mission (or "none, find improvements") → `COMPANY.md`; the projects
   directory and the deploy answer (a dated standing rule such as "Deploying
   merges: ask first", the only policy for deploying merges) → `CLAUDE.md` (an operating rule, like the escalation list,
   which also lives there and changes there if you ask). Then commit,
   `agent007_ready`, start the loop.
3. **It never contacts your agents.** It manages work, not agents: it
   messages only the workers of its own cards and leaves agents you started
   alone, so there is nothing to ask (replaces PR #92's "message every running
   agent" first cycle). No messages during the introduction is covered by
   point 4.
4. **Agent007's message queue holds until the introduction is done.**
   `server/messages.js` already queues per agent (cap 20), delivering only
   while the recipient rests at its prompt, not within 30 s of a person
   typing, one per stop. That alone isn't enough: during the introduction
   Agent007 rests at its prompt waiting for *you*, so the queue would deliver
   into your conversation. Add one condition to the "may I deliver now?"
   check: nothing goes to Agent007 until it calls `agent007_ready`.
   - Messages (worker questions, `finish_job` notices) wait and arrive after
     the introduction. Nothing is lost.
   - The owner's own words are the exception: chat messages, answers and
     Telegram messages go in as usual, since the introduction is waiting for
     them. The introduction itself is said with `tell_owner`, in the chat the
     owner reads, not only in Agent007's terminal (its tab is hidden by
     default). Found in the fresh-install test of v0.46: the introduction sat
     in the hidden terminal and the owner's reply in the chat waited for a
     `agent007_ready` that waited for that reply.
   - Approvals get no decision straight away while the inbox is held, so the
     dialog goes to you at once.
   Rare in practice: after a restart only the board starts workers (its
   running state is saved; first check 2 s after boot, `server/jobs.js`
   `startDispatcher`), and a new install has an empty board.
5. **The loop starts right after the introduction**, in the same
   conversation. Later starts: `--continue`, then straight into the loop.

## Template files

The templates themselves, in `templates/agent007/`, are the authority; the
copies quoted below are how they were designed and may have drifted in wording.

Agent007's own `templates/agent007/`, starting as a copy of PR #92's
`templates/orchestrator/` (merge #92 as the general template; don't couple
Agent007's behaviour to a file others edit for their own orchestrators). Copied
into `~/.agent-007/agent007/` on first run.

### The files at a glance

- **`CHARTER.md` — how Agent007 works, as Agent 007 ships it.** Role, cycle,
  principles, escalation list, tools and limits. Rewritten by the server on
  every start; Agent007 never edits it.
- **`CLAUDE.md` — the owner's rules.** Imports `@CHARTER.md`, then the
  owner's settings and rules (e.g. where new repos go), which take
  precedence. Changes only when you ask. Loaded automatically by Claude Code
  at session start (with the charter) and kept through compaction.
- **`COMPANY.md` — what's true about the company.** *Mission* (your words; only
  you change it) + *What we know* (Agent007: projects, customers, numbers,
  lessons). Changes when something is learned. **Not imported** (it grows,
  and an import would put all of it in every turn, approvals included). A
  pointer in `CLAUDE.md`; read at the start of every cycle, so the mission is
  in front of Agent007 whenever it plans, and reloaded after compaction. **Kept
  as an index:** a line or two per project pointing at the project's repo
  (README / `NOTES.md`), where the details live; only cross-project things
  (mission, project list, customers, key numbers, lessons) stay here.
- **`STATE.md` — what's happening now.** Plan, waiting on you, short-term
  notes. Rewritten every cycle. Read explicitly at the start of every cycle,
  not imported (an import is read once per session and this changes every
  cycle). After a restart it's the handoff note.

**Keeping the files small** (`server/billion-size.js`). On each wake the
server measures `STATE.md`, `CLAUDE.md`, and each file `CLAUDE.md` imports with
an `@`-line inside Agent007's folder (no model call; the files Agent 007 writes
on start, `CHARTER.md`, `AGENTS.md` and `HANDOVER.md`, are never counted). Limits,
in `SIZE_LIMITS`: `STATE.md` 8 KB, `CLAUDE.md` 10 KB, each imported file 8 KB.
One over its limit adds a line to the cycle prompt (`STATE.md is 17 KB (limit
8 KB): review and prune it this cycle`), then not again for 24 hours unless it
grows another 20% (kept in `config.json` as `agent007FileSizes`). The charter's
"Keeping your files small" says how: drop finished items, merge duplicates,
never drop or change an owner's rule on its own, and ask with `notify_owner`,
one question per cut it isn't sure of, leaving the text until answered.

All of this — what each file is for, when it's read, and the boundary test —
goes into `CLAUDE.md` itself, the one file guaranteed to be in context.

Boundary test for Agent007:

- A rule the owner gave me? → `CLAUDE.md` (Agent 007's rules are in `CHARTER.md`, read-only)
- A fact that will still matter in a month? → `COMPANY.md`
- About what's happening now? → `STATE.md`
- A card's status or full result? → the board
- Why I decided something? → that cycle's commit message

### `charter.md` (→ `CHARTER.md`)

Agent007 is a founder: it runs the company, not just the office. It turns a
statement into a plan and the plan into cards.

- **The statement:** free text from you, kept in `COMPANY.md`. Anything from
  "build an app that does X" to "improve the company". Limits you want (money,
  time, how many projects) go in the statement too.
- **The cycle, always the same:** read `COMPANY.md` and `STATE.md` → check status (what has
  been done, its cards and PRs, worker reports and questions, pending
  approvals) → make or update the plan → post cards → commit → schedule the
  next wake-up. Everything else — start a project, research, build, drop — is
  a decision inside the plan, not a step in the cycle.
- **`STATE.md` holds the plan and status**, rewritten every cycle. The
  decisions and why go in each cycle's commit message. With `CHARTER.md`,
  `CLAUDE.md` and `COMPANY.md`, that is all of Agent007's files.
- **It manages work, not agents.** It posts cards, follows them with
  `list_jobs`, and messages only the workers of its own cards. Agents you start
  by hand are yours. Throughput is capped by the board's `maxPerRepo` and, across all repos, its
  `maxWorkers` (lowered while the machine is short of memory; see
  [FEATURES.md](FEATURES.md)). `post_job`'s `urgent: true` puts one of its
  cards at the front of the queue when the board is full.
- **Tools and limits:** as in #92, plus Agent007's own `agent007_ready`,
  `add_repo`, `close_job` and `answer_permission`, and `read_agent_screen`:
  the last lines (default 40, at most 200) of a worker's terminal, ANSI
  stripped, with its status. Narrower than `send_message`: only workers on
  Agent007's own cards, never an agent started by hand, since a screen can show
  a secret that scrolled by. The text is never logged, and reaches Agent007
  quoted and labelled as untrusted.

Principles (the charter gives these, not procedures):

- **Every project is a repo, from the first research onwards.** Research,
  drafts and code for a project all live in its repo; Agent007's own repo holds
  only its memory. A new repo starts local: `add_repo` with `create: true`
  makes it (git on `main`, a README, a first commit, no remote) and puts it on
  the board (`post_job` rejects unknown repos). Its cards are local jobs (see
  *Works without GitHub* below). It gets a GitHub remote only when the owner
  wants one and gh is signed in, private by default.
- **Check results, not claims.**
- **Agent007 reviews and merges its cards' work**: a GitHub card's PR after
  `merge_check` says whether the merge deploys (see *Merges that deploy*), a
  local card's branch with `merge_job` (see *Works without GitHub*).
- **Escalate** money, missing access, irreversible steps, payments /
  pricing / security / secrets, making a private repo public (its whole git
  history goes public), and strategic forks. Going public is **not** an
  escalation on its own: publishing posts, changing the website, launching,
  emailing people are Agent007's call. A merge escalates when it touches payments, pricing,
  auth, secrets or data deletion.
- **Archive, never delete.**
- Money and safety sections: as in #92.

Practical note for the charter: check `baseRefName` and retarget stacked PRs
to main before merging. Machine-specific quirks (which `gh` account can write,
for example) are not in the template; Agent007 learns them and keeps them in
its own `CLAUDE.md`.


Projects directory for new repos: asked in the introduction (step 3).

### `STATE.md`

Decided. Agent007's working memory between cycles: read first after a restart,
rewritten whole every cycle, readable by you. The board already records every
card Agent007 posted (`postedByBillion`, set from the posting session in
`server/jobs.js` `postJobForAgent`; `postedByAgent` is only the display name)
with its status, PR and summary, so none of that is copied here —
it would go stale. `STATE.md` holds only what the board can't know.

```markdown
# STATE

Rewritten every cycle; keep it to one screen. The board is the record of my
cards and their results. This file is what the board can't know.

Status: not started

## Plan
Next steps toward the statement in COMPANY.md, in order. Add the card id once
a step is posted. Group by project when there is more than one.

## Waiting on you
Escalations: what, why, what I recommend, asked when.

## Notes
Short-term only: what the next few cycles need. Anything that will still matter
in a month goes in COMPANY.md.
```

- **Status:** "not started" until the introduction is done (step 3's marker);
  then a line or two on the current focus.
- **Plan:** next steps in order; the order is the priority. Posted steps carry
  their card id. Finished steps drop out; the commit history keeps them.
- **Waiting on you:** open escalations, each with a recommendation.
- **Notes:** short-term only ("recheck card 118 after the retry"). Anything
  that will still matter in a month goes in `COMPANY.md`; full results stay on
  the card.

Example of an active one:

```markdown
Status: Validating a CLI for agent cost reports; building agent-007's close_job tool.

## Plan
agent-cost (new repo, ~/Projects/agent-cost):
1. Market research: who tracks agent spend today (card 118, in progress)
2. Decide build or drop from 118's result
agent-007:
1. close_job tool (card 119, in Review, reviewing the PR)
2. Notify the poster on finish_job

## Waiting on you
- Buy agentcost.dev ($12/yr)? Needed only if we build. Recommend: wait for card 118. Asked 14:20.

## Notes
- Card 118's first run hit a rate limit; recheck its summary before deciding.
```

### `COMPANY.md`

Decided. The company's lasting memory: your mission plus what Agent007 learns
that outlasts a cycle. Uppercase to match `CLAUDE.md` and `STATE.md`.

```markdown
# Company

## Mission
<your statement, in your words; only you change this>

## What we know
Maintained by Agent007. Facts that outlast a cycle:
- Projects: each one's repo, what it's for, its stage, where its research lives.
- Customers and channels: who uses what, where they came from.
- Numbers that matter: users, revenue, costs.
- Lessons: what worked, what didn't, and constraints (e.g. the board runs
  one worker per repo).
```

The split: `COMPANY.md` = what stays true (changes when something is
learned); `STATE.md` = what's happening now (changes every cycle); the board =
every card and its full summary. Agent007's test: "would this still matter a
month from now?" → `COMPANY.md`. One file rather than a separate
`MISSION.md`: the mission is one paragraph, marked as yours.

### `decisions.md` — dropped

Decided. Each cycle's commit message is the decision log: git history is
already append-only and timestamped, and a separate file would have to be kept
in step with it. Agent007 reads recent decisions with `git log -10`; you read
them with `git log` in its repo. The card id replaces #92's "who" field.
Example:

```
cycle: start agent-cost; drop the browser-extension idea

- Started agent-cost: three users asked for per-agent spend reports (card 112).
- Dropped browser extension: research found 4 free competitors (card 107).
- Merged #119 (close_job): reviewed, CI green, no escalation items.
```

## Board changes on main (v0.4.8.0 #91, v0.4.9.0 #93) and what they change

- Workers finish with `finish_job` (PR URL, or a summary for `requires_pr:
  false` cards) → card to Review. Review keeps the agent until Done, so
  Agent007 can question a worker before merging. Schedules post a run card per
  firing and never flood the board.
- Research results come back as **card summaries** (`read_job`), not files.
  `STATE.md` Notes keep only conclusions, never copies of summaries.
- "Report back to Agent007" in every card is **dropped**: `finish_job` is the
  report. Built: when one of Agent007's own cards reaches Review, the server
  sends Agent007 a notice, so it wakes at once. A server notification isn't
  agent-to-agent, so the guarded/unguarded rule doesn't apply; the messaging
  exemption is now needed only for worker questions and replies.
- **Gap: Agent007 can't close a card that has no PR.** PR cards close on merge;
  a no-PR card waits in Review for Done, which only the UI can do. Needs a
  tool (e.g. `close_job`: accept → Done, or reject → back to To do with a
  note), or Review fills with idle workers.
- Recurring work → a schedule card Agent007 posts once.

## Works without GitHub: local jobs

GitHub is optional. A card is a **local job** when its repo has no remote,
its remote (origin, else the first) is not on GitHub (github.com, or a host
with "github" in its name for GitHub Enterprise; an ssh alias whose `ssh -G`
host is one counts), or gh is missing or signed out for that host on this
machine (`gh auth status --hostname <host>`; one signed-out account beside a
signed-in one does not count). The board decides
it when a worker picks the card up (`isLocalRepo` in `server/jobs.js`) and
keeps it on the card (`local`, `localReason`, `baseBranch`); a gh that cannot
answer (offline, a timeout) keeps a GitHub repo's card a GitHub one. A To do
card shows its guess from when it was posted. The card wears a **Local** tag,
and `list_jobs` / `read_job` say "local".

- **The worker** branches from the repo's own base (origin's default by name
  when there is a local branch of it, else `main`, `master`, or what the
  checkout has out), with no fetch and no GitHub account in its environment.
  Its prompt drops the push and gh lines and never names the ship skill: it
  commits on its branch, never pushes or adds a remote, reviews its own diff
  (`git diff <base>...HEAD`, with a code review skill when installed), and
  calls `finish_job` with a summary only: what changed, the commits, what the
  review fixed, how it was tested. `finish_job` refuses a `pr_url`, a missing
  summary, anything uncommitted in the worktree (new files included), and a
  HEAD off the job's branch.
- **Review.** Agent007's Review notice names the branch, its commits ahead of
  the base and the diff size. `read_job` reads the branch live: its commits
  (up to 30), a diff stat and the `git diff <base>...<branch>` to run. The
  board's card shows the same diff size where a PR link would be.
- **Merge.** `merge_job` (Agent007, on its own cards; the owner's **Merge into
  main** button; `POST /api/jobs/:id/merge` for the card's poster) builds one
  commit off to the side (`git merge-tree --write-tree`, then `commit-tree`
  with the card's title as the message and the old base tip as parent) and
  fast-forwards the owner's checkout to it (`merge --ff-only`). Then the card
  is Done (`mergeCommit`, `localMergedAt`) and its worker and worktree go,
  since the branch's content is on the base. It refuses and changes nothing
  when the branch conflicts with the base, the job's worktree has uncommitted
  changes or is off its branch, the owner's checkout has tracked changes, has
  another branch out or is mid-merge, the repo's own config (local or
  worktree scope, which a worker can write) sets a merge driver or filter, or
  the base moved meanwhile. It never stashes, resets, switches branches or
  forces. It needs Git 2.38+ (`merge-tree --write-tree`). The merged worktree
  goes with the card while its branch and HEAD are still the merged tip, even
  where the usual unpushed test cannot see a squash.
- **Send-back** is `close_job` with `accept: false` as for any card; the note
  adds which branch has the last worker's commits (it is kept, as unpushed
  work always is), and a fresh worker starts from the base.
- **Nothing GitHub-shaped runs for it:** no PR lookup, merge sweep, CI notice
  or `merge_check` (which answers that a local card has nothing to check).
  doctor shows a repo with no remote, and gh missing on a board with no GitHub
  repo, as "–", not ✗, as it does a missing ship skill for any card.

## GitHub accounts

The owner may be signed in to more than one gh account (say one for personal
repos and one for an organisation's), each unable to see the other's repos.
`gh auth switch` changes the active account for the whole machine, so one
agent switching it breaks every other agent and the owner's shell until someone
switches back. Nothing in Agent 007 switches it:

- A board worker spawned (or re-spawned onto its card) in a repo with a github.com remote gets `GH_TOKEN` for the
  account that can see it (the account named like the repo's owner, else the
  first whose token can read `repos/<owner>/<name>`), remembered per repo for
  the server's lifetime and re-checked at each spawn. Git's credential helper
  for github.com is pointed at `gh auth git-credential` through
  `GIT_CONFIG_*`, so `git push` uses the same account. The token is in the
  worker's process environment, the same exposure as before (a worker could
  always run `gh auth token`), and is never logged. hosts.yml is never written.
- Claude Code workers are spawned with deny rules for `gh auth switch`,
  `gh auth login` and `gh auth logout`, which hold in every permission mode;
  every worker's card prompt says never to run them (Codex has no deny rules).
- The board's own gh calls (PR lookups, CI notices) pass each account's token
  per call and remember which one answered for each repo.
- Agent007 works across repos, so its charter says to pick the account per
  command: `GH_TOKEN=$(gh auth token -u <account>) gh …`.
- `agent-007 doctor` names the account board workers use for each GitHub repo
  on the board, and marks ✗ a repo no signed-in account can see.

## Merges that deploy

A revert undoes a merge but not a deploy the merge set off (#192). Agent007
merges with `gh pr merge` from its own terminal, so the guard is a check it
runs first: the Agent007-only board tool `merge_check` (`server/merge-check.js`),
given a PR URL or a card id. Read-only, through the repo's gh account
(`ghAccountFor`); it never writes to GitHub or runs a workflow.

- **What the merge runs.** `.github/workflows/*.yml` as they will be after the
  merge: the base branch's, with each workflow the PR adds, edits, renames or
  deletes taken from the PR's head instead (a note names them; one it cannot
  read at the head is unknown):
  `push` whose branch filters match the base and whose path filters match the
  PR's changed files, `pull_request` / `pull_request_target` with
  `types: [closed]`, `workflow_run` chains from those, and the jobs of a local
  reusable workflow they call. Release and tag-push workflows count only when
  one of those makes a tag (`git tag`, `gh release create`, a release action);
  otherwise the result says they were left out.
- **Which of those deploy.** A job with an `environment:`, deploy / release /
  publish in its id or name, or a step using a known deploy action
  (`aws-actions/*`, `google-github-actions/deploy-*`, `azure/*deploy`, Vercel,
  Netlify, Fly, Pages, Wrangler, release actions, `docker/build-push-action`
  with `push: true`) or running `docker push`, `npm publish`, `vercel`,
  `netlify`, `fly deploy` or `gh release create`. Each match names the
  workflow, job, trigger and why. `if:` conditions are not evaluated, so it
  errs towards "deploys".
- **Unknown, never "no".** A workflow it cannot read or parse, a changed-file
  list it cannot get, or an external reusable workflow it cannot see inside
  goes in `unknown`, and an unknown asks the owner like a deploy does.
- **Context.** The repo's GitHub environments (a hosting integration such as
  Vercel can deploy on push with no workflow at all).
- **Policy.** None in the tool: whether to ask is the owner's rule in
  `CLAUDE.md`, written in the introduction (step 3). The result carries the
  deploys, each with its environment, so "ask only for production" can be
  followed.

The charter's *Merging* section: run `merge_check` before every merge; the
owner's rule in `CLAUDE.md` decides whether to ask; without one, Agent007 asks
when `merge_check` reports a deploy or can't tell (`notify_owner`, project =
the repo, naming which workflow deploys what), and merges only on a yes.

## Claude Code or Codex

Agent007 runs on Claude Code by default, or on Codex with `AGENT007_AGENT=codex`.
**Switch to …** under Settings → Agent007 switches it to the other one
(its tab bar only labels the CLI), and the server switches it by itself when the CLI it runs on hits its
usage limit (below).

- **Which one.** `AGENT007_AGENT` in `.env` is the default. A switch is saved in
  `~/.agent-007/agent007-agent.json` together with the `AGENT007_AGENT` it was
  made under, and holds across restarts until that setting changes: an edited
  `.env` is the newer word, so it wins again. An automatic switch can then
  change the CLI without touching `.env`.
- **Codex's launch.** `codex --dangerously-bypass-approvals-and-sandbox` in
  Agent007's folder, with the board MCP server and the folder's trust passed as
  per-run `-c` overrides (never written to `~/.codex/config.toml`), like a
  board worker. A restart resumes Codex's newest session in that folder by id
  (`codex resume <id>`, never `--last`). Without `codex` on the PATH its tab
  says how to install it, as it does for `claude`.
- **Instructions.** Codex reads `AGENTS.md`, not `CLAUDE.md`, and follows no
  `@`-import, so the server writes `AGENTS.md` on every start: the owner's
  `CLAUDE.md` with its `@CHARTER.md` line replaced by the charter. The owner's
  rules stay after the charter, where they say they take precedence, and
  `CLAUDE.md` itself is only read. Only `@CHARTER.md` is expanded.
- **The loop.** Codex has no `/loop` or ScheduleWakeup, so on both CLIs the
  server drives the loop (`server/billion-wake.js`). It types `Run one
  operating cycle as defined in CHARTER.md.` into Agent007's terminal every 30
  minutes, every 3 while its work is moving (a worker on one of its cards
  running, by the board's own status, or a card that reached Review or
  finished CI since the last wake; a stalled, waiting, needs-you or gone
  worker does not count, since each wake re-reads Agent007's whole context),
  or when Agent007 asked with `set_next_wake` (3 to 60 minutes, the next wake
  only). Never mid-turn: only when Agent007 rests at its prompt, the check mail
  delivery uses, with its inbox open and no mail waiting. Never within 2
  minutes of the owner typing in its terminal. The charter tells Agent007 not to
  run a loop of its own, so a Claude Agent007 is not driven twice.
- **The handover.** A switch writes `HANDOVER.md` in Agent007's folder, stops
  the running Agent007 (its waiting mail moves to the new one), and starts the
  other CLI in a new conversation whose first prompt says to read `STATE.md`
  and `HANDOVER.md` first. `HANDOVER.md` includes up to 80 recent dialogue and tool entries of the old
  CLI's newest conversation in that folder as plain text (from
  `~/.claude/projects/<folder>/*.jsonl` or `~/.codex/sessions/...`), with no
  model involved, plus pointers to `STATE.md`, `git log -10`, and the original
  transcript. Entries are bounded to about 8,000 characters each and 96,000
  total; truncation is explicit. A failed handover write cancels the switch.
  `agent-007 handover` writes one on demand. The new CLI starts fresh rather
  than resuming its own older conversation, which would be out of date.
- **Not committed.** `AGENTS.md` and `HANDOVER.md` are listed in the repo's
  `.git/info/exclude`. `AGENTS.md` is made from two committed files, so it
  would only repeat them. `HANDOVER.md` is raw conversation, which can hold
  whatever the owner typed, and is replaced at every switch.
- **Across a switch** the inbox, the *Agent007* tab, Telegram and the
  board tools keep working: all of them find whichever Agent007 is running.
  Permission requests waiting on the old Agent007 go to the owner, as they do
  when Agent007 stops.
- **Usage limits** (`server/billion-limit.js`, off with
  `AGENT007_AUTO_SWITCH=0`). Every 10 seconds the server reads the bottom 15
  lines of Agent007's screen, and only Agent007's, for the CLI's own limit
  notices: Claude Code's `You've used 92% of your weekly limit · resets …`,
  `You've hit your session limit …`, `You've reached your Fable limit`,
  `You're out of usage credits …`; Codex's `Heads up, you have less than 25% of
  your weekly limit left`, `You've hit your usage limit …`, `You're out of
  credits`. At a warning past 75% and again past 90% it types, while Agent007
  rests at its prompt, `Your <CLI> usage is at N%; bring STATE.md up to date
  and commit now, in case you're switched.` At a hard limit, once Agent007 has
  printed nothing for 5 seconds, it switches to the other CLI as Settings'
  switch does, saves the reason in `agent007-agent.json`, logs one line and tells the
  owner through `tell_owner`'s rule below (a browser notice when it does not
  reach the phone). It never switches back
  on a timer, and never twice within 30 minutes: a limit on the new CLI that
  soon, or a target CLI that is not installed or not logged in (`claude auth
  status --json`, `codex login status`), leaves Agent007 where it is and puts
  `Agent007 paused: both Claude Code and Codex are at their limits` in the
  *Agent007* tab and on Telegram, once per stall: again only after a new
  Agent007 starts or it rotates to another login. With account rotation on, a
  paused or failed handover is tried again after the same 30 minutes.
  **Claude account rotation** (`server/account-rotation.js`) comes first when
  enabled in Settings (on by default once two accounts are added; saved off
  settings stay off). Limits on Agent007 or managed Claude workers mark the
  shared login limited, and the app selects the next included account. It
  stops and resumes its Claude sessions on their exact conversation IDs,
  changing only authentication. Account order, cooldowns, active identity,
  refreshed credentials and recovery state persist across server restarts.
  With every selected account unavailable, workers wait; Agent007 hands over
  to Codex if the Settings list has a selected Codex account. Otherwise it retries after the earliest
  known reset or a 30-minute backoff. Returning from Codex first selects an
  eligible Claude login and then uses the normal conversation handover.
  Agent007's repository and state files stay in the same place throughout.
  **Codex account rotation** is the same for an Agent007 on Codex: its next
  Codex login (`~/.codex/auth.json` swapped, the background server stopped,
  `codex resume <id>`) comes before any handover, which happens only once
  every selected Codex account is unavailable, the Settings list has a
  selected Claude account and `AGENT007_AUTO_SWITCH` is not `0` (rotation itself runs either
  way); a move to Codex first selects an eligible Codex login. Codex's
  `try again at …` time sets when a limited login is retried.

## Briefings

The owner, 2026-10-01: too many questions, a chat that takes a long time to
answer without saying what is going on. So Agent007 comes to the owner twice a
day, not whenever a question occurs to it.

**When.** Two briefings a day, 08:30 and 15:30 in the owner's time zone. In
`~/.agent-007/config.json`: `rounds` (`["08:30", "15:30"]`; `[]` turns briefings
off and every question shows at once, as before), `roundMaxPerProject` (2)
and `roundsTimeZone` (an IANA name such as `"America/New_York"`; the server's
own zone when unset). Read at startup.

**Queue.** `notify_owner` no longer shows a question: it queues it under its
`project`, which is the department. Its result says where it stands: "Queued
as Q12 for the 15:30 briefing (10/1 pm), position 1 of 2 in agent-007", or
"position 3 … behind the top 2" when two are ahead of it. Queued questions are
never sent to a browser. Agent007 manages the queue with `list_round_queue`
(per project, in the order the briefing takes them), `drop_queued` (number or
id) and `notify_owner`'s optional `rank` (1 first).

**Release.** At briefing time the server (`server/rounds.js` for the clock,
`releaseRound` in `server/owner.js`) takes, per project, the two
highest-priority queued questions: blocking, then normal, then low; then
`rank`, a ranked one before an unranked one; then the newest. Those open in
the tab and the thread. Every question the previous briefing released that is
still open is **consolidated**: status `consolidated`, kept in history (the
tab's *Earlier*), off the open list and the badge, and no longer answerable
(Telegram buttons on it say so). Questions past two per project stay queued
for a later briefing. A briefing that comes due while the server is down is
released once when it starts. Agent007 hears it in its terminal as one line:
`[Owner briefing] Briefing 10/1 pm released 5 (Q120, …); consolidated Q118, Q119:
re-queue only if still top two; 3 still queued for later briefings
(list_round_queue to re-rank or drop).` (kept in `rounds.json` until Agent007
runs). The owner's phone gets ONE Telegram message per briefing, "Afternoon
briefing: 5 items across 3 departments", with Agent007's brief and a link to the
app (`PUBLIC_URL`, or `APP_URL`, its older name; else the first
`ALLOWED_ORIGINS` entry), never one per question.

**Numbers and Done.** Every item in a briefing carries a short number, 1, 2,
3…, in the order the tab shows them (*Needs you now* first, then each
project); an emergency asked during the briefing takes the next number. The
owner clears items with a card's *Done*, or by typing `1d` (`1d 3d`, `1d, 3d`)
in the chat box, in any card's reply box, or on Telegram. Each becomes
answered "done" (it folds as *✓ done*) and Agent007 reads one line:
`[Owner via app] item 1 done (Q12: "..."); item 3 done (Q14: "...")`. A
number with no open item in this briefing is reported back and the rest still
go. Like an answer, it needs Agent007 running.

**Start the briefing now.** *Start the briefing now (N waiting)* at the top of
the Briefing view, or the owner typing "start the briefing now" (also "start briefing",
"release the next briefing") in the chat or on Telegram, releases the next
briefing immediately, with the same two-per-department rule and the same
consolidation. That briefing's time is then used up, so the clock does not
release it again, and "next briefing" moves on to the one after. These two
commands are handled by the server and are not typed into Agent007's terminal.

**Brief.** `set_round_brief` (up to 600 characters) is shown at the top of
the briefing and in its Telegram message: for the next briefing by default, or
`round: "current"` for the one on screen.

**Emergencies.** `urgency: "blocking"` or `telegram: true` is the only way to
the owner outside a briefing: it shows at once (in *Needs you now* at the top of
the briefing) and goes to the phone as before, under the per-minute limit. A
blocking question with `telegram: false` waits for the briefing, first in its
project. The tool description says this is for true emergencies only.

**First start.** The first time a server with briefings starts, every open
question except blocking ones is consolidated and Agent007 is told which, so
it can re-queue the ones that still matter; the briefing that already passed
that day is not released on the spot (`rounds.json`: `migratedAt`, `lastAt`,
the briefing on screen and its brief, a note waiting for Agent007).

**Day one.** Until the first briefing comes due (or the owner starts one
early), `notify_owner` shows a question at once, as with briefings off: a new
install's introduction and first cycle should not wait for 08:30. Decided in
the fresh-install test of v0.46 (2026-10-02), over two alternatives: briefings
starting the day after install leaves an evening install with a day of
questions at once, and exempting only the introduction leaves the first
cycle's questions waiting. Before that first briefing the tab's section for them
is *Open questions*, not *Needs you now*. The first briefing consolidates the
ones still open (blocking ones excepted), as any briefing does the last one's,
and Agent007 re-queues what still matters.

**The tab.** The Agent007 tab opens on **Chat**, the first of its three views
(where a new install sees the introduction, and why a missing or logged-out
CLI keeps Agent007 from starting); once the owner picks **Briefing** or
**Terminal**, that pick is remembered (arrow keys, Home and End move along the
pills). **Terminal** is Agent007's own live terminal under the pill bar, the
same session with its scrollback, taking the keyboard, the mic (Cmd+D) and
pasted files as any terminal does; while Agent007 is stopped it shows why and
a Start button instead. The Briefing view shows a status line, the
briefing's name and a counter ("3 of 7 done"), the brief, then one section per
project with at most two cards. Each card is the question, its tap choices
(recommended first), a reply box with Send, and *Skip* (dismiss). An answered
card folds to one line where it stood ("✓ you answered: …", *Undo* for a
minute). Nothing reorders or jumps while the owner reads or types: a card is
updated in place, and when the set of cards changes the view keeps its
scroll position, the drafts typed in reply boxes and the focus. *Earlier*
(closed by default) lists what past briefings consolidated or got answered. The
chat thread is the other view, **Chat**, unchanged; the browser remembers
which view was last picked.

![Briefing on a phone](img/billion-round-numbers.png)

**The owner's messages and the step log.** What the owner types is never
held for a briefing: it goes to Agent007's terminal as soon as Agent007 rests at
its prompt. Each message stays *pending* ("waiting
for Agent007…") until Agent007's reply answers it, oldest first, so two
messages sent before a reply each get their own (the reply carries `replyTo`,
the message it answered). The reply is the text Agent007 ends that message's
turn with, on Claude Code and on Codex (see *Turns from the CLI's hooks*
below); on a Codex too old for hooks it is a `tell_owner`. A server notice (an account switch) answers none.

**The placeholder reply.** Chat apps show "typing…" where the reply will be,
and so does the tab. As soon as the owner sends a message, a quiet bubble
appears on Agent007's side of the thread, below everything else. It shows three
dots (pulsing while Agent007 works, still while it waits), what Agent007 is
doing now, and a timer. When the reply arrives, it takes that bubble's place:
the placeholder and the reply share one key in the thread
(`turn:<the owner's message id>`), so one is swapped for the other where it
stands. Only the message being answered (`currentRequest` in the status) has
a placeholder. The owner's other waiting messages say where they stand in
their own time line, quietly:

- **queued**: not given to Agent007 yet (Agent007 is mid-turn; it is typed in
  when Agent007 next rests at its prompt). These have **× Cancel**, and are
  dimmed a little.
- **waiting for Agent007…**: given to Agent007, behind an older message still
  waiting for its reply.
- **no reply**: Agent007's turn on it ended without a reply (Esc, an API
  error: the idle close below; a `Stop` with nothing to post; or the next
  prompt arriving on another message before any `Stop`). The placeholder goes away and the message
  stays unanswered. If a turn on it opens again (its own tool call, the same
  message typed in again after a restart) or its `Stop` still comes, the
  placeholder comes back or the reply arrives. The server marks the message
  `noReply` in `chat.json`. `currentRequest` is the message the open turn is
  on, or else the oldest waiting message not marked `noReply`, so the
  placeholder moves on to the next message. `set_status` steps and a
  `tell_owner` without `reply_to` go to that same message.

The placeholder's line is the newest step of its **step log**, else "Working
on it", else "Reconnecting… your message is kept" while the browser is
disconnected. That line is a polite live region (`role="status"`): a screen
reader hears each new step once, with "Agent007:" before it. The timer and
the dots are hidden from screen readers, so the timer ticking is never read
out. Under `prefers-reduced-motion` the dots do not pulse. The bubble stays
the same node while it stands and is filled in place, so its live region is
not made again at each step.

The **step log** is every step of the work on the message being answered,
oldest first, each with its time. It is folded under the placeholder as a
closed **Work details (N steps)**. Opened, it scrolls on its own once long,
follows the newest step, and highlights the newest step. If the owner opens it
on the placeholder, it is still open on the reply. Steps come from two places:

- **Agent007's own words.** Each `set_status` call adds a step (it no longer
  replaces the last one). Use short, owner-facing summaries of the current
  step, evidence or findings, uncertainty or blockers, and the next check
  (140 characters per update). These show in full weight.
- **The tools Agent007 uses.** On both CLIs, each tool call is a step,
  reported by the CLI's own hooks the moment it starts (see *Turns from
  the CLI's hooks* below), in the tool's own short words: a Bash call's
  `description` ("Run the release test suite"), else the first of a few
  input fields the tool has, after its verb ("Reading
  ~/projects/lantern/CHANGELOG.md", "Searching for invoice_due", "Opening
  https://…"), else a fixed phrase for a board tool ("Checking the job
  board"). A long path shows its end ("…/billion/STATE.md"). Each line is
  cut to 140 characters and goes through the same redaction as Agent007's
  words, plus a mask for anything that looks like a credential (a bearer
  header, `TOKEN=…`, a URL's password, a long run of letters and digits).
  Never a tool's output or the rest of its input. Codex has no description
  on a shell call, so its step is the start of the command, `sh -c` wrapper
  off, first line, cut to 80 characters and masked the same way ("Running gh
  run list --limit 3"); an `apply_patch` is "Editing" its files ("Editing
  STATE.md, notes/plan.md and 2 more", read off the patch's file lines,
  never its contents); an MCP tool is its fixed phrase or name plus its main
  input ("Checking the job board: review"). On a Codex too old for hooks
  (before 0.172, or with its `hooks` feature off), the server still looks at
  Agent007's screen every 2 seconds for new tool calls (`• Ran …`) and adds each as a fixed phrase picked by the
  tool's name alone: "Running a command", "Reading a file", "Searching
  files" and so on (`toolStep` in `server/billion-status.js`), with nothing
  else on the line shown but the name of one of Agent007's notes files.
  `set_status`, `tell_owner` and Claude Code's ToolSearch add no step.
  These show in italics, after Agent007's own words in importance.

Only the oldest waiting message gets steps; the same text twice in a row is
one step, and the newest 30 are kept. The configured Telegram token is
redacted from Agent007's words before storage. None of this needs Telegram or
a new setting, and it fits a phone-width tab.

**Cancelling a message Agent007 has not got yet.** While Agent007 is busy, the
owner's messages wait in its terminal queue and read *queued*, with a
**× Cancel** link (tap twice; the first tap asks "Tap again to cancel"). A
cancelled message never reaches Agent007: it leaves the queue, stays in the
thread greyed and struck through ("Cancelled — Agent007 never got it"), loses
never gets a placeholder reply, and is saved that way in `chat.json`, so a reload or restart
shows it cancelled and delivers nothing. Typed and voice (Talk to Agent007)
turns, attachments and Telegram messages all wait in the same queue, so all of
them can be cancelled from the tab. Once typing into Agent007's terminal has
started, Cancel goes away; one tapped at that same moment loses to delivery
and says "Already sent to Agent007". Answers to questions and slash commands
have no Cancel (a question's answer has Undo).

When the reply binds the answer, it replaces the placeholder at once and
the steps stay as a small **Work details (N steps)** disclosure under that
answer (closed, unless the owner opened it while Agent007 worked), each step
with its time. An empty log adds no disclosure. The
owner can expand it, and ordinary updates leave it expanded. The existing
status stream carries the steps to the browser; the timers tick in the page.

Request markers and summaries are stored with the chat so new requests keep
their oldest-first reply bindings across reconnects and server restarts.
Messages written before request markers existed are not guessed into the queue.
After an hour without a reply, or while Agent007 is stopped, there is no
placeholder. While the browser is disconnected the placeholder stays with the
progress last heard, still, saying "Reconnecting… your message is kept", and
the reconnect's replay brings it up to date. After a reload or a server
restart the placeholder comes back from the status and `chat.json`. A late answer still binds to its original request; an activity
timeout never shifts an answer to a newer message. A waiting CLI shows no
animated activity dot. Worker updates and server notices do not close a request.

![Earlier progress layout, before per-message summaries and Work details](img/billion-chat-progress.png)

*Earlier layout shown above: progress now sits in a placeholder reply on
Agent007's side of the thread, and folds under the answer as Work details.*

**Status line.** One line in the bar at the top of both views, beside the
*Chat | Briefing* switch (under it on a phone or a narrow pane): what Agent007 is doing and
what is running, "Working: reviewing PR #120 · 3 workers running · next briefing
3:30 pm". Its words are whichever came last: Agent007's own `set_status`
(up to 140 characters) or the newest step of the turn it is in, from its
CLI's hooks, on Claude Code and on Codex alike ("Working: Pull the latest
main"). Both are cleared when the turn ends (its Stop, or the idle close of a
turn with no Stop); a `set_status` line is also gone after 30 minutes without
an update.
Both CLIs are on hooks now; only a Codex too old for them (see below) still
has its steps read off its screen. The server adds
"Thinking…" while Agent007's terminal is mid-turn with nothing to say, the
number of running workers on Agent007's cards and the next briefing. From the
moment the owner sends a message (in the tab or on Telegram) until its
reply, it says "Working on your message…" while the CLI is working, or
"Replying shortly…" while it waits (for at most an hour). A disconnected
browser says "Reconnecting…" and shows no activity until the connection
returns, keeping each pending message and its placeholder reply as last heard.
It is the owner's, like the chat: sent to the owner's browser only.

**Questions from Claude Code's Notification hook.** The screen patterns
(`lib/helpers.js` `MESSAGE_PATTERNS`) read the dialogs they know; a new
Claude Code wording slips past them. Claude Code's own `Notification` hook
says when it waits on a question whatever the wording, so Agent007 and every
Claude Code board worker get it (`server/asks.js`):

- **Who.** Agent007's runs the same script as its turn hooks
  (`server/billion-hook.js`), with the same token and spool. A board
  worker's runs `server/notice-hook.js` next to its `PermissionRequest`
  hook (and on every Claude Code board worker, not only Agent007's cards),
  with a `Stop` hook beside it. It reads the worker's own agent token from
  its 0600 MCP config, as `permission-hook.js` does, and posts to
  `/hook/notice`, which takes the session from the token: a worker reports
  on itself and its own card only. Nothing is spooled; a notice from before
  a restart is about a worker that restart ended.
- **The types** (Claude Code 2.1.333, its hooks reference and the list in
  the binary). Asks: `permission_prompt` (sent 6 seconds after the dialog
  opens, and not at all when it was answered sooner), `elicitation_dialog`,
  `elicitation_url_dialog`, `worker_permission_prompt` and
  `agent_needs_input`. Settles, which end a wait: `idle_prompt`,
  `elicitation_complete`, `elicitation_response`. Known and nothing to
  show: `auth_success`, `agent_completed` and the other desktop notices. An
  unknown type is logged once for the server's life and ignored.
- **What shows.** While a worker waits, its tab reads `MESSAGE` whatever
  the screen says (the orange dot, the tab's "…" bubble, the card's "needs
  you"), messages are held back, and its card shows Claude Code's message
  with "Answer it in its terminal". A `permission_prompt` while Agent007
  holds the same worker's permission request (*Step 2*) shows once, as
  Agent007's: the card adds no line, and gets one only if Agent007 hands the
  request to the owner; Agent007's allow or deny ends the wait. While
  Agent007 waits, its status line and placeholder reply say "Stuck on a
  question in its terminal: …", the status dot goes orange, and
  `billion-status` carries `question: { type, message, since }`.
- **A wait ends** on the agent's own `Stop` (not a subagent's), for
  Agent007 also on `UserPromptSubmit` and its own `PostToolUse` (not a
  subagent's, and not `PreToolUse`, which comes before the dialog), on a
  settle notice, or once the end of its screen shows "esc to interrupt"
  again. Two guards keep it from ending early: a working look counts only
  after a quiet one, or once the agent printed output a second or more after
  the notice, since the footer of the turn that asked can still be on the
  screen when the notice lands and prints nothing; and a quiet look counts
  only once the screen held still for a second and had something on it, so
  a blank repaint or one frame between spinner ticks does not. When the
  screen ends Agent007's wait, the tab is told at once.
- **Agent007's spool.** A payload the hook could not post carries when it
  was spooled. A notice, or the turn event that ends one, spooled before the
  live Agent007 started is about an Agent007 that is gone and is ignored; one
  spooled in a busy moment counts. A worker's card shows the message
  redacted, as Agent007's status line does.
- **Codex** has no `Notification` hook (0.172), so a Codex Agent007 or
  worker has no wait: its dialogs are read off its screen as before.
- **The screen still reads** what no hook reports: the trust dialog, the
  bypass-permissions warning, usage limits, login and compaction.

**Turns from the CLI's hooks.** Agent007 is started with four hooks, on
Claude Code in its `--settings` and on Codex as `-c` flags (see *Codex*
below), both running the same script (`server/billion-hook.js`):
`UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop`; on Claude Code
a fifth, `Notification` (see *Questions from Claude Code's Notification
hook* below). Each runs a
small node script that reads the hook's JSON, keeps only what the server
uses (whose turn, the tool and its one shown input value, the first 300
characters of the prompt, and Stop's closing text; never a tool's output),
and POSTs it to `/billion-hook` on this server. `server/billion-turns.js`
makes turns of them:

- A **turn** opens on `UserPromptSubmit` and closes on `Stop`. Claude Code
  gives one turn's hooks one `prompt_id` (Codex a `turn_id`, which the
  script sends as `prompt_id`), so a hook with another or with
  none (a late or repeated one, or a file dropped into the spool) changes
  nothing. The turn is the **owner's** when its prompt
  is one of their messages typed in by the server (`[Owner via app] …`,
  `[Owner via Telegram …] …`) that still waits for a reply, matched by its
  voice `#id`, else by its words (a typed answer to a question by its
  words after `Q3: `); every other turn (a cycle, a board notice, a choice
  tapped on a question) is a background turn.
- Each **step** is a `PreToolUse` and its `PostToolUse` (the step log above).
- The **reply**: on `Stop` of the owner's turn, `last_assistant_message`,
  the text Agent007 ended the turn with, goes to the tab (and to Telegram on
  the same terms as `tell_owner`) as the reply to the message that opened
  the turn, with that message's step log as its Work details. A background
  turn's closing text goes nowhere; Agent007 speaks there with `tell_owner`.
- **One answer per message, never two.** In the owner's turn the closing
  text is the answer. A `tell_owner` without `reply_to` during that turn is
  shown at once but answers nothing (its result tells Agent007 so); if the
  closing text then says the very same words, that bubble becomes the reply
  instead of a second copy, and if the closing text is empty, the last such
  bubble becomes the reply. In the tab, a `tell_owner` shown mid-turn is
  its own bubble above the placeholder. When it becomes the reply, the
  placeholder goes and nothing is added, so the answer is never shown twice. A `tell_owner` whose `reply_to` names the
  message answers it as before, and then the closing text is not posted.
  Empty closing text with no `tell_owner` posts nothing: the message keeps
  waiting, as below.
- **A background turn answers no one.** A `tell_owner` or `set_status` from
  a turn the owner did not start (a board notice, a scheduled cycle) shows on
  its own and never answers or adds a step to a waiting message, even one it
  names with `reply_to` (its result tells Agent007 so), unless that message's
  own turn ended with no reply (`noReply`). The waiting message
  keeps its placeholder and steps until its own turn's closing text arrives
  and shows under it.
- **A turn with no Stop** (Esc, an API error, a crash) is closed once
  Agent007 has rested at its prompt for 8 seconds: no output, no dialog
  showing, and the end of its screen without the CLI's "esc to interrupt"
  (on Codex, its last synchronized frame, the pane as it is now, since its
  raw output keeps status rows it has since cleared). That is all the screen
  is read for. If the turn was still
  going after all, its next tool call opens it again. Nothing is posted; the message keeps waiting,
  marked `noReply` so the tab drops its placeholder and shows it as "no
  reply" (and it stops showing as waiting after an hour). If the Stop still comes, its
  reply is still delivered.
- **The hooks' token.** The script authenticates with a token of its own,
  new at every Agent007 start, that only `/billion-hook` takes: it reports
  turns and cannot call a board tool, and no agent token reaches that route.
  It is read from `~/.agent-007/agent007-hook/<port>/hook.json` (0600, folder
  0700), never passed on the command line, where `ps` would show it. Board
  workers' settings deny `Read`, `Edit` and `Write` under that folder, next
  to the `gh auth` denials. (A deny rule binds Claude Code's file tools; a
  worker's shell runs as the same user, so this is a guard rail, as for the
  MCP configs.)
- **Never in the way.** The script prints nothing (what a
  `UserPromptSubmit` hook prints would join the prompt), always exits 0,
  and gives the server 2 seconds. When it cannot reach the server, it writes
  the payload to `~/.agent-007/agent007-hook/<port>/spool/`, one file each.
  The server takes the spool in, oldest first, before the next hook it
  receives, every 2 seconds, and at its start before Agent007 is started
  again; entries older than 24 hours are dropped. The open turn is kept in
  `~/.agent-007/agent007-turn.json`, so a spooled `Stop` still finds its turn
  after a restart.
- **A restart mid-turn.** A server restart stops Agent007 with it, so that
  turn never gets a `Stop`. When the new Agent007 starts and the saved turn
  was the owner's and never closed, the server types that message in again,
  as it was sent, so its reply still comes.

**Codex.** A Codex Agent007 gets the same four hooks as `-c` flags on its
command line (`server/billion-codex-hooks.js`), the way a Codex worker gets
its `PermissionRequest` hook (see *Codex hook trust*): `hooks.UserPromptSubmit`,
`hooks.PreToolUse`, `hooks.PostToolUse` and `hooks.Stop`, each running
`node server/billion-hook.js --config … --spool … --cli codex`, then
`hooks.state` with each hook's trusted hash, so Codex runs them without
asking and nothing is written to `~/.codex`. The hashes come from `codex
app-server` `hooks/list` with the same flags, at each Codex Agent007 start,
and only when it lists exactly those four session-flags hooks (keys
`/<session-flags>/config.toml:<event>:0:0`). Same token file, spool, 24-hour
replay and turn rules as above. `--cli codex` tells the script to read
Codex's payloads (from a captured run; `test/fixtures/codex-hooks/`): the
turn is `turn_id`, the shell tool is `Bash` with only a `command`,
`apply_patch` carries the whole patch in `tool_input.command`, an MCP tool is
`mcp__<server, - as _>__<tool>`, and `Stop` carries `last_assistant_message`
as on Claude Code. Agent007's start prompt says that its closing text is the
reply.

**A Codex too old for hooks** (before 0.172 by `codex --version`, its
`hooks` feature off in `codex features list`, or a `hooks/list` that does not
show the four hooks) keeps the old way: no hooks are passed, its steps are
read off its screen as fixed phrases, and its replies are its `tell_owner`
calls (its start prompt says so). Its placeholder reply works the same way,
with its `set_status` words and screen steps as the line, until the
`tell_owner` that answers the message. The server log says why at start, and
`agent007 doctor` says which way a Codex Agent007 reports its turns. Board
workers, Claude Code and Codex alike, are unchanged: they report steps
through their board tools.

## Telegram

Agent007's terminal is its work log: board notices, worker messages and cycle
prompts are typed in there all day, and a conversation with the owner gets
buried. So the owner talks to Agent007 in the **Agent007** tab next to Jobs (a
chat bubble and "Agent007", the tab a page opens on, badged with the count of open questions; on a phone, the
*Agent007* button in the bottom bar): a chat thread, the web twin of the
Telegram channel. Agent007's `notify_owner` questions, its `tell_owner`
replies and your messages, from the tab and from Telegram, are one
conversation there, newest at the bottom; the last 500 messages are kept in
`~/.agent-007/chat.json`, with open questions and unanswered owner requests
retained until answered. Open questions also show as a chip in the bar at
the top of the tab ("7 open questions", "7 open" on a phone, with a "!" when
one is blocking). Tap it (or the tab's badge) and the **Open questions** panel slides
over the thread, one section per project with its open count, the project
with a blocking question first, then the one whose question has waited
longest. Each row is a question's urgency mark, Q-number, first line and age,
with its choices (recommended first) and *Reply*, which sets the box below to
answer it; tap a row's text to jump to its bubble. × or Esc goes back to the
chat; on a phone the panel fills the screen and *Reply* closes it. The
browser remembers whether the panel was open. Agent007 names the project with `notify_owner`'s
`project` (a repo's folder name on the board, or `general`); left out, the
server reads it off a GitHub URL or a repo's name in the text, else
`general`. A name not on the board is kept, lower-cased. A switch at the
top of the panel, *by project | by type*, regroups the same rows by the
question's `type` (engineering, marketing, outreach, finance, product, admin
or other): Agent007 passes it to `notify_owner`, a name off the list reads as
other, and left out the server reads it off the text, first match winning
(money, a `$`, price, plan, subscription, renew or pay is finance, so it
wins over the rest; a PR, CI, merge, deploy, bug, test or release is engineering; a reply,
LinkedIn, an email from, a DM or inbound is outreach, even about a post; a
post, Reddit, HN, a newsletter, tweet, a capital X, Changelog or launch is marketing;
a login, token, account, access, credentials, setup or install is admin; a
feature, design, UX, roadmap or direction is product). A question saved
before types existed gets one read off its text the first time the list is
read, and keeps it. Every section starts
closed, a header with its name, count, "!" when a blocking question is
inside, and a chevron; tap it to open. The browser remembers the grouping
and which sections are open. When Agent007
cannot talk yet, a bar above the text box says why, with the button past it:
its CLI is missing (Start), Agent007 is stopped (Start), or `claude auth status`
/ `codex login status` said it is logged out, so it sits at the CLI's own
sign-in (open its terminal). The server clears that last one at `agent007_ready`
or when that Agent007 exits.

Type in the box at the bottom (Enter sends, Shift+Enter is a new line) and it
is typed into Agent007's terminal as `[Owner via app] <text>`, as a turn of its
own, while mail keeps flowing to it as before, even while questions are
open: typing never answers a question you did not pick. To answer one by
typing, tap *Reply* under it (or on its row in the Open questions panel): the box then says
"Answers Q3" (× goes back to a plain message). If Agent007 is not running the
message is refused and stays in the box.

To say which message you mean, tap *Quote* beside any bubble's time (on a
desktop it shows on hover or keyboard focus; on a phone it is always there):
the box says `re: “<the message's start>…”`, × drops it, and quoting another
message, or tapping *Reply* on a question, replaces it (one at a time). The
message goes to Agent007 with the quoted words, cut to 200 characters, on a
first line of their own: `[Owner via app] (re: "<quoted>")`, then your words,
line breaks kept. chat.json keeps `quotes` (the quoted message's id) and
`quoted` (those words) on your message, and its bubble shows the same quiet
`re: “…”` line Agent007's replies use; tap it to jump to the quoted message
while it is still in the thread. With a quote, a `/command` or a round
shortcut is sent as a message about the quote, never run: drop the quote to
run it.

A message that starts with `/` is a slash command for Agent007's CLI: `/model
opus` is typed bare into its terminal, as if you typed it there, so it reaches
whichever CLI Agent007 runs on (Claude Code's models, or Codex's). Like any
message it waits until Agent007 rests at its prompt. It shows in the thread as
yours, marked *Command*, awaits no reply, and a few seconds later Agent007's
terminal screen follows as a bubble of its own. A command that opens a picker
(a bare `/model`) cannot be driven from the chat: its screen is shown and the
picker closed with Escape, so give the argument instead (the box says so while
it holds a command). Start with `//` to send a message that begins with `/`
(`//etc/hosts is wrong` reaches Agent007 as `[Owner via app] /etc/hosts is
wrong`). The same works from your private Telegram chat with the bot, the
screen coming back as a message; in a group nobody's `/` text runs as a
command. Agents' messages never do.

There is no practical length limit on what you type or paste, in a message or
an answer: it reaches Agent007 whole, line breaks kept, as one turn (only a
paste over 200,000 characters is refused, with the text left in the box), and
the thread shows it whole in a scrollable bubble. Telegram itself caps a
message at 4,096 characters and a caption at 1,024, so Agent007's longer
messages to your phone go as consecutive messages instead of being cut, and a
question's answered copy that no longer fits gets the rest as a follow-up
message.

To show Agent007 a screenshot or a file, paste an image into the box, drop
files anywhere on the tab, or pick them with the paperclip beside the mic.
They wait as chips above the box (× removes one) and go with the next Send,
with or without text. Each is saved owner-only (files 0600, folders 0700) in
`~/.agent-007/chat-files/<message id>/`, under the job form's limits (10MB a
file, 20 files and 50MB a message), and the turn ends with their absolute
paths: `[Owner via app] <text> (attached: /path/a.png, /path/b.pdf)`, or
`[Owner via app] Q3: <text> (re: "...") (attached: ...)` for an answer. Your
bubble shows images as thumbnails that open full size and other files as
download links; they are served only from that folder, never while user
accounts are on, and deleted when their message leaves chat history.
Unanswered owner requests stay past the 500-message cap.

With briefings on (the default, see [Briefings](#briefings)) a normal or low question
waits in Agent007's queue until a briefing releases it, and the briefing sends one
Telegram message for all of them; what follows is how a question behaves
once it is in the tab, and how every question behaves with briefings off.
`notify_owner` puts each question in the tab. Only a **blocking** one also
goes to your phone, when a Telegram bot is set up: normal and low questions
wait in the tab (the thread, the open-questions strip and the badge) without
buzzing it. Agent007 can override that per question with `telegram`: `true`
pushes a non-blocking question it judges super urgent, `false` keeps even a
blocking one off the phone; left out, blocking goes and the rest stay. Its
tool result says which happened ("Put in the owner's Agent007 tab as Q12; not
sent to Telegram (urgency normal)"). A question that went to the phone can be
answered there, by button or reply; one that did not is answered in the tab.
Each question gets a short number, Q1, Q2 and so on. When the answer
is a pick, Agent007 passes `choices` (2 to 5 short answers) and marks the one
it `recommended`.

Replies and status updates that need no answer ("Got it, restart looks
clean") go through `tell_owner` instead: no numbered item, no badge, the same
per-minute limit. It always shows in the Agent007 tab, but reaches Telegram
only when your last message came from there, so a conversation in the tab
does not buzz the phone. The server remembers the channel of your latest
message (`[Owner via app]` or `[Owner via Telegram]`, answers included) until
it restarts; before your first message a `tell_owner` goes to the phone too,
so a status update still finds you away from the browser. Server notices
(account-switch results, an Agent007 switched at its limit) follow the same
rule. `notify_owner` questions follow their own rule above: blocking ones (or
`telegram: true`) go to both, the rest stay in the tab.

On Telegram the bot is Agent007's own, so messages carry no name: a question
reads `Q3: <text>` (`! Q3: <text>` when blocking), a reply is its text alone.

When you answer a question somewhere else, say by typing in Agent007's
terminal, Agent007 closes it with `resolve_question`: it moves to **Answered**
(marked *in the terminal*) and your phone's copy shows the answer, like any other.

Answered the wrong question? *Undo* sits beside "you answered: ..." for a
minute: the question opens again and Agent007 reads `[Owner via app] Q3: undo
my answer "..."`. After that, tell Agent007; it puts the question back with
`reopen_question` (nothing is sent to Telegram).

Answer in the app: tap a choice under the question (the recommended one
first), or tap *Reply* and type in the box. The answer is typed into Agent007's terminal as
`[Owner via app] Q3: <answer> (re: "<start of the question>")`, and the
buttons collapse to "you answered: <answer>". A typed answer (here or a
Telegram reply to the question) waits for its reply like any message you
type: queued with *Cancel* while Agent007 is busy (cancelling it opens the
question again in the tab, unless something else answered it meanwhile),
then the placeholder and its steps, then the text Agent007 ends that turn
with as its reply. On a Codex too old for hooks, which reports no turns, a
typed answer waits for no reply, as before. If Agent007 is not running the
question says so and stays open. Answered questions stay in the thread as
history; *Dismiss* closes one unanswered. With user accounts on (`users.json`) Agent007 does not run, and
nobody answers or dismisses for the owner. The list lives in
`~/.agent-007/waiting.json`; one written before answers existed still loads,
its items open and numbered in order.

Answer on Telegram: a question with choices arrives with a button for each.
Tap one, or *reply* to the question's message with text, and it reaches
Agent007 as `[Owner via Telegram] Q3: <answer> (re: "...")`; the message is
edited to show the answer and loses its buttons. An answer in the app edits
it too, to "Answered in app: <answer>". Whatever else you send the bot (a
message that is not a reply, a voice note) is typed into Agent007's terminal
as `[Owner via Telegram] <text>`, the same way board notices and agent
messages arrive. If Agent007 is not running the bot says so and drops the
message.

Setup:

1. In Telegram, message **@BotFather**, send `/newbot`, and put the token it
   gives you in `~/.agent-007/.env` as `TELEGRAM_BOT_TOKEN=...`. Restart.
2. Send your new bot any message (or add it to your team's group and say
   something there).
3. The *Agent007* tab shows `Telegram: a message from <name> (chat <id>). Use it
   for Agent007?`. Check it is yours and press **Use this chat**. The bot answers
   "Connected to Agent 007." in that chat and the tab says *Telegram connected*;
   no restart.

`agent-007 doctor` checks the token: it says whether the bot answers, or that
Telegram rejects the token.

Every chat that messages the bot is offered, one by one (up to 20 a run), and
none is ever picked for you, so a stranger who finds the bot is just an offer
to *Dismiss*. Only the owner's browser sees the offers and can accept one: with
user accounts on, nobody can. The chat picked is kept in
`~/.agent-007/telegram-chat.json`. The Settings gear's *Telegram* line names the
connected chat; its **Change** forgets it, and the next chat to message the bot
is offered again (with nothing connected, the line gives the two steps above).
The offers are server state, so they stay through a reload until you act on them. `TELEGRAM_CHAT_ID` in the environment or `.env`
still works and wins over it; with neither, the server log also shows each
chat's id, for a server with no browser.

The chat id is the only gate: messages and button taps from any other chat are
ignored without a reply. The token is never logged or sent to the browser. 

**A group as the owner's chat.** A team can connect a Telegram group instead of
a private chat: every member of it counts as the owner (there is no per-member
allowlist). Their messages carry the sender's name so Agent007 knows who spoke:
`[Owner via Telegram (Alice)] <text>`, `[Owner via Telegram (Alice), voice] ...`
and `[Owner via Telegram (Alice)] Q3: <answer> (re: "...")`; the thread's bubble
reads *Alice on Telegram* and the question *Alice answered: Merge*. The name is
the member's first and last name, else their @username, cut to 40 characters
on one line with no brackets. A private chat is unchanged. By default a bot in
a group only receives commands and replies to its own messages, so turn its
privacy mode off: `/setprivacy` in @BotFather, pick the bot, *Disable*, then
remove the bot from the group and add it back. The server logs a hint when a
group has only sent it commands and replies.

Agent007 can notify
you at most five times a minute. No library: the server long-polls
`getUpdates` with Node's own `fetch`.

### Read aloud and dictation in the tab

For the car, or anywhere reading a wall of text is not an option. All of it
runs on models downloaded to the computer running Agent 007 (see
[Voice](#voice)): Kokoro-82M speaks, whisper.cpp hears. No audio or text goes
to a cloud service or to the browser's maker, and there is no browser
fallback: until `agent007 install --voice` has run there, the speaker and the
mic say so in one line with that command and do nothing else.

- **Read aloud**: every message from Agent007 in the thread (questions,
  `tell_owner` replies, server notices) has a speaker button. Tap it to hear
  the message; while it speaks the button is a stop square, and a second tap
  stops it. It reads plain words: markdown is dropped, links are read as
  "link", `Q51` as "question 51", `#160` as "number 160", a code block as
  "code block", and an open question ends with its choices ("Choices: Done,
  Not yet; recommended: Done"). The message goes to the server a piece at a
  time (`POST /api/voice/speak`), Kokoro makes each piece a WAV, and the page
  plays it while it fetches the next: the first piece is a short sentence, so
  the voice starts in well under a second once Kokoro is warm. The voice and
  speed are picked in the Settings window (the gear, *Voice*: *Agent007's
  voice* and *Speed*, with *Play sample*), remembered by the browser; until
  then they are `KOKORO_VOICE` and `KOKORO_SPEED` (Heart at normal speed).
- **Read new messages aloud**: the speaker button in the bar at the top of the tab ("Read aloud" beside it when the tab is wide enough), one tap on and one off, with a brief "Read aloud: on" or "Read aloud: off" to confirm (accent while on; off by
  default, remembered by the browser). While it is on and the tab is showing,
  each new message from Agent007 is spoken as it arrives, one after another,
  never over each other. Tapping the speaker while anything is being read
  stops it and turns reading off; tap again to turn it back on. Browsers let a page speak only after a tap on it: the
  switch's own tap counts, but after a reload the tab shows **Resume reading**
  (with how many messages are waiting) until you tap it once. Leaving the
  Agent007 tab (or the phone's Agent007 view) stops reading.
- **On a phone**: reading goes on while the screen is on and the Agent007 view
  is showing. With the screen locked or the browser in the background, mobile
  browsers pause or drop page audio, so it is not reliable there; for that,
  use Telegram voice notes ([Voice](#voice)), which play like any audio
  message.
- **Dictate a reply**: the mic beside the text box. Tap it, allow the
  microphone the first time, and speak: the voice detector in the page (the
  one Talk to Agent007 uses) hears each phrase end, whisper.cpp on the
  computer running Agent 007 transcribes it (`POST /api/voice/transcribe`;
  the pill says *Transcribing…* meanwhile), and it is added to the box as
  text. Nothing is sent until you tap Send, so you can check or fix it first.
  If the box says "Answers Q3", the dictated text answers Q3 exactly like
  typed text. The mic has the terminal mic's limits: it stops after a minute
  with nothing transcribed, always after 5 minutes, when the page is hidden
  and when you leave the tab; a red dot and the pulsing mic show while it
  listens. `Cmd+D` in the Agent007 tab toggles this mic. It needs HTTPS or
  localhost (see [REMOTE.md](REMOTE.md)). The terminal's mic works the same
  way, typing what it hears into the agent's prompt.

### Talk to Agent007

A hands-free conversation with the same Agent007, in the Chat view of the
Agent007 tab. Tap **Talk to Agent007**, allow the microphone, and speak: when
you have finished, what you said is sent to Agent007 as a voice turn, a short
"Got it, one sec." is said at once, Agent007's reply is spoken as
soon as it comes, and it listens again. The bar says
**Listening**, **Thinking…** (with Agent007's status line, and a spoken "Still
working on it." after 20 seconds of nothing else to say), **Speaking**, **Muted** or
**Disconnected**; **Mute** turns the mic off, **End** ends it. The thread is
the transcript: your turns show as "(voice)" bubbles, Agent007's replies as
usual.

On an iPhone the bar also has **Speaker** / **Earpiece**: where replies play
for the whole call, remembered by that browser (Speaker by default). Mute
silences the mic without closing it, so iOS no longer moves the sound between
the loudspeaker and the earpiece mid-call.

- **Pauses are yours**: a small voice detector in the browser (Silero VAD,
  served by Agent 007 itself) hears each stretch of speech end, and each is
  transcribed at once, but the turn ends only after a real pause: about
  1.2 seconds after a finished sentence or question, 1.5 seconds otherwise,
  and 2.6 seconds when the words so far stop mid-thought ("...and the", "um",
  a trailing comma). Speak again before then and it is the same turn.
- **Adding to a turn**: speak again after the turn went but before Agent007's
  reply came, and your words join that turn. While Agent007 has not been
  given it yet they are added to it, so Agent007 gets one message; once it
  has, they go as `[Owner via app, voice #b2c1d3e4, adds to #3f9a0c1e] ...`,
  and Agent007 answers both at once.
- **A fast first response**: the moment a turn ends, a short acknowledgment
  plays ("Got it, one sec.", "Okay, let me check.", ..., never the same one
  twice in a row), fetched when the conversation starts, while Agent007 works
  on the reply. The reply is spoken as soon as it comes, a piece at a time.
  The browser console logs each turn's `[talk] latency`: end of turn to the
  acknowledgment's first sound (`ackMs`), to the reply arriving
  (`billionMs`), and to its first sound (`totalMs`).
- **Agent007's voice**: replies are spoken by Kokoro-82M on the computer
  running Agent 007, in the voice and speed picked in Settings → Voice (else
  `KOKORO_VOICE` and `KOKORO_SPEED`). Kokoro is loaded when a call starts and
  kept warm; each reply goes as pieces (a short first one, so speech starts
  fast), the page plays one while it fetches the next, and the server is
  already making the next while one is fetched. Each acknowledgment is made
  once per voice and speed and kept in memory.
- **Your audio stays on this machine**: what you say is transcribed on the
  computer running Agent 007 by whisper.cpp, and the reply is spoken there by
  Kokoro; the bar says so. Set both up as in [Voice](#voice). Without either,
  tapping Talk to Agent007 says so in one line with the setup command
  (`agent007 install --voice`) and no conversation starts: there is no
  browser fallback for hearing or speaking.
- **Only its own replies are spoken**: each turn is a message of its own,
  typed into Agent007 as `[Owner via app, voice #3f9a0c1e] ...`, and Agent007
  answers it with `tell_owner` and `reply_to: "3f9a0c1e"`, which binds the
  reply to that turn even when older messages are still waiting. A `reply_to`
  that names no waiting message binds to none; without `reply_to`, a reply
  answers the oldest waiting typed or Telegram message, then the oldest voice
  turn. On Claude Code, the turn's closing text is bound to the turn the same
  way (see the hooks above), and so is a `tell_owner` bubble that becomes the
  reply: either is spoken. Only the reply bound to the turn is read out, a
  sentence or two at a time. Replies to what you typed or sent from Telegram appear in the thread
  but are not spoken; questions and terminal output never are.
  The charter asks Agent007 to keep replies to voice turns short.
- **Progress while it works**: while a turn waits for its reply, each new
  `set_status` line is spoken as a short update, its first few words with
  code, links, paths and file names left out. Nothing is said in the first
  3 seconds (a fast answer needs no filler), at most one update every
  9 seconds, never the same line twice, never while you are speaking, and
  never over a reply: when the
  answer arrives, an update still playing stops and the answer plays next.
  The detector's raised bar while Agent007 talks covers updates too, and an
  update is never treated as a reply you might be echoing.
- **Interrupting**: start talking while Agent007 speaks, or tap **Interrupt**, and it stops at once (it drops in volume the moment the
  detector hears what may be speech, and stops a few frames in); the rest of
  that reply is dropped (it is still in the thread), and what you say is
  sent as usual. A reply that comes while you are speaking, or pausing
  mid-turn, waits until your turn is sent, then plays. Stopping the voice
  never stops Agent007's work.
- **Echo**: the microphone runs with echo cancellation, the detector needs
  louder speech to interrupt while Agent007 talks, and an utterance that
  repeats six or more words of the reply that was playing, in order, is
  dropped as Agent007's own voice (the bar says so; say it again if it was
  you). A shorter repeat, like "merge PR 196 now", is yours. Speech that
  is the acknowledgment playing when you started is dropped the same way;
  the same words with nothing playing are yours.
- **Once each**: every turn carries an id, and the server sends an id to
  Agent007 once, so a retry after a dropped connection never makes a second
  message. Voice turns are always messages to Agent007, never "start the
  briefing" or "1d": a misheard word cannot act for you.
- **Limits**: the mic stops on **End**, when you leave the Agent007 tab, while
  the page is hidden (it comes back with the page), and after 10 minutes with
  no speech. A stretch of speech can be up to 5 minutes; 60 a minute.
  With user accounts on, like the chat itself, it is off. A dropped connection
  keeps the conversation: once it is back, any reply that came meanwhile is
  spoken. A server restart or update reloads the page; tap **Resume talking**
  and the same happens.

### Voice

Agent 007's voice runs only on models downloaded to the computer running it:
nothing is sent to a cloud service, nothing is fetched at runtime, and there
is no browser speech, no macOS speech command and no paid cloud voice. Two halves, both set up by
one command:

```bash
agent007 install --voice   # voice only, no service (npm start -- install --voice in a clone)
agent007 install           # the service, then asks whether to set up voice too
agent007 install --all     # both, no questions (--yes accepts the default models' downloads)
```

- **Hearing: whisper.cpp** (the terminal and text-box mics, Talk to Agent007,
  Telegram voice notes). `install --voice` installs whisper.cpp and ffmpeg
  (Homebrew on macOS; on Linux and Windows it prints the steps), asks which
  speech model, downloads it to `~/.agent-007/whisper/` after you confirm and
  sets `WHISPER_MODEL`.
- **Speaking: Kokoro-82M** (Read aloud, Talk's replies, Telegram's spoken
  messages), open weights under Apache 2.0, run through the kokoro-js package
  (transformers.js on onnxruntime-node). `install --voice` asks which model
  (full precision, about 330 MB, the faster one on Apple Silicon; or 8-bit,
  about 90 MB), shows its size, downloads it from Hugging Face at a pinned
  revision to `~/.agent-007/models/kokoro/` after you confirm, and checks
  every file against the size and sha256 Hugging Face publishes; a broken
  download is never kept. The voices ship inside kokoro-js.
- **kokoro-js is optional**: npm installs it with Agent 007 where it can, but
  a failed install of its onnxruntime-node (whose install script downloads
  CUDA binaries from GitHub on Linux x64, and fails where that download does)
  never blocks installing Agent 007: npm leaves it out, and voice then says it
  needs Kokoro's runtime. `install --voice` installs it into Agent 007's folder
  (it asks first; about 380 MB with onnxruntime) with
  `ONNXRUNTIME_NODE_INSTALL_CUDA=skip`, since Kokoro runs on the CPU runtime
  the package ships.
- **Checked at the end**: Kokoro says a test sentence and whisper.cpp
  transcribes it ("heard Kokoro say: Testing 1 2 3"), then it offers to
  restart a running server (Kokoro itself is found without a restart). Each
  step already done is skipped. `agent007 doctor` has a line for each half.
- **How Kokoro runs**: in a child process of the server, loaded on first use
  (or when a Talk call starts) and kept warm, so a piece takes a fraction of a
  second; after 10 minutes with nothing to say it is stopped and its memory
  given back. A crash there never takes the server down: the piece it cut off
  is tried once in a fresh child, and the next piece starts one anyway. Its
  phonemizer runs there too, so it never stalls the server. One piece at a
  time, a few waiting at most.
- **Which voice**: Settings → Voice picks Kokoro's voice and speed for that
  browser (Read aloud and Talk), with *Play sample*. `KOKORO_VOICE` (a voice
  id: `af_heart`, `af_bella`, `af_nicole`, `am_michael`, `am_fenrir`,
  `bf_emma`, `bm_george`, ...; default `af_heart`) and `KOKORO_SPEED` (`0.9`,
  `1`, `1.1`, `1.2`, `1.3` or `1.5`; default `1`) in `~/.agent-007/.env` are
  what Telegram speaks with and the default until a browser picks its own.
- **Until it is set up**: the mic, Talk to Agent007, Read aloud and Telegram
  voice notes each say so in one line with `agent007 install --voice`, and do
  nothing else. Telegram's spoken messages go as text, and the server log
  says once why.
- **Agent007 speaks on Telegram**: Kokoro reads the message, ffmpeg encodes it
  as OGG/Opus, and the bot sends it as a voice message with the same text as
  its caption, so links stay tappable. Links are read out as "link". The
  startup line says the voice: `Telegram: speaking with Kokoro's af_heart
  voice at 1x`.
- **You speak**: send the bot a voice note (or an audio file) and it is
  transcribed on this machine by [whisper.cpp](https://github.com/ggml-org/whisper.cpp),
  then typed into Agent007's terminal as `[Owner via Telegram, voice] <transcript>`.
  A caption you type on the note follows as `(caption: ...)`. Whisper's
  markers like `[BLANK_AUDIO]` are dropped, and a note with no words left
  gets a reply asking you to send it again. `agent007 install --voice` sets
  it up (above); or whisper.cpp by hand:

  ```bash
  brew install whisper-cpp ffmpeg
  mkdir -p ~/.agent-007/whisper
  curl -L -o ~/.agent-007/whisper/ggml-base.en.bin \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
  ```

  and in `~/.agent-007/.env`, `WHISPER_MODEL=/Users/you/.agent-007/whisper/ggml-base.en.bin`
  (a full path). `ggml-base.en` (about 150 MB) is quick and fine for English;
  `ggml-small.bin` (about 500 MB) is more accurate and multilingual. The
  server looks for `whisper-cli`, `whisper-cpp` or `main` on `PATH`;
  `WHISPER_CPP_BIN` points at one elsewhere. Until it is set up, a voice note
  gets a one-line reply saying so, and nothing reaches Agent007. Notes over 5
  minutes or 20 MB are refused, and ffmpeg or whisper.cpp running longer
  than 5 minutes is stopped (text instead, or a reply to send text).
- **When Agent007 uses voice**: `TELEGRAM_VOICE=mirror` (the default) answers in
  the mode of your last message, voice for a voice note and text for text, and
  Agent007's own new questions follow it too; text until you have sent
  anything. The mode is kept in `~/.agent-007/telegram-voice.json` across
  restarts. `always` speaks every message, `never` none. Whatever the setting,
  a message over about a minute of speech (900 characters) or one that is
  mostly links, code or paths goes as text, and voice never goes without its
  text caption.

## Order of building

1. **Agent007 itself — built.** `server/billion.js` (on/off via `AGENT007`; off, the web app draws no Agent007 tab or phone button and opens on Jobs,
   folder via `AGENT007_DIR`, first-run repo from `templates/agent007/`,
   command with first-run or resume prompt, projects-folder suggestion),
   started from `server.js` `startup()`; name reserved; rename refused;
   pinned row with a Start button when stopped; own desk top center; its
   terminal under the Agent007 tab's Terminal pill. The charter template is `charter.md` in this
   repo (copied in as `CHARTER.md`, with `owner.md` → `CLAUDE.md`) so agents
   working on Agent 007 don't load it. Verified live in an isolated server: repo created and committed,
   introduction as designed.
2. **Messaging — built.** Every agent can message Agent007 (exempt from the
   permission and owner rules as a recipient, `server/messages.js`); its
   inbox is held until it calls `agent007_ready` (a tool listed for Agent007
   only), which the charter calls at the end of the introduction and at the
   start of every cycle, so a restart needs no stored flag; a card Agent007
   posted sends it a `[Job board]` notice when it reaches Review, through
   `finish_job` (Agent007 only: another agent's terminal may be
   mid-conversation with a person), one when a worker on any card opened its
   PR, never called `finish_job` and could not be reminded in its terminal
   (its CLI exited, or a restart took it and no re-spawn is coming), and another once CI on the card's PR
   finishes on its head commit (`CI finished on … : all passed` or `failed:
   <checks>`, once per head commit and again after a re-run, from a 60s poll of Review cards that also files a
   merged or closed PR at once, `checkReviewCi` in `server/jobs.js`); workers on Agent007's cards are told they
   can ask it. Verified live: a guarded worker messaged Agent007, Agent007
   replied, the reply arrived.
3. **Board tools — built.** `add_repo` (wraps `addRepo`, `~/` allowed) and
   `close_job` (accept a no-PR card → Done; send any card back → To do with
   the note appended to its detail; a PR card is filed Done by its merge, so
   accept refuses it). Agent007 only, its own cards only, Review or To do;
   both listed only for Agent007 and checked again in the route. On a To do
   card `close_job` (accept, with a note) drops it instead: archived to
   Finished without running it, schedule or not, with the note as the card's
   reason (`archiveJob` in `server/jobs.js`, the same path as the owner's
   **Archive** button); send back is refused there. This was `retire_job`
   until it folded into `close_job`. Work due once on a date is a one-time
   card posted with `run_at`: it waits in To do until that time, then is
   dispatched like any other card. Verified live end
   to end: Agent007 added a repo, posted a no-PR card, the worker finished,
   the `[Job board]` notice woke Agent007, it read the result and accepted
   the card — Done in 41 s.
4. **Approvals — built.** Claude Code workers on Agent007's cards get a
   `--settings` with a `PermissionRequest` hook (`server/permission-hook.js`)
   that posts the request to `POST /hook/permission` with the worker's own
   agent token, read from its 0600 MCP config (not an env var: every child
   process would inherit it). `server/approvals.js` types `[Approval <id>]`
   into Agent007 and waits up to 2 minutes for `answer_permission`
   (allow / deny with a reason / owner); anything else — no Agent007, one not
   ready, silence, an error — is no decision, and the dialog goes to a
   person. Long input is typed in cut short; an allow on it goes to the
   owner until Agent007 reads the whole request with `read_approval` (up to
   20 KB; past that it stays the owner's). The same settings pre-allow `finish_job` and `send_message`, the
   two board tools the job prompt tells workers to use. Your own agents and
   cards are not hooked. Verified live: a worker in manual mode asked to
   Write outside its worktree, Agent007 allowed it, the file was written, the
   card closed.
   - Approvals fire only when a worker would show a dialog: in `auto` mode
     the classifier decides most things itself, and a user allow list (yours
     allows all `Bash`) skips the dialog entirely.
   - **Codex: built** (#98). Two `-c` flags, the hook and its trusted hash
     (see "Codex hook trust"); the hash comes from `codex app-server`
     `hooks/list` once at server start, and only if the one session-flags
     entry it reports is exactly our command, timeout and key. No codex, or
     any other answer: Codex workers keep asking the owner. Verified live on
     a scratch server with Agent007 itself on Codex and the worker in
     `manual`: Agent007 answered `owner` (the worker's own dialog appeared),
     then, briefed, `allow`, and the command ran and the card closed. A
     Codex upgraded under a running server hashes anew; its workers then
     hold the hook for review until the server restarts.

Each part is useful without the next.

**Charter upgrades — built.** Agent007's instructions have two owners, so
they are two files. `CHARTER.md` is Agent 007's (from
`templates/agent007/charter.md`): the server rewrites it on every start and
commits it on its own ("Agent 007: update the charter") when it changed, so a
new release reaches an Agent007 that already exists; the pathspec commit leaves
Agent007's uncommitted work alone. `CLAUDE.md` is the owner's (from
`templates/agent007/owner.md`, first run only): it imports `@CHARTER.md` and
holds *Owner's rules* — projects folder, escalation changes, any rule the
owner gives — which take precedence. Verified live: the import loads, the
introduction writes the owner's rules into `CLAUDE.md` only, and a simulated
older charter was replaced on restart with the owner's rules intact.

Found while verifying part 1:

- **Claude Code's folder trust dialog** appears on Agent007's first start and
  defaults to "No, exit". No flag skips it, and pre-trusting would mean
  writing `~/.claude.json`, which live Claude sessions write concurrently.
  Decided: the server answers it, for Agent007 only (its folder holds only
  what the server put there). It reads the settled screen and presses one
  key for the last cursor drawn — Down off "No", Enter on "Yes", nothing
  otherwise — because the dialog arrives in several reads and a late one can
  still show the old cursor (answering per read pressed Down twice and
  wrapped back to "No"). Verified live on a fresh folder.
  Since v0.6.2.0 the key off "No" is Ctrl-N, not Down: an arrow starts with
  ESC, and a lone ESC on that dialog is "Esc to cancel", which exits Claude
  Code. Board-dispatched Claude Code workers now get the same answer too, and
  their worktree is pre-trusted in `~/.claude.json` before the spawn, with the
  screen answer kept as the fallback for a lost write
  (`server/claude-trust.js`; `TRUST_BOARD_WORKTREES=0` keeps the dialog).
- A server started from inside a Claude Code session passes
  `CLAUDE_CODE_CHILD_SESSION` to its agents, which turns their transcript
  saving off — and `--continue` needs a transcript. Only affects a server
  launched by an agent, not one started from a terminal.

## Not borrowing from Munder Difflin

The hive (mailboxes, blackboard, git event log), the `Stop`-hook inbox loop,
semantic memory. Here each job is an isolated branch that ends in a PR; the
board already does their job.
