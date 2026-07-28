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

/**
 * Produce a full plan. Pure: same inputs always give the same blocks.
 */
export function plan(input: PlanInput): PlanResult {
  const { todos, events, settings, now } = input;

  const granularity = Math.max(1, settings.granularityMinutes);
  const from = snapUp(now + settings.leadTimeMinutes * MINUTE, granularity);
  const to = endOfLocalDay(addLocalDays(now, Math.max(0, settings.horizonDays)));

  let free = subtract(
    buildWorkingWindows(settings, from, to),
    busyIntervals(events, todos, settings),
  );

  const blocks: ScheduledBlock[] = [];
  const unplaced: PlanResult['unplaced'] = [];
  const atRisk: PlanResult['atRisk'] = [];

  const active = todos.filter((t) => t.status !== 'done' && remainingMinutes(t) > 0);

  for (const todo of orderTodos(active, settings.sortStrategy)) {
    const dueMs = todo.dueAt ? new Date(todo.dueAt).getTime() : null;

    // Blocks held in place: a pinned todo's whole schedule, or individual
    // blocks the user dragged. Their time was already withheld from `free` by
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

    // Bounded so a pathological input can never spin; a real todo needs far
    // fewer passes than this.
    let guard = 500;
    while (remaining > 0 && guard-- > 0) {
      const placement = findPlacement(free, remaining, todo, settings, earliest);
      if (!placement) break;

      todoBlocks.push({
        todoId: todo.id,
        start: new Date(placement.start).toISOString(),
        end: new Date(placement.end).toISOString(),
        minutes: placement.minutes,
        chunkIndex: 0, // assigned once the total is known
        chunkCount: 0,
        pastDue: dueMs !== null && placement.end > dueMs,
        fixed: false,
      });

      // The buffer is consumed too, so the next block cannot butt up against it.
      free = subtract(free, [{ start: placement.start, end: placement.end + bufferMs }]);
      remaining -= placement.minutes;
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

    if (remaining > 0) {
      unplaced.push({
        todoId: todo.id,
        remainingMinutes: remaining,
        reason: todo.splittable
          ? `No free time left in the next ${settings.horizonDays} days.`
          : `Needs one uninterrupted ${remainingMinutes(todo)}-minute block; no gap that large exists.`,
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
    atRisk,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
  };
}
