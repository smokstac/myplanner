/**
 * Two-way reconciliation between the local event store and Google Calendar.
 *
 * The rules, in order of importance:
 *
 *   - Events this app did not create are never modified. They are pulled in
 *     read-only, purely so the planner can route around them.
 *   - Our own blocks are matched by (todoId, chunkIndex), so re-running a sync
 *     moves existing events instead of piling up duplicates.
 *   - A remote block with no local counterpart is deleted on push, and adopted
 *     on a pull-only sync. That makes a fresh browser converge on whatever
 *     Google already holds instead of wiping it.
 */

import type { CalendarEvent, ScheduledBlock, Settings, Todo } from '../../types';
import { deleteEvent, insertBlock, listEvents, updateBlock } from './api';

export interface SyncOptions {
  settings: Settings;
  todos: Todo[];
  events: CalendarEvent[];
  /** ISO bounds of the window to reconcile. */
  from: string;
  to: string;
  /** false = pull only; true = also write our blocks up to Google. */
  push: boolean;
}

export interface SyncResult {
  events: CalendarEvent[];
  stats: {
    pulled: number;
    inserted: number;
    updated: number;
    deleted: number;
    adopted: number;
  };
  /** Non-fatal problems; the sync completes and reports them. */
  errors: string[];
}

const key = (todoId: string, chunkIndex: number | undefined) => `${todoId}#${chunkIndex ?? 1}`;

/** Adapt a stored block event back into the shape the API writer expects. */
function toBlock(ev: CalendarEvent): ScheduledBlock {
  const start = new Date(ev.start).getTime();
  const end = new Date(ev.end).getTime();
  return {
    todoId: ev.todoId!,
    start: ev.start,
    end: ev.end,
    minutes: Math.round((end - start) / 60000),
    chunkIndex: ev.chunkIndex ?? 1,
    chunkCount: ev.chunkCount ?? 1,
    // Neither field affects the payload written to Google.
    pastDue: false,
    fixed: Boolean(ev.locked),
  };
}

/** Same block, already in the right place? Then skip the API round-trip. */
function isUpToDate(local: CalendarEvent, remote: CalendarEvent, todo: Todo): boolean {
  return (
    new Date(local.start).getTime() === new Date(remote.start).getTime() &&
    new Date(local.end).getTime() === new Date(remote.end).getTime() &&
    remote.title.startsWith(todo.title)
  );
}

export async function syncGoogle(options: SyncOptions): Promise<SyncResult> {
  const { settings, todos, events, from, to, push } = options;
  const clientId = settings.googleClientId;
  const target = settings.googleTargetCalendarId || 'primary';

  const stats = { pulled: 0, inserted: 0, updated: 0, deleted: 0, adopted: 0 };
  const errors: string[] = [];

  // Always read the target calendar too, even if it is not a "busy" source —
  // that is where our own blocks live.
  const calendarIds = Array.from(new Set([...settings.googleBusyCalendarIds, target]));

  const remoteTheirs: CalendarEvent[] = [];
  const remoteOurs: CalendarEvent[] = [];

  for (const calendarId of calendarIds) {
    try {
      const pulled = await listEvents(clientId, calendarId, from, to);
      stats.pulled += pulled.length;
      for (const ev of pulled) {
        if (ev.todoId) remoteOurs.push(ev);
        else if (settings.googleBusyCalendarIds.includes(calendarId)) remoteTheirs.push(ev);
      }
    } catch (err) {
      errors.push(`${calendarId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const todoById = new Map(todos.map((t) => [t.id, t]));
  const remoteByKey = new Map(remoteOurs.map((e) => [key(e.todoId!, e.chunkIndex), e]));

  const localBlocks = events.filter((e) => e.todoId);
  const localManual = events.filter((e) => !e.todoId && e.source === 'local');

  const syncedBlocks: CalendarEvent[] = [];
  const consumed = new Set<string>();

  for (const block of localBlocks) {
    const todo = todoById.get(block.todoId!);
    if (!todo) continue; // todo was deleted; its remote copy gets cleaned below

    const k = key(block.todoId!, block.chunkIndex);
    const remote = remoteByKey.get(k);
    if (remote) consumed.add(k);

    if (!push) {
      // Pull-only: keep the local block, but remember the remote id so a later
      // push updates rather than duplicates.
      syncedBlocks.push(remote ? { ...block, externalId: remote.externalId, calendarId: remote.calendarId, source: 'google' } : block);
      continue;
    }

    try {
      if (remote && remote.externalId) {
        if (isUpToDate(block, remote, todo)) {
          syncedBlocks.push({ ...block, externalId: remote.externalId, calendarId: remote.calendarId, source: 'google' });
        } else {
          const saved = await updateBlock(
            clientId,
            remote.calendarId,
            remote.externalId,
            toBlock(block),
            todo,
          );
          stats.updated += 1;
          syncedBlocks.push({
          ...saved,
          todoId: block.todoId,
          chunkIndex: block.chunkIndex,
          chunkCount: block.chunkCount,
          // `saved` is rebuilt from Google's response; without this a synced
          // block would quietly lose its lock and drift on the next replan.
          locked: block.locked,
        });
        }
      } else {
        const saved = await insertBlock(clientId, todo.calendarId || target, toBlock(block), todo);
        stats.inserted += 1;
        syncedBlocks.push({
          ...saved,
          todoId: block.todoId,
          chunkIndex: block.chunkIndex,
          chunkCount: block.chunkCount,
          // `saved` is rebuilt from Google's response; without this a synced
          // block would quietly lose its lock and drift on the next replan.
          locked: block.locked,
        });
      }
    } catch (err) {
      errors.push(`${todo.title}: ${err instanceof Error ? err.message : String(err)}`);
      syncedBlocks.push(block); // keep it locally so the work is not lost
    }
  }

  // Remote blocks we did not match.
  for (const [k, remote] of remoteByKey) {
    if (consumed.has(k)) continue;

    if (!push) {
      // Adopt: another device planned this, or this browser lost its storage.
      if (todoById.has(remote.todoId!)) {
        syncedBlocks.push(remote);
        stats.adopted += 1;
      }
      continue;
    }

    try {
      await deleteEvent(clientId, remote.calendarId, remote.externalId!);
      stats.deleted += 1;
    } catch (err) {
      errors.push(`cleanup: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    events: [...localManual, ...remoteTheirs, ...syncedBlocks],
    stats,
    errors,
  };
}

/** Remove every block this app owns for the given todo, locally and remotely. */
export async function deleteRemoteBlocksFor(
  settings: Settings,
  events: CalendarEvent[],
  todoId: string,
): Promise<string[]> {
  const errors: string[] = [];
  for (const ev of events) {
    if (ev.todoId !== todoId || ev.source !== 'google' || !ev.externalId) continue;
    try {
      await deleteEvent(settings.googleClientId, ev.calendarId, ev.externalId);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return errors;
}
