/**
 * localStorage persistence.
 *
 * Reads are defensive: a corrupt or half-migrated payload degrades to defaults
 * rather than white-screening the app, and settings are merged key-by-key so an
 * older saved blob still boots after new fields are added.
 */

import type { CalendarEvent, Settings, Todo, UiPrefs } from '../types';
import { DEFAULT_SETTINGS, DEFAULT_UI_PREFS } from './defaults';

const KEYS = {
  todos: 'timeblock.todos.v1',
  events: 'timeblock.events.v1',
  settings: 'timeblock.settings.v1',
  googleSync: 'timeblock.googleSync.v1',
  ui: 'timeblock.ui.v1',
} as const;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch (err) {
    console.warn(`[storage] could not read ${key}, using fallback`, err);
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    // Quota exhaustion is the realistic failure here; surface it rather than
    // silently dropping the user's data.
    console.error(`[storage] could not write ${key}`, err);
  }
}

export function loadTodos(): Todo[] {
  const todos = read<Todo[]>(KEYS.todos, []);
  return Array.isArray(todos) ? todos.filter((t) => t && typeof t.id === 'string') : [];
}

export function saveTodos(todos: Todo[]): void {
  write(KEYS.todos, todos);
}

export function loadEvents(): CalendarEvent[] {
  const events = read<CalendarEvent[]>(KEYS.events, []);
  return Array.isArray(events) ? events.filter((e) => e && typeof e.id === 'string') : [];
}

export function saveEvents(events: CalendarEvent[]): void {
  write(KEYS.events, events);
}

export function loadSettings(): Settings {
  const saved = read<Partial<Settings>>(KEYS.settings, {});
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    // Nested records need their own merge or a partial save wipes weekdays.
    week: { ...DEFAULT_SETTINGS.week, ...(saved.week ?? {}) },
    googleBusyCalendarIds: saved.googleBusyCalendarIds ?? DEFAULT_SETTINGS.googleBusyCalendarIds,
  };
}

export function saveSettings(settings: Settings): void {
  write(KEYS.settings, settings);
}

export function loadUiPrefs(): UiPrefs {
  const saved = read<Partial<UiPrefs>>(KEYS.ui, {});
  const merged = { ...DEFAULT_UI_PREFS, ...saved };
  return {
    ...merged,
    // Guard against a hand-edited or stale value the calendar cannot render.
    dayCount: [1, 3, 7].includes(merged.dayCount) ? merged.dayCount : DEFAULT_UI_PREFS.dayCount,
  };
}

export function saveUiPrefs(prefs: UiPrefs): void {
  write(KEYS.ui, prefs);
}

export interface GoogleSyncState {
  connected: boolean;
  email?: string;
  lastSyncAt?: string;
}

export function loadGoogleSync(): GoogleSyncState {
  return read<GoogleSyncState>(KEYS.googleSync, { connected: false });
}

export function saveGoogleSync(state: GoogleSyncState): void {
  write(KEYS.googleSync, state);
}

/** Wipe everything this app owns. Used by the Settings "reset" action. */
export function clearAll(): void {
  for (const key of Object.values(KEYS)) localStorage.removeItem(key);
}

/** Full backup blob, for the export/import buttons in Settings. */
export function exportAll(): string {
  return JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      todos: loadTodos(),
      events: loadEvents(),
      settings: loadSettings(),
    },
    null,
    2,
  );
}

export function importAll(json: string): { todos: Todo[]; events: CalendarEvent[]; settings: Settings } {
  const parsed = JSON.parse(json) as {
    todos?: Todo[];
    events?: CalendarEvent[];
    settings?: Partial<Settings>;
  };
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    ...(parsed.settings ?? {}),
    week: { ...DEFAULT_SETTINGS.week, ...(parsed.settings?.week ?? {}) },
  };
  return {
    todos: Array.isArray(parsed.todos) ? parsed.todos : [],
    events: Array.isArray(parsed.events) ? parsed.events : [],
    settings,
  };
}
