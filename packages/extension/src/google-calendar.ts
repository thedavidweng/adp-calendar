import {
  addDays,
  type ListedShiftCalendarEvent,
  type ShiftCalendar,
  type ShiftCalendarRecord,
} from '@adp-calendar/core';
import { SHIFT_CALENDAR_DESCRIPTION, ShiftCalendarError } from '@adp-calendar/core/ports';
import {
  readEvent,
  requestJson,
  toPayload,
  type CalendarResource,
  type GoogleEventList,
} from './google-calendar-http.ts';
import { rfc3339At } from './google-calendar-time.ts';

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
  return {
    async findByName(name) {
      const rememberedId = await calendarIds.load();
      let calendarId = rememberedId;
      if (!calendarId) {
        let bestId: string | undefined;
        let pageToken: string | undefined;
        do {
          const params = new URLSearchParams({ minAccessRole: 'owner', showHidden: 'true', maxResults: '250' });
          if (pageToken) params.set('pageToken', pageToken);
          const body = await requestJson(fetchImpl, accessToken, `/users/me/calendarList?${params}`) as {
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
        body = (await requestJson(
          fetchImpl,
          accessToken,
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
      const body = (await requestJson(fetchImpl, accessToken, '/calendars', {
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
      const encodedId = encodeURIComponent(calendarId);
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
      let pageToken: string | undefined;
      do {
        const query = pageToken ? `${staticQuery}&pageToken=${encodeURIComponent(pageToken)}` : staticQuery;
        const body = (await requestJson(
          fetchImpl,
          accessToken,
          `${eventsPath(encodedId)}?${query}`,
        )) as GoogleEventList;
        for (const item of body.items ?? []) {
          events.push(readEvent(item, range.timeZone));
        }
        pageToken = body.nextPageToken;
      } while (pageToken);
      return events;
    },
    async insert(calendarId, event) {
      const encodedId = encodeURIComponent(calendarId);
      await requestJson(fetchImpl, accessToken, eventsPath(encodedId), {
        method: 'POST',
        body: JSON.stringify(toPayload(event, 'insert')),
      });
    },
    async update(calendarId, event) {
      const encodedId = encodeURIComponent(calendarId);
      await requestJson(
        fetchImpl,
        accessToken,
        `${eventsPath(encodedId)}/${encodeURIComponent(event.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify(toPayload(event, 'update')),
        },
      );
    },
    async delete(calendarId, eventId) {
      const encodedId = encodeURIComponent(calendarId);
      await requestJson(
        fetchImpl,
        accessToken,
        `${eventsPath(encodedId)}/${encodeURIComponent(eventId)}`,
        { method: 'DELETE' },
      );
    },
  };
}

function eventsPath(encodedCalendarId: string): string {
  return `/calendars/${encodedCalendarId}/events`;
}

function record(id: string, name: string, description: string, timeZone: string): ShiftCalendarRecord {
  return { id, name, description, timeZone, private: true };
}
