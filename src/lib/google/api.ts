/**
 * Thin Google Calendar v3 REST client.
 *
 * Blocks this app creates are tagged with a private extended property so a later
 * sync can recognise them, update them in place, and clean up the ones that are
 * no longer part of the plan — without ever touching the user's own events.
 */

import type { CalendarEvent, ScheduledBlock, Todo } from '../../types';
import { clearToken, getAccessToken, GoogleAuthError } from './auth';

const BASE = 'https://www.googleapis.com/calendar/v3';

/** Marks an event as ours. Anything without it is treated as read-only. */
export const APP_TAG = 'timeblock-todo';

export class GoogleApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }
}

interface GoogleDateTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

interface GoogleEvent {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  start?: GoogleDateTime;
  end?: GoogleDateTime;
  transparency?: 'opaque' | 'transparent';
  colorId?: string;
  extendedProperties?: { private?: Record<string, string> };
}

interface GoogleCalendarListEntry {
  id: string;
  summary?: string;
  summaryOverride?: string;
  primary?: boolean;
  accessRole?: string;
  backgroundColor?: string;
  selected?: boolean;
}

export interface CalendarRef {
  id: string;
  name: string;
  primary: boolean;
  /** True when the OAuth grant allows creating events here. */
  writable: boolean;
  color?: string;
}

async function request<T>(
  clientId: string,
  path: string,
  init: RequestInit = {},
  retryOn401 = true,
): Promise<T> {
  const token = await getAccessToken(clientId);

  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });

  if (res.status === 401 && retryOn401) {
    // The token was revoked or expired early; drop it and try once more.
    clearToken();
    return request<T>(clientId, path, init, false);
  }

  if (res.status === 204) return undefined as T;

  const body: unknown = await res.json().catch(() => null);

  if (!res.ok) {
    const message =
      (body as { error?: { message?: string } } | null)?.error?.message ??
      `Google Calendar request failed (${res.status})`;
    if (res.status === 401 || res.status === 403) {
      throw new GoogleAuthError(`${message} — try reconnecting your Google account.`, true);
    }
    throw new GoogleApiError(message, res.status, body);
  }

  return body as T;
}

// --- calendars -------------------------------------------------------------

export async function listCalendars(clientId: string): Promise<CalendarRef[]> {
  const out: CalendarRef[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({ maxResults: '250' });
    if (pageToken) params.set('pageToken', pageToken);

    const page = await request<{ items?: GoogleCalendarListEntry[]; nextPageToken?: string }>(
      clientId,
      `/users/me/calendarList?${params}`,
    );

    for (const c of page.items ?? []) {
      out.push({
        id: c.id,
        name: c.summaryOverride || c.summary || c.id,
        primary: Boolean(c.primary),
        writable: c.accessRole === 'owner' || c.accessRole === 'writer',
        color: c.backgroundColor,
      });
    }
    pageToken = page.nextPageToken;
  } while (pageToken);

  // Primary first, then alphabetical — matches how Google itself lists them.
  return out.sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
}

// --- reading events --------------------------------------------------------

function toCalendarEvent(ev: GoogleEvent, calendarId: string): CalendarEvent | null {
  const isAllDay = Boolean(ev.start?.date);
  const startRaw = ev.start?.dateTime ?? ev.start?.date;
  const endRaw = ev.end?.dateTime ?? ev.end?.date;
  if (!startRaw || !endRaw) return null;

  const start = new Date(startRaw);
  const end = new Date(endRaw);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;

  const props = ev.extendedProperties?.private ?? {};
  const isOurs = props.app === APP_TAG && Boolean(props.todoId);

  return {
    id: `google:${calendarId}:${ev.id}`,
    source: 'google',
    externalId: ev.id,
    calendarId,
    title: ev.summary ?? '(no title)',
    start: start.toISOString(),
    end: end.toISOString(),
    allDay: isAllDay,
    // "transparent" is Google's flag for Free; those must not block planning.
    busy: ev.transparency !== 'transparent',
    todoId: isOurs ? props.todoId : undefined,
    chunkIndex: isOurs && props.chunkIndex ? Number(props.chunkIndex) : undefined,
    chunkCount: isOurs && props.chunkCount ? Number(props.chunkCount) : undefined,
    locked: isOurs ? props.locked === '1' : undefined,
  };
}

export async function listEvents(
  clientId: string,
  calendarId: string,
  timeMin: string,
  timeMax: string,
): Promise<CalendarEvent[]> {
  const out: CalendarEvent[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      timeMin,
      timeMax,
      // Expand recurring series into individual instances; the planner needs
      // concrete occurrences, not RRULEs.
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '2500',
      showDeleted: 'false',
    });
    if (pageToken) params.set('pageToken', pageToken);

    const page = await request<{ items?: GoogleEvent[]; nextPageToken?: string }>(
      clientId,
      `/calendars/${encodeURIComponent(calendarId)}/events?${params}`,
    );

    for (const ev of page.items ?? []) {
      if (ev.status === 'cancelled') continue;
      const mapped = toCalendarEvent(ev, calendarId);
      if (mapped) out.push(mapped);
    }
    pageToken = page.nextPageToken;
  } while (pageToken);

  return out;
}

// --- writing our blocks ----------------------------------------------------

function blockPayload(block: ScheduledBlock, todo: Todo) {
  const parts =
    block.chunkCount > 1 ? ` (${block.chunkIndex}/${block.chunkCount})` : '';

  const description = [
    todo.notes,
    todo.notes ? '' : null,
    `Scheduled by ${APP_TAG}.`,
    `Estimate: ${todo.estimateMinutes}m · Priority: ${todo.priority}`,
    todo.dueAt ? `Due: ${new Date(todo.dueAt).toLocaleString()}` : null,
    todo.tags.length ? `Tags: ${todo.tags.join(', ')}` : null,
  ]
    .filter((line) => line !== null)
    .join('\n')
    .trim();

  return {
    summary: `${todo.title}${parts}`,
    description,
    start: { dateTime: block.start },
    end: { dateTime: block.end },
    colorId: todo.colorId,
    transparency: 'opaque' as const,
    extendedProperties: {
      private: {
        app: APP_TAG,
        todoId: todo.id,
        chunkIndex: String(block.chunkIndex),
        chunkCount: String(block.chunkCount),
        // Carried so a hand-placed block stays put on every device, not just
        // the browser it was dragged in.
        locked: block.fixed ? '1' : '0',
      },
    },
  };
}

export async function insertBlock(
  clientId: string,
  calendarId: string,
  block: ScheduledBlock,
  todo: Todo,
): Promise<CalendarEvent> {
  const created = await request<GoogleEvent>(
    clientId,
    `/calendars/${encodeURIComponent(calendarId)}/events`,
    { method: 'POST', body: JSON.stringify(blockPayload(block, todo)) },
  );
  const mapped = toCalendarEvent(created, calendarId);
  if (!mapped) throw new GoogleApiError('Google returned an unreadable event.', 500, created);
  return mapped;
}

export async function updateBlock(
  clientId: string,
  calendarId: string,
  eventId: string,
  block: ScheduledBlock,
  todo: Todo,
): Promise<CalendarEvent> {
  const updated = await request<GoogleEvent>(
    clientId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    { method: 'PATCH', body: JSON.stringify(blockPayload(block, todo)) },
  );
  const mapped = toCalendarEvent(updated, calendarId);
  if (!mapped) throw new GoogleApiError('Google returned an unreadable event.', 500, updated);
  return mapped;
}

export async function deleteEvent(
  clientId: string,
  calendarId: string,
  eventId: string,
): Promise<void> {
  try {
    await request<void>(
      clientId,
      `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      { method: 'DELETE' },
    );
  } catch (err) {
    // Already gone is the outcome we wanted anyway.
    if (err instanceof GoogleApiError && (err.status === 404 || err.status === 410)) return;
    throw err;
  }
}

/** The primary calendar's id is the account's email address. */
export async function getAccountEmail(clientId: string): Promise<string | undefined> {
  const calendars = await listCalendars(clientId);
  return calendars.find((c) => c.primary)?.id;
}
