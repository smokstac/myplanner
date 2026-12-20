/** Core domain types. All timestamps are ISO-8601 strings in UTC unless noted. */

export type Priority = 'low' | 'normal' | 'high' | 'urgent';
export type TodoStatus = 'todo' | 'in_progress' | 'done';

export const PRIORITY_WEIGHT: Record<Priority, number> = {
  urgent: 3,
  high: 2,
  normal: 1,
  low: 0,
};

/**
 * A unit of work. Everything the scheduler needs to turn it into calendar time
 * lives here alongside the ordinary todo fields.
 */
export interface Todo {
  id: string;
  title: string;
  notes: string;
  tags: string[];
  priority: Priority;
  status: TodoStatus;

  createdAt: string;
  completedAt?: string;

  // --- scheduling metadata ---
  /** Total work required, in minutes. */
  estimateMinutes: number;
  /** Work already done, in minutes. Only the remainder gets scheduled. */
  loggedMinutes: number;
  /** Hard deadline. Blocks scheduled past this are flagged as at-risk. */
  dueAt?: string;
  /** Never schedule any part of this before this instant. */
  earliestStartAt?: string;
  /** If false, the whole estimate must land in one uninterrupted block. */
  splittable: boolean;
  /** Smallest useful working block. Prevents 10-minute scraps. */
  minChunkMinutes: number;
  /** Largest block before you need a break. Undefined = no cap. */
  maxChunkMinutes?: number;
  /** Protected gap left after each block (context switch / travel). */
  bufferMinutes: number;

  /** Calendar the blocks are written to. Undefined = the default calendar. */
  calendarId?: string;
  /** Google Calendar colorId ("1".."11"), also used for the local UI tint. */
  colorId?: string;
  /**
   * Freeze this todo's currently scheduled blocks. Re-planning treats them as
   * immovable busy time instead of re-deriving them.
   */
  pinned: boolean;
}

/** Anything occupying time on a calendar, ours or otherwise. */
export interface CalendarEvent {
  id: string;
  /** Which provider this came from. */
  source: 'local' | 'google';
  /** Provider-side id, for updates and deletes. */
  externalId?: string;
  /** Calendar this event lives on. */
  calendarId: string;
  title: string;
  /** ISO instant. */
  start: string;
  /** ISO instant. */
  end: string;
  allDay: boolean;
  /** false = "free"/transparent; such events do not block scheduling. */
  busy: boolean;
  /** Set when this event is a work block this app created. */
  todoId?: string;
  chunkIndex?: number;
  chunkCount?: number;
  /**
   * This block was placed by hand and must not be moved by the planner. Set by
   * dragging a block on the calendar. Unlike `Todo.pinned` (which freezes a
   * todo's whole schedule), this fixes one block while the rest of the todo's
   * remaining work keeps getting planned around it.
   */
  locked?: boolean;
}

/** One contiguous slice of work the scheduler wants to book. */
export interface ScheduledBlock {
  todoId: string;
  /** ISO instant. */
  start: string;
  /** ISO instant. */
  end: string;
  minutes: number;
  /** 1-based position among this todo's blocks. */
  chunkIndex: number;
  chunkCount: number;
  /** True when this block ends after the todo's dueAt. */
  pastDue: boolean;
  /** Placed outside working hours, because that was the only way to meet the deadline. */
  offHours?: boolean;
  /** Placed by relaxing the todo's own block limits (min block / "can be split"). */
  relaxed?: boolean;
  /** Placed after the planning horizon, because nothing fit inside it. */
  beyondHorizon?: boolean;
  /**
   * This block already exists and was held in place (locked or pinned) rather
   * than freshly placed. Callers use it to avoid recreating the event.
   */
  fixed: boolean;
}

/** A working window on a given weekday, in local wall-clock "HH:MM". */
export interface DayWindow {
  start: string;
  end: string;
}

export interface DaySchedule {
  enabled: boolean;
  /** Multiple windows let you carve out lunch or a standing block. */
  windows: DayWindow[];
}

export type SortStrategy = 'deadline' | 'priority' | 'manual';

export type TodoFilter = 'open' | 'done' | 'all';

/**
 * View preferences. Separate from `Settings` because these describe how you are
 * looking at your plan, not how it gets built — changing them never re-plans.
 */
export interface UiPrefs {
  /** Re-plan automatically whenever todos or settings change. */
  autoPlan: boolean;
  /** Days shown in the calendar: 1, 3, or 7. */
  dayCount: number;
  /** Which todos the list shows. */
  todoFilter: TodoFilter;
}

export interface Settings {
  /** Indexed by JS day-of-week, 0 = Sunday. */
  week: Record<number, DaySchedule>;
  /** Block boundaries snap to multiples of this, in minutes. */
  granularityMinutes: number;
  /** How far ahead the planner is allowed to book. */
  horizonDays: number;
  /** Minimum lead time before the first block can start, in minutes. */
  leadTimeMinutes: number;
  /** Order in which todos claim time. */
  sortStrategy: SortStrategy;
  /** All-day events block the whole day when true. */
  allDayEventsBlock: boolean;
  /**
   * When working hours cannot meet a deadline, allow booking the todo into free
   * time outside them (evenings, days off) so it still finishes on time.
   */
  overflowEnabled: boolean;
  /** The hours of the day that overflow work may use, on any day of the week. */
  overflowWindow: DayWindow;

  // defaults applied to newly created todos
  defaultEstimateMinutes: number;
  defaultMinChunkMinutes: number;
  defaultMaxChunkMinutes?: number;
  defaultBufferMinutes: number;

  /** Google OAuth client id (see README). Empty = not configured. */
  googleClientId: string;
  /** Google calendar the blocks are written to. */
  googleTargetCalendarId: string;
  /** Google calendars read for existing commitments. */
  googleBusyCalendarIds: string[];
  /** Minutes between automatic background syncs. 0 disables polling. */
  syncIntervalMinutes: number;
  /** Whether background syncs write blocks up, or only pull. */
  backgroundSyncPush: boolean;
}

/** Why a todo was placed somewhere other than plain working hours inside the horizon. */
export type AdjustmentKind = 'offHours' | 'relaxed' | 'beyondHorizon';

export interface PlanResult {
  blocks: ScheduledBlock[];
  /**
   * Todos the planner could not place at all — not even beyond the horizon or
   * outside working hours. In practice only a calendar with no free time for
   * a whole year.
   */
  unplaced: Array<{ todoId: string; remainingMinutes: number; reason: string }>;
  /** Todos that were placed, but not the way their settings would normally allow. */
  adjusted: Array<{ todoId: string; kind: AdjustmentKind; minutes: number; message: string }>;
  /** Todos fully placed but finishing after their deadline. */
  atRisk: Array<{ todoId: string; finishesAt: string; dueAt: string }>;
  /** Window the plan covers. */
  from: string;
  to: string;
}
