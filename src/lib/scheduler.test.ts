import { describe, expect, it } from 'vitest';

import { plan } from './scheduler';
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

  it('reports work it could not place inside the horizon', () => {
    // horizonDays: 1 means today plus one more day — Monday and Tuesday, so 16
    // working hours against 24 hours of work.
    const t = todo({ estimateMinutes: 8 * 60 * 3 });
    const result = plan({
      todos: [t],
      events: [],
      settings: { ...NINE_TO_FIVE, horizonDays: 1 },
      now: MONDAY_8AM,
    });

    expect(result.blocks.reduce((n, b) => n + b.minutes, 0)).toBe(16 * 60);
    expect(result.unplaced).toHaveLength(1);
    expect(result.unplaced[0].remainingMinutes).toBe(8 * 60);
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
