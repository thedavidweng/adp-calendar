import { SHIFT_CALENDAR_DESCRIPTION, SHIFT_CALENDAR_NAME, ShiftCalendarError } from '@adp-calendar/core';
import { describe, expect, it } from 'vitest';
import { createGoogleShiftCalendar } from '../src/google-calendar.ts';
import { localDateTime, rfc3339At } from '../src/google-calendar-time.ts';

const timeZone = 'America/Vancouver';
const dstTimeZone = 'America/Los_Angeles';

function wallClock(instant: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  const hour = value('hour') === '24' ? '00' : value('hour');
  return `${value('year')}-${value('month')}-${value('day')}T${hour}:${value('minute')}:${value('second')}`;
}

function mockFetch(routes: Array<{ path: string; status: number; body?: unknown }>) {
  const calls: Array<{ url: string; method: string; authorization: string; contentType: string | null; body: unknown }> = [];
  const remaining = routes.map((route) => ({ ...route }));
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const raw = typeof init?.body === 'string' ? init.body : '';
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      authorization: headers.get('Authorization') ?? '',
      contentType: headers.get('Content-Type'),
      body: raw ? (JSON.parse(raw) as unknown) : null,
    });
    const path = new URL(url).pathname;
    const index = remaining.findIndex((item) => path === item.path);
    const route = index < 0 ? undefined : remaining.splice(index, 1)[0];
    if (!route) {
      throw new Error(`unexpected ${path}`);
    }
    const body = route.body === undefined ? null : JSON.stringify(route.body);
    return new Response(body, { status: route.status });
  };
  return { fetchImpl, calls };
}

function memoryIds(initial: string | null = null) {
  let value = initial;
  return {
    get value() {
      return value;
    },
    async load() {
      return value;
    },
    async save(calendarId: string) {
      value = calendarId;
    },
    async clear() {
      value = null;
    },
  };
}

describe('Google Calendar time conversion', () => {
  it.each([
    ['2026-10-05T17:00:00', '2026-10-05T17:00:00'],
    ['2026-10-06T00:00:00Z', '2026-10-05T17:00:00'],
    ['2026-10-06T03:00:00+03:00', '2026-10-05T17:00:00'],
    ['2026-10-06T00:00:00.250Z', '2026-10-05T17:00:00'],
  ])('normalizes %s to Vancouver wall time', (dateTime, expected) => {
    expect(localDateTime(dateTime, timeZone)).toBe(expected);
  });

  it.each(['2026-10-05T17:00:00+99:99', 'not-a-date'])('rejects an invalid Google dateTime %s', (dateTime) => {
    expect(() => localDateTime(dateTime, timeZone)).toThrow(ShiftCalendarError);
  });

  it.each([
    ['2026-10-06T00:00:00Z'],
    ['2026-10-05T17:00:00-07:00'],
    ['2026-10-06T03:00:00+03:00'],
  ])('normalizes the same instant from Z, local, and foreign offsets (%s)', (dateTime) => {
    expect(localDateTime(dateTime, timeZone)).toBe('2026-10-05T17:00:00');
  });

  it.each([
    ['2026-03-08T09:59:59Z', '2026-03-08T01:59:59'],
    ['2026-03-08T10:00:00Z', '2026-03-08T03:00:00'],
    ['2026-03-15T10:00:00Z', '2026-03-15T03:00:00'],
  ])('normalizes a spring-forward instant %s', (dateTime, expected) => {
    expect(localDateTime(dateTime, timeZone)).toBe(expected);
  });

  it.each([
    ['2026-11-01T08:59:59Z', '2026-11-01T01:59:59'],
    ['2026-11-01T09:00:00Z', '2026-11-01T01:00:00'],
    ['2026-11-08T10:00:00Z', '2026-11-08T02:00:00'],
  ])('normalizes a fall-back instant %s', (dateTime, expected) => {
    expect(localDateTime(dateTime, dstTimeZone)).toBe(expected);
  });

  // BC remains on UTC-07 after March 2026; IANA tzdb 2026b records the change.
  // https://news.gov.bc.ca/releases/2026AG0013-000209
  // https://www.iana.org/time-zones/releases/2026b
  it.each([
    ['2026-11-01T08:59:59Z', '2026-11-01T01:59:59'],
    ['2026-11-01T09:00:00Z', '2026-11-01T02:00:00'],
    ['2026-11-08T10:00:00Z', '2026-11-08T03:00:00'],
  ])('keeps Vancouver at UTC-07 around the former fall-back instant %s', (dateTime, expected) => {
    expect(localDateTime(dateTime, timeZone)).toBe(expected);
  });

  it.each([
    ['Asia/Kathmandu', '2026-01-15T00:00:00Z', '2026-01-15T05:45:00'],
    ['Asia/Kathmandu', '2026-01-15T05:45:00+05:45', '2026-01-15T05:45:00'],
    ['Asia/Kathmandu', '2026-01-15T06:00:00+05:30', '2026-01-15T06:15:00'],
    ['Australia/Adelaide', '2026-01-15T00:00:00Z', '2026-01-15T10:30:00'],
    ['Australia/Adelaide', '2026-07-15T00:00:00Z', '2026-07-15T09:30:00'],
  ])('normalizes %s with its exact UTC offset', (zone, dateTime, expected) => {
    expect(localDateTime(dateTime, zone)).toBe(expected);
  });

  it.each([
    ['2026-03-08', '01:59:59', timeZone, '2026-03-08T01:59:59-08:00'],
    ['2026-03-08', '03:00:00', timeZone, '2026-03-08T03:00:00-07:00'],
    ['2026-10-31', '23:30:00', timeZone, '2026-10-31T23:30:00-07:00'],
    ['2026-11-01', '02:30:00', dstTimeZone, '2026-11-01T02:30:00-08:00'],
    ['2026-11-01', '02:30:00', timeZone, '2026-11-01T02:30:00-07:00'],
    ['2026-01-15', '05:45:00', 'Asia/Kathmandu', '2026-01-15T05:45:00+05:45'],
    ['2026-01-15', '10:30:00', 'Australia/Adelaide', '2026-01-15T10:30:00+10:30'],
  ])('writes %s %s in %s with the exact UTC offset', (date, time, zone, expected) => {
    expect(rfc3339At(date, time, zone)).toBe(expected);
  });
});

describe('Google Shift Calendar', () => {
  it('recovers an existing calendar after local storage is lost, including hidden calendars on later pages', async () => {
    const { fetchImpl, calls } = mockFetch([
      { path: '/calendar/v3/users/me/calendarList', status: 200, body: {
        items: [{ id: 'personal', summary: SHIFT_CALENDAR_NAME }], nextPageToken: 'next',
      } },
      { path: '/calendar/v3/users/me/calendarList', status: 200, body: { items: [
        { id: 'existing', summary: SHIFT_CALENDAR_NAME, description: SHIFT_CALENDAR_DESCRIPTION, timeZone },
      ] } },
      { path: '/calendar/v3/calendars/existing', status: 200, body: {
        id: 'existing', summary: SHIFT_CALENDAR_NAME, description: SHIFT_CALENDAR_DESCRIPTION, timeZone,
      } },
      { path: '/calendar/v3/calendars/existing', status: 200, body: {
        id: 'existing', summary: SHIFT_CALENDAR_NAME, description: SHIFT_CALENDAR_DESCRIPTION, timeZone,
      } },
    ]);
    const ids = memoryIds();
    const calendar = createGoogleShiftCalendar(fetchImpl, 'token', ids);
    expect((await calendar.findByName(SHIFT_CALENDAR_NAME))?.id).toBe('existing');
    expect(ids.value).toBe('existing');
    expect((await createGoogleShiftCalendar(fetchImpl, 'token', ids).findByName(SHIFT_CALENDAR_NAME))?.id).toBe('existing');
    expect(new URL(calls[0]!.url).searchParams.get('showHidden')).toBe('true');
    expect(new URL(calls[0]!.url).searchParams.get('minAccessRole')).toBe('owner');
    expect(new URL(calls[1]!.url).searchParams.get('pageToken')).toBe('next');
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
    expect(calls.every((call) => call.contentType === null)).toBe(true);
  });

  it('stops on a lookup permission error instead of treating it as no calendar', async () => {
    const { fetchImpl } = mockFetch([{ path: '/calendar/v3/users/me/calendarList', status: 403 }]);
    await expect(createGoogleShiftCalendar(fetchImpl, 'token', memoryIds()).findByName(SHIFT_CALENDAR_NAME))
      .rejects.toMatchObject({ reason: 'google-auth' });
  });

  it('chooses the same existing calendar when duplicates are returned in different orders', async () => {
    for (const order of [['b', 'a'], ['a', 'b']]) {
      const { fetchImpl, calls } = mockFetch([
        { path: '/calendar/v3/users/me/calendarList', status: 200, body: { items: order.map((id) => ({
          id, summary: SHIFT_CALENDAR_NAME, description: SHIFT_CALENDAR_DESCRIPTION, timeZone,
        })) } },
        { path: '/calendar/v3/calendars/a', status: 200, body: { id: 'a', summary: SHIFT_CALENDAR_NAME, timeZone } },
      ]);
      expect((await createGoogleShiftCalendar(fetchImpl, 'token', memoryIds()).findByName(SHIFT_CALENDAR_NAME))?.id).toBe('a');
      expect(calls.every((call) => call.method === 'GET')).toBe(true);
    }
  });

  it.each([403, 404])('does not adopt or replace a matching calendar that app.created cannot access (%s)', async (status) => {
    const { fetchImpl } = mockFetch([
      { path: '/calendar/v3/users/me/calendarList', status: 200, body: { items: [{
        id: 'unrelated', summary: SHIFT_CALENDAR_NAME, description: SHIFT_CALENDAR_DESCRIPTION,
      }] } },
      { path: '/calendar/v3/calendars/unrelated', status },
    ]);
    const ids = memoryIds();
    await expect(createGoogleShiftCalendar(fetchImpl, 'token', ids).findByName(SHIFT_CALENDAR_NAME))
      .rejects.toMatchObject({ reason: status === 403 ? 'google-auth' : 'calendar-missing' });
    expect(ids.value).toBeNull();
  });

  it('creates a private calendar and inserts a Shift with local dateTime plus timeZone', async () => {
    const { fetchImpl, calls } = mockFetch([
      { path: '/calendar/v3/users/me/calendarList', status: 200, body: { items: [] } },
      { path: '/calendar/v3/calendars', status: 200, body: { id: 'cal-1' } },
      { path: '/calendar/v3/calendars/cal-1/events', status: 200, body: { id: 'adpsshiftobj-4' } },
    ]);
    const ids = memoryIds();
    const calendar = createGoogleShiftCalendar(fetchImpl, 'ya29.token', ids);

    expect(await calendar.findByName(SHIFT_CALENDAR_NAME)).toBeNull();
    const created = await calendar.create({
      name: SHIFT_CALENDAR_NAME,
      description: SHIFT_CALENDAR_DESCRIPTION,
      timeZone,
      private: true,
    });
    await calendar.insert(created.id, {
      id: 'adpsshiftobj-4',
      title: 'Shift',
      start: { dateTime: '2026-10-05T17:00:00', timeZone },
      end: { dateTime: '2026-10-05T22:30:00', timeZone },
    });

    expect(created).toEqual({
      id: 'cal-1',
      name: SHIFT_CALENDAR_NAME,
      description: SHIFT_CALENDAR_DESCRIPTION,
      timeZone,
      private: true,
    });
    expect(ids.value).toBe('cal-1');
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      'GET /calendar/v3/users/me/calendarList',
      'POST /calendar/v3/calendars',
      'POST /calendar/v3/calendars/cal-1/events',
    ]);
    expect(calls.every((call) => call.authorization === 'Bearer ya29.token')).toBe(true);
    expect(calls[0]?.contentType).toBeNull();
    expect(calls[1]?.contentType).toBe('application/json');
    expect(calls[2]?.contentType).toBe('application/json');
    expect(calls[1]?.body).toEqual({
      summary: SHIFT_CALENDAR_NAME,
      description: SHIFT_CALENDAR_DESCRIPTION,
      timeZone,
    });
    expect(calls[2]?.body).toEqual({
      id: 'adpsshiftobj-4',
      summary: 'Shift',
      start: { dateTime: '2026-10-05T17:00:00', timeZone },
      end: { dateTime: '2026-10-05T22:30:00', timeZone },
    });
    expect(JSON.stringify(calls)).not.toContain('/acl');
    expect(JSON.stringify(calls[2]?.body)).not.toMatch(/Z"|[+-]\d{2}:\d{2}/);
  });

  it('finds the remembered Shift Calendar by id without listing calendars', async () => {
    const { fetchImpl, calls } = mockFetch([
      {
        path: '/calendar/v3/calendars/existing',
        status: 200,
        body: { id: 'existing', summary: SHIFT_CALENDAR_NAME, description: SHIFT_CALENDAR_DESCRIPTION, timeZone },
      },
    ]);
    const calendar = createGoogleShiftCalendar(fetchImpl, 'ya29.token', memoryIds('existing'));
    await expect(calendar.findByName(SHIFT_CALENDAR_NAME)).resolves.toEqual({
      id: 'existing',
      name: SHIFT_CALENDAR_NAME,
      description: SHIFT_CALENDAR_DESCRIPTION,
      timeZone,
      private: true,
    });
    expect(calls).toHaveLength(1);
  });

  it('forgets a remembered Shift Calendar that the user deleted', async () => {
    const { fetchImpl } = mockFetch([
      { path: '/calendar/v3/calendars/gone', status: 404, body: {} },
      { path: '/calendar/v3/users/me/calendarList', status: 200, body: { items: [] } },
    ]);
    const ids = memoryIds('gone');
    const calendar = createGoogleShiftCalendar(fetchImpl, 'ya29.token', ids);
    await expect(calendar.findByName(SHIFT_CALENDAR_NAME)).resolves.toBeNull();
    expect(ids.value).toBeNull();
  });

  it('lists deleted events in the window and restores, updates, or deletes them', async () => {
    const { fetchImpl, calls } = mockFetch([
      {
        path: '/calendar/v3/calendars/cal-1/events',
        status: 200,
        body: {
          items: [
            {
              id: 'adpsshiftobj-4',
              status: 'cancelled',
            },
            {
              id: 'adph20261012',
              status: 'confirmed',
              summary: 'Thanksgiving Day',
              start: { date: '2026-10-12' },
              end: { date: '2026-10-13' },
              transparency: 'transparent',
            },
          ],
          nextPageToken: 'page-2',
        },
      },
      { path: '/calendar/v3/calendars/cal-1/events', status: 200, body: { items: [] } },
      { path: '/calendar/v3/calendars/cal-1/events/adpsshiftobj-4', status: 200, body: {} },
      { path: '/calendar/v3/calendars/cal-1/events/adph20261012', status: 200, body: {} },
      { path: '/calendar/v3/calendars/cal-1/events/manual-1', status: 204 },
    ]);
    const calendar = createGoogleShiftCalendar(fetchImpl, 'ya29.token', memoryIds());

    await expect(
      calendar.list('cal-1', { startDate: '2026-10-03', endDate: '2027-01-01', timeZone }),
    ).resolves.toEqual([
      {
        id: 'adpsshiftobj-4',
        status: 'cancelled',
      },
      {
        id: 'adph20261012',
        title: 'Thanksgiving Day',
        status: 'confirmed',
        transparency: 'transparent',
        start: { date: '2026-10-12' },
        end: { date: '2026-10-13' },
      },
    ]);

    const listUrl = new URL(calls[0]?.url ?? '');
    expect(listUrl.searchParams.get('showDeleted')).toBe('true');
    expect(listUrl.searchParams.get('singleEvents')).toBe('true');
    expect(listUrl.searchParams.get('timeMin')).toBe('2026-10-03T00:00:00-07:00');
    const timeMax = listUrl.searchParams.get('timeMax');
    expect(timeMax?.startsWith('2027-01-02T00:00:00')).toBe(true);
    expect(wallClock(new Date(timeMax ?? ''), timeZone)).toBe('2027-01-02T00:00:00');
    expect(calls[1] && new URL(calls[1].url).searchParams.get('pageToken')).toBe('page-2');

    await calendar.update('cal-1', {
      id: 'adpsshiftobj-4',
      title: 'Shift',
      start: { dateTime: '2026-10-05T17:00:00', timeZone },
      end: { dateTime: '2026-10-05T22:30:00', timeZone },
    });
    await calendar.update('cal-1', {
      id: 'adph20261012',
      title: 'Thanksgiving Day',
      start: { date: '2026-10-12' },
      end: { date: '2026-10-13' },
      transparency: 'transparent',
    });
    await calendar.delete('cal-1', 'manual-1');

    expect(calls[0]?.contentType).toBeNull();
    expect(calls[1]?.contentType).toBeNull();
    expect(calls[2]?.method).toBe('PUT');
    expect(calls[2]?.contentType).toBe('application/json');
    expect(calls[2]?.body).toEqual({
      summary: 'Shift',
      description: '',
      transparency: 'opaque',
      status: 'confirmed',
      start: { dateTime: '2026-10-05T17:00:00', timeZone },
      end: { dateTime: '2026-10-05T22:30:00', timeZone },
    });
    expect(calls[3]?.body).toMatchObject({
      summary: 'Thanksgiving Day',
      transparency: 'transparent',
      status: 'confirmed',
      start: { date: '2026-10-12' },
      end: { date: '2026-10-13' },
    });
    expect(calls[4]?.method).toBe('DELETE');
    expect(calls[4]?.contentType).toBeNull();
  });

  it('reads every events page while keeping the same time window parameters', async () => {
    const { fetchImpl, calls } = mockFetch([
      { path: '/calendar/v3/calendars/cal-1/events', status: 200, body: {
        items: [{ id: 'page-1-event', status: 'cancelled' }], nextPageToken: 'two',
      } },
      { path: '/calendar/v3/calendars/cal-1/events', status: 200, body: {
        items: [{ id: 'page-2-event', status: 'cancelled' }], nextPageToken: 'three',
      } },
      { path: '/calendar/v3/calendars/cal-1/events', status: 200, body: {
        items: [{ id: 'page-3-event', status: 'cancelled' }],
      } },
    ]);
    const calendar = createGoogleShiftCalendar(fetchImpl, 'ya29.token', memoryIds());

    await expect(
      calendar.list('cal-1', { startDate: '2026-10-03', endDate: '2027-01-01', timeZone }),
    ).resolves.toEqual([
      { id: 'page-1-event', status: 'cancelled' },
      { id: 'page-2-event', status: 'cancelled' },
      { id: 'page-3-event', status: 'cancelled' },
    ]);

    const urls = calls.map((call) => new URL(call.url));
    expect(urls.map((url) => url.searchParams.get('pageToken'))).toEqual([null, 'two', 'three']);
    expect(new Set(urls.map((url) => url.searchParams.get('timeMin'))).size).toBe(1);
    expect(new Set(urls.map((url) => url.searchParams.get('timeMax'))).size).toBe(1);
  });

  it.each([
    [timeZone, '2026-03-07', '2026-03-09', '2026-03-07T00:00:00-08:00', '2026-03-10T00:00:00-07:00'],
    [dstTimeZone, '2026-10-31', '2026-11-02', '2026-10-31T00:00:00-07:00', '2026-11-03T00:00:00-08:00'],
    [timeZone, '2026-10-31', '2026-11-02', '2026-10-31T00:00:00-07:00', '2026-11-03T00:00:00-07:00'],
  ])('uses the correct UTC offset in %s from %s through %s', async (zone, startDate, endDate, timeMin, timeMax) => {
    const { fetchImpl, calls } = mockFetch([
      { path: '/calendar/v3/calendars/cal-1/events', status: 200, body: { items: [] } },
    ]);
    const calendar = createGoogleShiftCalendar(fetchImpl, 'ya29.token', memoryIds());

    await calendar.list('cal-1', { startDate, endDate, timeZone: zone });

    const url = new URL(calls[0]?.url ?? '');
    expect(url.searchParams.get('timeMin')).toBe(timeMin);
    expect(url.searchParams.get('timeMax')).toBe(timeMax);
    expect(wallClock(new Date(timeMin), zone)).toBe(`${startDate}T00:00:00`);
  });

  it('sends an all-day Holiday as a transparent date event', async () => {
    const { fetchImpl, calls } = mockFetch([
      { path: '/calendar/v3/calendars/cal-1/events', status: 200, body: { id: 'adph20261012' } },
    ]);
    const calendar = createGoogleShiftCalendar(fetchImpl, 'ya29.token', memoryIds());
    await calendar.insert('cal-1', {
      id: 'adph20261012',
      title: 'Thanksgiving Day',
      start: { date: '2026-10-12' },
      end: { date: '2026-10-13' },
      transparency: 'transparent',
    });
    expect(calls[0]?.body).toEqual({
      id: 'adph20261012',
      summary: 'Thanksgiving Day',
      start: { date: '2026-10-12' },
      end: { date: '2026-10-13' },
      transparency: 'transparent',
    });
  });

  it('maps a revoked token to google-auth', async () => {
    const { fetchImpl } = mockFetch([{ path: '/calendar/v3/calendars/cal-1', status: 401, body: {} }]);
    const calendar = createGoogleShiftCalendar(fetchImpl, 'ya29.expired', memoryIds('cal-1'));
    await expect(calendar.findByName(SHIFT_CALENDAR_NAME)).rejects.toEqual(new ShiftCalendarError('google-auth'));
  });
});
