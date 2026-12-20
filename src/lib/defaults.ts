import type { Settings, Todo, UiPrefs } from '../types';

export const DEFAULT_UI_PREFS: UiPrefs = {
  autoPlan: true,
  dayCount: 7,
  todoFilter: 'open',
};

export function newId(prefix = 'id'): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

const WEEKDAY_WINDOWS = [
  { start: '09:00', end: '12:00' },
  { start: '13:00', end: '17:00' },
];

export const DEFAULT_SETTINGS: Settings = {
  week: {
    0: { enabled: false, windows: [{ start: '10:00', end: '14:00' }] },
    1: { enabled: true, windows: WEEKDAY_WINDOWS },
    2: { enabled: true, windows: WEEKDAY_WINDOWS },
    3: { enabled: true, windows: WEEKDAY_WINDOWS },
    4: { enabled: true, windows: WEEKDAY_WINDOWS },
    5: { enabled: true, windows: WEEKDAY_WINDOWS },
    6: { enabled: false, windows: [{ start: '10:00', end: '14:00' }] },
  },
  granularityMinutes: 15,
  horizonDays: 14,
  leadTimeMinutes: 15,
  sortStrategy: 'deadline',
  allDayEventsBlock: false,
  // A deadline that working hours cannot meet should still be met, using evenings
  // and days off, rather than being booked late and flagged.
  overflowEnabled: true,
  overflowWindow: { start: '08:00', end: '20:00' },

  defaultEstimateMinutes: 60,
  defaultMinChunkMinutes: 30,
  // Uncapped by default so a task claims the largest contiguous slot available.
  // A cap only makes sense alongside a buffer — otherwise the split halves sit
  // back to back and you have gained nothing but a second calendar entry.
  defaultMaxChunkMinutes: undefined,
  defaultBufferMinutes: 0,

  googleClientId: '',
  googleTargetCalendarId: 'primary',
  googleBusyCalendarIds: ['primary'],
  syncIntervalMinutes: 15,
  backgroundSyncPush: true,
};

export function makeTodo(settings: Settings, patch: Partial<Todo> = {}): Todo {
  return {
    id: newId('todo'),
    title: '',
    notes: '',
    tags: [],
    priority: 'normal',
    status: 'todo',
    createdAt: new Date().toISOString(),
    estimateMinutes: settings.defaultEstimateMinutes,
    loggedMinutes: 0,
    splittable: true,
    minChunkMinutes: settings.defaultMinChunkMinutes,
    maxChunkMinutes: settings.defaultMaxChunkMinutes,
    bufferMinutes: settings.defaultBufferMinutes,
    pinned: false,
    ...patch,
  };
}

/** Google Calendar's fixed palette, used for both the API and the local UI. */
export const GOOGLE_COLORS: Array<{ id: string; name: string; hex: string }> = [
  { id: '1', name: 'Lavender', hex: '#7986cb' },
  { id: '2', name: 'Sage', hex: '#33b679' },
  { id: '3', name: 'Grape', hex: '#8e24aa' },
  { id: '4', name: 'Flamingo', hex: '#e67c73' },
  { id: '5', name: 'Banana', hex: '#f6c026' },
  { id: '6', name: 'Tangerine', hex: '#f5511d' },
  { id: '7', name: 'Peacock', hex: '#039be5' },
  { id: '8', name: 'Graphite', hex: '#616161' },
  { id: '9', name: 'Blueberry', hex: '#3f51b5' },
  { id: '10', name: 'Basil', hex: '#0b8043' },
  { id: '11', name: 'Tomato', hex: '#d60000' },
];

export function colorHex(colorId: string | undefined): string {
  return GOOGLE_COLORS.find((c) => c.id === colorId)?.hex ?? '#039be5';
}
