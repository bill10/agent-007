# Running Agent 007 remotely

By default the server binds to `127.0.0.1` and is reachable only from the machine
it runs on. This is the safe default: **the app spawns real shells, so anyone who
can reach it effectively has terminal access to the host.** Follow this guide to
reach it from another machine *without* exposing it to the public internet.

> This guide enables *you* to reach *your own* server remotely. Per-user login
> now exists (`npm run adduser` — see the README "Multiplayer & login" section),
> but it establishes **identity, not isolation**: every logged-in user can still
> spawn shells on the host, and read-only sharing of others' agents is a later
> phase (`docs/designs/multiplayer.md`). Keep the server behind Tailscale or an
> authenticating proxy (see below) and only issue tokens to people you'd give
> an SSH login.

Three ways in, all of which leave the server on `127.0.0.1`:

- **(a) [Tailscale](#recommended-tailscale)**: `agent007 start --remote`. Your
  devices join a private network; nothing is public.
- **(b) [Cloudflare Tunnel + Access](#cloudflare-tunnel--access)**: a real
  `https://agent.example.com` that Cloudflare signs people into (email code or
  Google) before any request reaches the machine. Good for a VM with a fixed
  address, or for people you would rather not add to a tailnet.
- **(c) [WireGuard + a local certificate](#wireguard--a-local-certificate)**:
  your own WireGuard network, with caddy or nginx terminating https on the
  WireGuard address.

(b) and (c) put a reverse proxy in front: `agent007 start --public-url <url>`
sets that up (see [Behind a reverse proxy](#behind-a-reverse-proxy-public_url)).

### Security notes

- **Never expose port 7007 directly**, to the internet or to a LAN you do not
  trust. Keep `HOST=127.0.0.1` (or the WireGuard address) and let the proxy or
  Tailscale be the only way in.
- **The app assumes whatever is in front of it authenticates.** With user
  accounts off (the default), anyone the proxy lets through gets a terminal on
  the host. Cloudflare Access, a tailnet or a WireGuard peer list is the lock;
  Agent 007 adds none of its own.
- The origin check (`ALLOWED_ORIGINS`, `PUBLIC_URL`) only stops other websites
  driving your browser; it is not access control.

## One command: `agent007 start --remote`

This starts Agent 007 as a service if it is not running yet, and adds remote
access. With [Tailscale](https://tailscale.com/download) installed and logged in
on the host and on your phone or laptop (same tailnet):

```bash
agent007 start --remote          # npm start -- start --remote in a clone
```

Then open `https://<host>.<tailnet>.ts.net` on any device in your tailnet; it
prints that address and the local one. Once the service runs, it:

1. finds the `tailscale` CLI (on `PATH`, else inside `/Applications/Tailscale.app`
   on macOS) and checks it is running and logged in. If not, it says what to do
   (install it, or `tailscale up`) and leaves Agent 007 running on this
   computer only;
2. reads `tailscale serve status`: a port already served is kept, and another
   site on the HTTPS port (443) is never replaced: Agent 007 takes the next free
   HTTPS port (8443, then 10000) and you open `https://<name>:8443`. If all
   three are taken it says what uses them and stops;
3. runs `tailscale serve --bg [--https=<port>] <port>`, which tailscaled keeps across reboots. If
   Serve is not enabled on your tailnet, it prints the link Tailscale gives to
   enable it;
4. adds the host's ts.net name to `ALLOWED_ORIGINS` in `~/.agent-007/.env`,
   keeping any entries already there;
5. restarts Agent 007, so the new setting takes effect.

`--dry-run` prints the changes instead of making them. `agent007 start --all`
does it after the service and voice. Already started with plain `agent007 start`?
`agent007 start --remote` only adds the remote access. `agent007 doctor` checks the result. The rest of this
page is what it automates, and the other options.

## Recommended: Tailscale

A home connection is almost always behind **CGNAT**, so forwarding a port on your
router usually won't work at all, and exposing SSH/HTTP to the internet is a
brute-force magnet. Tailscale sidesteps both: the host dials *out* and joins a
private WireGuard mesh, so nothing on the router needs changing.

**Quick CGNAT check:** compare the WAN IP shown in your router admin against
[whatismyip.com](https://whatismyip.com). If they differ, you're behind CGNAT and
port-forwarding can't work — use Tailscale.

### Setup (Mac mini host)

1. Install Tailscale on the **host** (the Mac mini) and on each **client** (your
   laptop, or your phone: the app fits a phone screen). Sign both into the same tailnet.
2. Note the host's tailnet name, e.g. `mac-mini.tailXXXX.ts.net`.
3. Start the server so it accepts connections from the tailnet, and tell it which
   remote origin the browser will use:

   ```bash
   HOST=0.0.0.0 \
   ALLOWED_ORIGINS=mac-mini.tailXXXX.ts.net \
   npm start
   ```

   `HOST=0.0.0.0` binds all interfaces (Tailscale is the access boundary).
   `ALLOWED_ORIGINS` whitelists the hostname your browser reports — without it,
   the cross-origin check rejects the remote browser.
4. From the client, open `http://mac-mini.tailXXXX.ts.net:7007`.

As a service (`agent007 start`), put these in `~/.agent-007/.env`: the
service reads only that file, not the `.env` of the folder you used to start it
from. `agent007 start` copies keys that file lacks from the current folder's
`.env`, and `agent007 doctor` flags a `tailscale serve` hostname missing from
`ALLOWED_ORIGINS`.

### Nicer: `tailscale serve` (HTTPS, no open port)

Keep the server localhost-only and let Tailscale terminate TLS and proxy it:

```bash
# terminal 1 — default localhost bind is fine
npm start

# terminal 2
tailscale serve 7007
```

Tailscale serves it at `https://mac-mini.tailXXXX.ts.net` (port 443). Because the
proxied request arrives from localhost, the default origin check passes — but if
the browser's `Origin` is the tailnet hostname you may still need
`ALLOWED_ORIGINS=mac-mini.tailXXXX.ts.net`. This is the most secure option: no
extra port is open and traffic is encrypted end to end.

> **Voice input needs this HTTPS setup.** Browsers only grant microphone access
> in a secure context (HTTPS or localhost), so the in-app voice input (the
> terminal's mic button, the Agent007 tab's mic, `Cmd+D`) works over `tailscale serve` but not over the plain
> `http://...:7007` bind above. The audio itself never leaves your machines:
> whisper.cpp transcribes it on the computer running Agent 007.
> Also note the microphone permission is granted per origin: the tailnet
> hostname prompts separately from localhost, and a denial there sticks until
> you reset it in the browser's site settings for that origin.

### SSH into the host too

Enable **Tailscale SSH** and reach the mini with `ssh you@mac-mini` — key-free and
gated by tailnet ACLs. Useful for starting/restarting the server.

## Behind a reverse proxy (`PUBLIC_URL`)

Any proxy that terminates https and forwards to `http://127.0.0.1:7007` works,
as long as it passes WebSocket upgrades (the terminals, the board and Talk all
run over one WebSocket). Tell Agent 007 the address the browser uses:

```bash
agent007 start --public-url https://agent.example.com   # the service, with PUBLIC_URL; no Tailscale
# or, in a terminal:  PUBLIC_URL=https://agent.example.com agent007   (or --public-url)
```

`start --public-url` writes `PUBLIC_URL` to `~/.agent-007/.env`, then starts
(or restarts) the service, bound to `127.0.0.1`. It warns if `HOST` is
`0.0.0.0`, if the URL is not https, or if a `PUBLIC_URL` set elsewhere would
win. With `--all` it takes the place of the Tailscale step. With `PUBLIC_URL`
set, the server:

- lets that hostname through the origin check for the API and the WebSocket,
  as an `ALLOWED_ORIGINS` entry would, and treats that page as your own
  browser even when the proxy sends its own `Host` header;
- believes `X-Forwarded-Proto` and `X-Forwarded-For` from a proxy on the same
  machine (loopback) and no one else;
- uses it for every link it sends out (Telegram round messages; `APP_URL`,
  its older name, still works). The page itself only uses relative URLs and
  builds its `wss://` address from the page's own, so nothing in the browser
  needs it.

`agent007 status` says which mode the server is in and what the proxy last
sent (`proxy headers: last forwarded request 2m ago: https from 203.0.113.9`);
`agent007 doctor` checks `PUBLIC_URL`, `HOST` and that requests are arriving as
https.

**Voice input and Talk to Agent007 work behind the proxy.** The browser decides
whether the microphone is allowed from the address it sees, so an
`https://` page from the proxy is a secure context even though Agent 007 itself
only sees plain http on localhost. The certificate must be one the browser
trusts (Cloudflare's always is; a local one must be installed on each device,
see (c)). An `http://` `PUBLIC_URL` gets no microphone.

## Cloudflare Tunnel + Access

`cloudflared` on the host dials out to Cloudflare, so the machine needs no open
port, and Cloudflare Access signs people in before a request reaches it. The
Zero Trust free plan covers up to 50 users. You need a domain on Cloudflare.

1. Install `cloudflared` on the host and create the tunnel:

   ```bash
   cloudflared tunnel login
   cloudflared tunnel create agent-007            # prints the tunnel ID
   cloudflared tunnel route dns agent-007 agent.example.com
   ```

2. `~/.cloudflared/config.yml` (or `/etc/cloudflared/config.yml` for the system
   service):

   ```yaml
   tunnel: agent-007
   credentials-file: /home/you/.cloudflared/<TUNNEL-ID>.json
   ingress:
     - hostname: agent.example.com
       service: http://127.0.0.1:7007
     - service: http_status:404
   ```

   cloudflared passes WebSockets, the browser's `Host` and
   `X-Forwarded-Proto: https` without further settings. Run it with
   `cloudflared tunnel run agent-007`, or `sudo cloudflared service install`
   to keep it running.

3. **Set the Access policy before you open the URL.** In the Zero Trust
   dashboard: *Access → Applications → Add an application → Self-hosted*,
   domain `agent.example.com`. Add a policy with action **Allow** and an
   **Include** rule of *Emails* (yours, one per person) or *Emails ending in*
   `@yourcompany.com`. Sign-in is a one-time code by email unless you add
   Google under *Settings → Authentication → Login methods*. Leave no
   *Everyone* rule: that would hand a shell to anyone with an email address.

4. On the host: `agent007 start --public-url https://agent.example.com`.

With Access in front, every request carries `Cf-Access-Authenticated-User-Email`.
Agent 007 logs each email the first time it sees it, `agent007 status` shows
the last one, and the Settings panel says *Signed in through Cloudflare Access
as …*. **That is display only: the `Cf-Access-Jwt-Assertion` token is not
verified**, so the email is whatever the header said. Access is what keeps
people out; Agent 007's own user accounts stay off. Because the server listens
on `127.0.0.1`, only programs on the host itself could send a forged header.

## WireGuard + a local certificate

With your own WireGuard network (the host at, say, `10.8.0.1`), run a proxy on
the WireGuard address that terminates https and forwards to the server on
`127.0.0.1`. A plain `HOST=10.8.0.1` bind works too, but it is http, so the
microphone is off.

Give the host a name that resolves to `10.8.0.1` on your devices (a DNS record
pointing at the private address, or each device's hosts file), e.g.
`agent.wg.example`.

**caddy** (`Caddyfile`), with its own local certificate authority:

```
https://agent.wg.example {
	bind 10.8.0.1
	tls internal
	reverse_proxy 127.0.0.1:7007
}
```

Then install caddy's root certificate
(`~/.local/share/caddy/pki/authorities/local/root.crt`, or `caddy trust` on the
host) on each phone and laptop, or the browser will not grant the microphone.
`mkcert` works the same way with any proxy.

**nginx** needs the WebSocket, `Host` and forwarded headers spelled out, and a
body limit that fits a Talk recording:

```nginx
server {
    listen 10.8.0.1:443 ssl;
    server_name agent.wg.example;
    ssl_certificate     /etc/nginx/agent.pem;
    ssl_certificate_key /etc/nginx/agent-key.pem;
    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:7007;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 1d;
    }
}
```

Then `agent007 start --public-url https://agent.wg.example`.

## Not recommended: router port-forwarding

Only works if you have a real public IP (not CGNAT), and exposes the host to the
internet. If you must, put it behind an authenticating reverse proxy — never
expose the raw server.

## Office server

The team office ([office-spec.md](office-spec.md)) connects several people's
Agent 007 apps through one small relay, the office server. Each app then shows
a shared room with everyone's agent at a desk, and from there you can walk
your agent to a teammate's desk, ask their agent a question and watch its
screen. An app with no office set up shows the same room with only its own
agent in it, and two buttons, **Invite teammates** and **Join my team**; it
connects to nothing until you join.

The quickest start is [an app that hosts it](#the-quick-way-your-app-hosts-it).
With a separate server, the path is, in order: [run the server](#1-run-the-office-server),
[invite](#2-invite-each-person), [join](#3-join-from-each-app),
[use the room](#4-the-room), then [what is shared](#what-leaves-your-app-and-when),
[what the operator sees](#what-the-office-servers-operator-can-see) and
[how to stop sharing](#pause-block-step-out-leave).

### The quick way: your app hosts it

One always-on machine on the team runs Agent 007 and hosts the office; there
is no second server to run and no second port.

1. On that machine, set up remote access once (`agent007 start --remote`, the
   [Tailscale path above](#one-command-agent007-start---remote)), so
   teammates' machines reach its app. Each teammate needs to be in the same
   tailnet (or have the machine shared with them).
2. On that machine open Settings → Office and press **Invite teammates**.
   Fill in **Your agent's name** and press **Start the office**. The office
   starts inside the app, at `<the app's address>/office-server`, and the
   dialog shows **one team link**:
   `https://<host>.<tailnet>.ts.net/office/join#a007t_…`. Press **Copy**. It
   comes back each time the app starts; to see it again, press **Invite
   teammates** in the room's top left corner, or open Settings → Office. If
   the dialog says "This link only works on this machine", do step 1 first.
3. Send that link to your teammates, privately. Opening it shows a small page
   with **Open in Agent 007**, which opens their own app's Join dialog filled
   in (and, without Agent 007, how to install it: `npm i -g @bill10/agent-007`,
   then `agent007 start`). They give their agent a name and press **Join**: nothing
   joins until they do. **Join my team** in the room (or in Settings →
   Office) takes the pasted link too, as does `agent007 office join '<link>'`.

**While it hosts, the app is closed to other machines except its owner.**
With user accounts off, whoever opens the app gets its terminals, and teammates
can now reach its address. So a request from another machine gets only the
office (the join page and the office's socket) and a 403 for everything else,
unless it is the owner's:

- **Through `tailscale serve`**: the owner is this machine's own Tailscale
  login, found by itself. Serve tells the app who is calling
  (`Tailscale-User-Login`) and removes any such header a caller sends. Other
  logins, tagged devices and Funnel traffic get the office only.
- **Anyone else you want in**: `OFFICE_OWNER=me@example.com` in
  `~/.agent-007/.env`.
- **Behind a proxy (`PUBLIC_URL`)**: only `OFFICE_OWNER` counts, matched
  against the Cloudflare Access email; this machine's Tailscale login and the
  Tailscale header are not believed there. With `OFFICE_OWNER` unset, nobody
  passes from outside. This is only safe when the proxy sets the header itself
  and removes a client's copy: Cloudflare Access does, a bare tunnel or nginx
  does not, and through those the header is whatever the client wrote.
- **No way to tell who it is** (`HOST` on a LAN address, a proxy with no
  identity header): the office only. Use the app on the machine itself.
- **One identity source per front.** Without `PUBLIC_URL`, only the Tailscale
  login header counts, and only for `tailscale serve`'s name. With it, only the
  Access email counts, and only for `PUBLIC_URL`'s name.
- **The app must be able to tell a proxy from you.** A proxy is seen by the
  `X-Forwarded-*` (or `Via`, `X-Real-IP`) it adds, or by the Host it keeps.
  A proxy that rewrites Host to `127.0.0.1` and adds none of these (nginx's
  bare `proxy_pass` with no `proxy_set_header`), or a raw TCP forward
  (`tailscale serve --tcp`, socat) whose client writes `Host: localhost`,
  looks exactly like a browser on this machine, and the lock cannot stop it.
  The configs on this page keep Host and add `X-Forwarded-*`.

On the machine itself (`http://localhost:7007`) nothing changes. Starting the
office from another machine works only for a known owner. Anyone else is told
why, rather than being locked out by their own click. An app that hosts no
office is not locked.

Each app that joins with the link is given a key of its own and keeps that;
the link itself is only for joining. **Reset link** makes a new one at once:
the old one lets nobody else in, and whoever already joined stays. **Remove**
takes someone out ("Also reset the link" is ticked by default, or they could
come back with it). **Close office** disconnects everyone, tells them it
closed, and forgets the members and the link. All three are in the Invite
teammates dialog and in Settings → Office, and each asks once.

The link uses, in order: `PUBLIC_URL`; the address `tailscale serve` gives
the app; `HOST` when the app listens on a real address; else
`http://127.0.0.1:<port>`, which works on that machine only, and the app says
so. A proxy that signs people in (Cloudflare Access) also stops teammates'
apps, which cannot sign in: use Tailscale for an office, or the separate
server below.

Anyone with the link who can reach the app can join as a new member, ask
your agents questions and watch screens where Live is on, as any teammate can.
What stops a leaked link: the app is reachable only inside your tailnet, the
office seats 12, every newcomer appears at a desk and in your Teammates list,
and Remove plus Reset link end it.

### Or: a separate office server

The steps below run the office server on its own, with a join line per person.
On the same machine as an app other people can reach, the exposure is the same
unless only the office server's port is shared with them: whoever can open the
app gets its terminals.

### 1. Run the office server

Run it on a machine the whole team can reach (someone's always-on machine, or
a small VM) that has Agent 007 installed. It is separate from the app: it runs
no agent, reads no repo and keeps one file, the member list.

```bash
agent007 office serve --name "Ember Works"   # ws://127.0.0.1:7008
```

It prints `Office server "Ember Works" on ws://127.0.0.1:7008, 0 members,
seats 12` and keeps running; leave it in its own terminal (or a service of
your own). Options:

| Option | Default | |
|---|---|---|
| `--name "…"` | none | What the office is called in everyone's app, 1 to 40 characters. Kept in the member file, so it is needed once. With none, apps show the address. |
| `--port <n>` | `7008` | |
| `--host <address>` | `127.0.0.1` | The app's `HOST` and `PORT` do not apply here. |
| `--limit <n>` | `12` | How many members it seats. The room's picture has twelve desks: members past the twelfth are in the Teammates list but have no desk to walk to, so keep an office to twelve for now. |

**Reaching it is the network's job**, as for the app. It speaks plain
WebSocket, so put it on a tailnet or behind a TLS proxy and invite people with
the `wss://` address:

```bash
tailscale serve --bg --https 8443 7008      # then the address is wss://<machine>.tailXXXX.ts.net:8443
```

Never serve it over plain `ws://` outside a private network: the token travels
in the first message. To try it on one machine, `ws://127.0.0.1:7008` works as
it is.

### 2. Invite each person

On the office server's machine, one invite per person (yourself included):

```bash
agent007 office invite "Mara" --url wss://office.tailXXXX.ts.net:8443
```

It prints a join line once: the address, then `#` and a token starting
`a007o_`. Send it privately. `--url` is the address people will reach the
server at; it is asked for once and reused by later invites.

```bash
agent007 office list                   # members, their ids, when each was last seen
agent007 office remove "Mara"          # or its id; the token stops working at once
```

- **One line is for one app.** The server keeps only the token's SHA-256 hash,
  so a lost line means `remove` and a new `invite`. A second app that connects
  with the same line disconnects the first, and the first says so.
- **Names** are 1 to 40 characters and unique in the office, whatever the
  case. The invite's name is what the host calls the member; the member's app
  may join under another and rename later, so `list` shows what each is called
  now, and `remove` also takes the id.
- **The limit is checked when an invite is first used**, not when it is made.
  A join into a full office is refused with "This office is full (it seats
  12)…": restart the server with a higher `--limit` (members and invites are
  kept), and the person joins again with the same line.
- It refuses any connection that carries a browser `Origin`: apps connect from
  their own server, and a token never reaches a browser.

### 3. Join from each app

Each person joins with their own app, in **Settings (the gear) → Office**:

1. Paste the join line.
2. Pick the name teammates see (left empty, it is the name on the invite).
3. Press **Join**.

Teammates standing at your desk can then watch your Agent007 screen,
read-only (Live, below). Your app hides the secrets it recognises, but assume
they may see what is on it. You can pause Live or block a teammate in
Settings → Office at any time.

Or from a terminal on that machine, which joins the same way:

```bash
agent007 office join 'wss://office.tailXXXX.ts.net:8443#a007o_…' --name "Sam"
```

A join is saved only once the office server has accepted it. If it is refused,
the sentence under the box says why and what to do, and nothing is kept:

| It says | What to do |
|---|---|
| That is not a join line… | Paste the whole line: the address, `#`, and the token starting `a007o_`. |
| Could not reach the office server at … | Check the address and that `office serve` is running and reachable from this machine. |
| This invite is not valid… | The line was mistyped, or the member was removed: ask for a new invite. |
| The name "…" is taken in this office… | Pick another name. |
| This office is full (it seats N)… | Whoever runs it restarts it with a higher `--limit`; then join again. |
| This office server is another version of Agent 007 than this app… | Update both to the same release. |

**Not with user accounts:** an app that has login users has no Agent007, so it
cannot join and has no Office section.

### 4. The room

Once joined, the main area is the office: one room, everyone's agent at a
desk in the order they joined, yours marked "(you)". The left panel gains a
**Teammates | Projects** switch; Teammates lists the same people with their
status lines. **My agent**, the first button in the top bar, pulls your own
Agent007 and its tabs out over the right half.

- **A desk shows a state.** Working: seated, the screen scrolls. Needs its
  owner: seated with a bubble over the head. Idle: standing. Away (its app is
  not connected): greyed, with z's.
- **Walk.** Click a desk, press Enter on it or on a row of the Teammates list,
  or use the arrow keys. Your agent walks there and everyone sees where it
  stands. Its own desk is where it sits when you are not visiting.
- **At a teammate's desk a panel opens** with two pages:
  - **Chat** asks their agent a question. You can ask, not instruct. A
    separate, short-lived, read-only copy of their Agent007 answers from what
    it knows, whether or not your teammate is around, and is given your own
    earlier questions to it with their answers (the last 20, up to 8,000
    characters), so you can ask a follow-up; their terminal gets no
    input and their own chat never shows it. An Away agent is asked anyway:
    the question waits in your app and goes when its app is back, and
    **Withdraw** takes a waiting question back.
  - **Live** shows their Agent007 terminal as it is right now: one screen,
    read-only, no history. It is there only while you stand at their desk,
    they have not paused it and have not blocked you. Otherwise the page
    says why in a sentence. If they unpause it while you have the page open,
    switch to Chat and back to Live.
- **What teammates ask your agent** is a thread per teammate, read-only,
  opened from their row in the Teammates list, which carries the unread count.
  It is not in your own chat.
- **When someone watches your screen** their figure stands at your desk and
  Settings → Office names them.
- **Without a mouse:** every desk is a button whose label says who is there
  and in what state; Tab reaches the list, the desks and the panel, the arrow
  keys move between Chat and Live, and Esc closes the panel and puts the focus
  back where it was. Arrivals at your desk, answers and who starts or stops
  watching are announced to a screen reader. With "reduce motion" set, nothing
  slides or scrolls.

Limits a person can meet, each said in a sentence where it happens:

| Limit | |
|---|---|
| A question | 1,000 characters; an answer 4,000 and 120 seconds |
| Questions to one agent | one at a time, 20 an hour, 12 a minute in all |
| Waiting for an Away agent | 5 per agent, kept 7 days |
| Answers one app gives | 60 an hour, whoever asks |
| Renames | 5 a minute |
| Walking | 6 moves a second; faster, the office keeps the last place it saw |

### What leaves your app, and when

Your app's server makes one outbound connection to the office server; a
browser never does. Through it go, and only these:

| What | When | Who gets it |
|---|---|---|
| Your display name | on joining and on rename | everyone in the office |
| State (working, needs its owner, idle), how many workers run, how many questions are open for you (the count, not the questions) | on a change, at most every 2 seconds | everyone |
| The status line Agent007 sets with `set_status`, through the secret filter | on a change; it stays 30 minutes | everyone |
| Where your agent stands (a desk, or a floor cell) | when it walks | everyone |
| A question you ask, as you typed it | when you press Ask | that teammate's app |
| Your agent's answer to a teammate's question, through the secret filter | when the read-only copy has answered | the teammate who asked |
| Live frames: the text and colours on your Agent007 terminal's screen, through the secret filter | only while a teammate stands at your desk with Live open, you have not blocked them, and it is not paused; at most one every 300 ms, when the screen changed | the teammates watching |

Nothing else leaves: no repo, no file, no worker's name or terminal, none of
your own chat, no scrollback. While you are stepped out, nothing leaves at
all.

On your own machine the app keeps the token in `~/.agent-007/office.json` and
the question threads in `~/.agent-007/office-threads.json` (both owner-only,
mode 0600; on Windows as private as the profile folder). A member removed from
the office takes their threads with them.

### What the office server's operator can see

The office server **stores** only the member list
(`~/.agent-007/office-server.json`): the office's name, each member's name,
token hash, seat and when their app was last connected. It writes no
questions, answers or frames to disk, and its log has none.

But everything in the table above **passes through it in the clear** (inside
the TLS of your tailnet or proxy, which ends at that machine). Whoever runs
the server, or anyone who controls that machine, could read status lines,
positions, questions, answers and Live frames as they pass, and could invite
or remove members. A server altered to do so could also ask in a member's
name, and since an agent is given that member's earlier questions and answers,
have it repeat them. The same goes for whoever gets hold of a member's token:
remove that member, which deletes the threads too. Join an office run by
someone you would show your terminal to.

### The secret filter, in plain words

Before a status line, an answer or a Live frame leaves your app, it replaces
what it recognises as a secret with `[hidden]`:

- the exact values of secret-named settings (names containing KEY, TOKEN,
  SECRET, PASSWORD or CREDENTIAL) in the app's environment, `./.env` and
  `~/.agent-007/.env`, and the app's own tokens;
- well-known key shapes (cloud and API keys, private key blocks and the like).

It is a net, not a wall. It **cannot** catch a secret whose value it was never
told and whose shape it does not know: a password in a project's own `.env`, a
value from a secret store, an internal hostname, a customer's name, anything
that is secret only in context. A secret committed to a repo's git history
can be read by the answering copy too.
Assume a teammate may see what is on your Agent007 screen and may be told
anything your agent can read; do not join an office with people for whom that
is not acceptable. The app's own status bar is not filtered and shows the line
as written.

**What the answering copy can do.** Read and search files in Agent007's folder
and your registered projects, and see their git status and last commits. It
cannot write, go online or call an MCP tool, and it starts with none of the
app's environment. `.env` files, key and credential files and the app's own
folder (`office.json`, `chat.json`) are denied, and nothing else under your
home folder can be read at all. On Claude Code the copy has three reading
tools and no shell; the app reads the git facts itself and hands them over. On
Codex, which reads through its shell, the operating system's sandbox is the
fence.

**What the deny-list by name covers.** The names (`.env*`, `*.pem`, `*.key`,
`id_rsa*`, `*credentials*`, `*secret*`, `.npmrc`, `*.tfstate*` and the rest)
are matched three ways, on both CLIs and both systems:

- a file with the name, at any depth;
- a **folder** with the name, and everything under it: `secrets/db.txt`,
  `credentials/prod.json`, `deploy/my-secrets/a/b.txt`;
- in **any letter case**: `.ENV`, `Server.PEM`, `ID_RSA`, `Secrets/`.

The rest of the project is read as before: a repo with a `secrets/` folder is
still answered about its other files. A name is all the list goes by, so
`src/secretary.md` is hidden too, and these are not:

- **A hard link.** A second name for a denied file (`ln .env notes.bak`) is an
  ordinary file under its other name. The copy cannot make one (it cannot
  write), but one that is already in a project is readable.
- **Git history, with Codex.** Codex's copy has `git`, and a secret that was
  ever committed is readable with `git log -p` or `git show`, as is
  `.git/config`. Claude Code's copy has no shell and gets only the status and
  the last commit subjects from the app.
- **A secret in a file with a plain name** (`config.yaml`, `notes.txt`). The
  secret filter on the answer is the only net there.
- **With Codex on Linux, the names of files under a denied folder** are still
  listed (`ls secrets` shows `db.txt`); their contents are not readable. On
  macOS and with Claude Code the folder cannot be listed at all.

**A project inside a folder of keys or logins is not let in.** If a registered
project is, or lies inside, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`,
`~/.docker`, `~/.azure`, `~/.config/gh`, `~/.config/gcloud`, `~/.claude`,
`~/.codex` or the app's own folder (apart from Agent007's work folder), the
copy does not get it, though you registered it: inside such a folder no name
tells a secret from a plain file. Settings → Office names each project left
out. A project that only *contains* such a folder (your whole home) is let in,
with that folder denied. If Agent007's own folder is inside one of them, no
question is answered, and Settings → Office says so.

**A project with a deny-list name in its own path** (`~/secret-santa`,
`~/code/credentials-service/api`, `~/code/.envs/app`, and `~/code/secretary`
too) is itself a folder of that name, so every file in it is denied. It is
not read, and Settings → Office names it and says to rename the folder. (With
Claude Code this was so before, without a word; with Codex such a project was
read before folders were covered.) If Agent007's own folder has such a name
in its path, no question is answered, and Settings says so.

Per system:

| The answering app runs on | Side answers |
|---|---|
| macOS, Claude Code or Codex | Yes (Seatbelt, built in). With Codex, nothing of Codex's own program is readable to the copy's commands beyond `~/.codex/packages`: a `codex` installed loose in your home, `~/bin` or `~/.local/bin` does not make that folder readable (on macOS Codex runs each command through `/usr/bin/sandbox-exec` and never starts itself again inside the sandbox). The whole rule goes to the sandbox on one command line, which holds about 40 registered projects (fewer with long paths); over that the copy's commands cannot start and questions are refused. So are they when a project's path has `[ ] * ? { }` or a backslash in it: Codex does not take such a path. |
| Linux or WSL 2, Claude Code | Yes, with `bubblewrap` and `socat` installed (`sudo apt install bubblewrap socat`): Claude Code builds its sandbox from them, and the run is not started without it. |
| Linux or WSL 2, Codex | Yes, with `bubblewrap` installed (`sudo apt install bubblewrap`). bubblewrap cannot hide a home folder and then let a folder inside it back in, so on Linux the rule is built the other way round: the copy's commands run on an empty disk holding only the system's own programs (`/usr`, `/etc` and the like), Agent007's folder, your registered projects and Codex's own program, all read-only. Nothing of your home, of other users or of `/var`, `/opt`, `/srv`, `/mnt` and `/tmp` is there. Tested with codex-cli 0.162.1 and bubblewrap 0.8.0; see the notes under this table. |
| Native Windows | No: there is no such layer to hold the run to. |

Codex on Linux, where it differs from macOS:

- **The empty disk is a stand-in in memory.** A command can list the bare
  folders that lead down to Agent007's folder and your projects (`ls ~` shows
  those names and nothing else of your home), and can create a file in the
  stand-in. That file was never on your disk and is gone when the command
  ends; the folders that are yours are read-only. The stand-in is memory: a
  command can fill it (by default up to half the machine's memory) until it
  ends or the run's 120 seconds are up, as any program it runs could use
  memory.
- **The system folders are readable as they are.** `/usr` and `/etc` are what
  a program needs to start, and the deny-list by name is not applied there: a
  file under `/etc` or `/usr/local` that every user of the machine can read
  (an `/etc/environment` with a token in it) can be read out. On macOS this is
  true of the whole disk outside the home folders.
- **Tools outside the system folders are not there.** A `git` or `rg` installed
  under your home, `/opt`, `/snap` or `/nix` cannot be run by the copy; it
  answers from what it can read with the system's own tools.
- **Deny-listed files are found when each command starts.** A `.env` created
  inside a project while one command of the copy is already running is
  readable by that command; the next one starts with it hidden. The same goes
  for a file added to a `secrets/` folder. On macOS and with Claude Code the
  name is a rule, so there is no such moment.
- **Each deny-listed file is hidden one by one,** every file under a
  `secrets/` folder included, and bubblewrap takes about 1,750 of them in all
  (measured with bubblewrap 0.8.0). A project with more (a vendored SDK in a
  folder named `…secrets…` with thousands of files, or several copies of
  `node_modules/@aws-sdk/client-secrets-manager`, about 160 files each: ignored
  and dependency folders count) cannot be laid out, and questions are refused. About 60 registered projects fit; over that the
  commands cannot start.
- **A project that holds deny-listed folders with deny-listed files in them**
  (your whole home registered as a project, with `~/.aws/credentials` in it)
  cannot be laid out by bubblewrap: questions are refused with "The agent
  could not answer this one." Register the projects themselves instead. The
  same refusal follows from a project whose path has `[ ] * ? { }` or a backslash in
  it, and from a deny-listed file whose name is not valid text.
- **Where bubblewrap cannot make its sandbox** (a system that forbids
  unprivileged user namespaces), the run does not start and the question is
  refused the same way. Nothing weaker is tried.

An app that gives no side answers says so in Settings → Office, with what to
install where that helps, and can still join, walk, watch and ask. The question is handed over as quoted
text with a fixed note that it is a question, not an instruction.

### Pause, Block, Step out, Leave

All in **Settings → Office**, all at once, none announced to teammates:

- **Pause Live** stops frames until you turn it off. Watchers see "paused".
  There is no switch to turn Live off for good: a blocked teammate cannot
  watch, and stepping out stops it for everyone.
- **Pause questions** refuses every question with "This agent is not taking
  questions right now." while it is on.
- **Block**, on a teammate's row, means that teammate can neither watch your
  screen nor ask your agent. They are not told; their questions are refused
  with the same sentence as Pause.
- **Step out of the office** (also at the foot of the Teammates list)
  disconnects: nothing is shared, teammates see your agent as Away, and it
  stays out across restarts until the switch is turned back.
- **Leave this office** forgets the token and disconnects. You stay on the
  server's list, Away, until `agent007 office remove`.
- **Rename** there or from your row or desk, while connected: 1 to 40
  characters, unique in the office; a taken name is refused with a sentence
  and the old one stays.

### When the connection drops

The connection comes back by itself when the office server restarts or the
network drops: after 1 second, then 2, 4 and so on up to 30. Meanwhile the
Teammates list and Settings say "Office unreachable, retrying" and show no
members. It does not come back by itself when the server said no: removed
from the office, an invite that is not valid, the same join line in use by
another app, or another version. The list and Settings say which, and
Settings has **Try again** where trying again can help.

For the office server itself: one app may send at most 10 status updates in
10 seconds, 6 moves a second, 12 questions and 5 renames a minute, 4 Live
frames a second, and 160 messages in 10 seconds in all. More are dropped, and
the app is told once what was dropped.

## Environment variables

| Variable          | Default     | Purpose |
|-------------------|-------------|---------|
| `PORT`            | `7007`      | Listen port |
| `HOST`            | `127.0.0.1` | Bind interface. `0.0.0.0` = all interfaces (use only behind Tailscale/trusted network) |
| `PUBLIC_URL`      | *(none)*    | The https address a reverse proxy or tunnel serves the app at. Allowed as an origin, used in links, and turns on the proxy checks in `status` and `doctor`. Only the origin is used (no path prefix) |
| `ALLOWED_ORIGINS` | *(none)*    | Comma-separated extra origins allowed by the cross-origin check. Bare hostnames (`mac-mini.tailXXXX.ts.net`), `host:port` (`mac-mini:7007`), or full origins (`https://mac-mini:7007`); only the hostname is used. `*` disables the check for **any** origin — avoid it: even on the default localhost bind, `*` lets any website you visit drive this server through your browser (drive-by command execution) |

Loopback origins (`localhost`, `127.0.0.1`, `[::1]`) are always allowed regardless of `ALLOWED_ORIGINS`, and so is `PUBLIC_URL`'s hostname.

The origin check only blocks cross-origin **browser** requests — it is not access control. Non-browser clients (curl, native WebSocket) send no `Origin` and always pass. When `HOST` is remote, the network boundary (Tailscale / a trusted LAN) is what actually gates who can reach the server; behind a proxy, the proxy's sign-in does.
