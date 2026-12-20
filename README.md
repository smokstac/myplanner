# Timeblock

A todo app that books your work onto your calendar. Every todo carries an
estimated duration; the planner finds real gaps in your day and blocks them out,
splitting work into the largest chunks that fit without ever colliding with an
existing commitment.

Runs entirely in the browser. Data lives in `localStorage`, and Google Calendar
is optional — connect it when you want your blocks to show up alongside
everything else.

```bash
npm install
npm run dev
```

Then open <http://localhost:5173>.

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server on port 5173 |
| `npm run build` | Type-check and produce `dist/` |
| `npm test` | Run the scheduler test suite |
| `npm run typecheck` | Types only |

---

## How the planner works

Adding a todo re-plans automatically (turn this off with the **Auto-plan**
toggle, then drive it with **Re-plan now**).

The algorithm is a greedy earliest-fit over your free time:

1. Expand your weekly working hours into concrete windows across the horizon.
2. Subtract everything busy — meetings pulled from Google, commitments you
   entered by hand, and the blocks of any todo you pinned.
3. Take todos one at a time in priority order. Each one grabs the earliest gaps
   it can use, and every placement is carved out of the free set before the next
   todo is considered — so conflicts are impossible by construction.

**A todo never stays off the calendar.** If its first-choice slot does not exist,
the planner works down a ladder and stops at the first rung that books it all:

1. Working hours, as early as possible.
2. If that would miss the deadline: working hours first, then free time outside
   them — evenings and days off, between the *Overflow work from/until* hours in
   Settings — all before the deadline. Lunch gaps inside the working day are not
   used. Switch this off with **Use evenings and days off when a deadline needs it**.
3. Working hours beyond the planning horizon (**Plan ahead** is where the planner
   *prefers* to book, not a wall).
4. The same, relaxing the todo's own limits — blocks smaller than **Min block**,
   or splitting a todo that was marked **Can be split** off.
5. As a last resort, free time outside working hours.

Whenever a todo lands anywhere but rung 1, a blue banner says so, so it is never
silent. If even rung 2 cannot meet a deadline, the todo is booked in plain working
hours as early as possible and flagged as finishing late. Only a calendar with no
free time for a whole year leaves work in the *could not be placed* warning.

With **Auto-plan** off, adding a todo books just that todo around everything
already on the calendar and leaves the rest of the plan exactly as it was.

Two consequences worth understanding:

- **Chunks are as large as each gap allows.** A four-hour task facing a
  three-hour morning and a one-hour afternoon gets `3h + 1h`, not four scattered
  hours.
- **Splitting is preferred when it finishes sooner.** Given a 30-minute gap now
  and a large one later, the planner takes both rather than waiting for a single
  clean block. Raise **Min block** on a todo if you would rather wait than be
  handed a scrap, or untick **Can be split** to demand one unbroken block.

### Dragging a block

Drag any work block to move it — vertically to change the time, across columns
to change the day. It snaps to your grid granularity, and a press without
movement opens the todo instead.

### Resizing a block

Grab a block's top or bottom edge and drag to change how long it is. **The
todo's estimate follows automatically**, so the calendar is a direct way to say
"this is going to take longer than I thought" without opening anything.

The estimate moves by the *delta*, not by the new block length. Stretching a
60-minute block to 90 on a todo estimated at 240 makes it 270 — the time held by
that todo's other blocks is untouched. After any resize, a todo's blocks still
add up to its estimate.

Everything downstream updates: the remaining time in the list, the plan for every
other todo, and — once you sync — the event on Google.

The bottom edge changes the end, the top edge changes the start. Blocks stay
inside their own day and cannot be shrunk below your snap granularity. A block
shrunk to the minimum keeps a smaller grip rather than losing it, so you can
always drag it back out.

**Moving or resizing a block locks it** (🔒). This is deliberate: a hand-placed
block the planner was still free to move would be swept away by the very next
replan. A locked block is held exactly where you put it, its time is withheld
from every other todo, and the rest of that todo's work is planned *around* it.
Release it with **Unlock**, in the todo's Scheduled blocks list.

Locks travel with the event, so a block you dragged on your laptop stays put
after syncing to your phone.

If you drop a block on top of something else, it stays where you put it and gets
a red outline — an explicit override, flagged rather than silently undone.

Locking one block differs from **Pin** on the todo: pinning freezes that todo's
whole schedule and stops planning it entirely.

### Per-todo scheduling metadata

| Field | Effect |
| --- | --- |
| Estimated duration | Total work to book |
| Already done | Only the remainder gets scheduled |
| Due by | Drives ordering; a plan that finishes late is flagged, not silently accepted |
| Not before | Nothing is scheduled earlier than this |
| Can be split | Off = the whole estimate must land in one block |
| Min block | Smallest useful slice; prevents 10-minute scraps |
| Max block | Longest stretch before a break — **pair it with a buffer**, or the two halves just sit back to back |
| Buffer after | Protected gap following every block |
| Pinned | Freezes the current blocks; re-planning routes around them instead of moving them |
| Colour | Google Calendar colour, also used in the UI |

### Global settings

Working hours are per weekday, and each day can have several windows — the
default carves out `12:00–13:00` so nothing gets scheduled over lunch. You can
also set the planning horizon, the snap granularity, how much lead time to leave
before the first block, and who gets time first (earliest deadline, highest
priority, or creation order).

The planner never quietly drops work: anything booked outside your usual limits is
listed in a banner, and a deadline that cannot be met is flagged.

---

## What gets stored, and where

Everything lives in this browser's `localStorage`, under four keys:

| Key | Holds |
| --- | --- |
| `timeblock.todos.v1` | Your todos and all their scheduling metadata |
| `timeblock.events.v1` | Work blocks, manual commitments, pulled Google events |
| `timeblock.settings.v1` | Working hours, planner options, **Google client ID**, target calendar, sync interval |
| `timeblock.ui.v1` | Auto-plan toggle, calendar view (Day/3/Week), todo filter |

So the Google client ID is entered once and kept — it is not something you
re-paste each session.

Two things are deliberately **not** stored:

- **The Google access token.** It is held in memory only, so nothing long-lived
  sits in web storage. On reload the app asks Google for a fresh one silently;
  you only see a prompt if your consent has actually lapsed.
- **Which week you were looking at.** Opening the app lands on today, rather
  than wherever you had scrolled to.

`localStorage` is per-browser and per-origin. A different browser, or a
different port, starts empty — use **Settings → Export backup** to move between
them.

## Connecting Google Calendar

Google requires an OAuth client that belongs to *you*, so there is a one-time
setup. It takes about five minutes.

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and create
   a project (or pick an existing one).
2. **APIs & Services → Library**, search for **Google Calendar API**, enable it.
3. **APIs & Services → OAuth consent screen**:
   - User type **External** is fine for personal use.
   - Fill in the app name and your email.
   - Under **Audience**, add your own Google account as a **Test user**. Without
     this, sign-in fails while the app is unpublished.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**
   - **Authorized JavaScript origins**: `http://localhost:5173`
   - Leave redirect URIs empty — this flow does not use them.
5. Copy the client ID (it ends in `.apps.googleusercontent.com`), open
   **⚙ Settings → Google Calendar** in the app, paste it in, and click
   **Connect**.

Then pick which calendar your blocks are written to, and tick which calendars
count as busy when planning.

The port matters: the origin you registered must match exactly, which is why the
dev server is pinned to 5173. If you deploy this somewhere, add that origin too.

### Pull vs Sync

- **Pull** reads Google and updates the local view. It never writes.
- **Sync** pulls first, re-plans against whatever it found, then writes your
  blocks up.

Pulling before pushing is deliberate: pushing stale blocks would book work on top
of a meeting somebody added since your last sync.

### Background sync

Once connected, the app syncs on a timer — every 15 minutes by default, set
under **⚙ Settings → Google Calendar**, or switched off entirely. By default a
background run pushes as well as pulls; untick the option to make it pull-only.

It also syncs immediately when you connect, and when you reopen the app.

The polling is deliberately conservative:

- **Paused while the tab is in the background**, so it does not burn API quota on
  a view nobody is looking at. Returning to the tab triggers a catch-up sync, but
  only if a full interval has actually elapsed.
- **Never overlaps itself.** A timer tick landing on top of a manual sync is
  dropped rather than double-writing.
- **Stops on an auth failure** instead of retrying a revoked grant forever. You
  get one message and the header offers to reconnect.
- **Quiet unless something happened.** Background runs only raise a toast when
  events actually changed — or when they fail, which is always worth knowing.

The rules live in `src/lib/syncPolicy.ts` and are unit-tested, because every one
of those failure modes is a silent one.

Blocks this app creates are tagged with a private extended property. That tag is
how a later sync recognises them, moves them when the plan changes, and removes
the ones that are no longer needed. **Events without the tag are never touched**
— your own calendar entries are read-only to this app.

Completing or deleting a todo removes its blocks from Google too.

### Scopes and tokens

The app asks for `calendar.events` and `calendar.readonly`.

Because this is a static browser app with no server, it uses the OAuth implicit
flow. There is no refresh token; the access token lives in memory only, lasts
about an hour, and is re-requested silently. A page reload drops it and asks
Google for a fresh one without showing UI, as long as your consent is still on
file. Nothing long-lived is written to web storage.

### Multiple devices

Blocks carry their todo id, so a second browser that connects to the same Google
account will **adopt** the existing blocks on its first pull rather than
duplicating them. Todo metadata itself (estimates, min block sizes, and so on)
lives only in the browser that created it — use **Settings → Export backup** to
move it.

---

## Layout

```
src/
  types.ts                 domain model
  lib/
    time.ts                interval arithmetic, local wall-clock helpers
    scheduler.ts           the planner — pure, and where the real logic lives
    scheduler.test.ts      36 tests covering the scheduling rules
    resize.ts              edge-drag geometry and the estimate delta
    resize.test.ts         16 tests covering snapping, clamping, and estimates
    syncPolicy.ts          when a background sync may run
    syncPolicy.test.ts     9 tests covering the polling rules
    storage.ts             localStorage persistence, export/import
    defaults.ts            default settings, todo factory, colour palette
    google/
      auth.ts              GIS token flow
      api.ts               Calendar v3 REST client
      sync.ts              two-way reconciliation
  state/store.tsx          app state, auto-planning, sync orchestration
  components/              UI
```

`scheduler.ts` is pure — same inputs, same blocks, no clock reads — which is why
the rules can be tested directly.

## Known limits

- Background sync only runs while the app is open in a visible tab. There is no
  service worker, so nothing syncs when the tab is closed.
- The planner treats every busy event as immovable. It will not propose moving
  one of your meetings to make room.
- Todo metadata is per-browser. Only the calendar blocks sync; use
  **Settings → Export backup** to move estimates and constraints between devices.
