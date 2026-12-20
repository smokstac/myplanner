/**
 * The planner.
 *
 * Given the open todos, everything already on the calendar, and the user's
 * working hours, produce concrete blocks of time that:
 *
 *   1. never overlap an existing commitment,
 *   2. finish each todo as early as possible,
 *   3. use the largest contiguous chunk each gap allows, rather than
 *      scattering the work into scraps.
 *
 * The algorithm is a greedy earliest-fit over the free-interval set. Todos claim
 * time one at a time in priority order; each placement is carved out of the free
 * set before the next todo is considered, so conflicts are impossible by
 * construction. Greedy earliest-fit gives (2) directly, and gives (3) because a
 * chunk always expands to fill its gap up to the remaining work.
 *
 * A todo is never left off the calendar. Each one works down a ladder, stopping
 * at the first rung that books everything:
 *
 *   1. working hours, as early as possible;
 *   2. if that misses the deadline: working hours, then free time outside them,
 *      all before the deadline;
 *   3. working hours beyond the planning horizon;
 *   4. the same, with the todo's own block limits relaxed (min block, no-split);
 *   5. as a last resort, free time outside working hours, near or far.
 *
 * Every rung only ever uses time that is actually free, and anything booked
 * below rung 1 is reported in `PlanResult.adjusted` so it is never silent.
 */

import type {
  CalendarEvent,
  PlanResult,
  ScheduledBlock,
  Settings,
  Todo,
} from '../types';
import { PRIORITY_WEIGHT } from '../types';
import {
  addLocalDays,
  endOfLocalDay,
  intersect,
  localTimeOn,
  MINUTE,
  normalize,
  parseHm,
  snapUp,
  startOfLocalDay,
  subtract,
  type Interval,
} from './time';

export interface PlanInput {
  todos: Todo[];
  /** Every known event: external commitments and blocks this app created. */
  events: CalendarEvent[];
  settings: Settings;
  /** Injected for testability. */
  now: number;
}

/** Expand the weekly working-hours template into concrete instants. */
export function buildWorkingWindows(settings: Settings, from: number, to: number): Interval[] {
  const windows: Interval[] = [];
  let day = startOfLocalDay(from);
  const lastDay = startOfLocalDay(to);

  while (day <= lastDay) {
    const schedule = settings.week[new Date(day).getDay()];
    if (schedule?.enabled) {
      for (const w of schedule.windows) {
        const startMin = parseHm(w.start);
        const endMin = parseHm(w.end);
        if (startMin === null || endMin === null || endMin <= startMin) continue;
        windows.push({ start: localTimeOn(day, startMin), end: localTimeOn(day, endMin) });
      }
    }
    day = addLocalDays(day, 1);
  }

  return intersect(windows, { start: from, end: to });
}

/**
 * Free-time windows outside working hours: the overflow window on days off, and
 * the parts of it before and after the working day on days on. A gap inside the
 * working day (lunch) is deliberately not offered — it was carved out on purpose.
 */
export function buildOverflowWindows(settings: Settings, from: number, to: number): Interval[] {
  const startMin = parseHm(settings.overflowWindow?.start ?? '');
  const endMin = parseHm(settings.overflowWindow?.end ?? '');
  if (startMin === null || endMin === null || endMin <= startMin) return [];

  const windows: Interval[] = [];
  let day = startOfLocalDay(from);
  const lastDay = startOfLocalDay(to);

  while (day <= lastDay) {
    const open = localTimeOn(day, startMin);
    const close = localTimeOn(day, endMin);

    const schedule = settings.week[new Date(day).getDay()];
    const spans = (schedule?.enabled ? schedule.windows : [])
      .map((w) => [parseHm(w.start), parseHm(w.end)] as const)
      .filter(([a, b]) => a !== null && b !== null && b > a);

    if (spans.length === 0) {
      windows.push({ start: open, end: close });
    } else {
      const dayStart = localTimeOn(day, Math.min(...spans.map(([a]) => a!)));
      const dayEnd = localTimeOn(day, Math.max(...spans.map(([, b]) => b!)));
      if (dayStart > open) windows.push({ start: open, end: Math.min(dayStart, close) });
      if (close > dayEnd) windows.push({ start: Math.max(dayEnd, open), end: close });
    }
    day = addLocalDays(day, 1);
  }

  return intersect(windows, { start: from, end: to });
}

/** A work block the planner must leave exactly where it is. */
export function isFixedBlock(ev: CalendarEvent, todo: Todo | undefined): boolean {
  if (!ev.todoId) return false;
  if (!todo || todo.status === 'done') return false;
  return Boolean(todo.pinned || ev.locked);
}

/**
 * Time that is unavailable to the planner: real commitments, plus every work
 * block that is pinned or locked. Blocks that are still free to move are
 * ignored, because this run is about to regenerate them.
 */
export function busyIntervals(
  events: CalendarEvent[],
  todos: Todo[],
  settings: Settings,
): Interval[] {
  const byId = new Map(todos.map((t) => [t.id, t]));
  const busy: Interval[] = [];

  for (const ev of events) {
    if (!ev.busy) continue;

    // Orphaned or movable block: not a real constraint, it gets replanned.
    if (ev.todoId && !isFixedBlock(ev, byId.get(ev.todoId))) continue;

    const start = new Date(ev.start).getTime();
    const end = new Date(ev.end).getTime();
    if (Number.isNaN(start) || Number.isNaN(end)) continue;

    if (ev.allDay) {
      if (!settings.allDayEventsBlock) continue;
      // All-day ranges are half-open; step back inside the range before
      // expanding so a single-day event does not swallow the following day.
      busy.push({ start: startOfLocalDay(start), end: endOfLocalDay(Math.max(start, end - 1)) });
      continue;
    }

    if (end > start) busy.push({ start, end });
  }

  return normalize(busy);
}

function orderTodos(todos: Todo[], strategy: Settings['sortStrategy']): Todo[] {
  const due = (t: Todo) => (t.dueAt ? new Date(t.dueAt).getTime() : Number.POSITIVE_INFINITY);
  const created = (t: Todo) => new Date(t.createdAt).getTime();
  const prio = (t: Todo) => PRIORITY_WEIGHT[t.priority];

  const comparators: Record<Settings['sortStrategy'], (a: Todo, b: Todo) => number> = {
    // Earliest deadline first: the standard choice when deadlines are the thing
    // you actually care about missing.
    deadline: (a, b) => due(a) - due(b) || prio(b) - prio(a) || created(a) - created(b),
    priority: (a, b) => prio(b) - prio(a) || due(a) - due(b) || created(a) - created(b),
    manual: (a, b) => created(a) - created(b),
  };

  return [...todos].sort(comparators[strategy]);
}

export function remainingMinutes(todo: Todo): number {
  return Math.max(0, Math.round(todo.estimateMinutes - todo.loggedMinutes));
}

interface Placement {
  start: number;
  end: number;
  minutes: number;
}

/**
 * Find the earliest usable slice of `free` for a todo with `remaining` minutes
 * left. Returns null when nothing in the horizon fits.
 */
function findPlacement(
  free: Interval[],
  remaining: number,
  todo: Todo,
  settings: Settings,
  notBefore: number,
): Placement | null {
  const granularity = Math.max(1, settings.granularityMinutes);
  // A todo shorter than its own minimum chunk still deserves to be scheduled.
  const minChunk = Math.min(todo.minChunkMinutes, remaining);
  const maxChunk = todo.splittable
    ? Math.min(todo.maxChunkMinutes ?? Number.POSITIVE_INFINITY, remaining)
    : remaining;

  for (const gap of free) {
    if (gap.end <= notBefore) continue;

    const start = snapUp(Math.max(gap.start, notBefore), granularity);
    const availableMinutes = Math.floor((gap.end - start) / MINUTE);
    if (availableMinutes <= 0) continue;

    let take = Math.min(maxChunk, availableMinutes);

    // Interior chunks stay on the grid so the calendar stays readable. The final
    // chunk keeps its exact length instead — rounding it down would leave a
    // sub-granularity crumb that can never be scheduled.
    if (take < remaining) take = Math.floor(take / granularity) * granularity;

    if (take < minChunk) continue;
    if (!todo.splittable && take < remaining) continue;

    return { start, end: start + take * MINUTE, minutes: take };
  }

  return null;
}

/** How far past the planning horizon the fallback rungs will look. */
const EXTENDED_DAYS = 365;

type PoolName = 'work' | 'off' | 'extWork' | 'extOff';

/**
 * Every pool of free time the ladder can draw on. Pools never overlap each
 * other, and every placement is carved out of all of them, so two todos can
 * never be booked into the same minute whichever rung they used.
 */
type Pools = Partial<Record<PoolName, Interval[]>>;

interface Slot extends Placement {
  pool: PoolName;
}

interface Fill {
  slots: Slot[];
  remaining: number;
  pools: Pools;
}

/**
 * Greedily book `remaining` minutes for a todo from the named pools, in order.
 * `latest` clips every pool so nothing ends after it. Returns new pools rather
 * than mutating, which is what lets the ladder try a rung and walk away from it.
 */
function fill(
  pools: Pools,
  names: PoolName[],
  remaining: number,
  todo: Todo,
  settings: Settings,
  notBefore: number,
  bufferMs: number,
  latest?: number,
): Fill {
  let current = pools;
  const slots: Slot[] = [];
  let left = remaining;
  // Bounded so a pathological input can never spin.
  let guard = 500;

  for (const name of names) {
    while (left > 0 && guard-- > 0) {
      const pool = current[name];
      if (!pool) break;
      const gaps =
        latest === undefined
          ? pool
          : intersect(pool, { start: Number.NEGATIVE_INFINITY, end: latest });

      const placement = findPlacement(gaps, left, todo, settings, notBefore);
      if (!placement) break;

      slots.push({ ...placement, pool: name });

      // The buffer is consumed too, so the next block cannot butt up against it.
      const cut = [{ start: placement.start, end: placement.end + bufferMs }];
      const next: Pools = {};
      for (const key of Object.keys(current) as PoolName[]) {
        next[key] = subtract(current[key]!, cut);
      }
      current = next;
      left -= placement.minutes;
    }
  }

  return { slots, remaining: left, pools: current };
}

/**
 * Plan one todo around everything already on the calendar, touching nothing
 * else. Used to book a new todo when auto-plan is off: the rest of the plan stays
 * exactly as the user left it, but the new todo still lands on the calendar.
 */
export function planAround(
  todo: Todo,
  events: CalendarEvent[],
  settings: Settings,
  now: number,
): PlanResult {
  // Every existing work block becomes plain busy time. Left tagged with its
  // todo, a block whose todo is not in this run would be ignored as an orphan.
  const frozen = events.map((e) => (e.todoId ? { ...e, todoId: undefined } : e));
  return plan({ todos: [todo], events: frozen, settings, now });
}

/**
 * Produce a full plan. Pure: same inputs always give the same blocks.
 */
export function plan(input: PlanInput): PlanResult {
  const { todos, events, settings, now } = input;

  const granularity = Math.max(1, settings.granularityMinutes);
  const from = snapUp(now + settings.leadTimeMinutes * MINUTE, granularity);
  const to = endOfLocalDay(addLocalDays(now, Math.max(0, settings.horizonDays)));

  const busy = busyIntervals(events, todos, settings);
  const hasOverflowWindow = buildOverflowWindows(settings, from, to).length > 0;

  let pools: Pools = {
    work: subtract(buildWorkingWindows(settings, from, to), busy),
    off: subtract(buildOverflowWindows(settings, from, to), busy),
  };

  /**
   * Time beyond the horizon is only worth computing once something does not fit
   * inside it, so it is built on first use. `reach` is how far it needs to go.
   */
  const withExtended = (p: Pools, reach: number): Pools => {
    if (p.extWork) return p;
    const end = endOfLocalDay(addLocalDays(Math.max(to, reach), EXTENDED_DAYS));
    return {
      ...p,
      extWork: subtract(buildWorkingWindows(settings, to, end), busy),
      extOff: subtract(buildOverflowWindows(settings, to, end), busy),
    };
  };

  const blocks: ScheduledBlock[] = [];
  const unplaced: PlanResult['unplaced'] = [];
  const adjusted: PlanResult['adjusted'] = [];
  const atRisk: PlanResult['atRisk'] = [];

  const active = todos.filter((t) => t.status !== 'done' && remainingMinutes(t) > 0);

  for (const todo of orderTodos(active, settings.sortStrategy)) {
    const dueMs = todo.dueAt ? new Date(todo.dueAt).getTime() : null;

    // Blocks held in place: a pinned todo's whole schedule, or individual
    // blocks the user dragged. Their time was already withheld from the pools by
    // busyIntervals, so nothing else can claim it.
    const todoBlocks: ScheduledBlock[] = events
      .filter((e) => e.todoId === todo.id && isFixedBlock(e, todo))
      .map<ScheduledBlock>((e) => {
        const end = new Date(e.end).getTime();
        return {
          todoId: todo.id,
          start: e.start,
          end: e.end,
          minutes: Math.round((end - new Date(e.start).getTime()) / MINUTE),
          chunkIndex: 0,
          chunkCount: 0,
          pastDue: dueMs !== null && end > dueMs,
          fixed: true,
        };
      });

    // Work already covered by a fixed block does not need planning again.
    let remaining = Math.max(
      0,
      remainingMinutes(todo) - todoBlocks.reduce((n, b) => n + b.minutes, 0),
    );

    if (todo.pinned) {
      // Pinning means "this schedule is final" — no further placement.
      todoBlocks.forEach((b, i) => {
        b.chunkIndex = i + 1;
        b.chunkCount = todoBlocks.length;
      });
      blocks.push(...todoBlocks);
      continue;
    }

    const earliest = todo.earliestStartAt
      ? Math.max(from, new Date(todo.earliestStartAt).getTime())
      : from;
    const bufferMs = Math.max(0, todo.bufferMinutes) * MINUTE;

    const finishOf = (f: Fill) => Math.max(...f.slots.map((s) => s.end));
    const onTime = (f: Fill) =>
      f.remaining === 0 && (dueMs === null || f.slots.length === 0 || finishOf(f) <= dueMs);

    const placed: Array<Slot & { relaxed: boolean }> = [];
    const keep = (f: Fill, relaxed: boolean) => {
      for (const s of f.slots) placed.push({ ...s, relaxed });
      pools = f.pools;
      remaining = f.remaining;
    };

    // Rung 1 — working hours, as early as possible.
    const strict = fill(pools, ['work'], remaining, todo, settings, earliest, bufferMs);
    let chosen = strict;

    // Rung 2 — the earliest working time misses the deadline. Try to finish by
    // it, using working hours first and free time outside them only as needed.
    if (!onTime(strict) && dueMs !== null && settings.overflowEnabled && hasOverflowWindow) {
      const rescue = fill(pools, ['work', 'off'], remaining, todo, settings, earliest, bufferMs, dueMs);
      if (rescue.remaining === 0) chosen = rescue;
    }
    keep(chosen, false);

    // Rung 3 — still not fully booked: look past the horizon, honouring the todo.
    if (remaining > 0) {
      pools = withExtended(pools, earliest);
      keep(fill(pools, ['extWork'], remaining, todo, settings, earliest, bufferMs), false);
    }

    // Rung 4 — the todo's own limits (min block, "can be split") are what is
    // in the way. Relax them rather than leave it off the calendar.
    if (remaining > 0) {
      const relaxedTodo: Todo = { ...todo, splittable: true, minChunkMinutes: granularity };
      keep(
        fill(pools, ['work', 'extWork'], remaining, relaxedTodo, settings, earliest, bufferMs),
        true,
      );
      // Rung 5 — last resort, outside working hours.
      if (remaining > 0) {
        keep(
          fill(pools, ['off', 'extOff'], remaining, relaxedTodo, settings, earliest, bufferMs),
          true,
        );
      }
    }

    for (const s of placed) {
      todoBlocks.push({
        todoId: todo.id,
        start: new Date(s.start).toISOString(),
        end: new Date(s.end).toISOString(),
        minutes: s.minutes,
        chunkIndex: 0, // assigned once the total is known
        chunkCount: 0,
        pastDue: dueMs !== null && s.end > dueMs,
        fixed: false,
        offHours: s.pool === 'off' || s.pool === 'extOff' || undefined,
        relaxed: s.relaxed || undefined,
        beyondHorizon: s.pool === 'extWork' || s.pool === 'extOff' || undefined,
      });
    }

    // Fixed and freshly placed blocks interleave in time, so number them
    // together — "2/3" should mean the second block of the day, not the second
    // one the planner happened to create.
    todoBlocks.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
    todoBlocks.forEach((b, i) => {
      b.chunkIndex = i + 1;
      b.chunkCount = todoBlocks.length;
    });
    blocks.push(...todoBlocks);

    const minutesWhere = (pick: (b: ScheduledBlock) => boolean | undefined) =>
      todoBlocks.filter(pick).reduce((n, b) => n + b.minutes, 0);

    const offMinutes = minutesWhere((b) => b.offHours);
    if (offMinutes > 0) {
      adjusted.push({
        todoId: todo.id,
        kind: 'offHours',
        minutes: offMinutes,
        message:
          dueMs !== null && todoBlocks.every((b) => !b.pastDue)
            ? 'Some of it is outside working hours, to finish before the deadline.'
            : 'Some of it is outside working hours, because nothing else was free.',
      });
    }
    const beyondMinutes = minutesWhere((b) => b.beyondHorizon);
    if (beyondMinutes > 0) {
      adjusted.push({
        todoId: todo.id,
        kind: 'beyondHorizon',
        minutes: beyondMinutes,
        message: `Some of it is booked past the ${settings.horizonDays}-day planning horizon, because the time before it is full.`,
      });
    }
    const relaxedMinutes = minutesWhere((b) => b.relaxed);
    if (relaxedMinutes > 0) {
      adjusted.push({
        todoId: todo.id,
        kind: 'relaxed',
        minutes: relaxedMinutes,
        message: todo.splittable
          ? 'Booked in blocks smaller than its minimum, because no gap was big enough.'
          : 'Split into several blocks, because no single gap was big enough.',
      });
    }

    if (remaining > 0) {
      unplaced.push({
        todoId: todo.id,
        remainingMinutes: remaining,
        reason: `No free time found in the next ${EXTENDED_DAYS + settings.horizonDays} days.`,
      });
    } else if (dueMs !== null && todoBlocks.length > 0) {
      const finish = todoBlocks[todoBlocks.length - 1].end;
      if (new Date(finish).getTime() > dueMs) {
        atRisk.push({ todoId: todo.id, finishesAt: finish, dueAt: todo.dueAt! });
      }
    }
  }

  blocks.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

  return {
    blocks,
    unplaced,
    adjusted,
    atRisk,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
  };
}
