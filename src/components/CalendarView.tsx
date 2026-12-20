import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useApp } from '../state/store';
import { ConfirmDialog } from './ConfirmDialog';
import type { CalendarEvent } from '../types';
import { colorHex } from '../lib/defaults';
import { computeResize, type ResizeEdge } from '../lib/resize';
import { buildWorkingWindows } from '../lib/scheduler';
import {
  addLocalDays,
  DAY,
  endOfLocalDay,
  formatDuration,
  formatTime,
  HOUR,
  MINUTE,
  snapNearest,
  startOfLocalDay,
  subtract,
  type Interval,
} from '../lib/time';

const GUTTER_PX = 52;

/**
 * Row height is derived from the space available rather than fixed, so the grid
 * fills the window instead of leaving dead space below it.
 *
 * The floor keeps an unusually long day readable (it scrolls instead of
 * squashing); the ceiling stops a short visible range — a single morning in Day
 * view on a tall screen — from stretching into something absurd.
 */
const MIN_PX_PER_HOUR = 34;
const MAX_PX_PER_HOUR = 150;
const FALLBACK_PX_PER_HOUR = 52;

/** Floor for a resized block, regardless of how fine the snap grid is. */
const MIN_BLOCK_MINUTES = 5;

/**
 * A short block has no room for two grips plus a draggable middle, so below
 * this height it gets only the bottom one.
 */
const BOTH_GRIPS_MIN_PX = 44;

const GRIP_PX = 7;

/**
 * Grip height for a block of `heightPx`.
 *
 * The bottom grip is never dropped entirely: a block shrunk to the minimum is
 * only ~13px tall, and taking its grip away would leave no way to drag it back
 * out again. It shrinks instead, always leaving some body free for moving.
 */
function gripHeight(heightPx: number): number {
  return Math.max(3, Math.min(GRIP_PX, Math.floor(heightPx / 3)));
}

/** Assign overlapping events to side-by-side lanes so nothing is hidden. */
function assignLanes(events: CalendarEvent[]): Map<string, { lane: number; lanes: number }> {
  const sorted = [...events].sort(
    (a, b) => new Date(a.start).getTime() - new Date(b.start).getTime(),
  );
  const out = new Map<string, { lane: number; lanes: number }>();

  let cluster: CalendarEvent[] = [];
  let clusterEnd = -Infinity;

  const flush = () => {
    if (!cluster.length) return;
    const laneEnds: number[] = [];
    const assignment: Array<[string, number]> = [];

    for (const ev of cluster) {
      const start = new Date(ev.start).getTime();
      const end = new Date(ev.end).getTime();
      let lane = laneEnds.findIndex((e) => e <= start);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(end);
      } else {
        laneEnds[lane] = end;
      }
      assignment.push([ev.id, lane]);
    }

    for (const [id, lane] of assignment) out.set(id, { lane, lanes: laneEnds.length });
    cluster = [];
    clusterEnd = -Infinity;
  };

  for (const ev of sorted) {
    const start = new Date(ev.start).getTime();
    if (start >= clusterEnd) flush();
    cluster.push(ev);
    clusterEnd = Math.max(clusterEnd, new Date(ev.end).getTime());
  }
  flush();

  return out;
}

export function CalendarView({
  onOpenTodo,
  onAddBusy,
}: {
  onOpenTodo(todoId: string): void;
  onAddBusy(): void;
}) {
  const { events, todos, settings, planResult, now, deleteEvent, moveBlock, resizeBlock, ui, updateUi } =
    useApp();
  // The anchor deliberately stays ephemeral: opening the app should land on
  // today, not wherever you had scrolled to last time.
  const [anchor, setAnchor] = useState(() => startOfLocalDay(Date.now()));
  const dayCount = ui.dayCount;

  /** Live drag state; null when nothing is being dragged. */
  const [drag, setDrag] = useState<{ id: string; start: number; end: number } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CalendarEvent | null>(null);
  const columnRefs = useRef(new Map<number, HTMLDivElement>());

  // Vertical space the hour grid actually gets, measured rather than assumed.
  const scrollRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const [bodySpacePx, setBodySpacePx] = useState(0);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;

    const measure = () => {
      const head = headRef.current?.getBoundingClientRect().height ?? 0;
      setBodySpacePx(Math.max(0, scroll.clientHeight - head));
    };

    measure();
    // Re-measure on window resize and when the header grows (all-day events).
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    if (headRef.current) observer.observe(headRef.current);
    return () => observer.disconnect();
  }, []);

  const todoById = useMemo(() => new Map(todos.map((t) => [t.id, t])), [todos]);
  const riskIds = useMemo(
    () => new Set(planResult.atRisk.map((r) => r.todoId)),
    [planResult.atRisk],
  );

  const days = useMemo(
    () => Array.from({ length: dayCount }, (_, i) => addLocalDays(anchor, i)),
    [anchor, dayCount],
  );

  const rangeStart = days[0];
  const rangeEnd = endOfLocalDay(days[days.length - 1]);

  const timed = useMemo(
    () =>
      events.filter((e) => {
        if (e.allDay) return false;
        const s = new Date(e.start).getTime();
        const en = new Date(e.end).getTime();
        return en > rangeStart && s < rangeEnd;
      }),
    [events, rangeStart, rangeEnd],
  );

  /** `timed`, with the in-flight drag applied so the block follows the cursor. */
  const displayed = useMemo(() => {
    if (!drag) return timed;
    return timed.map((e) =>
      e.id === drag.id
        ? {
            ...e,
            start: new Date(drag.start).toISOString(),
            end: new Date(drag.end).toISOString(),
          }
        : e,
    );
  }, [timed, drag]);

  /** Work blocks sitting on top of something else — usually a manual drop. */
  const conflicting = useMemo(() => {
    const out = new Set<string>();
    for (const block of displayed) {
      if (!block.todoId) continue;
      const bs = new Date(block.start).getTime();
      const be = new Date(block.end).getTime();
      const clash = displayed.some((other) => {
        if (other.id === block.id || !other.busy) return false;
        return bs < new Date(other.end).getTime() && new Date(other.start).getTime() < be;
      });
      if (clash) out.add(block.id);
    }
    return out;
  }, [displayed]);

  const allDay = useMemo(
    () =>
      events.filter((e) => {
        if (!e.allDay) return false;
        const s = new Date(e.start).getTime();
        const en = new Date(e.end).getTime();
        return en > rangeStart && s < rangeEnd;
      }),
    [events, rangeStart, rangeEnd],
  );

  // Show the working day plus whatever spills outside it, so nothing scrolls
  // out of existence.
  const [firstHour, lastHour] = useMemo(() => {
    let lo = 24;
    let hi = 0;
    for (const day of days) {
      for (const w of buildWorkingWindows(settings, day, endOfLocalDay(day))) {
        lo = Math.min(lo, (w.start - startOfLocalDay(w.start)) / HOUR);
        hi = Math.max(hi, (w.end - startOfLocalDay(w.start)) / HOUR);
      }
    }
    for (const ev of timed) {
      const s = new Date(ev.start).getTime();
      const e = new Date(ev.end).getTime();
      lo = Math.min(lo, (s - startOfLocalDay(s)) / HOUR);
      hi = Math.max(hi, Math.min(24, (e - startOfLocalDay(s)) / HOUR));
    }
    if (lo >= hi) return [8, 18];
    return [Math.max(0, Math.floor(lo) - 1), Math.min(24, Math.ceil(hi) + 1)];
  }, [days, settings, timed]);

  const visibleHours = lastHour - firstHour;

  /** Stretch the visible hours to fill the pane, within readable bounds. */
  const pxPerHour = useMemo(() => {
    if (bodySpacePx <= 0 || visibleHours <= 0) return FALLBACK_PX_PER_HOUR;
    const fitted = bodySpacePx / visibleHours;
    return Math.min(MAX_PX_PER_HOUR, Math.max(MIN_PX_PER_HOUR, fitted));
  }, [bodySpacePx, visibleHours]);

  const bodyHeight = visibleHours * pxPerHour;
  const lanes = useMemo(() => assignLanes(displayed), [displayed]);

  /**
   * Drag a work block to a new slot.
   *
   * Vertical movement changes the time, horizontal movement changes the day
   * (resolved by hit-testing the column elements, so it works regardless of how
   * wide the columns render). A press that never moves is treated as a click and
   * opens the todo instead.
   */
  const startDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, ev: CalendarEvent) => {
      if (!ev.todoId || e.button !== 0) return;
      e.preventDefault();

      const originStart = new Date(ev.start).getTime();
      const durationMs = new Date(ev.end).getTime() - originStart;
      const originDay = startOfLocalDay(originStart);
      const granularity = Math.max(1, settings.granularityMinutes);
      const startX = e.clientX;
      const startY = e.clientY;

      let moved = false;
      let latest = { start: originStart, end: originStart + durationMs };

      const dayUnderCursor = (clientX: number): number => {
        for (const [day, el] of columnRefs.current) {
          const rect = el.getBoundingClientRect();
          if (clientX >= rect.left && clientX <= rect.right) return day;
        }
        return originDay;
      };

      const onMove = (me: PointerEvent) => {
        if (!moved && Math.abs(me.clientY - startY) < 4 && Math.abs(me.clientX - startX) < 4) {
          return;
        }
        moved = true;

        const targetDay = dayUnderCursor(me.clientX);
        // Shift by whole local days so the wall-clock time survives a DST edge.
        const dayDelta = Math.round((targetDay - originDay) / DAY);
        const base = dayDelta === 0 ? originStart : addLocalDays(originStart, dayDelta);
        const minuteDelta = ((me.clientY - startY) / pxPerHour) * 60;

        const next = snapNearest(base + minuteDelta * MINUTE, granularity);
        latest = { start: next, end: next + durationMs };
        setDrag({ id: ev.id, start: latest.start, end: latest.end });
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        setDrag(null);

        if (!moved) {
          onOpenTodo(ev.todoId!);
        } else if (latest.start !== originStart) {
          moveBlock(ev.id, new Date(latest.start).toISOString(), new Date(latest.end).toISOString());
        }
        // Otherwise the pointer wandered a few pixels and came back to the same
        // slot. Nothing changed, so nothing gets locked.
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [settings.granularityMinutes, moveBlock, onOpenTodo, pxPerHour],
  );

  /**
   * Drag a block's top or bottom edge to change how long it is. The todo's
   * estimate follows, so the calendar stays the single place you express how
   * much work something takes.
   */
  const startResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, ev: CalendarEvent, edge: ResizeEdge) => {
      if (!ev.todoId || e.button !== 0) return;
      e.preventDefault();
      // Without this the parent's move-drag would start too.
      e.stopPropagation();

      const origStart = new Date(ev.start).getTime();
      const origEnd = new Date(ev.end).getTime();
      const granularity = Math.max(1, settings.granularityMinutes);
      const startY = e.clientY;

      // Keep a resized block inside its own day; spanning midnight would render
      // as a fragment and is never what the gesture meant.
      const bounds = {
        min: startOfLocalDay(origStart),
        max: endOfLocalDay(origStart),
      };

      let moved = false;
      let latest = { start: origStart, end: origEnd };

      const onMove = (me: PointerEvent) => {
        if (!moved && Math.abs(me.clientY - startY) < 3) return;
        moved = true;

        const deltaMinutes = ((me.clientY - startY) / pxPerHour) * 60;
        const anchor = edge === 'end' ? origEnd : origStart;

        const next = computeResize({
          start: origStart,
          end: origEnd,
          edge,
          pointerMs: anchor + deltaMinutes * MINUTE,
          granularityMinutes: granularity,
          minMinutes: Math.max(MIN_BLOCK_MINUTES, granularity),
          bounds,
        });

        latest = { start: next.start, end: next.end };
        setDrag({ id: ev.id, start: next.start, end: next.end });
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        setDrag(null);

        if (moved && (latest.start !== origStart || latest.end !== origEnd)) {
          resizeBlock(
            ev.id,
            new Date(latest.start).toISOString(),
            new Date(latest.end).toISOString(),
          );
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [settings.granularityMinutes, resizeBlock, pxPerHour],
  );

  const columns = `${GUTTER_PX}px repeat(${dayCount}, minmax(0, 1fr))`;

  function offsetPx(ms: number, dayStart: number): number {
    return ((ms - dayStart) / HOUR - firstHour) * pxPerHour;
  }

  return (
    <div className="cal">
      <div className="cal-toolbar">
        <button className="btn btn--sm" onClick={() => setAnchor(startOfLocalDay(Date.now()))}>
          Today
        </button>
        <button
          className="btn btn--sm"
          aria-label="Previous"
          onClick={() => setAnchor((a) => addLocalDays(a, -dayCount))}
        >
          ←
        </button>
        <button
          className="btn btn--sm"
          aria-label="Next"
          onClick={() => setAnchor((a) => addLocalDays(a, dayCount))}
        >
          →
        </button>
        <span style={{ color: 'var(--text-dim)', fontSize: 13 }}>
          {new Date(rangeStart).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
        </span>
        <div className="spacer" style={{ flex: 1 }} />
        <button className="btn btn--sm" onClick={onAddBusy}>
          + Busy time
        </button>
        <select
          className="select"
          style={{ width: 110 }}
          value={dayCount}
          onChange={(e) => updateUi({ dayCount: Number(e.target.value) })}
        >
          <option value={1}>Day</option>
          <option value={3}>3 days</option>
          <option value={7}>Week</option>
        </select>
      </div>

      <div className="cal-scroll" ref={scrollRef}>
        <div className="cal-grid" style={{ gridTemplateColumns: columns }}>
          <div
            className="cal-headrow"
            ref={headRef}
            style={{ gridTemplateColumns: columns, gridColumn: '1 / -1' }}
          >
            <div />
            {days.map((day) => {
              const isToday = startOfLocalDay(now) === day;
              const dayAllDay = allDay.filter((e) => {
                const s = new Date(e.start).getTime();
                const en = new Date(e.end).getTime();
                return en > day && s < endOfLocalDay(day);
              });
              return (
                <div key={day} className={`cal-dayhead${isToday ? ' cal-dayhead--today' : ''}`}>
                  <div>{new Date(day).toLocaleDateString(undefined, { weekday: 'short' })}</div>
                  <div className="cal-dayhead-sub">
                    {new Date(day).toLocaleDateString(undefined, {
                      month: 'numeric',
                      day: 'numeric',
                    })}
                  </div>
                  {dayAllDay.map((e) => (
                    <div key={e.id} className="cal-allday" title={e.title}>
                      {e.title}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>

          <div className="cal-gutter" style={{ height: bodyHeight }}>
            {Array.from({ length: visibleHours + 1 }, (_, i) => firstHour + i).map((h) => (
              <div
                key={h}
                className="cal-hourlabel"
                style={{ top: (h - firstHour) * pxPerHour }}
              >
                {h === 24 ? '' : new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })}
              </div>
            ))}
          </div>

          {days.map((day) => {
            const dayStart = day;
            const dayEnd = endOfLocalDay(day);
            const visible: Interval = {
              start: dayStart + firstHour * HOUR,
              end: dayStart + lastHour * HOUR,
            };
            const working = buildWorkingWindows(settings, dayStart, dayEnd);
            const offHours = subtract([visible], working);

            const dayEvents = displayed.filter((e) => {
              const s = new Date(e.start).getTime();
              const en = new Date(e.end).getTime();
              return en > dayStart && s < dayEnd;
            });

            return (
              <div
                key={day}
                ref={(el) => {
                  if (el) columnRefs.current.set(day, el);
                  else columnRefs.current.delete(day);
                }}
                className="cal-col"
                style={{ height: bodyHeight }}
              >
                {offHours.map((o, i) => (
                  <div
                    key={i}
                    className="cal-offhours"
                    style={{
                      top: offsetPx(o.start, dayStart),
                      height: ((o.end - o.start) / HOUR) * pxPerHour,
                    }}
                  />
                ))}

                {Array.from({ length: visibleHours + 1 }, (_, i) => i).map((i) => (
                  <div key={i} className="cal-hourline" style={{ top: i * pxPerHour }} />
                ))}

                {now >= visible.start && now <= visible.end && (
                  <div className="cal-now" style={{ top: offsetPx(now, dayStart) }} />
                )}

                {dayEvents.map((ev) => {
                  const s = Math.max(new Date(ev.start).getTime(), visible.start);
                  const e = Math.min(new Date(ev.end).getTime(), visible.end);
                  if (e <= s) return null;

                  const { lane = 0, lanes: laneCount = 1 } = lanes.get(ev.id) ?? {};
                  const width = 100 / laneCount;
                  const todo = ev.todoId ? todoById.get(ev.todoId) : undefined;
                  const isBlock = Boolean(todo);
                  const tint = isBlock ? colorHex(todo!.colorId) : undefined;
                  const minutes = Math.round((new Date(ev.end).getTime() - new Date(ev.start).getTime()) / MINUTE);

                  const isLocked = Boolean(todo && (ev.locked || todo.pinned));

                  const className = [
                    'cal-event',
                    isBlock ? 'cal-event--block' : ev.busy ? 'cal-event--external' : 'cal-event--free',
                    todo && riskIds.has(todo.id) ? 'cal-event--risk' : '',
                    conflicting.has(ev.id) ? 'cal-event--conflict' : '',
                    drag?.id === ev.id ? 'cal-event--dragging' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');

                  const heightPx = Math.max(16, ((e - s) / HOUR) * pxPerHour - 2);
                  // Grips only make sense on a block whose real edges are on
                  // screen; a block clipped by the visible range is not one.
                  const wholeBlockVisible =
                    new Date(ev.start).getTime() >= visible.start &&
                    new Date(ev.end).getTime() <= visible.end;
                  const showGrips = isBlock && wholeBlockVisible;
                  const showTopGrip = showGrips && heightPx >= BOTH_GRIPS_MIN_PX;
                  const gripPx = gripHeight(heightPx);

                  return (
                    <div
                      key={ev.id}
                      className={className}
                      style={{
                        top: offsetPx(s, dayStart),
                        height: heightPx,
                        left: `calc(${lane * width}% + 2px)`,
                        width: `calc(${width}% - 4px)`,
                        ...(tint
                          ? {
                              background: `color-mix(in srgb, ${tint} 24%, var(--bg-elev))`,
                              borderColor: tint,
                              color: 'var(--text)',
                            }
                          : {}),
                      }}
                      title={
                        isBlock
                          ? `${ev.title} · ${formatTime(new Date(ev.start).getTime())}–${formatTime(
                              new Date(ev.end).getTime(),
                            )} (${formatDuration(
                              minutes,
                            )})\nDrag to reschedule · drag an edge to change how long it takes · click to edit${
                              isLocked ? '\nHeld in place — unlock it from the todo' : ''
                            }`
                          : `${ev.title} · ${formatTime(
                              new Date(ev.start).getTime(),
                            )}–${formatTime(new Date(ev.end).getTime())} (${formatDuration(minutes)})`
                      }
                      onPointerDown={isBlock ? (pe) => startDrag(pe, ev) : undefined}
                      onClick={
                        isBlock
                          ? undefined
                          : () => {
                              // Only entries this app owns; pulled Google
                              // events are read-only.
                              if (ev.source === 'local') setPendingDelete(ev);
                            }
                      }
                    >
                      {showTopGrip && (
                        <div
                          className="cal-grip cal-grip--top"
                          style={{ height: gripPx }}
                          title="Drag to change the start time and the estimate"
                          onPointerDown={(pe) => startResize(pe, ev, 'start')}
                        />
                      )}

                      <div className="cal-event-title">
                        {isLocked && <span title="Held in place">🔒 </span>}
                        {ev.title}
                        {ev.chunkCount && ev.chunkCount > 1 ? ` (${ev.chunkIndex}/${ev.chunkCount})` : ''}
                      </div>
                      <div className="cal-event-sub">
                        {formatTime(new Date(ev.start).getTime())} · {formatDuration(minutes)}
                      </div>

                      {showGrips && (
                        <div
                          className="cal-grip cal-grip--bottom"
                          style={{ height: gripPx }}
                          title="Drag to change how long this takes"
                          onPointerDown={(pe) => startResize(pe, ev, 'end')}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {pendingDelete && (
        <ConfirmDialog
          title="Remove this commitment?"
          message={`"${pendingDelete.title}" will be removed from your calendar, and the planner will be free to book that time.`}
          confirmLabel="Remove"
          danger
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            deleteEvent(pendingDelete.id);
            setPendingDelete(null);
          }}
        />
      )}
    </div>
  );
}
