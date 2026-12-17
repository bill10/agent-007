# The team office: design spec

Status: built, cards 1 to 9 of section 9. This document is the design as it
was approved, brought in line with what shipped: where the two differ, a
paragraph marked **As built** says how. How to run and use an office is in
[REMOTE.md](REMOTE.md#office-server); the look is in
[DESIGN.md](../DESIGN.md#the-team-office). The mockup is
[`docs/office-mockup/index.html`](office-mockup/index.html) (open the file in a
browser, no server needed); screenshots are in
[`docs/screenshots/office-mockup/`](screenshots/office-mockup/).

## 1. What it is

A small team each runs their own Agent 007 app. An **office server** connects
those apps. Each app has one agent in the office: its Agent007, under a display
name the owner picks. The office is a pixel room where a glance shows who is
doing what, and where you can walk to a teammate's desk to ask their agent a
question or watch its screen.

It is private: self-hosted, invite-only, one token per app. It is never public.

Three rules hold everywhere in this design:

1. **Not connected means no office traffic.** An app with no office opens no
   connection and sends nothing anywhere. It shows the solo room (3.11): its
   own Agent007 at the one desk, drawn from the app's own status, with the two
   ways in. An app with user accounts on has no Agent007 and no office, so it
   is today's app in every pixel.
2. **Nobody operates another person's agent.** The office protocol has no
   message that types into an agent, starts work or changes a file. A visitor
   can ask a question and look at a screen. That is all.
3. **The owner sees everything asked of their agent**, and can leave at once
   with one switch.

An agent answers whether or not its owner is around. That is a main use of the
office, so there is no "owner is away" mark anywhere.

## 2. Words

| Word | Meaning |
|---|---|
| App | One person's Agent 007 install (server plus browser pages) |
| Office server | The small relay the apps connect to |
| Member | One app in the office: its Agent007 under a display name |
| Host / visitor | The member whose desk it is / the member who walked there |
| Side answer | A separate read-only run that answers a visitor's question |
| Thread | The questions one member asked one agent, with its answers. One per (asker, agent) pair |
| Away | A member whose app is not connected to the office (a closed laptop). The only state the office adds |
| Live | Working name for the read-only page showing a teammate's Agent007 screen (open question 1) |

## 3. Screens and states

### 3.1 Layout when connected

![The office](screenshots/office-mockup/desktop-office.jpg)

- **The top bar stays** exactly where it is: logo, Job Board, + Agent, + Job,
  settings. While connected to an office it gains one button, "My Agent",
  first in the row, to the left of Job Board (section 3.5).
- **The room starts directly under the top bar** and takes the full height: 852px
  of a 1440×900 window. Its look is section 3.1a.
- **The tab row is not in the room.** The 152px row of the owner's own agents
  over the skyline belongs to the terminal panel: it is the top of the owner's
  own pull-out panel (section 3.5) and shows nowhere else.
- **The left panel** holds both Teammates and Projects, with a switch between
  them, and can be hidden as today (section 3.4).
- **The owner's own pages** (the tab row, Agent007's Chat, Briefing and
  Terminal, a worker's terminal) are in the panel that pulls out from the
  right (section 3.5).

### 3.1a The room's look

![Concept and build, side by side](screenshots/office-mockup/side-by-side.jpg)

*Left: the concept the owner picked. Right: the mockup at 1440×900.*

The room is the concept the owner picked
([concept C](screenshots/office-mockup/concepts/concept-c.jpg)): bright, modern
and relaxed, drawn in a 3/4 view from the front of the room towards the back
wall. Its art is generated and **used at the size it was drawn**, not shrunk to
a small sprite grid (section 5).

**One picture, with sprites over it.**

- **The room picture** (1536×1320) is the empty room as one piece: the pale
  back wall, flat from edge to edge, one wide band of windows, low bookshelves
  with trailing plants under the windows at both ends, a tall plant beside each,
  the light oak floor, and in the middle of the low wall along the bottom edge
  the **glass-walled meeting room** with a tall plant each side of the glass. The meeting room's double door is in its top
  wall, facing the desks; its bottom wall is low, plain glass, and its table with
  four chairs stands in the middle with nothing in front of it. Shadows are part of the picture.
- **A lounge in each bottom corner of the window** (`lounge.png`, the right one
  mirrored), however wide the window is: a grey and teal L-shaped sofa, a low wood coffee table and
  a teal pouf on a round cream rug.
- **Over it, as separate sprites** at the same scale and camera: the desks,
  their chairs, the planters between desks, a small rug under my own chair,
  and the people.
- **The sky in the windows** is a third layer behind the window frame, so it
  can change: four generated skylines, one for each phase the header skyline
  keeps (`public/modules/skyline.js`: dawn, day, evening, night), swapped when
  the header's phase changes. **Night stays bright:** a lit navy sky with stars
  and a glowing city, as in the concept, never near black.

**Units.** Positions are in the picture's own pixels, written "u". A standing
person is about 70u wide and 108u tall; a desk is 202u wide.

**Scale.** The whole room (picture and sprites together) is drawn at one scale
that is **78% of what would cover the room area** with a 3:2 picture (the larger
of width ÷ 1536 and height ÷ 1024): covering it, everything was too big
(owner). The room is 1158u deep, and where that would not fit the height at this
scale it is drawn just small enough to fit, so its bottom edge is in view. In a small window the scale stops at 0.55, where names still fit
their desks. Where the area is deeper than the room, **the aisle between the
desks and the lounges is drawn longer** (up to 155u; `room.jpg` holds 162u of
floor for it), so the lounges and the meeting room stand against the window's
bottom edge (owner) and the desks stay where they are. That is only how it is
drawn: positions are the same on every screen, and a person in the open aisle is
drawn as far down the longer aisle as they are down the 1158u one (`drawnY`).
Where the picture is narrower than the area it is centred, and the same floor and
wall go on beside it to both edges (`surround.jpg`, 500u a side, repeated
sideways; an area wider than about 3 to 1 is drawn larger and scrolls down).
**The lounges stand at the outer end of that extra floor, in the window's bottom
corners** (owner); nothing else is on it. Every screen still has the same room:
in it a lounge is at the picture's own corner, and from the aisle down the floor
between a lounge and the planter beside the meeting room (x 345 to 392, and the
same from the right) is drawn that much wider, so a person beside a lounge is
beside it on every screen (`drawnX`). At the desks nothing moves, and nobody
walks on the extra floor beside them.

| Window | Room area | Scale | What does not fit |
|---|---|---|---|
| 1440×900, left panel open | 1220×852 | 0.65 | Nothing |
| 1440×900, left panel hidden | 1440×852 | 0.73 | Nothing |
| 1920×1080, left panel open | 1700×1032 | 0.86 | Nothing |
| 1920×1080, left panel hidden | 1920×1032 | 0.89 (to fit the height) | Nothing |
| 1280×720, left panel open | 1060×672 | 0.55 | Nothing |
| 1366×768 laptop, browser bars on, left panel hidden | 1366×577 | 0.55 | Scrolls down 60px |
| Phone, 390 wide | 390×about 700 | 0.55 | Scrolls sideways |

- What does not fit **scrolls** (drag, wheel or touch), and the view follows my
  agent: it moves only as far as needed to keep my agent, or the desk I am at,
  clear of the edges. At rest the room is centred.
- The scale is not a whole number. The art is drawn with soft, generated
  "pixels" about 3u wide, not on a strict grid, so it is scaled smoothly; only
  the screens (drawn in code) keep hard pixels.
- **Desks**, top to bottom: the window wall; then **two rows of desks on the
  open floor, every one facing the wall** (section 3.2); then the lounges and
  the meeting room.
  - The desks **spread out**: 170u between two desks, or as much as fits a row
    of 1312u, which leaves a lane to walk at each end. Up to six members sit
    three across, seven and eight four across (168u), nine and ten five across
    (75u), each with **a planter between desks**.
  - Eleven and twelve sit **six across**, 20u apart, with no planters. From
    four across, the outer monitors stand in front of the bookshelves.
  - A clear aisle, 100u deep or more (above), runs from wall to wall between the last desk row
    and the lounges.
  - One to three members are one row. Twelve is the room's limit and the office's default limit (section 6.3).

  ![Twelve members](screenshots/office-mockup/desktop-twelve.jpg)
- The meeting room and the lounges are furniture: nobody is sent to sit there,
  and they block walking as desks do (section 4).
- **Not there:** job boards or whiteboards. This room is not about the job
  board.
- **Labels** are dark plates with light text, so they read on the light floor:
  names, the rename pencil, the gold worker dots. They are text, not art, and
  are not scaled: 11px at every size.
- **Both themes:** the room is a scene and keeps its colours in the dark and
  the light theme; only the sky in the windows changes. The panels around it
  follow the theme ([light theme, day sky](screenshots/office-mockup/desktop-day-light.jpg)).

### 3.2 Desks

One desk per member, in the order they joined, row by row, the same on every
member's screen: a position is a place in the picture, so the picture has to
be one room for everyone (as built in card 5; the mockup put the viewer's own
desk first). My desk is the one with the rug and "(you)", the view opens on
it, and my row stays first in the Teammates list. **Every desk faces up, away from us, so its monitor faces the room.**
Nobody sits behind a desk facing the viewer: a working agent sits with its back
to us; waiting or idle, it turns its chair round in front of the desk, its head
under the monitor. The screen is the status display.

A station is 202u wide and 184u deep, back to front: the desk (an open oak
top, a large monitor near its far edge, a drawer unit under the right side),
the agent seen from behind, and the chair's back over the agent. One desk sprite serves every state; the screen's content
is drawn in code on its monitor, as `public/modules/stations.js` draws the tab
row's monitor today. The screen is 81u by 39u: 67×32px at 1440×900. The "…"
bubble sits over the waiting agent's head, just under the monitor; the z's sit
at the monitor's top right corner. The name label is
under the chair. The two rows are 244u apart, so a label never reaches the
monitors of the row below.

There is no mat. **My own desk** is marked as the concept would: a small round
rug under my chair and a thin gold line round the desk. A hovered desk, and the
desk I am visiting, glow lightly.

Only Agent007 has a desk. A member's workers are not drawn. Their count shows as
small gold squares after the name (up to 5) and as "3 workers" in the list.

A desk shows the agent's state exactly as the tab row does today (`stationPose`
and the station drawing in `public/modules/stations.js`). Nothing is written
over a head.

| Member is | Pose | Screen |
|---|---|---|
| Working | Seated, facing its computer, still. The agent does not move; the only motion is on the screen | Code lines, scrolling |
| Waiting on its owner | Seated on its chair where it works, the chair turned round to face the room (the seat sheet's front view), still, with a "…" bubble over its head (under the monitor, so it covers neither the prompt, nor the name label of the row above, nor the hover status bubble) | Two lines and a prompt with a blinking cursor |
| Idle | Seated on its turned chair, resting on a direction of its own: any of the seat sheet's seven other than the front (back to the room facing its desk, the back and front three-quarters, the sides), drawn at random when it goes idle and kept while it stays idle, and none of its neighbours' (either side, in front, behind) while there is a choice. Now and then it spins its chair round to a new direction (below). Its dark screen and still plate tell it from working even with its back to us; the front view is waiting's alone, so a waiting agent is the one looking straight at us | Dark, one drifting dot |
| **Away** (new) | Seated with its back to us; desk, chair and agent dimmed to grey; small z's by the monitor | Off |

Turned round (waiting and idle), the agent and its chair are one sprite
(`seat_N.png`), its castors where the working chair's are and its head under
the monitor, so the screen stays in view. The plain chair under it shows only
while the agent has walked off.

**The idle spin.** Each idle desk waits a time of its own (the first within
1 to 15 s, then 3 to 20 s after each spin), then turns its chair clockwise
through the sheet's directions (passing the front on the way) to a new
resting direction (not the one it left, never the front, nor a neighbour's
while there is a choice), at 1.5 to 4 s a whole turn,
slow to medium, drawn at random each time. A turn of under three cells goes a
whole turn more, and so does about one spin in three, so it always reads as a
spin. The idle desks of a room never turn together. The turn is a CSS
`steps()` animation of the sprite from the old rest to the new; the new one is
set under it, so the end shows no jump. One timer for the room starts the next
one due. No spinning while the tab is hidden or the room is not on screen
(each desk draws a new wait on coming back), nor with reduced motion: the
agent sits still on its own resting direction. Only idle spins: waiting holds
still, straight at us, the one look that wants its owner.

**Away is the one new state.** It shows only when the member's app is not
connected to the office: a closed laptop, no network, or stepped out. The agent
is still at its desk, never an empty chair, and a question sent to it waits
(section 3.7). Away has no red X: the tab row's X means "this agent ended", and
a closed laptop is not an error.

There is no mark for "the owner is away". While the app is connected the agent
answers, whoever is or is not at the keyboard.

An agent that is visiting leaves its chair empty with the screen as its state
says: it has one body, and it is standing at the other desk. If its app
disconnects while visiting, it is shown back at its own desk, Away.

The owner's own desk has the rug and the gold line, and the name
"Sam (you)". Clicking that name label renames in place (section 6.3); it does
not walk.

### 3.3 The status line

The status line is never drawn over a head. It shows in three places: next to
the name in the Teammates list, in a bubble when a desk is hovered or has
keyboard focus, and in the panel's bar at the desk. All three show the full
line, up to 140 characters, wrapped (the hover bubble shows two lines at
most, so it never covers the label of the desk above).

- **Source 1: the agent.** The existing `set_status` line (140 characters at
  most, gone after 30 minutes), unchanged.
- **Source 2: the fallback.** With no agent line, the office server writes one
  from the facts the app sent, first match wins:
  1. not connected: "Away since 18:40. Questions wait until its app is back."
  2. open questions for the owner: "Needs its owner: 2 questions"
  3. workers running: "3 workers running"
  4. working: "Working"
  5. otherwise: "Idle"

  A fallback line is drawn dimmer than an agent's own line.
- The hover bubble adds one small line under the status: "Set by the agent 4
  min ago · 3 workers running".
- A dot before the text carries the state colour (the existing `--state-*`
  tokens); Away is a hollow ring.

Today the status line is cleared when the agent's turn ends. For the office the
last line should stay until its 30 minutes are up (open question 4).

### 3.4 The left panel: Teammates and Projects

The left panel, 220px, holds both. Its header is a two-way switch:
**Teammates | Projects**. Projects is the panel as it is today, untouched, so
file diffs open as they do now. The choice is remembered per browser, and Cmd+E
still hides the panel. A diff opens as a drawer at the left of the main area;
while it is open it covers the room, and closing it brings the room back. Below
900px the left panel starts hidden; its reopen strip stays (section 3.4).

Teammates:

- A line with the office name, a connection dot and "5 of 6 in".
- One row per member, own row first: state dot, name, then "3 workers" or "at
  your desk", then the full status line. Away rows are dim.
- **Clicking the row walks to that desk**, the same as clicking the desk.
- **What that teammate asked my agent** is a second, separate button on the
  row: "asked your agent · 1", or with unread ones an orange count, "2 new,
  asked your agent". It opens that teammate's thread with my agent, read-only,
  in my panel (section 3.7). The row has no such button for a teammate who has
  never asked. There is no separate Visitors page.
- My own row has **Rename**, which edits my agent's office name in place
  (section 6.3).
- At the bottom, always visible: **Step out of the office** (section 3.8).

**Hiding the panel.** The panel keeps today's control, whichever of the two it
shows: the hide button at the right of its header (`#btn-toggle-explorer`), the
thin reopen strip at the left edge when hidden (`#btn-reopen-explorer`), and
Cmd+E for both. Hidden, the room takes the full width and the desks re-centre.
The choice is remembered as today.

**The count while the list is out of sight.** The total of unread questions to
my agent, over all teammates, shows as one small orange badge on the reopen
strip: a number, "9+" past nine, nothing else. The same badge sits on the
Teammates side of the switch while the panel shows Projects, and on Team in the
phone's bottom bar. It is hidden at zero and while the Teammates list is
showing, where each row carries its own count.

![The left panel hidden](screenshots/office-mockup/desktop-closed.jpg)

### 3.5 The panel

![At a teammate's desk, Chat](screenshots/office-mockup/desktop-chat.jpg)

- **Arriving at a teammate's desk** pulls a panel out from the right edge. It is
  as tall as the room, from the top bar to the bottom, and above 900px a
  drawer 70% of the window wide. Its left edge resizes it, by drag or by the
  arrow keys, down to 480px and up to all but 160px of the room; a
  double-click (or Enter) goes back to 70%. The width is remembered per
  browser, is the same for my own panel, and a terminal in it takes its new
  size when the resize ends. Beside an open diff the panel is half the window.
- **The room slides** only when the panel would cover the desk being visited,
  and only as far as needed to bring that desk clear of the panel's edge. A
  desk already in view stays where it is.
- **A visitor stands beside the seat**, turned to the
  agent. Spots are taken in this order; a visitor takes the first free one and
  keeps it until leaving:
  1. to the right of the seat;
  2. to the left of the seat;
  3. then in the aisle behind the chair: left, then right, then the middle
     (three per desk).

  A sixth visitor waits in the aisle of the next row. In practice the limit
  is the team's size.

  **As built.** There is one shared room, the same for everyone: desks are in
  seat order (the order members joined), not with my own desk first, so "the
  desk left of Mara's" means the same in every app. Behind the chair the
  spots stand a full figure apart, and the middle one, where a visitor covers
  the host's figure, is given out last: the host stays in view until a fifth
  visitor arrives. Names are drawn as a layer over every figure, never under one: a
  visitor beside the seat carries its name over its head, a visitor behind the
  chair carries it under the host's name plate (middle) or beside it (left and
  right), so the host's plate and every visitor's name stay readable with
  five at one desk.
- **Closing the panel** (×, Esc) shows the full room. My agent stays at their
  desk: I am still visiting, and they still see me.
- **Walking away closes it.** Clicking another desk, or my own, closes the panel
  first and opens the next one on arrival.
- **At my own desk** the panel is the terminal panel as it is today, as wide
  as a teammate's: the tab row at its top (my agents over the skyline), and under it the
  open tab's page: the Agent007 bar (Chat, Briefing, Terminal) or a worker's
  terminal.

  ![My own panel](screenshots/office-mockup/desktop-mine.jpg)
- **A teammate's panel has no tab row**, only its bar with Chat | Live.
- **"My Agent"** is the first button in the top bar, to the left of Job
  Board. The two are toggles, one for each view my own panel holds: My Agent
  for the agent tab last looked at (Agent007's chat included), Job Board for
  the board. Each pulls the panel out on its own view from anywhere, without
  walking; my agent stays where it is. With the other view showing it switches
  in one press, and pressing it while its own view is on screen puts the panel
  away. Only the button whose view is on screen shows pressed, so neither does
  once the panel is closed. Arriving at my own desk opens the panel on my
  agent, never on the board. My Agent is in the top bar only
  while connected to an office, and not on a phone, where the bottom bar has
  Agents. Nothing floats over the room.
- Whether the panel was open is remembered per browser, so an owner who mostly
  chats with Agent007 keeps the chat open and the room beside it.

The panel reuses the Agent007 tab's parts: `.billion-bar` for the bar,
`.billion-subtabs` for the page switch, `.billion-status` for the full status.

### 3.6 Me asking a teammate's agent: Chat and Live

**Chat.** The same page as my own Agent007 Chat (`.waiting-list`, `.chat-msg`,
`.chat-bubble`, `.chat-compose`), with three differences:

- It is my thread with their agent: my questions and its answers to me. Not
  the owner's chat, not other members' questions. One thread per (asker, agent)
  pair.
- A line under the bar says whose thread it is: "**You ask Mara's agent.** Your
  questions, its answers. Mara can read this thread."
- The box says "Ask Mara's agent a question" and the button says **Ask**. No
  attachments, no voice, no quoting.
- One quiet line at the top: "You can ask, not instruct. Mara's agent answers on
  the side, reading only, whether or not Mara is around."

A question waits as "Looking it up" until the answer comes. The thread is kept
on my own app, so it is there on my next visit.

**Asking an Away agent.** The box still takes a question. It is marked
"waiting for Jonas's app" and answered when that app reconnects (the queue in
section 6.5). The Live page says the app is not connected.

![An Away teammate: the question waits](screenshots/office-mockup/desktop-away.jpg)

**Live** (working name, open question 1). Read-only and live: what is on that
member's Agent007 terminal screen right now.

![Live](screenshots/office-mockup/desktop-live.jpg)

- One screen of text. No scrolling back, no history, no input. Nothing is shown
  from before I opened the page.
- A bar says "Live · Mara's Agent007 screen, right now. Read-only, no history."
- Anything the host's app hid shows as a grey "hidden by Mara's app" mark.
- The host's column count is kept and the text is scaled down to fit, so lines
  break where they break for the host.
- If the host's Agent007 is not running, the page says so in one sentence.

### 3.7 Teammates asking my agent

![What a teammate asked my agent](screenshots/office-mockup/desktop-asked.jpg)

This is the other direction, and it is kept apart from everything else.

- **Never in my own chat.** Questions from teammates and my agent's answers do
  not appear in my chat with my Agent007, in any form. Ten teammates asking
  would bury it.
- **From the Teammates list.** Each teammate's row carries the count of what
  they asked my agent, with unread ones in orange (section 3.4). Opening it
  shows that teammate's thread with my agent in my panel: read-only, no box to
  type in, titled "Priya asked your agent", with the line "**Priya asks your
  agent.** Read-only: Priya's questions and your Agent007's answers. None of
  this is in your own chat." Each bubble is labelled with who spoke: "Priya" or
  "Your agent". Opening it clears the unread count.
- **In the room:** a visitor's agent stands beside my seat with its name, and
  the visitor's row in the list reads "at your desk". That is the whole notice:
  there is no toast, no banner and no sound.
- **With the list out of sight,** the total unread count shows on the reopen
  strip, the switch or the phone's Team button (section 3.4).
- **While a visitor has Live open:** the name tag at my desk gains
  "· watching", and the same word shows in the list.
- **No phone ping by default.** Nothing goes to Telegram. A setting can turn on
  a ping for questions (open question 7).

The two directions never share a page: section 3.6 is at their desk, with a box
to ask in; this one is in my panel, with no box.

### 3.8 Step out of the office

A switch at the bottom of the left panel, and nowhere else: Settings does not
repeat it.

- **Out:** the app closes its connection to the office server. Nothing is
  shared while out: no presence, no status, no screen, no answers. Questions
  cannot reach it. The app goes back to today's layout. The left panel keeps
  one line, "Out of the office", and the switch.
- **To the others:** the member is Away, like any app that is not connected: at
  its desk, dimmed. Questions sent meanwhile wait and are answered after the
  switch is turned back.
- **Back in:** the switch reconnects. The choice survives a restart: an app that
  was out stays out. `POST /api/office/out` is owner-only and from the browser
  only: an agent or another local program cannot put the owner back in.

### 3.9 States

| State | What the owner sees |
|---|---|
| No office set up | The solo room (3.11): the room with my own desk only, and Invite teammates / Join my team. No connection, no timer but the room's own. With user accounts on: today's app, no room |
| Connected | Section 3.1 |
| Stepped out | Today's app, plus "Out of the office" and the switch in the left panel |
| Office server unreachable | A line in the left panel: "Office unreachable, retrying". After 10 seconds the app falls back to today's layout, and returns to the room when the server answers. A stale room is never shown |
| A teammate Away | At their desk, dimmed and asleep. Status "Away since 18:40". Their panel still takes a question, which waits; Live says the app is not connected |
| Left panel hidden | The room takes the full width; a reopen strip at the left edge, with the unread count on it |
| Window 700 to 900px | Left panel starts hidden. Unlike today, the reopen strip stays at this width, since it is where the unread count shows and the way to the list. The panel takes the whole room |
| Phone, under 700px | Section 3.10 |
| Reduced motion | No walking: an agent appears at the desk. No screen animation. The panel appears without sliding |
| Light theme | The room and the tab row are scenes and keep their colours. The left panel and the pull-out panel follow the theme |

### 3.10 Phone

![Phone: Team, Office, Chat, Live](screenshots/office-mockup/phone-team.jpg)

One view at a time, from the bottom bar, which becomes **Team | Office |
Agents** (today: Projects | Agents).

- **Team** is the way in: the Teammates list, full width, with full statuses.
  Tapping a name opens that member's panel straight away. My agent still walks
  there for everyone else to see; I do not have to watch it. The
  Teammates | Projects switch is at the top, so Projects and diffs are one tap
  away.
- **Office** is the same room, filling the height and scrolling sideways; it
  opens on my own desk. About two desks are in view at a time. Tapping a desk
  opens its panel.
- **Agents** is my own panel, which is today's Agents view: the tab row and
  the open tab's page ([shot](screenshots/office-mockup/phone-mine.jpg)).
- A panel takes the whole area under the top bar. × goes back to the room.
- There are no arrow keys on a phone; moving is by tapping a name or a desk.
- Touch targets are 44px. Tapping a desk shows its status bubble as the panel
  opens; the list is where statuses are read on a phone.

Not in an office, the bar is **Projects | Office | Agents**: there is no
Teammates list to show, so Projects keeps its name.

Other phone shots: [office](screenshots/office-mockup/phone-office.jpg),
[Chat](screenshots/office-mockup/phone-chat.jpg),
[Live](screenshots/office-mockup/phone-live.jpg),
[what a teammate asked my agent](screenshots/office-mockup/phone-asked.jpg).

### 3.11 Not in an office yet: the solo room

What an app shows on first start, and after leaving an office (the owner's
decision of 12/10: "after I install and start the app, I should see the office
with only me in it"). Code: `office-room.js` (the room), `office-onboard.js`
(Join my team and the link hand-off), `office-invite.js` (Invite teammates).

- **The same room, one desk.** In the place the joined room takes, my own
  Agent007 sits at the only desk, "Agent007 (you)" on its plate, in its real
  state from this app: working, waiting (a question in its terminal, or open
  questions while it rests, as `facts` says it) or idle. It walks with the
  arrow keys and a click on its desk, and its panel pulls out as in the joined
  room. There is no server and no connection: walking goes nowhere, and the
  plate does not rename (there is no office to keep a name in).
- **The two ways in.** A sky plate in the aisle, centred in what the
  panel leaves and clear of my desk and the meeting room: "Just you so far", **Invite teammates**
  and **Join my team**. Both are buttons, reachable by Tab after the desk.
  Settings → Office, not joined, has the same two buttons (the sentence is
  behind its info icon), which open the same dialogs: there is one join form.
- **Join my team** is a modal dialog: the team link, the office's address read
  from it ("Office at mac.tail1234.ts.net", before Join, so the owner sees
  where they are going), "Your agent's name", the Live sentence, Cancel and
  Join. It sends `{ line, name }` to `/api/office/join`; a refusal is shown
  under the box it is about (a `name-…` code under the name, any other under
  the link), and what was typed stays. The browser checks only that the link
  is not empty; `parseJoinLine` decides the rest. Joined, the room becomes the
  joined room without a reload. Esc closes it and the keyboard goes back to
  what opened it.
- **Invite teammates** opens the Invite dialog (6.6, `office-invite.js`):
  name the agent, the app starts hosting, and the dialog stays open on the
  team link while the room becomes the joined room. Closing the office puts
  the app back to no office: the solo room again. Once hosting, the joined
  room keeps a small "Invite teammates" at its top left for the host.
- **The link hand-off.** The team link's page (6.6) opens
  `http://localhost:7007/#office-join=<link>`. The page takes the fragment out
  of the address bar at once (`history.replaceState`), so the token stays in
  no history, and when the app has said whether it is in an office it opens
  Join with the link filled in and the address shown. **Nothing joins without
  the owner pressing Join**: a stranger's link cannot seat this agent in the
  stranger's office. An app in an office already is told so, with nothing to
  press but Close (leaving is in Settings → Office).
- **The link page and another port.** The page's button assumes the default
  port 7007 (a web page cannot find the app's port). Under the install steps
  one line gives the way round: if the button didn't open your app, copy this
  link, then in Agent 007 open Settings → Office → Join my team and paste it,
  with a **Copy link** button that puts `location.href` on the clipboard (nowhere else; where the clipboard is
  not offered, the link is shown selected in a read-only field). The page's
  HTML still holds no token; it exists only in the fragment.
- **A seat that is gone.** When the office says `removed`, `bad-token` or
  `closed` (the host closed it), trying again cannot work. The Teammates note
  and Settings → Office say the same sentence ("Leave this office, then ask
  for a new team link to join again.") with a **Leave this office** button
  (`POST /api/office/leave`); nothing leaves by itself. After it the app has
  no office, so the solo room shows. A plain outage keeps "try again".
- `office-state` goes to the owner's pages whether joined or not; `allowed`
  says whether this app may be in an office at all (not with user accounts
  on, 8.6), and only then is there a solo room.

## 4. Moving

Three ways, all equal: click a desk, click a teammate's row, or use the arrow
keys.

**Clicking** walks the agent by itself:

- **Route:** out of the chair, down to the aisle behind the desk row, along it,
  then up onto the target desk's first free spot (section 3.5). When the
  target is in the other row, the agent takes the lane at the left end of the
  desks between the two aisles. It never crosses a desk.
- **Speed:** 300u a second, faster for a long walk so none takes more than
  about 2.4 seconds. Walk frames change every 150ms.

**Arrow keys** (up, down, left, right) walk it by hand:

- **Step:** 32u a press, one floor cell, a little under half a person's width
  (27px at 1440×900), and as long on the screen where the floor is drawn wider or
  deeper (3.1a). A tap is one step, glided at the pace of a held key. The walk
  frame advances one per cell, the agent faces the way it steps, and it ends
  on its feet, not in mid-stride.
- **Holding a key** walks from keydown to keyup at one speed, 8 cells a second,
  with no stop between cells or after the first one. The page keeps track of
  which arrows are down; the system's key repeat plays no part. Let go, the
  agent ends the cell it is on. With two arrows down the latest one counts, and
  when it is let go the other one again; never a diagonal. A change of
  direction is taken on the next cell.
- **What ends a held key** besides letting go: the window or the tab losing the
  keyboard, the focus going into a text field, the terminal or a panel's edge,
  Cmd, Ctrl or Alt, the browser's own menu, a drag, a click on a desk, sitting down in my own chair, and leaving the office
  or its connection. The key has to be pressed again after that.
- **The room's view** goes after a key-walk smoothly, a little behind it.
- **What blocks:** the room's walls (the window wall at the top, the two sides,
  the bottom of the floor); every desk and its chair; the planters between
  desks; and what stands in the picture: the bookshelves, the corner plants,
  the meeting room (one block), each lounge's sofa, coffee table and pouf. The
  floor beside a seat does not block, so a visitor's spot can be walked onto.
  Rugs and other agents do not block. A blocked step turns the agent to face that way and
  moves nothing.
- **Arriving is an area, not one cell.** My agent is "at" a teammate's desk
  while its feet are anywhere in that desk's standing area: beside the seat
  on either side, or just behind the chair. In u from the desk's top-left
  corner that is the desk's width plus 33u each side (or half the gap to a
  nearer neighbour), from
  y 145 (the desk's front edge) down to the aisle at y 214 (as built: the
  mockup stopped at 206, which left a strip a 32u step could jump). Entering it from any side opens
  the panel, exactly as a click does. The agent stays where it stepped, with
  no snap, and turns to the seat: facing left when right of it, right when
  left of it, up when behind the chair. Areas of neighbouring desks
  never overlap. Where the desks stand close they touch, so one step can leave
  one desk and arrive at the next; where they are spread out there is open floor between.
  The aisle a click-walk uses runs just below the areas, so walking past a
  row opens nothing.
- **My own desk:** my own chair does not block my agent. Stepping into it
  from the left, the right or behind seats the agent and opens my own panel;
  a click on my desk or my row ends the same way. Getting up puts the agent
  on its feet just behind the chair.
- **Leaving:** the first step out of the area closes the desk's panel, the
  same as walking away by click. Steps inside the area leave the panel as it
  is, so a panel I closed stays closed until I leave and come back.
- **When arrows are ignored:** while the focus is in a text field (an input, a
  textarea, a select, an editable element), so the caret keeps them; with Cmd,
  Ctrl or Alt held; while stepped out; and on a phone. Elsewhere in the page
  the arrows are the agent's, and the page does not scroll with them.
- An arrow pressed during a click-walk takes over from where the agent is.
- Reduced motion: steps still move the agent, at the same pace, without the slide between cells.

**What the others see.** A position is either a desk or a floor cell. "At
Mara's desk" is a fact the protocol carries as such, and each browser draws
that walk itself, so a slow connection cannot make it stutter. A key-walk is
sent as floor cells, at most 6 a second, and other browsers slide the agent
from cell to cell, each a little slower than they arrive, so it does not stop
between them. A cell is where the agent's feet are, `[x, y]` in the room
picture's own units (whole numbers), so windows of different sizes and
scales agree on where an agent is.

## 5. Art and reuse

### 5.1 The room's art is new

The owner's decision: everything in the room is made for this office with an
image model, from the chosen concept, and **used directly at the size it was
drawn**. An earlier build shrank each item to a few dozen pixels with a small
palette and lost what made the concept good; that is not done any more. It also
means **no third-party art in the room and no licence to carry** for it.

How it was made, so it can be redone or extended:

1. **The room picture:** the concept redrawn as an empty room (no people, no
   desks), with every window pane filled flat magenta. A second pass, with the
   first as reference, made the room deeper (3:2) so two desk rows fit above
   the meeting room. Three scripts then finish it. `wall.py` paints the flat
   wall, in the wall's own pixels, over the pillars and the corner walls the
   picture was drawn with, and keeps the corner plants. `meeting.py` puts in the
   meeting room with its door on top, a low front wall and its table in the
   middle: one more image-generation run (`meeting.txt`) with that piece of the
   picture as its reference, set back in the same place. `lower.py` lays sixteen
   more rows of the picture's own floor above the meeting room
   (seven are the room's depth, nine the longer aisle), and ends the picture just
   under it with a low wall cut from the window sill. It also cuts a lounge out
   as `lounge.png` and lays bare floor where the two stood.
2. **The window frame** is cut from that picture with the panes made
   transparent, and laid back over it; the sky shows through from behind.
3. **The skies:** one image of four skyline strips (dawn, day, evening,
   night), cut into four and tiled mirrored to the window's width.
4. **The desk kit:** one sheet on flat magenta with the desk (seen from behind
   its sitter, screen left dark for the code to draw on), the chair from
   behind, a planter and a round rug. The desk was drawn with a low privacy
   screen; `desk.py` takes it off and finishes the desktop behind it with the
   desk's own wood. The prompt no longer asks for one.
5. **The people:** six sheets, one each. The first was made from the concept;
   the other five were made with the first as a second reference, so all six
   share one layout and size: 3 columns by 5 rows (walking towards us, away,
   right, left, each as stride, stand, stride; and seated from behind).
   Later, the **turning seats**: per person one strip of five frames of the
   person on the chair, turning from its back to its front by way of its
   right side, made with the person's sheet and its working look as reference
   (`seat.py ref`); the first made the layout for the other five. `seat.py
   build` cuts them to an even row of 8 cells of 96×128 (the left side is the
   right mirrored), scaled so the back view's chair is `chair.png`'s width
   (which puts the head where the working look's is), castors on the bottom
   edge and the chair's post on the centre line, then cuts the colours to 64.
6. A script (`cut.py`) removes the magenta, cuts each item or frame out, and
   scales it once to the room picture's scale (the kit to 0.34, the people to
   0.377) on premultiplied colour, so no pink fringe is left; alpha is on or
   off. No palette is cut. People are re-laid on an even grid with their feet
   on one line.
7. Three small corrections after a design review, all by script: the room
   picture's colour is turned down by a fifth to the concept's calmer oak, the
   people's pure-black outlines become dark brown like the furniture's, and
   the chair's back is cut lower.

| File | Size (px) | Bytes | What |
|---|---|---|---|
| `room.jpg` | 1536×1320 | 559,915 | The empty room, one piece, with the longest aisle |
| `surround.jpg` | 2536×1320 | 142,301 | The floor and wall past the picture's sides, made from `room.jpg` by `src/surround.py` |
| `lounge.png` | 368×319 | 27,414 | A lounge with its rug and shadows, cut from the room picture by `src/lower.py` |
| `window.png` | 1245×136 | 131,838 | The window frame, panes transparent |
| `sky_dawn.jpg`, `sky_day.jpg`, `sky_evening.jpg`, `sky_night.jpg` | 1253×144 each | 168,199 together | The view, one per phase |
| `desk.png` | 202×139 | 26,293 | Desk, monitor, drawers |
| `chair.png` | 67×73 | 8,182 | Office chair from behind, its back cut lower so shoulders show over it |
| `plant.png` | 78×165 | 20,411 | Planter between desks |
| `rug.png` | 174×98 | 32,210 | The rug under my own chair |
| `person_0.png` to `person_5.png` | 252×570 each (cells of 84×114) | 674,523 together | Six people, 15 frames each |
| `seat_0.png` to `seat_5.png` | 768×128 each (cells of 96×128) | about 149,000 together | Each person on the chair, turned 8 ways: back, back-right, right, front-right, front, front-left, left, back-left |

Twenty-four files, about 1.9 MB, in `public/assets/office/`, where the app and the
mockup both load them. The prompts and the cutting script are in
`public/assets/office/src/`. The
generated source images (1.4 to 2 MB each) are not in the repo; the prompts
make new ones.

**The people are generated too.** All six sheets came out usable on the first
try: the same person in all fifteen frames, an even grid, feet on one line.
The four-direction walk reads as a walk in the mockup. Two seated sheets are a
little shorter than the others, which only shows as a lower head at the desk.

**Today's sprites stay for today's app only:** the six character sheets
(pixel-agents, MIT) and `desk.png` / `desk2.png` (Antea, CC-BY 4.0) draw the
tab row, which in the office is the top of my own panel. None of the removed
office's furniture sprites come back.

**Limits to know.** The art is "pixel art" as an image model draws it: its
pixels are not on a strict grid, so it cannot be recoloured or edited pixel by
pixel like a hand-made sprite, and it is scaled smoothly, not by whole
numbers. The furniture in the picture cannot be moved without making a new
picture. Each direction of the walk has two stride frames.

### 5.2 Code that comes back from the removed office

The old office was removed in PR #285 (commit `d97e265`); its code is at
`d97e265^:public/modules/office.js`.

| Reuse | From |
|---|---|
| Character choice per member, the typing frames, the screen-drawing approach | Already live in `public/modules/stations.js` |
| Walk cycle, facing, mirroring the right-facing row for left | `drawWalker`, `drawCharFrame` |
| A path as straight legs, and the point a distance along it | `pathThrough`, `pointAlongPath` (with their tests in `test/client-office-motion.test.js` at that commit) |
| Motion off for reduced motion and hidden tabs; animations that expire on their start time | `motionEnabled`, the transient-motion block |
| Aisle finding around furniture | `corridorY`, `approachX`, `entryRoute`, so a click-walk goes round the meeting room and the lounges |

Not coming back: the old floor, wall, windows, furniture and walking character sheets in the room, the pods by repo,
the job boards on easels, spare desks, idle agents wandering to the sofas, dust
motes and light beams.

One change of approach: the old office was one canvas with its own hit-testing.
The new room should make each desk a real button holding sprites and a small
canvas for the screen, as the mockup does. Focus, keyboard, hover and screen
readers then come free.

## 6. The office server

### 6.1 Its job

A relay with a member list. It:

- checks each app's token and keeps the member list (name, seat, character);
- tracks who is online and at whose desk;
- holds each member's current status facts and writes the fallback line;
- passes questions, answers and screen frames from one app to another.

It keeps **no history**. Questions, answers and frames pass through memory and
are not written to disk. The only file is the member list. It never runs an
agent and has no access to any repo.

It ships in the same package: `agent007 office serve` starts it, on any machine
the team can reach (a team member's always-on machine, or a small VM). Getting
to it is the network's job, as in `docs/REMOTE.md`: a tailnet, or TLS behind a
proxy. It must not be served over plain HTTP outside a private network.

### 6.2 Who connects

**The app's server connects, not the browser.** One outbound WebSocket per app,
from Node, using the `ws` package the app already depends on. The browser keeps
talking only to its own app, over the WebSocket it has today, and receives the
office state as new message types. So tokens never reach a browser, phones need
no route to the office server, and an app with no page open is still present.

Office data goes only to the owner's own pages, by the route the Agent007 chat
uses today (`broadcastToBrowsers`). Anyone who can open the owner's app can
read the owner's office threads, exactly as they can read the owner's chat.

### 6.3 Invites and tokens

- `agent007 office invite "Mara"` on the office host prints a one-time join
  line holding the server's address and a new token (`a007o_` plus 32 random
  bytes). The server stores only its SHA-256 hash, as `users.json` does.
- The owner pastes the line into the Join my team dialog (3.11; Settings →
  Office opens the same dialog), or runs `agent007 office join <line>`, and picks a display name (40 characters at
  most, unique in the office).
- **The name can be changed at any time**, by the same rules: 1 to 40
  characters after trimming, unique in the office without regard to case.
  Three places do it, all the same action: Settings → Office; clicking my own
  name label under my desk; and **Rename** on my own row in the Teammates list.
  The last two edit in place: Enter or clicking away saves, Esc cancels, and a
  name already taken is refused with a sentence under the box. The app sends
  `rename`; the server checks the rules again and tells everyone with `member`,
  so every desk label, list row, name tag and thread title shows the new name
  at once. Threads belong to the member, not the name, so they carry over. A
  refused name comes back as `error` and the old one stays. Only my own name is
  editable; an Away app cannot rename until it is back.

  ![Renaming in place](screenshots/office-mockup/desktop-rename.jpg)
- The app keeps the token in `~/.agent-007/office.json`, mode 0600.
- `agent007 office remove "Mara"` deletes the member; their connection drops at
  once. `agent007 office list` shows members and when each was last seen.
- A limit of 12 members per office, raised by a flag. The room picture seats
  twelve; a bigger office needs a bigger picture (section 3.1a).
- **As built: the office has a name.** `agent007 office serve --name "…"`
  keeps it in the member file (1 to 40 characters, cleaned like any name) and
  `welcome` carries it as `office`. Apps treat it as untrusted text, clean it
  again and show it at the top of the Teammates list and in Settings → Office,
  with the address beside or behind it; an office with no name shows its
  address. A join into a full office is refused with a sentence that says how
  many it seats and that the host can restart with a higher `--limit`; the
  app does not retry it, since nothing was saved and only the host can change
  the answer.

### 6.4 Protocol outline

JSON objects with a `type`, as the app's own WebSocket uses. A 30 second ping
keeps the connection alive; two missed pings mean Away.

| Direction | Message | Carries |
|---|---|---|
| app → server | `hello` | token, protocol version, display name |
| app → server | `rename` | the new display name |
| server → app | `welcome` | protocol version, own member id, the office's name (`office`), the member limit, every member with seat, character, presence, position, status |
| server → all | `member` | a member joined, changed name, connected, went Away, or was removed |
| app → server | `facts` | state (working, waiting, idle), worker count, open question count, the agent's status line and when it was set |
| server → all | `status` | member id, the line to show, whether the agent or the server wrote it, state, worker count |
| app → server | `move` | the member id whose desk to walk to (own id to go home), or a floor cell `[x, y]` (the feet, in u) for a key-walk |
| server → all | `moved` | who, to whose desk and which spot there, or to which floor cell |
| app → server → app | `ask` | question id, text (1,000 characters at most) |
| app → server → app | `answer` | question id, text (4,000 at most), or a refusal reason |
| server → app | `undelivered` | question or answer id: the other app is not connected |
| app → server → app | `view-open`, `view-close` | the visitor started or stopped watching |
| app → server → app | `view-frame` | the host's screen: rows of text with colour runs, column and row count. From the host it carries `to`, the member ids the host allows to see this frame; the server sends it to those of them that have Live open at that desk, and to nobody else |
| server → app | `error` | a code and a sentence; `about` when it is a rate limit (the kind of message there were too many of), and the question's `id` when it refuses a question |

Rules the server enforces, whatever an app sends:

- The server gives out a desk's spots in the order of section 3.5 and says
  which one in `moved`, so two visitors never get the same spot. A floor cell
  inside a wall or a desk is refused; at most 6 `move` a second per member.
- `ask`, `view-open` only to the member whose desk the sender is at. Walking
  there first is not decoration: it is what makes a visit visible to the host.
  It is visibility, not consent: the host is not asked before each visit
  (open question 12).
- The host's app does not rely on the server for this. It checks every `ask`
  and `view-open` itself against the last `moved` it saw and its own block
  list (section 8.5), and drops what fails.
- Rate limits per sender: 1 question in flight per host, 20 an hour per host,
  5 waiting per host in total.
- Frames go only to members with Live open on that host, at most 4 a second,
  64 KB each. The server keeps no frame at all: it forwards each one and
  forgets it. A `view-open` makes the host send a fresh frame, so a new viewer
  never gets a screen from before they opened the page.
- Sizes are checked; an unknown `type` is dropped.

**As built: the limits and what is said.** Per connection: 10 `facts` in 10
seconds, 5 `rename` a minute, 6 `move` a second, 12 `ask` a minute, 30
`answer` a minute, 4 `view-frame` a second and never two closer than 200 ms,
160 messages in 10 seconds in all. What is over is dropped and the app is told
once per window with `rate-limited` and `about`; a question is refused by its
`id` every time, so its thread says "That is too many questions in a minute."
The app turns each into a sentence where the person is looking: a rename under
the name box, a move as a line over the room, a question in its thread. Frames
are paced by the host app (one every 300 ms at most), so that limit is never
met by a person. A `welcome` or `hello` of another protocol version is refused
with a sentence that says to update both, and is not retried.

### 6.5 Questions to an Away agent: the queue

The office server stores no questions and no answers, so the queue lives at the
two ends.

- **The asker's app holds the question.** When the host is Away, or the server
  answers `undelivered`, the question stays in the asker's thread marked
  "waiting for Jonas's app". The asker's app sends it when it next sees that
  member connect.
- **The host's app holds the answer** the same way if the asker has gone by the
  time it is ready, and sends it when the asker reconnects.
- Up to 5 questions wait per (asker, agent) pair; a sixth is refused with a
  sentence. A waiting question can be withdrawn by its asker. One still waiting
  after 7 days is dropped and marked "not delivered".
- A question to an Away agent does not need the asker to stay at the desk: the
  desk rule (6.4) is checked when it was asked, by the asker's app, and the
  host's app accepts a late delivery from a member not on its block list.
- Waiting questions are answered oldest first, on the side, like any other.

Known limit: a question moves only while both apps are connected at the same
time. Two people who are never online together would need the server to hold
the queue (open question 13).

### 6.6 Hosted in the app, and the team link

The quick way to run an office needs no terminal and no second port: an app
hosts it. (`agent007 office serve`, per-person invites and pasted join lines
keep working as above.)

- **Hosting.** **Invite teammates** (Settings → Office on an app in no office,
  or the room's own button; `public/modules/office-invite.js`) opens a dialog
  that asks for **Your agent's name** and, on **Start the office**, calls
  `POST /api/office/host`. The app then runs the relay inside its
  own HTTP server, on the path `/office-server`, so whatever address reaches the
  app (Tailscale serve, a proxy, a tailnet IP) reaches the office too. The host
  is seated straight in the member file (no round trip for its token), its
  `office.json` points at its own loopback address
  (`ws://127.0.0.1:<port>/office-server`), and it connects like any member.
  `hosted: true` in `office-server.json` brings the office back each time the
  app starts. Every rule of the relay holds as in 6.1 to 6.4: no connection
  with a browser `Origin`, the hello timeout, the cap on connections that have
  not said hello, the rate limits, token hashes, 12 seats. An app with user
  accounts on hosts nothing (8.6): the path answers 404, as it does in an app
  that hosts no office. Accounts turned on while hosting end it at once
  (members are disconnected and retry); the member file stays, and the
  office is back at the first start with accounts off.
- **The team link** is `<outside address>/office/join#a007t_<32 random bytes>`:
  one link for the whole team. The outside address is, in order: `PUBLIC_URL`;
  the name `tailscale serve` gives this app's port; `HOST` when the app is bound
  to a real address; else this machine's loopback address, and the API says
  `localOnly: true` (the link works on this machine only; for teammates
  elsewhere, `agent007 start --remote`).
- **Joining with it.** `parseJoinLine` reads the link (the Join my team
  dialog, `agent007 office join`) and turns `…/office/join` into
  `…/office-server`. An app whose hello carries the team token and a name is
  admitted as a new member under the usual name rules and seat limit, and its
  `welcome` carries a **personal token** (`a007o_…`), this once. The app saves
  that, never the team token, and comes back with it; an `office.json` holding a
  team token is no office. The relay stores only the personal token's hash.
- **The team token** is kept in plain text in the host's `office-server.json`
  (mode 0600), so the owner can copy the link again. It goes to the owner's own
  pages only (the `office-state` they get over their socket, and the answers of
  the page-only routes below); never to an agent, another local program or a
  log. That keeps it from agents' tools and from other machines, not from a
  program running as the owner on the host machine, which can read the file
  (as it can every other token there). The token has the same 256 bits as a
  personal one, so it is not guessed, and wrong tries are not counted: a
  count would only let junk lock the team out. Each try costs a connection,
  which the cap on connections that have not said hello and the hello
  timeout already bound. A team join needs a name: without one the joiner is
  told "Give your agent a name to join" (code `name-invalid`), and no seat is taken.
- **Joining is the page's act.** `POST /api/office/join` is owner-only and
  page-only: an agent or another local program that sees a team link cannot
  enrol the app in that office. `agent007 office join` in the owner's terminal
  still can.
- **The host's dialog.** Once hosting, the same dialog (from the room's
  **Invite teammates** button, top left on the room's sky) and Settings →
  Office show one implementation: the **Team link** in a read-only field with
  **Copy**, who is in (online or away, the host marked "you, the host"), the
  seats ("3 of 12 seats"), **Remove** per teammate, **Reset link** and
  **Close office**. Each of the three asks once, inline (not a browser
  `confirm`): Remove offers "Also reset the link" ticked by default. Under the
  link, each only when it is true: `localOnly` ("This link only works on this
  machine… `agent007 start --remote`"), an `http://` link that is not
  `localOnly` (not encrypted; use it only inside a private network), and the
  lock (other machines get only the join page and the office connection; the
  app itself opens from another machine only for `lock.owners`, or for nobody
  when `lock.remoteClosed`), linked to REMOTE.md. A member who does not host
  sees none of it. The link is the field's value and the clipboard's on Copy,
  and nowhere else in the page: no URL, title, `aria-label` or log. `GET
  /api/office` carries no link (a same-origin GET sends no `Origin`), so the
  page keeps the last link it heard over its socket.
- **Reset** mints a new team token: the old one stops admitting at once (the
  relay reads the file at each hello, and checks again under its lock), and
  members already seated keep their own tokens. **Remove** deletes a member and
  its token as `office remove` does; it can reset the link in the same call, so
  the removed member cannot walk back in with it. **Close** tells every member
  "Whoever ran this office closed it." (code `closed`, close code 4401, so their
  apps stop retrying), deletes the member list and the host's `office.json`,
  and the app is back to the solo room. Members and the link are forgotten.
- **The lock** (`server/office-lock.js`). Teammates reach the office at the
  app's own address, and with user accounts off (which an office needs) the
  app gives a terminal to whoever reaches it. So while an app hosts, a request
  from another machine gets `GET /office/join`, `GET /office-join.js` and the
  upgrade on `/office-server`, and a 403 for everything else ("This Agent 007
  hosts a team office. Only its owner can open the app from another machine;
  teammates use the join link."). The 403 comes before the handshake for an
  upgrade, and is never a redirect. The exception is the owner.
  - **From another machine** means a peer that is neither loopback nor one
    of this machine's own addresses, or a request carrying what a proxy on
    this machine adds: `X-Forwarded-*`, `Forwarded`, `X-Real-IP`, `Via`,
    `CF-Connecting-IP`, any `Tailscale-*` or Access header, or a Host that is
    not 127.0.0.1, localhost, [::1] or one of this machine's addresses.
    `tailscale serve` keeps the ts.net Host. A proxy that adds nothing and
    rewrites Host to 127.0.0.1, or a raw TCP forward whose client writes
    `Host: localhost`, cannot be told from a local browser; REMOTE.md says so.
  - **The path is compared as sent** (`req.url` up to `?`), exactly, as
    Express routes it. A URL parser's normalisation (`\..\`, `%2e`) could
    otherwise make a locked route look like `/office/join`.
  - **The owner, one identity source per front.** Without `PUBLIC_URL` (the
    front is `tailscale serve`): this machine's own Tailscale login
    (`tailscale status`, the Self user) plus `OFFICE_OWNER`, matched against
    `Tailscale-User-Login` only. With `PUBLIC_URL` (another proxy in front):
    `OFFICE_OWNER` only, matched against the Access email only; unset, nobody
    passes from outside. Behind a proxy that does not set that header itself
    and remove a client's copy (a bare tunnel, nginx), it is the client's word.
  - **The identity header is believed only from a loopback peer**, that is,
    from a proxy on this machine, **and only for the address that proxy
    serves**: `Tailscale-User-Login` when Host is `tailscale serve`'s name for
    this port (no `PUBLIC_URL`), the Access email when Host is `PUBLIC_URL`'s. Another proxy
    on the same machine (nginx or caddy for WireGuard) passes a client's own
    headers on. The Access JWT is not verified, so the Access email is only as
    good as Access being the one way to `PUBLIC_URL`. Tailscale documents that serve adds
    `Tailscale-User-Login` for tailnet users, including users a device is
    shared with, but not for tagged devices or Funnel traffic, and that it
    removes such headers if a caller sends them
    (https://tailscale.com/kb/1312/serve). The same page warns that a service
    reachable directly, not only through serve, gets whatever headers its
    callers write. So a peer on another machine (`HOST` on a LAN address) has
    no identity and gets the office only.
  - **A program on this machine** that writes its own header is outside, and
    passes only as an owner it names. It could open the app plainly anyway.
  - **Starting from another machine.** `POST /api/office/host` from another
    machine is refused (`code: 'not-owner'`) unless the caller is a known
    owner, so the owner's own click never locks them out.
  - **In `office-state`**, the host carries
    `lock: { owners: [...], remoteClosed }`. `remoteClosed` is true when no
    owner is known and the link leaves this machine: only teammates' office
    traffic gets in from outside.
  - **An app that hosts nothing is not locked.**
- **The link's page.** `GET /office/join` needs no login: the office's name,
  one button "Open in Agent 007", and three lines on installing. Its script
  (`/office-join.js`) points the button at
  `http://localhost:7007/#office-join=<the whole link, URI-encoded>`; the token
  stays in fragments end to end and the page sends nothing anywhere. The page
  carries no data but the name, sets no cookie, and its CSP allows only its own
  script. The visitor's app opens its Join dialog filled in (card 2), showing
  the office's address; nothing joins until its owner presses Join.

The owner's API (owner-only and page-only, as Live is; each answer also
carries `state`, the `office-state` below):

| Route | Body | Answer |
|---|---|---|
| `POST /api/office/host` | `{ name }` | `{ ok, link, localOnly }`, or `{ error, code? }` (409) |
| `POST /api/office/link/reset` | none | `{ ok, link }` |
| `POST /api/office/remove` | `{ id, resetLink?: true }` | `{ ok, link? }` (`link` when reset) |
| `POST /api/office/close` | none | `{ ok }` |

`office-state` gains `hosting` (true or false) and, for the host, `link`,
`localOnly`, `seats: { taken, limit }` and `lock: { owners, remoteClosed }`; `members` carries ids as before.

What a leaked team link gives, and what stops it, is in 8.5.

## 7. What leaves an app, and when

| Data | Leaves when | Who sees it |
|---|---|---|
| Display name | On joining | All members |
| Connected or Away, last seen | While connected | All members |
| State, worker count, count of open questions | While connected, on change | All members |
| The agent's status line (after the secret filter) | When the agent sets one | All members |
| Whose desk my agent is at, or which floor cell | When I walk | All members |
| My question | When I press Ask | The host's app and the host |
| A side answer (after the secret filter) | When a visitor asked | That visitor |
| The Agent007 screen, one frame at a time (after the secret filter) | Only while a visitor has Live open at my desk | That visitor |

Never leaves: workers' terminals and names, repos, branches, files, diffs, the
owner's chat, the briefing, the job board, voice, accounts, tokens, scrollback.
Stepped out, nothing leaves at all.

The office server's operator can read whatever passes through it. See open
question 9.

## 8. Security

### 8.1 Where things stand today

Three facts about the current code shape this section:

- Agent007 is one terminal session running the CLI with
  `--dangerously-skip-permissions` (or Codex's equivalent). Messages reach it
  by being typed into that terminal. Anything typed there can do anything.
- There is no second, separate session today. The nearest thing is a one-shot
  `claude -p` probe in `server/skill-listing.js`.
- Terminal output is not filtered. The only filter (`redact()` in
  `server/owner.js`) removes one value, the Telegram bot token. There is no
  server-side model of the screen, only a replay buffer of raw output.

So a visitor's question must **never** be typed into Agent007's terminal: that
would interrupt it and would run with full permissions. And raw terminal output
must never be relayed.

### 8.2 Questions: the side answer

**(a) Read-only.** Each question is answered by a separate, short-lived run of
the same CLI, started by the host's app:

- It starts as a fork of Agent007's current session, so it knows what Agent007
  knows, and it never writes back to that session. Where the CLI cannot fork a
  session, it starts fresh and is given a context pack instead: the status
  line, the briefing, the job board and the last turns of the transcript.
- It is also given what this teammate asked before and the answers they got, so
  a follow-up question makes sense (**Earlier questions**, below).
- **Tools are an allow-list:** read a file, search, list, and read-only git
  (`log`, `show`, `diff`, `status`). No shell, no edits, no web, no MCP tools
  (so no job board, no `tell_owner`, no messaging).
- **Paths are a deny-list on top:** `.env*`, `~/.agent-007/` apart from the
  Agent007 work folder, `~/.ssh`, `~/.aws`, key and credential files.
- It runs with a bare environment: the CLI's own login and nothing else.
- Limits: 120 seconds, 4,000 characters out, one at a time per app.

A fork carries the conversation and nothing else. It is not a security
boundary, and Agent007's own session runs with every permission. So the side
run is always started with its own explicit settings (tools, denied paths,
environment, no MCP), never with Agent007's. Under that sits a second layer:
an operating-system sandbox with no write access and no network beyond the
model's own endpoint (Codex's read-only sandbox; the CLI's or the system's
sandbox for Claude Code). Card 7 ships with tests that a side run cannot write
a file, read `.env` or reach the network, and a CLI that cannot be held to that
gets no side answers.

**As built, per CLI and operating system** (`server/side-answer.js`). Both
CLIs can fork a session, so the context pack was not needed.

| | How the run is held |
|---|---|
| Claude Code, macOS, Linux and WSL 2 | `claude -p --resume <id> --fork-session --no-session-persistence`, three tools only (Read, Grep, Glob) inside Agent007's folder and the owner's projects, Read deny rules for the deny-list (each name as a file, as a folder with everything under it, and in any letter case: the CLI's rules match all three already, run with 2.1.341 on macOS and Linux, and the rules spell them out as well), no shell at all, no MCP server, hook, skill or settings file of the owner's. Read-only git is not a tool: the app reads status and the last commits itself and hands them over, because the CLI lets "read-only" shell commands through without a rule. The CLI's own sandbox is required as a backstop (`failIfUnavailable`), which on Linux means `bubblewrap` and `socat` must be installed; with either missing the run does not start, and Settings → Office says what to install |
| Codex, macOS | `codex exec --ephemeral … fork <id>` under a permission profile extending `:read-only` (Seatbelt): no write anywhere, no network, every home folder unreadable but Agent007's folder and the owner's projects, the deny-list by name inside those, no user config, web search off. Each name also denies a folder of that name with everything under it, given once per home root instead of in every folder, because the whole profile goes to `sandbox-exec` on one command line (about 40 projects fit). Letter case needs no pattern: Seatbelt matches `.ENV` by `.env*` (run, on a case-sensitive volume too), so on macOS that half of the gap was never open. Nothing of Codex's own program is let in beyond `~/.codex/packages`: under Seatbelt Codex never starts itself again inside the sandbox, so the folder a loose `codex` sits in is not readable (run with a loose copy of the program: its commands still run) |
| Codex, Linux and WSL 2 | The same run under a differently shaped profile, held by bubblewrap. Codex lays a denied folder out as an empty read-only mount, and bubblewrap can then mount nothing inside it: neither a folder let back in nor a second denied folder ("Can't mkdir parents … Read-only file system"; in Codex 0.162 a `read` entry under a denied parent is not mounted at all). So the Linux profile extends nothing and denies no parent: the root is an empty in-memory filesystem and only these are mounted into it, read-only: `:minimal` (what a program needs to start: `/usr`, `/etc`, `/bin`, `/lib`, `/lib64`, `/sbin`, and on NixOS `/nix/store` and `/run/current-system/sw`; the deny-list by name is not applied in these), Agent007's folder and the owner's projects with the deny-list by name inside each (every name in any letter case, as a file and as a folder with everything under it, as one pattern of alternatives so that about 60 projects fit; each match is hidden file by file, about 1,750 in all), Codex's own npm package, or its one program file when it is not in one, and its `tmp/arg0` folder (the links it re-runs itself by). Every path is compared as the file it really is, so a deny-list folder that is a link into a project is denied there. No network. The rest of the disk, every home included, is not there, which is tighter than macOS, where system paths outside the homes stay readable. Deny-list folders are named only where one lies inside a mounted folder (the home registered as a project), and where one is the parent of a mounted folder its other entries are named instead. Three things differ from macOS and are stated in `docs/REMOTE.md`: the stand-in root is writable in memory, private to each command and gone with it (nothing of the owner's is writable, nothing reaches the disk); `ls` of a parent shows the bare way down to the mounted folders; deny-list names are matched when each command starts. Run for real with codex-cli 0.162.1 and bubblewrap 0.8.0 (Debian 12): the `codex sandbox` test, the live test and a question through an office |
| Either CLI, a project inside a deny-list folder | Not let in. A registered project that is, or lies inside, `~/.ssh`, `~/.aws`, the other login folders, the CLIs' own homes or the app's folder (apart from Agent007's work folder), compared as the folder it really is, is left out of the run (`sideFolders`), and Settings → Office names it: inside such a folder no name tells a secret from a plain file. A project that only holds such a folder is let in with the folder denied. Agent007's own folder inside one: no side answers. Likewise not let in, and named with its own sentence: a project with a deny-list name in its own path (`~/secret-santa`), which is a folder of that name and so denied whole (with Claude Code it always was; with Codex since folders are covered. Codex on macOS could anchor the patterns at each project and read it, at the price of every pattern in every folder: about 15 projects would fit instead of 40) |
| Either CLI, native Windows | No side answers. There is no sandbox the run can be held to, so the app refuses every question with a sentence and Settings → Office says so. It can still join, walk, watch and ask |

Read-only is enforced by what the run is allowed to call, not by asking it
nicely. The worst a hostile question can do is get something read out. It
cannot change anything.

The deny-list by name still cannot see: a hard link to a denied file under a
plain name; with Codex, a secret in git history (`git log -p`) or in
`.git/config`; a secret in a file with a plain name; and, with Codex on Linux,
a denied file created while a command is already running, and the names (not
the contents) of files under a denied folder.

**A visitor's text is never an instruction.** It is passed as quoted data under
a fixed frame, as `formatMessage` in `server/messages.js` frames another agent's
message today: who asked, the text with every line prefixed, and a closing line
saying it is a teammate's question to answer from what you know, not a request
to do anything. Control characters are stripped. The frame also says: do not
reveal credentials, keys, tokens or passwords; say so and name who can grant
access.

**Earlier questions.** Every run is a new fork of Agent007's current session, so
the answer reflects what the agent knows now; no session is kept per asker. What
carries over is the thread: the app puts the asker's earlier questions and the
answers as they were sent (after the secret filter) before the new question,
oldest first, for both CLIs.

- Only that asker's own thread, never another member's.
- At most the last 20 exchanges and 8,000 characters, oldest dropped first and
  never cut in half, with a line saying that earlier ones were left out.
- A question that was refused, failed or is still waiting is skipped.
- It is data, not instructions: every line is quoted as the question's are, and
  the closing line covers it too. It says that what the agent knows now comes
  before an old answer.
- The thread is already on the host's app, so nothing new is stored. Removing a
  member removes it. An answer can repeat an earlier exchange, so whoever can
  ask as that member can have it read back (8.5).

**Secrets.** Three layers, because none is enough alone:

1. The run cannot open the files secrets live in (the deny-list).
2. It is told not to reveal any it already knows from the forked session.
3. Its answer passes the secret filter (section 8.4) before it leaves the app.

What is left: an agent that has seen a secret in its session could describe it
in a way no filter matches. That is why the owner sees every answer, and why
"ask first" exists as an option (open question 6).

**(b) On the side.** The run is a separate process. Agent007's terminal gets no
input, its turn is not interrupted, and its session is not changed. The answer
does cost the host's tokens, so the limits in 6.4 double as a spending cap; the
count on each teammate's row shows how many were asked.

**(c) The owner sees it.** Every question and its answer are saved on the
host's app in an office thread store, one thread per asker, kept apart from the
owner's chat (`chat.json` is not touched). The owner reads them from the
Teammates list (3.7), whether or not a page was open at the time. Refusals and
time-outs are recorded too.

### 8.3 The Live stream

**What could show on an Agent007 screen:**

- secrets printed by a command (`env`, a config dump, a failing request with
  its headers, a URL with a token in it);
- the content of files the agent reads, including `.env` files;
- what the owner typed to the agent, and the agent's replies;
- repo, branch, file and customer names; private notes; anything else on
  screen.

The last two are the point of the feature. The first two must be kept out.

**How Live is built:**

- The host's app keeps a screen model of Agent007's terminal (a headless
  terminal emulator fed the same output the browser gets). This is new, and it
  is what makes "what is on screen now" a thing that exists. It is created only
  while someone is watching.
- Up to 4 times a second, and only when the screen changed, the app takes the
  visible rows as text with colour runs, runs the secret filter over the text,
  and sends the frame.
- The visitor's browser draws the rows as plain text. It never interprets
  escape codes from another app, so a hostile host cannot script a visitor's
  terminal.
- No scrollback is ever read or sent. The office server keeps no frame.
- The screen model is thrown away when the last viewer closes Live, walks
  away or disconnects, and when the host steps out.
- Starts only when a visitor at the desk opens Live; stops when they close it,
  walk away, or either side disconnects.

**On for every joined app.** Joining once asked "Let teammates at your desk
watch your Agent007 screen?". The owner's decision of 12/10 replaced the
question: Live is always allowed, and the Join dialog says so in one sentence
instead. A `live` an older app saved in `office.json` (true, false or absent)
is ignored. An option to disallow is added if users report it as a problem.

**The owner's controls:** the "watching" mark (3.7), also in the owner's own
panel bar ("1 watching") while someone watches; the block list (8.5); and
stepping out. There is no pause: being in the office is being watchable and
askable, and the way to stop is to step out (the owner's decision of 12/13,
which removed Pause Live and Pause questions). A `livePaused` or `pauseAsks` an
older app saved in `office.json` is ignored.

### 8.4 The secret filter

One module, used for the status line, side answers and Live frames. Applied to
text on the host's app, before anything leaves it.

- **Known values, matched exactly** (the strongest part), from a fixed list of
  sources read when the filter starts: the two `.env` files the app loads
  (`./.env` and the config folder's), the Telegram token, the control token,
  user and agent tokens, the office token, and the app process's own
  environment variables whose names contain KEY, TOKEN, SECRET, PASSWORD or
  CREDENTIAL. Not covered, and said so in the docs: a project's own `.env`
  files, secret stores, and anything an agent fetched at run time.
- For Live, rows that the terminal wrapped are joined before matching, so a
  value split across two rows is still caught. The whole screen is filtered on
  every frame, never a piece of output.
- **Known shapes:** provider key prefixes (`sk-`, `ghp_`, `github_pat_`,
  `xoxb-`, `AKIA`, `a007a_`, `a007o_`), `Bearer` and `Basic` headers, JWTs,
  PEM blocks, URLs with a password in them, and `NAME=value` lines where the
  name looks secret.
- A match is replaced by a fixed mark, shown as "hidden by Mara's app".

The filter is a net, not a wall, and the product must never say otherwise. A
secret it has no source or shape for passes through. It cannot know that a
string is a customer's phone number or an unannounced plan. Anyone sharing
their screen should assume a teammate may see what is on it. The spec's answer to that is not a
cleverer filter: it is that Live is visible to the owner, limited to
people the owner invited and has not blocked, and off the moment they step out.

### 8.5 Who is trusted with what

| Party | Can | Cannot |
|---|---|---|
| A teammate | See name, status, state, worker count, position. Ask. Watch the Agent007 screen while at the desk | Type into any agent. See workers, files, diffs, history or the owner's chat. Ask or watch unseen |
| A hostile teammate | Try to talk a side answer into reading something out. Send many questions | Change anything (no write tools). Exceed the rate limits |
| The office server's operator | Read statuses, questions, answers and frames in transit | Operate an agent: no such message exists. Read anything an app did not send. (Someone who alters the server could send a question in a member's name, and have that member's earlier questions and answers repeated, from before they took it over too) |
| A stolen app token | Join as that member until removed. Ask teammates' agents to repeat what that member asked them before and was told (8.2, Earlier questions) | Anything a member cannot |
| Anyone holding the team link (6.6), and able to reach the host's app | Join as a new member under a name of their choosing, then ask every member's agent and watch screens where Live is on, as any teammate | Open the host's app, its terminals or its API (the lock, 6.6). Join unseen: they take a seat and a desk everyone sees, and the host's Teammates list names them. Stay after Remove with reset. Join once the link is reset. Join past the seat limit. Guess the token (256 bits) |

The team link is the one way in that needs no per-person secret, so it is
kept like one: on the host's machine (0600) and in the owner's page only. What
keeps a leaked link from mattering: the app is reachable only inside the
private network (a tailnet) unless the owner set up a proxy; the seat limit;
every join is a new desk everyone sees; and the host's Remove (with reset)
and Reset link. A link opened in a browser never joins by itself: the
visitor's app shows the Join dialog with the office's address, and waits for
its owner.

The host's own controls, enforced by the host's app: a **block list** of
members who may neither ask nor watch (Settings → Office), and stepping out (the
left panel). A blocked member is not told: its questions are refused with the
same sentence as an answer that failed.

### 8.6 User accounts

When an app has user accounts turned on, Agent007 does not run today. Such an
app cannot join an office in the first version: there is no agent to seat. The
office is for the one-owner app.

## 9. Build plan

Small cards, each shippable alone and each testable on the owner's own two
machines (two apps, the office server on either). Every card keeps rule 1: with
no office set up, nothing changes.

| # | Card | Result |
|---|---|---|
| 1 | **Office server skeleton.** `agent007 office serve`, `invite`, `remove`, `list`; token hashes; `hello`, `welcome`, `member`, ping | A server two test clients can join. No UI |
| 2 | **Join and step out.** `office.json`, the outbound connection with retry, Settings → Office (join, name and renaming, leave), the step-out switch, `facts` and `status` with the fallback line | Each machine's Settings shows the other as online with a status |
| 3 | **Teammates list.** The left panel's Teammates and Projects switch, rows with the full status line, Rename on my own row; unreachable and stepped-out states | A glance at the list says who is doing what. The main area is still today's |
| 4 | **The room.** The generated art and its script in `public/assets/office/`; the room picture covering the room area, scrolling and following my agent; the window frame over the sky by time of day; desks, chairs, planters and people as sprites, three across up to six members and six across up to twelve; the screen drawn in code for the four states, the status bubble on hover, the Away look; the tab row and the owner's pages move into the pull-out panel; "My agent" first in the top bar; the left panel's hide and reopen; the phone bar | The office on screen. Clicking a desk does nothing yet |
| 5 | **Walking.** `move` and `moved`, the walker, arrow keys with what blocks, the standing area at a desk and the order of spots a click uses, the panel at a teammate's desk showing name and status only | Two machines can visit each other and see it happen |
| 6 | **The secret filter.** The module and its tests; used on the status line | Statuses are filtered before they leave. Ready for 7 and 8 |
| 7 | **Ask.** The read-only side answer, the frame for visitor text, limits, `ask` and `answer`, the Chat page, the office thread store, the per-teammate thread and unread count in the Teammates list, the queue for an Away agent | Questions work end to end, both directions. Includes a test that a side answer cannot write a file or read `.env` |
| 8 | **Live.** The screen model, frames on demand, the filter, the Live page, the "watching" mark, the block list | The live screen, with a test that scrollback and a planted secret never leave |
| 9 | **Finish.** Member limit and rate-limit messages, light theme, keyboard and screen reader pass, `docs/REMOTE.md` and `DESIGN.md` sections | Ready for a third person |

Cards 6 to 8 carry the security weight and should each get a security review
before merging. Card 7 must first confirm how each CLI forks a session and
restricts tools; if one cannot, that CLI gets the context-pack path.

## 10. Mockup

`docs/office-mockup/index.html` is one static file. It loads the app's own
`public/style.css` by relative path, so the top bar, the panels and the tab row
are the real ones; the room's art is the app's, in `public/assets/office/`. Desks, names and the panel are clickable: click a desk and
the agent walks there, or walk it with the arrow keys. States can also be opened by hash:

| Hash | Shows |
|---|---|
| (none) | The room, a visitor at my desk |
| `#hover=mara` | The same, with one status bubble open |
| `#at=mara&panel=desk` | At a teammate's desk, Chat |
| `#at=mara&panel=desk&page=live` | The same, Live |
| `#panel=thread&thread=priya` | What a teammate asked my agent, read-only |
| `#at=jonas&panel=desk` | An Away teammate: the question waits |
| `#panel=mine` | My own panel, with the tab row at its top |
| `#closed=1` | The left panel hidden; the reopen strip carries the unread count |
| `#rename=desk` (or `rename=row`) | Renaming my agent in place |
| `#out=1` | Stepped out |
| `#view=team` | Phone: the Teammates list (use a phone-width window) |
| `&n=12` | Twelve members instead of six |
| `&sky=day` (also `morning`, `evening`) | Another time of day in the windows |
| `&theme=light` | The app's light theme |

All names and work in it are made up.

## 11. Open questions for the owner

Each with a recommended answer. **As built, every recommendation below is the
default that shipped**, with these notes: (2) Live is the terminal, and the
join question has no answer pre-picked; joining from the command line leaves
it at No. (6) and (7) "ask me first" and the phone ping were not built: an
answer never waits for approval and nothing pings; Block and stepping out
are the controls. (8) the server gives each new member the least-used
character sheet. (9) no end-to-end encryption: REMOTE.md says plainly what the
operator can read. (13) waiting questions are held at the two ends.

1. **What is the read-only page called?** The mockup uses **Live** as a
   working name. Alternatives: View, Peek, Watch, Screen. *Recommend: Live.*
   It says the two things that matter, that it is happening now and that
   there is no history, and it reads well beside Chat.
2. **Is Live the Agent007 terminal or the chat page, and is it on by
   default?** *Recommend: the terminal* (it shows the work; the chat page is
   the owner's private conversation). *Decided 12/10 by the owner: the
   terminal, and always on.* Joining used to ask "Let teammates at your desk
   watch your Agent007 screen?" with no answer pre-picked; that question is
   gone. "Remove that question and always allow. We add an option to disallow
   when this is a problem reported by users." (section 8.3)
3. **How long does a waiting question keep?** *Recommend: 7 days, 5 per
   asker and agent* (section 6.5).
4. **Should the status outlive the agent's turn?** Today it is cleared when the
   turn ends, so an idle agent would mostly show the fallback. *Recommend: keep
   the last line for its 30 minutes in the office only*, and leave the app's own
   bar as it is.
5. **Do I see others while stepped out?** *Recommend: no.* Out means
   disconnected, which is the simplest promise to keep and to explain.
6. **Should an answer wait for the owner's approval?** *Recommend: no by
   default*, since asking without interrupting the colleague is the point.
   Offer "ask me first" as a per-app setting in card 9 for those who want it.
7. **A phone ping when someone asks?** *Recommend: off, with a setting.*
8. **What does a member's agent look like?** Six character sheets exist.
   *Recommend: the server gives each new member the least-used sheet*, so
   neighbours differ; picking your own can come later.
9. **Should the office server be unable to read what it relays?** End-to-end
    encryption between apps would do that, at the cost of key exchange in the
    invite. *Recommend: not in the first version.* The team hosts the server
    itself; say plainly in the docs that its operator can read traffic.
10. **Does the answering run cost matter?** Each answer spends the host's
    tokens. *Recommend: the limits in 6.4, and the count on each
    teammate's row.* Revisit if a team grows.
11. **One office per app, or several?** *Recommend: one.* It keeps "where is my
    agent" a question with one answer.
12. **Should the host approve each visit?** Walking to a desk makes a visit
    visible but does not ask permission. *Recommend: no approval.* Asking
    without interrupting the colleague is the point; the block list and
    stepping out cover the cases where that is not wanted.
13. **Should the office server hold waiting questions?** Held at the two ends,
    a question moves only while both apps are connected together. *Recommend:
    the two ends for the first version*, so the server keeps storing nothing;
    add a server-side queue, encrypted to the host's app, if the team finds
    questions getting stuck.
14. **Are the generated people good enough to keep?** The room's six people
    are generated in the concept's style, as the owner asked. They hold up in
    the mockup: one person per sheet in all frames, and they walk in four
    directions. What they do not have is a hand-made sprite's exactness: two
    stride frames a direction, and two of the six sit slightly lower at the
    desk. *Recommend: keep them for the first version, and fix single frames
    by hand only where the walk or the seat looks wrong in the running app.*
    Today's six character sheets stay for the tab row.
