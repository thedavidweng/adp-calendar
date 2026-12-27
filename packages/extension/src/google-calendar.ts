import {
  addDays,
  type ListedShiftCalendarEvent,
  type ShiftCalendar,
  type ShiftCalendarRecord,
} from '@adp-calendar/core';
import { SHIFT_CALENDAR_DESCRIPTION, ShiftCalendarError } from '@adp-calendar/core/ports';
import {
  createRequestJson,
  readEvent,
  toPayload,
  type CalendarResource,
  type GoogleEventList,
} from './google-calendar-http.ts';
import { rfc3339At } from './google-calendar-time.ts';

const CALENDAR_LIST_QUERY = new URLSearchParams({ minAccessRole: 'owner', showHidden: 'true', maxResults: '250' }).toString();

export interface CalendarIdStore {
  load(): Promise<string | null>;
  save(calendarId: string): Promise<void>;
  clear(): Promise<void>;
}

export function createGoogleShiftCalendar(
  fetchImpl: typeof fetch,
  accessToken: string,
  calendarIds: CalendarIdStore,
): ShiftCalendar {
  const request = createRequestJson(fetchImpl, accessToken);
  let lastCalendarId: string | undefined;
  let lastEventsPath = '';
  const eventsPath = (calendarId: string): string => {
    if (calendarId !== lastCalendarId) {
      lastCalendarId = calendarId;
      lastEventsPath = `/calendars/${encodeURIComponent(calendarId)}/events`;
    }
    return lastEventsPath;
  };
  return {
    async findByName(name) {
      const rememberedId = await calendarIds.load();
      let calendarId = rememberedId;
      if (!calendarId) {
        let bestId: string | undefined;
        let pageToken: string | undefined;
        do {
          const query = pageToken ? `${CALENDAR_LIST_QUERY}&pageToken=${encodeURIComponent(pageToken)}` : CALENDAR_LIST_QUERY;
          const body = await request(`/users/me/calendarList?${query}`) as {
            items?: CalendarResource[];
            nextPageToken?: string;
          };
          for (const item of body.items ?? []) {
            if (item.id && item.summary === name && item.description === SHIFT_CALENDAR_DESCRIPTION && (!bestId || item.id < bestId)) {
              bestId = item.id;
            }
          }
          pageToken = body.nextPageToken;
        } while (pageToken);
        calendarId = bestId ?? null;
        if (!calendarId) return null;
      }
      let body: CalendarResource;
      try {
        body = (await request(
          `/calendars/${encodeURIComponent(calendarId)}`,
        )) as CalendarResource;
      } catch (error) {
        if (rememberedId && error instanceof ShiftCalendarError && error.reason === 'calendar-missing') {
          await calendarIds.clear();
          return this.findByName(name);
        }
        throw error;
      }
      // calendars.get under app.created verifies this is an app-created calendar before adopting it.
      if (!rememberedId) await calendarIds.save(calendarId);
      return record(calendarId, body.summary ?? name, body.description ?? '', body.timeZone ?? '');
    },
    async create(calendar) {
      const body = (await request('/calendars', {
        method: 'POST',
        body: JSON.stringify({
          summary: calendar.name,
          description: calendar.description,
          timeZone: calendar.timeZone,
        }),
      })) as { id?: string };
      if (!body.id) {
        throw new ShiftCalendarError('google-error');
      }
      await calendarIds.save(body.id);
      return record(body.id, calendar.name, calendar.description, calendar.timeZone);
    },
    async list(calendarId, range) {
      const events: ListedShiftCalendarEvent[] = [];
      const timeMin = rfc3339At(range.startDate, '00:00:00', range.timeZone);
      const timeMax = rfc3339At(addDays(range.endDate, 1), '00:00:00', range.timeZone);
      const staticQuery = new URLSearchParams({
        maxResults: '2500',
        singleEvents: 'true',
        showDeleted: 'true',
        orderBy: 'startTime',
        timeMin,
        timeMax,
      }).toString();
      const baseEventsPath = eventsPath(calendarId);
      let pageToken: string | undefined;
      do {
        const query = pageToken ? `${staticQuery}&pageToken=${encodeURIComponent(pageToken)}` : staticQuery;
        const body = (await request(
          `${baseEventsPath}?${query}`,
        )) as GoogleEventList;
        for (const item of body.items ?? []) {
          events.push(readEvent(item, range.timeZone));
        }
        pageToken = body.nextPageToken;
      } while (pageToken);
      return events;
    },
    async insert(calendarId, event) {
      await request(eventsPath(calendarId), {
        method: 'POST',
        body: JSON.stringify(toPayload(event, 'insert')),
      });
    },
    async update(calendarId, event) {
      await request(
        `${eventsPath(calendarId)}/${encodeURIComponent(event.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify(toPayload(event, 'update')),
        },
      );
    },
    async delete(calendarId, eventId) {
      await request(
        `${eventsPath(calendarId)}/${encodeURIComponent(eventId)}`,
        { method: 'DELETE' },
      );
    },
  };
}

function record(id: string, name: string, description: string, timeZone: string): ShiftCalendarRecord {
  return { id, name, description, timeZone, private: true };
}
