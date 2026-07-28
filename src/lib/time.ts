/**
 * Interval arithmetic over epoch milliseconds, plus local wall-clock helpers.
 *
 * Everything downstream of here works in epoch ms so that DST transitions and
 * timezone offsets are handled exactly once: when wall-clock working hours are
 * expanded into concrete instants by `buildWorkingWindows`.
 */

export interface Interval {
  start: number;
  end: number;
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export function minutes(ms: number): number {
  return Math.round(ms / MINUTE);
}

export function durationOf(i: Interval): number {
  return i.end - i.start;
}

/** Parse "HH:MM" into minutes past midnight. Returns null when malformed. */
export function parseHm(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59) return null;
  return h * 60 + min;
}

export function formatHm(minutesPastMidnight: number): string {
  const h = Math.floor(minutesPastMidnight / 60);
  const m = minutesPastMidnight % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Round an instant up to the next multiple of `granularity` minutes, local time. */
export function snapUp(ms: number, granularityMinutes: number): number {
  if (granularityMinutes <= 0) return ms;
  const step = granularityMinutes * MINUTE;
  // Snap relative to local midnight so 15-min grids line up with the clock even
  // in timezones with a non-hour offset (e.g. UTC+05:30).
  const base = startOfLocalDay(ms);
  const offset = ms - base;
  return base + Math.ceil(offset / step) * step;
}

/** Round an instant down to the previous multiple of `granularity` minutes. */
export function snapDown(ms: number, granularityMinutes: number): number {
  if (granularityMinutes <= 0) return ms;
  const step = granularityMinutes * MINUTE;
  const base = startOfLocalDay(ms);
  const offset = ms - base;
  return base + Math.floor(offset / step) * step;
}

/** Round an instant to the nearest multiple of `granularity` minutes. */
export function snapNearest(ms: number, granularityMinutes: number): number {
  if (granularityMinutes <= 0) return ms;
  const step = granularityMinutes * MINUTE;
  const base = startOfLocalDay(ms);
  return base + Math.round((ms - base) / step) * step;
}

export function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function endOfLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

export function addLocalDays(ms: number, days: number): number {
  const d = new Date(ms);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

/**
 * Build a concrete instant from a local calendar day plus minutes past midnight.
 * `minutesPastMidnight` of 1440 means end-of-day, which lands on the next
 * midnight — correct even across a DST boundary because Date normalizes it.
 */
export function localTimeOn(dayMs: number, minutesPastMidnight: number): number {
  const d = new Date(dayMs);
  d.setHours(0, 0, 0, 0);
  d.setMinutes(minutesPastMidnight);
  return d.getTime();
}

/** Sort, drop empties, and coalesce touching or overlapping intervals. */
export function normalize(intervals: Interval[]): Interval[] {
  const sorted = intervals
    .filter((i) => i.end > i.start)
    .sort((a, b) => a.start - b.start);

  const out: Interval[] = [];
  for (const cur of sorted) {
    const last = out[out.length - 1];
    if (last && cur.start <= last.end) {
      last.end = Math.max(last.end, cur.end);
    } else {
      out.push({ ...cur });
    }
  }
  return out;
}

/** Remove every part of `cuts` from `base`. Both are normalized first. */
export function subtract(base: Interval[], cuts: Interval[]): Interval[] {
  const busy = normalize(cuts);
  const out: Interval[] = [];

  for (const slot of normalize(base)) {
    let cursor = slot.start;
    for (const cut of busy) {
      if (cut.end <= cursor) continue;
      if (cut.start >= slot.end) break;
      if (cut.start > cursor) out.push({ start: cursor, end: Math.min(cut.start, slot.end) });
      cursor = Math.max(cursor, cut.end);
      if (cursor >= slot.end) break;
    }
    if (cursor < slot.end) out.push({ start: cursor, end: slot.end });
  }
  return out.filter((i) => i.end > i.start);
}

export function intersect(base: Interval[], window: Interval): Interval[] {
  return normalize(base)
    .map((i) => ({ start: Math.max(i.start, window.start), end: Math.min(i.end, window.end) }))
    .filter((i) => i.end > i.start);
}

export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

// --- display helpers -------------------------------------------------------

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

export function formatDuration(mins: number): string {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** "YYYY-MM-DDTHH:MM" in local time, for <input type="datetime-local">. */
export function toLocalInputValue(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}`;
}

/** Inverse of `toLocalInputValue`. Empty input yields undefined. */
export function fromLocalInputValue(value: string): string | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
