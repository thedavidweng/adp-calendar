import {
  type ListedShiftCalendarEvent,
  type ShiftCalendarEvent,
  type ShiftCalendarWhen,
} from '@adp-calendar/core';
import { ShiftCalendarError } from '@adp-calendar/core/ports';
import { localDateTime } from './google-calendar-time.ts';

const API = 'https://www.googleapis.com/calendar/v3';

export interface GoogleWhen {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

export interface GoogleEvent {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  transparency?: string;
  start?: GoogleWhen;
  end?: GoogleWhen;
}

export interface GoogleEventList {
  items?: GoogleEvent[];
  nextPageToken?: string;
}

export interface CalendarResource {
  id?: string;
  summary?: string;
  description?: string;
  timeZone?: string;
}

export function toPayload(event: ShiftCalendarEvent, mode: 'insert' | 'update'): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    summary: event.title,
    start: event.start,
    end: event.end,
  };
  if (mode === 'insert') {
    payload.id = event.id;
    if (event.description) {
      payload.description = event.description;
    }
    if (event.transparency) {
      payload.transparency = event.transparency;
    }
    return payload;
  }
  payload.description = event.description ?? '';
  payload.transparency = event.transparency ?? 'opaque';
  payload.status = 'confirmed';
  return payload;
}

export function readEvent(item: GoogleEvent, fallbackZone: string): ListedShiftCalendarEvent {
  if (!item.id) {
    throw new ShiftCalendarError('google-error');
  }
  if (item.status === 'cancelled') {
    return { id: item.id, status: 'cancelled' };
  }
  if (!item.start || !item.end) {
    throw new ShiftCalendarError('google-error');
  }
  const transparency =
    item.transparency === 'transparent' || item.transparency === 'opaque' ? item.transparency : undefined;
  return {
    id: item.id,
    title: item.summary ?? '',
    ...(item.description ? { description: item.description } : {}),
    start: readWhen(item.start, fallbackZone),
    end: readWhen(item.end, fallbackZone),
    ...(transparency ? { transparency } : {}),
    status: 'confirmed',
  };
}

export function readWhen(value: GoogleWhen, fallbackZone: string): ShiftCalendarWhen {
  if (value.date) {
    return { date: value.date };
  }
  if (!value.dateTime) {
    throw new ShiftCalendarError('google-error');
  }
  const timeZone = value.timeZone || fallbackZone;
  return { dateTime: localDateTime(value.dateTime, timeZone), timeZone };
}

export async function requestJson(
  fetchImpl: typeof fetch,
  accessToken: string,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  const response = await fetchImpl(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
  });
  if (response.status === 401 || response.status === 403) {
    throw new ShiftCalendarError('google-auth');
  }
  if (response.status === 404) {
    throw new ShiftCalendarError('calendar-missing');
  }
  if (response.status === 409) {
    throw new ShiftCalendarError('conflict');
  }
  if (!response.ok) {
    throw new ShiftCalendarError('google-error');
  }
  const text = await response.text();
  if (!text) {
    return null;
  }
  return JSON.parse(text) as unknown;
}
