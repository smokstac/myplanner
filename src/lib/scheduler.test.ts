import { describe, expect, it } from 'vitest';

import { plan, planAround } from './scheduler';
import { DEFAULT_SETTINGS, makeTodo } from './defaults';
import type { CalendarEvent, Settings, Todo } from '../types';

/**
 * All fixtures are built with local-time constructors so the suite passes in any
 * timezone. 2025-01-06 is a Monday.
 */
const at = (day: number, hour: number, minute = 0) =>
  new Date(2025, 0, day, hour, minute, 0, 0).getTime();

const iso = (day: number, hour: number, minute = 0) => new Date(at(day, hour, minute)).toISOString();

const NINE_TO_FIVE: Settings = {
  ...DEFAULT_SETTINGS,
  week: {
    0: { enabled: false, windows: [] },
    1: { enabled: true, windows: [{ start: '09:00', end: '17:00' }] },
    2: { enabled: true, windows: [{ start: '09:00', end: '17:00' }] },
    3: { enabled: true, windows: [{ start: '09:00', end: '17:00' }] },
    4: { enabled: true, windows: [{ start: '09:00', end: '17:00' }] },
    5: { enabled: true, windows: [{ start: '09:00', end: '17:00' }] },
    6: { enabled: false, windows: [] },
  },
  granularityMinutes: 15,
  leadTimeMinutes: 0,
  horizonDays: 14,
};

function todo(patch: Partial<Todo> = {}): Todo {
  return makeTodo(NINE_TO_FIVE, {
    title: 'Task',
    createdAt: iso(1, 0),
    minChunkMinutes: 30,
    maxChunkMinutes: undefined,
    bufferMinutes: 0,
    ...patch,
  });
}

function meeting(patch: Partial<CalendarEvent> & { start: string; end: string }): CalendarEvent {
  return {
    id: `ev_${patch.start}`,
    source: 'local',
    calendarId: 'local',
    title: 'Meeting',
    allDay: false,
    busy: true,
    ...patch,
  };
}

/** Monday 08:00 — before the working day starts. */
const MONDAY_8AM = at(6, 8);

const span = (b: { start: string; end: string }) =>
  `${new Date(b.start).toTimeString().slice(0, 5)}-${new Date(b.end).toTimeString().slice(0, 5)}`;

const dayOf = (b: { start: string }) => new Date(b.start).getDate();

describe('plan', () => {
  it('books a simple task at the first working minute', () => {
    const t = todo({ estimateMinutes: 60 });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.blocks).toHaveLength(1);
    expect(span(result.blocks[0])).toBe('09:00-10:00');
    expect(result.unplaced).toHaveLength(0);
  });

  it('splits around an existing meeting, taking the largest chunk each gap allows', () => {
    const t = todo({ estimateMinutes: 240 });
    const events = [meeting({ start: iso(6, 12), end: iso(6, 13) })];

    const result = plan({ todos: [t], events, settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.blocks.map(span)).toEqual(['09:00-12:00', '13:00-14:00']);
    expect(result.blocks.map((b) => b.minutes)).toEqual([180, 60]);
    expect(result.blocks[0].chunkCount).toBe(2);
  });

  it('never overlaps a busy event', () => {
    const t = todo({ estimateMinutes: 300, minChunkMinutes: 15 });
    const events = [
      meeting({ start: iso(6, 10), end: iso(6, 11) }),
      meeting({ start: iso(6, 14), end: iso(6, 15, 30) }),
    ];

    const result = plan({ todos: [t], events, settings: NINE_TO_FIVE, now: MONDAY_8AM });

    for (const block of result.blocks) {
      const bs = new Date(block.start).getTime();
      const be = new Date(block.end).getTime();
      for (const ev of events) {
        const es = new Date(ev.start).getTime();
        const ee = new Date(ev.end).getTime();
        expect(bs < ee && es < be).toBe(false);
      }
    }
    expect(result.blocks.reduce((n, b) => n + b.minutes, 0)).toBe(300);
  });

  it('honours a maximum block length', () => {
    const t = todo({ estimateMinutes: 240, maxChunkMinutes: 90 });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.blocks.every((b) => b.minutes <= 90)).toBe(true);
    expect(result.blocks.reduce((n, b) => n + b.minutes, 0)).toBe(240);
  });

  it('turns a max block length plus a buffer into a real break', () => {
    const t = todo({ estimateMinutes: 240, maxChunkMinutes: 90, bufferMinutes: 15 });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.blocks.map(span)).toEqual([
      '09:00-10:30',
      '10:45-12:15',
      '12:30-13:30',
    ]);
    expect(result.blocks.reduce((n, b) => n + b.minutes, 0)).toBe(240);
  });

  it('leaves the requested buffer between consecutive blocks', () => {
    const a = todo({ id: 'a', title: 'A', estimateMinutes: 60, bufferMinutes: 30 });
    const b = todo({ id: 'b', title: 'B', estimateMinutes: 60, createdAt: iso(1, 1) });

    const result = plan({
      todos: [a, b],
      events: [],
      settings: { ...NINE_TO_FIVE, sortStrategy: 'manual' },
      now: MONDAY_8AM,
    });

    expect(span(result.blocks[0])).toBe('09:00-10:00');
    expect(span(result.blocks[1])).toBe('10:30-11:30');
  });

  it('keeps an unsplittable task in one piece, waiting for a gap that fits', () => {
    const t = todo({ estimateMinutes: 240, splittable: false });
    const events = [meeting({ start: iso(6, 12), end: iso(6, 13) })];

    const result = plan({ todos: [t], events, settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.blocks).toHaveLength(1);
    expect(span(result.blocks[0])).toBe('13:00-17:00');
  });

  it('gives the earliest slot to the tighter deadline', () => {
    const later = todo({ id: 'later', title: 'Later', estimateMinutes: 240, dueAt: iso(8, 17) });
    const sooner = todo({
      id: 'sooner',
      title: 'Sooner',
      estimateMinutes: 240,
      dueAt: iso(7, 17),
      createdAt: iso(1, 2), // created second, so ordering must come from the deadline
    });

    const result = plan({
      todos: [later, sooner],
      events: [],
      settings: NINE_TO_FIVE,
      now: MONDAY_8AM,
    });

    expect(result.blocks[0].todoId).toBe('sooner');
    expect(span(result.blocks[0])).toBe('09:00-13:00');
  });

  it('only schedules the work that is actually left', () => {
    const t = todo({ estimateMinutes: 120, loggedMinutes: 90 });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0].minutes).toBe(30);
  });

  it('respects an earliest start date', () => {
    const t = todo({ estimateMinutes: 60, earliestStartAt: iso(7, 14) });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(dayOf(result.blocks[0])).toBe(7);
    expect(span(result.blocks[0])).toBe('14:00-15:00');
  });

  it('ignores events marked free', () => {
    const t = todo({ estimateMinutes: 60 });
    const events = [meeting({ start: iso(6, 9), end: iso(6, 10), busy: false })];

    const result = plan({ todos: [t], events, settings: NINE_TO_FIVE, now: MONDAY_8AM });
    expect(span(result.blocks[0])).toBe('09:00-10:00');
  });

  it('skips weekends and rolls into the next working day', () => {
    // Friday 15:00, three hours of work: one hour Friday, two on Monday.
    const t = todo({ estimateMinutes: 180, minChunkMinutes: 60 });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: at(10, 15) });

    expect(dayOf(result.blocks[0])).toBe(10); // Friday
    expect(span(result.blocks[0])).toBe('15:00-17:00');
    expect(dayOf(result.blocks[1])).toBe(13); // the following Monday
  });

  it('leaves pinned blocks where they are and plans around them', () => {
    const pinned = todo({ id: 'pinned', title: 'Pinned', estimateMinutes: 60, pinned: true });
    const other = todo({ id: 'other', title: 'Other', estimateMinutes: 60 });

    const events = [
      meeting({
        id: 'blk1',
        title: 'Pinned',
        start: iso(6, 11),
        end: iso(6, 12),
        todoId: 'pinned',
        chunkIndex: 1,
        chunkCount: 1,
      }),
    ];

    const result = plan({
      todos: [pinned, other],
      events,
      settings: NINE_TO_FIVE,
      now: MONDAY_8AM,
    });

    const pinnedBlock = result.blocks.find((b) => b.todoId === 'pinned')!;
    const otherBlock = result.blocks.find((b) => b.todoId === 'other')!;

    expect(span(pinnedBlock)).toBe('11:00-12:00');
    expect(span(otherBlock)).toBe('09:00-10:00');
  });

  it('holds a locked block in place and plans the rest around it', () => {
    // 4h of work, 1h already dropped by hand at 15:00.
    const t = todo({ id: 'a', estimateMinutes: 240 });
    const events = [
      meeting({
        id: 'blk1',
        title: 'Task',
        start: iso(6, 15),
        end: iso(6, 16),
        todoId: 'a',
        locked: true,
      }),
    ];

    const result = plan({ todos: [t], events, settings: NINE_TO_FIVE, now: MONDAY_8AM });

    const locked = result.blocks.find((b) => b.fixed)!;
    expect(span(locked)).toBe('15:00-16:00');

    // The remaining 3h fill the morning, stopping short of the locked block.
    const planned = result.blocks.filter((b) => !b.fixed);
    expect(planned.map(span)).toEqual(['09:00-12:00']);
    expect(result.blocks.reduce((n, b) => n + b.minutes, 0)).toBe(240);
    expect(result.unplaced).toHaveLength(0);
  });

  it('numbers locked and planned blocks together in time order', () => {
    const t = todo({ id: 'a', estimateMinutes: 120 });
    const events = [
      meeting({
        id: 'blk1',
        title: 'Task',
        start: iso(6, 14),
        end: iso(6, 15),
        todoId: 'a',
        locked: true,
      }),
    ];

    const result = plan({ todos: [t], events, settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.blocks.map((b) => `${b.chunkIndex}/${b.chunkCount} ${span(b)}`)).toEqual([
      '1/2 09:00-10:00',
      '2/2 14:00-15:00',
    ]);
  });

  it('does not let another todo claim a locked block’s time', () => {
    const a = todo({ id: 'a', title: 'A', estimateMinutes: 60 });
    const b = todo({ id: 'b', title: 'B', estimateMinutes: 480, createdAt: iso(1, 1) });
    const events = [
      meeting({
        id: 'blk1',
        title: 'A',
        start: iso(6, 13),
        end: iso(6, 14),
        todoId: 'a',
        locked: true,
      }),
    ];

    const result = plan({
      todos: [a, b],
      events,
      settings: { ...NINE_TO_FIVE, sortStrategy: 'manual' },
      now: MONDAY_8AM,
    });

    const bBlocks = result.blocks.filter((x) => x.todoId === 'b');
    for (const block of bBlocks) {
      expect(span(block)).not.toBe('13:00-14:00');
      expect(
        new Date(block.start).getTime() < at(6, 14) &&
          at(6, 13) < new Date(block.end).getTime(),
      ).toBe(false);
    }
  });

  it('counts a locked block toward the estimate rather than adding to it', () => {
    const t = todo({ id: 'a', estimateMinutes: 60 });
    const events = [
      meeting({
        id: 'blk1',
        title: 'Task',
        start: iso(6, 15),
        end: iso(6, 16),
        todoId: 'a',
        locked: true,
      }),
    ];

    const result = plan({ todos: [t], events, settings: NINE_TO_FIVE, now: MONDAY_8AM });

    // The locked hour already covers the whole estimate.
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0].fixed).toBe(true);
  });

  it('books work the horizon cannot hold beyond it, instead of dropping it', () => {
    // horizonDays: 1 means today plus one more day — Monday and Tuesday, so 16
    // working hours against 24 hours of work. The last 8 hours must still land.
    const t = todo({ estimateMinutes: 8 * 60 * 3 });
    const result = plan({
      todos: [t],
      events: [],
      settings: { ...NINE_TO_FIVE, horizonDays: 1 },
      now: MONDAY_8AM,
    });

    expect(result.blocks.reduce((n, b) => n + b.minutes, 0)).toBe(24 * 60);
    expect(result.unplaced).toHaveLength(0);
    expect(result.blocks.filter((b) => b.beyondHorizon).reduce((n, b) => n + b.minutes, 0)).toBe(
      8 * 60,
    );
    expect(result.adjusted.map((a) => a.kind)).toEqual(['beyondHorizon']);
  });

  it('flags a task that fits but finishes after its deadline', () => {
    const t = todo({ estimateMinutes: 8 * 60, dueAt: iso(6, 12) });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.unplaced).toHaveLength(0);
    expect(result.atRisk).toHaveLength(1);
    expect(result.atRisk[0].todoId).toBe(t.id);
  });

  it('does not schedule completed todos', () => {
    const t = todo({ estimateMinutes: 60, status: 'done' });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });
    expect(result.blocks).toHaveLength(0);
  });

  it('starts after the lead time rather than in the past', () => {
    // 10:07 on a Monday, 30 minutes of lead time, snapped to the 15-minute grid.
    const t = todo({ estimateMinutes: 60 });
    const result = plan({
      todos: [t],
      events: [],
      settings: { ...NINE_TO_FIVE, leadTimeMinutes: 30 },
      now: at(6, 10, 7),
    });

    expect(span(result.blocks[0])).toBe('10:45-11:45');
  });

  it('places a task shorter than its own minimum block', () => {
    const t = todo({ estimateMinutes: 10, minChunkMinutes: 30 });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0].minutes).toBe(10);
  });

  it('is deterministic', () => {
    const todos = [
      todo({ id: 'a', estimateMinutes: 150, dueAt: iso(8, 12) }),
      todo({ id: 'b', estimateMinutes: 200, priority: 'urgent' }),
      todo({ id: 'c', estimateMinutes: 45, maxChunkMinutes: 30 }),
    ];
    const events = [meeting({ start: iso(6, 11), end: iso(6, 12) })];

    const first = plan({ todos, events, settings: NINE_TO_FIVE, now: MONDAY_8AM });
    const second = plan({ todos, events, settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(first.blocks).toEqual(second.blocks);
  });
});


describe('always on the calendar', () => {
  const SATURDAY_10AM = at(11, 10);
  const SUNDAY_10AM = iso(12, 10);
  const dayNum = (b: { start: string }) => new Date(b.start).getDate();
  const total = (r: ReturnType<typeof plan>, id: string) =>
    r.blocks.filter((b) => b.todoId === id).reduce((n, b) => n + b.minutes, 0);

  /** No two blocks, and no block and busy event, may share a minute. */
  function expectNoOverlaps(result: ReturnType<typeof plan>, events: CalendarEvent[] = []) {
    const spans = [
      ...result.blocks.map((b) => [new Date(b.start).getTime(), new Date(b.end).getTime()]),
      ...events.filter((e) => e.busy).map((e) => [new Date(e.start).getTime(), new Date(e.end).getTime()]),
    ].sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i++) expect(spans[i][0]).toBeGreaterThanOrEqual(spans[i - 1][1]);
  }

  it('meets a Sunday deadline from Saturday even though weekends are off', () => {
    // The reported bug: it used to book Monday and then flag the task as late.
    const t = todo({ estimateMinutes: 60, dueAt: SUNDAY_10AM });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: SATURDAY_10AM });

    expect(result.blocks).toHaveLength(1);
    expect(dayNum(result.blocks[0])).toBe(11); // Saturday
    expect(new Date(result.blocks[0].end).getTime()).toBeLessThanOrEqual(new Date(SUNDAY_10AM).getTime());
    expect(result.atRisk).toHaveLength(0);
    expect(result.adjusted).toMatchObject([{ todoId: t.id, kind: 'offHours', minutes: 60 }]);
  });

  it('prefers working hours, and only spills out of them for the part that needs it', () => {
    // Monday 08:00, due Monday 12:00, four hours of work: the 09:00-12:00 working
    // time first, then the hour before the day starts for the rest.
    const t = todo({ estimateMinutes: 240, dueAt: iso(6, 12), minChunkMinutes: 30 });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(total(result, t.id)).toBe(240);
    expect(result.atRisk).toHaveLength(0);
    expect(result.blocks.filter((b) => b.offHours).reduce((n, b) => n + b.minutes, 0)).toBe(60);
  });

  it('stays inside working hours when they are enough', () => {
    const t = todo({ estimateMinutes: 120, dueAt: iso(8, 17) }); // due Wednesday
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.blocks.some((b) => b.offHours)).toBe(false);
    expect(result.adjusted).toHaveLength(0);
    expect(span(result.blocks[0])).toBe('09:00-11:00');
  });

  it('keeps the lunch gap out of overflow', () => {
    const lunch: Settings = {
      ...NINE_TO_FIVE,
      week: { ...NINE_TO_FIVE.week, 1: { enabled: true, windows: [{ start: '09:00', end: '12:00' }, { start: '13:00', end: '17:00' }] } },
    };
    // 8h of work due Monday 14:00 cannot be met (even with 08:00-09:00), so it
    // falls back to plain working hours — and must not have used 12:00-13:00.
    const t = todo({ estimateMinutes: 480, dueAt: iso(6, 14) });
    const result = plan({ todos: [t], events: [], settings: lunch, now: MONDAY_8AM });

    for (const b of result.blocks) {
      expect(new Date(b.start).getHours() === 12).toBe(false);
    }
  });

  it('falls back to plain working hours, and flags it, when the deadline is impossible', () => {
    const t = todo({ estimateMinutes: 8 * 60, dueAt: iso(6, 12) });
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(result.unplaced).toHaveLength(0);
    expect(result.atRisk).toHaveLength(1);
    expect(result.blocks.some((b) => b.offHours)).toBe(false);
  });

  it('keeps the old behaviour when overflow is switched off', () => {
    const t = todo({ estimateMinutes: 60, dueAt: SUNDAY_10AM });
    const result = plan({
      todos: [t],
      events: [],
      settings: { ...NINE_TO_FIVE, overflowEnabled: false },
      now: SATURDAY_10AM,
    });

    expect(dayNum(result.blocks[0])).toBe(13); // Monday
    expect(result.atRisk).toHaveLength(1);
  });

  it('never overlaps a meeting when it uses overflow time', () => {
    const events = [meeting({ start: iso(11, 10), end: iso(11, 14) })];
    const t = todo({ estimateMinutes: 120, dueAt: SUNDAY_10AM });
    const result = plan({ todos: [t], events, settings: NINE_TO_FIVE, now: SATURDAY_10AM });

    expect(total(result, t.id)).toBe(120);
    expect(result.atRisk).toHaveLength(0);
    expectNoOverlaps(result, events);
  });

  it('books a todo with no due date, no matter how much is already planned', () => {
    // An earlier deadline hogs the whole 14-day horizon; this one has no deadline
    // and so sorts last. It must still land.
    const hog = todo({ estimateMinutes: 60 * 8 * 10, dueAt: iso(7, 17) });
    const plain = todo({ estimateMinutes: 60 });
    const result = plan({ todos: [hog, plain], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(total(result, plain.id)).toBe(60);
    expect(result.unplaced).toHaveLength(0);
    expectNoOverlaps(result);
  });

  it('splits an unsplittable task when no gap in the whole year is big enough', () => {
    const t = todo({ estimateMinutes: 600, splittable: false }); // 10h; the day is 8h
    const result = plan({ todos: [t], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });

    expect(total(result, t.id)).toBe(600);
    expect(result.blocks.length).toBeGreaterThan(1);
    expect(result.adjusted.map((a) => a.kind)).toContain('relaxed');
    expect(result.unplaced).toHaveLength(0);
  });

  it('books a task whose "not before" date is past the horizon', () => {
    const t = todo({ estimateMinutes: 60, earliestStartAt: iso(6, 9) });
    const far = new Date(2025, 5, 2, 9).toISOString(); // June
    const result = plan({
      todos: [{ ...t, earliestStartAt: far }],
      events: [],
      settings: NINE_TO_FIVE,
      now: MONDAY_8AM,
    });

    expect(result.blocks).toHaveLength(1);
    expect(new Date(result.blocks[0].start).getTime()).toBeGreaterThanOrEqual(new Date(far).getTime());
  });

  it('books a task even when no working day is enabled', () => {
    const allOff: Settings = {
      ...NINE_TO_FIVE,
      week: Object.fromEntries(
        Object.entries(NINE_TO_FIVE.week).map(([k, v]) => [k, { ...v, enabled: false }]),
      ) as Settings['week'],
    };
    const t = todo({ estimateMinutes: 60 });
    const result = plan({ todos: [t], events: [], settings: allOff, now: MONDAY_8AM });

    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0].offHours).toBe(true);
    expect(result.unplaced).toHaveLength(0);
  });

  it('keeps several deadline-driven todos from colliding in overflow time', () => {
    const a = todo({ title: 'A', estimateMinutes: 240, dueAt: SUNDAY_10AM });
    const b = todo({ title: 'B', estimateMinutes: 240, dueAt: SUNDAY_10AM });
    const c = todo({ title: 'C', estimateMinutes: 120 });
    const events = [meeting({ start: iso(11, 12), end: iso(11, 13) })];
    const result = plan({ todos: [a, b, c], events, settings: NINE_TO_FIVE, now: SATURDAY_10AM });

    expect(result.unplaced).toHaveLength(0);
    expectNoOverlaps(result, events);
  });
});

describe('planAround', () => {
  it('books a new todo without disturbing, or colliding with, existing blocks', () => {
    const existing = todo({ title: 'Existing', estimateMinutes: 120 });
    const planned = plan({ todos: [existing], events: [], settings: NINE_TO_FIVE, now: MONDAY_8AM });
    const events: CalendarEvent[] = planned.blocks.map((b, i) => ({
      id: `blk_${i}`, source: 'local', calendarId: 'local', title: 'Existing', start: b.start, end: b.end,
      allDay: false, busy: true, todoId: existing.id,
    }));

    const fresh = todo({ title: 'New', estimateMinutes: 60 });
    const result = planAround(fresh, events, NINE_TO_FIVE, MONDAY_8AM);

    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0].todoId).toBe(fresh.id);
    expect(span(result.blocks[0])).toBe('11:00-12:00'); // right after the existing block
  });
});
