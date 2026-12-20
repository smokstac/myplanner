import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import type { CalendarEvent, PlanResult, ScheduledBlock, Settings, Todo, UiPrefs } from '../types';
import { makeTodo, newId } from '../lib/defaults';
import { estimateAfterResize } from '../lib/resize';
import { isFixedBlock, plan as runPlanner, planAround } from '../lib/scheduler';
import * as storage from '../lib/storage';
import { shouldBackgroundSync } from '../lib/syncPolicy';
import { addLocalDays, endOfLocalDay, MINUTE } from '../lib/time';
import { getAccessToken, GoogleAuthError, revoke } from '../lib/google/auth';
import { getAccountEmail, listCalendars, type CalendarRef } from '../lib/google/api';
import { deleteRemoteBlocksFor, syncGoogle } from '../lib/google/sync';

export interface Toast {
  id: string;
  kind: 'info' | 'success' | 'error';
  message: string;
}

interface AppContextValue {
  todos: Todo[];
  events: CalendarEvent[];
  settings: Settings;
  planResult: PlanResult;
  now: number;

  createTodo(patch: Partial<Todo>): Todo;
  updateTodo(id: string, patch: Partial<Todo>): void;
  deleteTodo(id: string): void;
  setTodoStatus(id: string, status: Todo['status']): void;

  addManualEvent(patch: Partial<CalendarEvent>): void;
  deleteEvent(id: string): void;
  moveBlock(eventId: string, start: string, end: string): void;
  resizeBlock(eventId: string, start: string, end: string): void;
  unlockBlock(eventId: string): void;

  updateSettings(patch: Partial<Settings>): void;
  replaceAll(next: { todos: Todo[]; events: CalendarEvent[]; settings: Settings }): void;
  resetAll(): void;

  replan(): void;
  autoPlan: boolean;
  setAutoPlan(value: boolean): void;

  /** Persisted view preferences. */
  ui: UiPrefs;
  updateUi(patch: Partial<UiPrefs>): void;

  google: {
    connected: boolean;
    email?: string;
    lastSyncAt?: string;
    busy: boolean;
    calendars: CalendarRef[];
    connect(): Promise<void>;
    disconnect(): Promise<void>;
    refreshCalendars(): Promise<void>;
    sync(push: boolean, opts?: { silent?: boolean }): Promise<void>;
  };

  toasts: Toast[];
  dismissToast(id: string): void;
}

/**
 * Turn a planned block into a calendar event. A new block is never locked:
 * locking is something the user does by moving or resizing it, not a default.
 * `prior` lends its identity so an already-synced event moves instead of being
 * deleted and recreated.
 */
function blockToEvent(
  b: ScheduledBlock,
  todo: Todo,
  settings: Settings,
  prior?: CalendarEvent,
): CalendarEvent {
  return {
    id: prior?.id ?? newId('blk'),
    source: prior?.source ?? 'local',
    externalId: prior?.externalId,
    calendarId: prior?.calendarId ?? todo.calendarId ?? settings.googleTargetCalendarId ?? 'primary',
    title: todo.title,
    start: b.start,
    end: b.end,
    allDay: false,
    busy: true,
    todoId: b.todoId,
    chunkIndex: b.chunkIndex,
    chunkCount: b.chunkCount,
  };
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside <AppProvider>');
  return ctx;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [todos, setTodos] = useState<Todo[]>(() => storage.loadTodos());
  const [events, setEvents] = useState<CalendarEvent[]>(() => storage.loadEvents());
  const [settings, setSettings] = useState<Settings>(() => storage.loadSettings());
  const [googleSync, setGoogleSync] = useState(() => storage.loadGoogleSync());
  const [calendars, setCalendars] = useState<CalendarRef[]>([]);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [ui, setUi] = useState<UiPrefs>(() => storage.loadUiPrefs());
  const [toasts, setToasts] = useState<Toast[]>([]);

  /** Bumped when the calendar changes for a reason other than replanning. */
  const [calendarRev, setCalendarRev] = useState(0);
  const bumpCalendar = useCallback(() => setCalendarRev((n) => n + 1), []);

  /** Guards against overlapping syncs (manual click landing on a timer tick). */
  const syncInFlight = useRef(false);

  /**
   * Latest `doSync`, held in a ref because it closes over `events` and so gets a
   * new identity almost every render. Callers that must not re-subscribe on
   * every change — the background timer, and the connect handlers below — go
   * through this instead.
   */
  const syncRef = useRef<(push: boolean, opts?: { silent?: boolean }) => Promise<void>>(
    async () => {},
  );

  // The planner is time-relative, so re-evaluate on a slow tick rather than
  // letting the plan silently drift into the past.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), MINUTE);
    return () => clearInterval(t);
  }, []);

  useEffect(() => storage.saveTodos(todos), [todos]);
  useEffect(() => storage.saveEvents(events), [events]);
  useEffect(() => storage.saveSettings(settings), [settings]);
  useEffect(() => storage.saveGoogleSync(googleSync), [googleSync]);
  useEffect(() => storage.saveUiPrefs(ui), [ui]);

  const updateUi = useCallback(
    (patch: Partial<UiPrefs>) => setUi((prev) => ({ ...prev, ...patch })),
    [],
  );

  const autoPlan = ui.autoPlan;
  const setAutoPlan = useCallback(
    (value: boolean) => updateUi({ autoPlan: value }),
    [updateUi],
  );

  const toast = useCallback((kind: Toast['kind'], message: string) => {
    const entry = { id: newId('toast'), kind, message };
    setToasts((prev) => [...prev.slice(-3), entry]);
    if (kind !== 'error') {
      setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== entry.id)), 4000);
    }
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const planResult = useMemo(
    () => runPlanner({ todos, events, settings, now }),
    [todos, events, settings, now],
  );

  /**
   * Commit a plan into the event store: work blocks for unpinned todos are
   * replaced by freshly planned ones. Existing blocks are matched by chunk so an
   * already-synced event keeps its Google id and gets moved rather than
   * recreated (which would orphan the remote copy).
   */
  const commitPlan = useCallback(
    (prev: CalendarEvent[]): CalendarEvent[] => {
      const byId = new Map(todos.map((t) => [t.id, t]));
      const result = runPlanner({ todos, events: prev, settings, now: Date.now() });

      const isFixed = (e: CalendarEvent) =>
        Boolean(e.todoId) && isFixedBlock(e, byId.get(e.todoId!));

      // Blocks the planner held in place survive untouched, but pick up fresh
      // chunk numbering from the plan.
      const chunkAt = new Map(result.blocks.map((b) => [`${b.todoId}#${b.start}`, b]));
      const keep = prev
        .filter((e) => !e.todoId || isFixed(e))
        .map((e) => {
          const b = e.todoId ? chunkAt.get(`${e.todoId}#${e.start}`) : undefined;
          return b ? { ...e, chunkIndex: b.chunkIndex, chunkCount: b.chunkCount } : e;
        });

      // Reuse the identity of movable blocks in start order, so an already
      // synced event gets moved on Google rather than deleted and recreated.
      const recyclable = new Map<string, CalendarEvent[]>();
      for (const e of prev) {
        if (!e.todoId || isFixed(e)) continue;
        const pool = recyclable.get(e.todoId) ?? [];
        pool.push(e);
        recyclable.set(e.todoId, pool);
      }
      for (const pool of recyclable.values()) {
        pool.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
      }

      const rebuilt = result.blocks
        .filter((b) => !b.fixed)
        .map<CalendarEvent>((b) =>
          blockToEvent(b, byId.get(b.todoId)!, settings, recyclable.get(b.todoId)?.shift()),
        );

      return [...keep, ...rebuilt];
    },
    [todos, settings],
  );

  const replan = useCallback(() => setEvents(commitPlan), [commitPlan]);

  // Auto-commit whenever the inputs change. Debounced so a burst of edits
  // produces one replan instead of one per keystroke.
  //
  // `events` is deliberately not a dependency — replan writes to it, so that
  // would loop forever. Changes to events that the planner must react to (a new
  // commitment, a Google pull) bump `calendarRev` instead.
  const replanRef = useRef(replan);
  replanRef.current = replan;
  useEffect(() => {
    if (!autoPlan) return;
    const t = setTimeout(() => replanRef.current(), 250);
    return () => clearTimeout(t);
  }, [todos, settings, autoPlan, calendarRev]);

  // --- todos ---------------------------------------------------------------

  const createTodo = useCallback(
    (patch: Partial<Todo>) => {
      const todo = makeTodo(settings, patch);
      setTodos((prev) => [...prev, todo]);

      // A new todo always lands on the calendar. With auto-plan on, the next
      // replan books it. With auto-plan off the user has asked us to leave the
      // plan alone — so book just this todo around everything already there,
      // and touch nothing else.
      if (!autoPlan) {
        setEvents((prev) => {
          const placed = planAround(todo, prev, settings, Date.now());
          return [...prev, ...placed.blocks.map((b) => blockToEvent(b, todo, settings))];
        });
      }
      return todo;
    },
    [settings, autoPlan],
  );

  const updateTodo = useCallback((id: string, patch: Partial<Todo>) => {
    setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  const deleteTodo = useCallback(
    (id: string) => {
      const doomed = events.filter((e) => e.todoId === id);
      setTodos((prev) => prev.filter((t) => t.id !== id));
      setEvents((prev) => prev.filter((e) => e.todoId !== id));

      // Best-effort remote cleanup; the local delete already happened.
      if (googleSync.connected && doomed.some((e) => e.source === 'google')) {
        void deleteRemoteBlocksFor(settings, doomed, id).then((errors) => {
          if (errors.length) toast('error', `Google cleanup failed: ${errors[0]}`);
        });
      }
    },
    [events, googleSync.connected, settings, toast],
  );

  const setTodoStatus = useCallback(
    (id: string, status: Todo['status']) => {
      const done = status === 'done';
      updateTodo(id, {
        status,
        completedAt: done ? new Date().toISOString() : undefined,
      });
      if (done) {
        // Finished work should not keep holding calendar time.
        const doomed = events.filter((e) => e.todoId === id);
        setEvents((prev) => prev.filter((e) => e.todoId !== id));
        if (googleSync.connected && doomed.some((e) => e.source === 'google')) {
          void deleteRemoteBlocksFor(settings, doomed, id);
        }
      }
    },
    [events, googleSync.connected, settings, updateTodo],
  );

  // --- manual calendar entries --------------------------------------------

  const addManualEvent = useCallback(
    (patch: Partial<CalendarEvent>) => {
      setEvents((prev) => [
        ...prev,
        {
          id: newId('ev'),
          source: 'local',
          calendarId: 'local',
          title: 'Busy',
          start: new Date().toISOString(),
          end: new Date(Date.now() + 60 * MINUTE).toISOString(),
          allDay: false,
          busy: true,
          ...patch,
        },
      ]);
      bumpCalendar();
    },
    [bumpCalendar],
  );

  const deleteEventLocal = useCallback(
    (id: string) => {
      setEvents((prev) => prev.filter((e) => e.id !== id));
      bumpCalendar();
    },
    [bumpCalendar],
  );

  /**
   * Drop a work block at a new time. Locking is implicit: a hand-placed block
   * that the planner was still free to move would be swept away by the very
   * next replan, which is not what dragging something means.
   */
  const moveBlock = useCallback(
    (eventId: string, start: string, end: string) => {
      setEvents((prev) =>
        prev.map((e) => (e.id === eventId ? { ...e, start, end, locked: true } : e)),
      );
      bumpCalendar();
    },
    [bumpCalendar],
  );

  /**
   * Resize a block by dragging its edge.
   *
   * The block's length is the work it represents, so the todo's estimate moves
   * by the same delta — applied, not overwritten, so a todo split across several
   * blocks keeps the time held by the others. Locks for the same reason a move
   * does: otherwise the next replan would undo it.
   */
  const resizeBlock = useCallback(
    (eventId: string, start: string, end: string) => {
      const target = events.find((e) => e.id === eventId);
      if (!target?.todoId) return;

      const todo = todos.find((t) => t.id === target.todoId);
      if (!todo) return;

      const minutesOf = (from: string, to: string) =>
        Math.round((new Date(to).getTime() - new Date(from).getTime()) / MINUTE);

      const before = minutesOf(target.start, target.end);
      const after = minutesOf(start, end);

      setEvents((prev) =>
        prev.map((e) => (e.id === eventId ? { ...e, start, end, locked: true } : e)),
      );
      setTodos((prev) =>
        prev.map((t) =>
          t.id === todo.id
            ? { ...t, estimateMinutes: estimateAfterResize(t.estimateMinutes, before, after) }
            : t,
        ),
      );
      bumpCalendar();
    },
    [events, todos, bumpCalendar],
  );

  /** Hand a block back to the planner. */
  const unlockBlock = useCallback(
    (eventId: string) => {
      setEvents((prev) =>
        prev.map((e) => (e.id === eventId ? { ...e, locked: false } : e)),
      );
      bumpCalendar();
    },
    [bumpCalendar],
  );

  // --- settings ------------------------------------------------------------

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const replaceAll = useCallback(
    (next: { todos: Todo[]; events: CalendarEvent[]; settings: Settings }) => {
      setTodos(next.todos);
      setEvents(next.events);
      setSettings(next.settings);
      toast('success', 'Data imported.');
    },
    [toast],
  );

  const resetAll = useCallback(() => {
    storage.clearAll();
    setTodos([]);
    setEvents([]);
    setSettings(storage.loadSettings());
    setUi(storage.loadUiPrefs());
    setGoogleSync({ connected: false });
  }, []);

  // --- google --------------------------------------------------------------

  const syncWindow = useCallback(
    () => ({
      from: new Date(now).toISOString(),
      to: new Date(endOfLocalDay(addLocalDays(now, settings.horizonDays))).toISOString(),
    }),
    [now, settings.horizonDays],
  );

  const refreshCalendars = useCallback(async () => {
    if (!settings.googleClientId) return;
    try {
      setCalendars(await listCalendars(settings.googleClientId));
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not list calendars.');
    }
  }, [settings.googleClientId, toast]);

  const doSync = useCallback(
    async (push: boolean, { silent = false }: { silent?: boolean } = {}) => {
      if (!settings.googleClientId) {
        if (!silent) toast('error', 'Add your Google client ID in Settings first.');
        return;
      }
      // A timer firing on top of an in-flight sync would double-write.
      if (syncInFlight.current) return;
      syncInFlight.current = true;
      setGoogleBusy(true);
      try {
        const { from, to } = syncWindow();

        // Always pull first. Pushing stale blocks would write work on top of a
        // meeting that was added on another device since the last sync.
        const pull = await syncGoogle({ settings, todos, events, from, to, push: false });
        const reconciled = autoPlan ? commitPlan(pull.events) : pull.events;
        setEvents(reconciled);

        const result = push
          ? await syncGoogle({ settings, todos, events: reconciled, from, to, push: true })
          : pull;
        if (push) setEvents(result.events);

        setGoogleSync((prev) => ({ ...prev, connected: true, lastSyncAt: new Date().toISOString() }));

        const { pulled, inserted, updated, deleted, adopted } = result.stats;
        const parts = [`${pulled} pulled`];
        if (inserted) parts.push(`${inserted} added`);
        if (updated) parts.push(`${updated} moved`);
        if (deleted) parts.push(`${deleted} removed`);
        if (adopted) parts.push(`${adopted} adopted`);

        const changed = inserted + updated + deleted + adopted > 0;

        if (result.errors.length) {
          // Errors are always surfaced, even from a background run — silently
          // failing to sync is exactly the failure mode worth knowing about.
          toast('error', `Synced with problems — ${result.errors[0]}`);
        } else if (!silent || changed) {
          toast('success', `Synced: ${parts.join(', ')}.`);
        }
        bumpCalendar();
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Sync failed.';
        if (err instanceof GoogleAuthError && err.needsConsent) {
          // Polling on an expired grant would retry forever; stop until the
          // user reconnects.
          setGoogleSync((prev) => ({ ...prev, connected: false }));
        }
        toast('error', message);
      } finally {
        syncInFlight.current = false;
        setGoogleBusy(false);
      }
    },
    [settings, todos, events, syncWindow, toast, autoPlan, commitPlan, bumpCalendar],
  );
  syncRef.current = doSync;

  const connect = useCallback(async () => {
    if (!settings.googleClientId) {
      toast('error', 'Add your Google client ID in Settings first.');
      return;
    }
    setGoogleBusy(true);
    try {
      await getAccessToken(settings.googleClientId, { interactive: true });
      const email = await getAccountEmail(settings.googleClientId);
      setGoogleSync({ connected: true, email, lastSyncAt: undefined });
      setCalendars(await listCalendars(settings.googleClientId));
      toast('success', `Connected as ${email ?? 'your Google account'}.`);
      // Pull straight away — otherwise the calendar sits empty until the first
      // background tick, which looks like the connection did not work.
      await syncRef.current(false, { silent: true });
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not connect to Google.');
    } finally {
      setGoogleBusy(false);
    }
  }, [settings.googleClientId, toast]);

  const disconnect = useCallback(async () => {
    await revoke().catch(() => undefined);
    setGoogleSync({ connected: false });
    setCalendars([]);
    // Drop pulled events; our own blocks stay, now local-only.
    setEvents((prev) =>
      prev
        .filter((e) => e.todoId || e.source === 'local')
        .map((e) => (e.todoId ? { ...e, source: 'local' as const, externalId: undefined } : e)),
    );
    toast('info', 'Disconnected from Google Calendar.');
  }, [toast]);

  // Read inside the visibility handler without making it a dependency.
  const googleSyncRef = useRef(googleSync);
  googleSyncRef.current = googleSync;

  useEffect(() => {
    const intervalMinutes = settings.syncIntervalMinutes;
    const push = settings.backgroundSyncPush;
    if (!googleSync.connected || intervalMinutes <= 0) return;

    const tick = (requireOverdue = false) => {
      const allowed = shouldBackgroundSync({
        connected: googleSyncRef.current.connected,
        intervalMinutes,
        visible: document.visibilityState === 'visible',
        inFlight: syncInFlight.current,
        lastSyncAt: googleSyncRef.current.lastSyncAt,
        now: Date.now(),
        requireOverdue,
      });
      if (allowed) void syncRef.current(push, { silent: true });
    };

    const timer = setInterval(() => tick(), intervalMinutes * MINUTE);

    // Coming back to the tab after a while should catch up immediately rather
    // than waiting out the rest of the interval.
    const onVisible = () => tick(true);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [googleSync.connected, settings.syncIntervalMinutes, settings.backgroundSyncPush]);

  // Re-establish the session silently on load if the user connected before.
  const triedSilentAuth = useRef(false);
  useEffect(() => {
    if (triedSilentAuth.current) return;
    if (!googleSync.connected || !settings.googleClientId) return;
    triedSilentAuth.current = true;

    void getAccessToken(settings.googleClientId, { interactive: false })
      .then(async () => {
        await refreshCalendars();
        // Catch up on whatever changed while the app was closed. Both callees
        // report their own failures, so this cannot reject.
        await syncRef.current(false, { silent: true });
      })
      .catch(() => {
        setGoogleSync((prev) => ({ ...prev, connected: false }));
        toast('info', 'Google session expired — reconnect from the header to resume syncing.');
      });
  }, [googleSync.connected, settings.googleClientId, refreshCalendars, toast]);

  const value: AppContextValue = {
    todos,
    events,
    settings,
    planResult,
    now,
    createTodo,
    updateTodo,
    deleteTodo,
    setTodoStatus,
    addManualEvent,
    deleteEvent: deleteEventLocal,
    moveBlock,
    resizeBlock,
    unlockBlock,
    updateSettings,
    replaceAll,
    resetAll,
    replan,
    autoPlan,
    setAutoPlan,
    ui,
    updateUi,
    google: {
      connected: googleSync.connected,
      email: googleSync.email,
      lastSyncAt: googleSync.lastSyncAt,
      busy: googleBusy,
      calendars,
      connect,
      disconnect,
      refreshCalendars,
      sync: doSync,
    },
    toasts,
    dismissToast,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
