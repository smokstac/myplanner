# Timeblock

A browser todo app that books work onto your calendar. Todos carry an estimated
duration; the planner finds real gaps and blocks them out. React + TypeScript +
Vite, `localStorage` for data, optional Google Calendar sync with no backend.

See [README.md](README.md) for behaviour, settings, and Google setup.

## Commands

```bash
npm run dev        # dev server, port 5173
npm test           # scheduler + sync policy tests
npm run typecheck  # types only
npm run build      # typecheck + production build
```

Run `npm test` and `npm run typecheck` before committing. Both are fast.

## Git workflow

**`main` is the protected known-good branch.** It should always typecheck, pass
tests, and run. Do not commit work in progress to it.

Work happens on short-lived branches:

```bash
git switch -c feature/<short-name>          # start
git switch main && git merge --no-ff <name> # finish
```

`--no-ff` keeps each change as one identifiable unit, so reverting a whole
feature stays a single command.

- **Branch** for anything touching `scheduler.ts`, `sync.ts`, or `store.tsx`;
  anything spanning several files; anything exploratory.
- **Straight to main** is fine for typos, copy, and default-value tweaks.

Ask before merging to main. Never force-push, and never rewrite main's history.

The `v0.1.0` tag marks the first fully verified state, as a fallback reference:

```bash
git diff v0.1.0 --stat
```

## Architecture invariants

These are load-bearing and easy to break by accident.

**`src/lib/scheduler.ts` must stay pure.** No `Date.now()`, no I/O — `now` is
passed in. The whole test suite depends on being able to pin the clock. It is
also the only place scheduling decisions belong.

**Conflicts are prevented by construction, not by checking.** Each placement is
subtracted from the free-interval set before the next todo is considered. Do not
add overlap checks after the fact; keep the invariant in the allocation loop.

**Every placement is carved out of every pool.** The planner draws on several pools
of free time (working, off-hours, and each of those beyond the horizon). They are
disjoint, and `fill()` subtracts each placement from all of them. A new pool must
be added there too, or two todos can be booked into the same minute.

**A todo is never left off the calendar.** `plan()` works down a ladder (see the
header of `scheduler.ts`) and anything below rung 1 is reported in
`PlanResult.adjusted`. Do not add a way for a todo to silently go unplaced, and do
not place something outside its normal limits without reporting it.

**New blocks are never locked.** `locked` is set only by the user moving or
resizing a block (and only when it actually changed). Never set it when creating a
block from a plan.

**`events` is deliberately NOT a dependency of the auto-plan effect** in
`store.tsx`. Replanning writes to `events`, so adding it creates an infinite
loop. Changes that must trigger a replan call `bumpCalendar()` instead. This
looks like a missing dependency and is not.

**Never modify a Google event the app did not create.** Ours are tagged with an
`extendedProperties.private.app === APP_TAG` marker. Anything without it is
read-only — it belongs to the user.

**`locked` vs `pinned` are different.** `CalendarEvent.locked` fixes one block
(set by dragging or resizing) while the todo's remaining work is still planned
around it. `Todo.pinned` freezes a todo's entire schedule and stops planning it.

**A resize applies a delta to the estimate, never overwrites it.** A todo split
across several blocks must keep the time held by the others; overwriting would
silently discard it. The invariant to preserve: after any resize, a todo's blocks
still sum to its estimate. See `estimateAfterResize`.

**Port 5173 is pinned** in `vite.config.ts`. Google OAuth authorised origins must
match exactly; changing the port breaks sign-in.

## Testing

`scheduler.test.ts` and `syncPolicy.test.ts` cover the two areas whose failures
are silent — a plan that quietly double-books, or a sync that quietly stops.
Fixtures build dates with local-time constructors so the suite passes in any
timezone; keep it that way.

Add a test for any new scheduling rule. Verify UI changes in the browser rather
than assuming — several real bugs here only showed up when actually driving
the app.
