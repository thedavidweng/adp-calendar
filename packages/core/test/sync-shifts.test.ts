import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { addDays } from '../src/schedule-range.ts';
import {
  SHIFT_CALENDAR_DESCRIPTION,
  SHIFT_CALENDAR_NAME,
  SYNC_ATTEMPT_CAP,
  ShiftCalendarError,
  buildMonthlyViewUrl,
  calendarPositionRequest,
  readPositionId,
  syncSchedule,
  type AdpSource,
  type LastSuccess,
  type ShiftCalendar,
  type ShiftCalendarEvent,
  type ShiftCalendarRange,
  type ShiftCalendarRecord,
  type StateStore,
  type SyncDiagnostics,
  type SyncHistory,
  type SyncInput,
} from '../src/index.ts';

const fixtureDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../parser/test/fixtures');
const octoberFixture: unknown = JSON.parse(
  readFileSync(resolve(fixtureDir, 'monthlyview-2026-10.redacted.json'), 'utf8'),
);
const noScheduleFixture: unknown = JSON.parse(
  readFileSync(resolve(fixtureDir, 'monthlyview-non-time-employee.redacted.json'), 'utf8'),
);
const adpErrorFixture: unknown = JSON.parse(
  readFileSync(resolve(fixtureDir, 'monthlyview-inverted-range.redacted.json'), 'utf8'),
);
const positionInvalidBody = {
  data: {
    status: 'failure',
    statusCode: 400,
    statusDescription: 'err_InvalidRequest',
    details: [{ messages: [{ message: 'The position is not valid', field: 'positionId' }] }],
  },
};

const timeZone = 'America/Vancouver';
const now = '2026-10-03T17:00:00.000Z';
const threePointFourDaysMs = 293_760_000;
const threeAndAHalfDaysMs = 302_400_000;
const threePointSixDaysMs = 311_040_000;

type StoredEvent = ShiftCalendarEvent & { status: 'confirmed' | 'cancelled' };
type MemoryCalendar = ShiftCalendar & {
  calendars: Array<ShiftCalendarRecord & { events: StoredEvent[] }>;
  writes: Array<{ op: 'insert' | 'update' | 'delete'; id: string }>;
  conflicts: number;
};

function memoryState(positionId: string | null): StateStore {
  let stored = positionId;
  return {
    async getPositionId() {
      return stored;
    },
    async setPositionId(next) {
      stored = next;
    },
    async clearPositionId() {
      stored = null;
    },
  };
}

function source(body: unknown): AdpSource {
  return {
    async fetchMonthlyView() {
      return { kind: 'json', body };
    },
  };
}

function countingSource(body: unknown = octoberFixture): AdpSource & { calls: number } {
  const adp = source(body) as AdpSource & { calls: number };
  const fetchMonthlyView = adp.fetchMonthlyView.bind(adp);
  adp.calls = 0;
  adp.fetchMonthlyView = async (...args) => {
    adp.calls += 1;
    return fetchMonthlyView(...args);
  };
  return adp;
}

function memoryCalendar(): MemoryCalendar {
  const calendars: MemoryCalendar['calendars'] = [];
  const writes: MemoryCalendar['writes'] = [];
  let nextId = 1;
  const calendar: MemoryCalendar = {
    calendars,
    writes,
    conflicts: 0,
    async findByName(name) {
      return calendars.find((item) => item.name === name) ?? null;
    },
    async create(input) {
      const created = { id: `cal-${nextId}`, events: [], ...input };
      nextId += 1;
      calendars.push(created);
      return created;
    },
    async list(calendarId, range) {
      return requireCalendar(calendars, calendarId).events.filter((event) => overlaps(event, range)).map(cloneEvent);
    },
    async insert(calendarId, event) {
      const stored = requireCalendar(calendars, calendarId);
      if (stored.events.some((item) => item.id === event.id)) {
        calendar.conflicts += 1;
        throw new ShiftCalendarError('conflict');
      }
      stored.events.push({ ...cloneEvent(event), status: 'confirmed' });
      writes.push({ op: 'insert', id: event.id });
    },
    async update(calendarId, event) {
      const stored = requireCalendar(calendars, calendarId);
      const index = stored.events.findIndex((item) => item.id === event.id);
      if (index < 0) {
        throw new ShiftCalendarError('google-error');
      }
      stored.events[index] = { ...cloneEvent(event), status: 'confirmed' };
      writes.push({ op: 'update', id: event.id });
    },
    async delete(calendarId, eventId) {
      const stored = requireCalendar(calendars, calendarId);
      const event = stored.events.find((item) => item.id === eventId);
      if (!event) {
        throw new ShiftCalendarError('google-error');
      }
      event.status = 'cancelled';
      writes.push({ op: 'delete', id: eventId });
    },
  };
  return calendar;
}

function requireCalendar(calendars: MemoryCalendar['calendars'], calendarId: string) {
  const found = calendars.find((item) => item.id === calendarId);
  if (!found) {
    throw new ShiftCalendarError('calendar-missing');
  }
  return found;
}

function cloneEvent(event: ShiftCalendarEvent): ShiftCalendarEvent {
  return {
    id: event.id,
    title: event.title,
    ...(event.description ? { description: event.description } : {}),
    start: { ...event.start },
    end: { ...event.end },
    ...(event.transparency ? { transparency: event.transparency } : {}),
    ...(event.status ? { status: event.status } : {}),
  };
}

function overlaps(event: StoredEvent, range: ShiftCalendarRange): boolean {
  const start = whenStamp(event.start);
  const end = whenStamp(event.end);
  return end > `${range.startDate}T00:00:00` && start < `${addDays(range.endDate, 1)}T00:00:00`;
}

function whenStamp(when: ShiftCalendarEvent['start']): string {
  return 'date' in when ? `${when.date}T00:00:00` : when.dateTime;
}

function memoryDiagnostics(): SyncDiagnostics {
  let notified = false;
  let attempts: Awaited<ReturnType<SyncDiagnostics['getAttempts']>> = [];
  return {
    async getSignInNotified() {
      return notified;
    },
    async setSignInNotified(next) {
      notified = next;
    },
    async getAttempts() {
      return attempts;
    },
    async setAttempts(next) {
      attempts = [...next];
    },
  };
}

function memoryHistory(initial: LastSuccess | null = null): SyncHistory & { saved: LastSuccess | null } {
  return {
    saved: initial,
    async getLastSuccess() {
      return this.saved;
    },
    async setLastSuccess(record) {
      this.saved = record;
    },
  };
}

function syncInput(
  calendar: ShiftCalendar,
  body: unknown = octoberFixture,
  instant = now,
  history: SyncHistory = memoryHistory(),
): SyncInput {
  return {
    adp: source(body),
    clock: { now: () => new Date(instant) },
    state: memoryState('POS-0001'),
    timeZone,
    calendar,
    history,
    diagnostics: memoryDiagnostics(),
  };
}

function successAt(ageMs: number, summary: LastSuccess['summary'] = { created: 1, updated: 0, restored: 0, deleted: 0 }): LastSuccess {
  return { at: new Date(Date.parse(now) - ageMs).toISOString(), summary };
}

function storedEvents(calendar: MemoryCalendar): StoredEvent[] {
  return calendar.calendars[0]?.events ?? [];
}

function event(calendar: MemoryCalendar, id: string): StoredEvent | undefined {
  return storedEvents(calendar).find((item) => item.id === id);
}

describe('when a Sync is due', () => {
  it('does nothing at 3.4 days or at exactly 3.5 days, and keeps the stored success', async () => {
    for (const age of [threePointFourDaysMs, threeAndAHalfDaysMs]) {
      const calendar = memoryCalendar();
      const history = memoryHistory(successAt(age));
      const adp = countingSource();
      const result = await syncSchedule({ ...syncInput(calendar, octoberFixture, now, history), adp });

      expect(result).toEqual({ ok: true, skipped: 'not-due' });
      expect(adp.calls).toBe(0);
      expect(calendar.writes).toEqual([]);
      expect(history.saved).toEqual(successAt(age));
    }
  });

  it('runs at 3.6 days and stores the new success only after ADP is reconciled', async () => {
    const calendar = memoryCalendar();
    const history = memoryHistory(successAt(threePointSixDaysMs));
    const adp = countingSource();
    const result = await syncSchedule({ ...syncInput(calendar, octoberFixture, now, history), adp });

    expect(result).toMatchObject({ ok: true, created: 5 });
    expect(adp.calls).toBe(1);
    expect(history.saved).toEqual({
      at: now,
      summary: { created: 5, updated: 0, restored: 0, deleted: 0 },
    });
  });

  it('always runs when forced, even 3.4 days after a success', async () => {
    const calendar = memoryCalendar();
    const history = memoryHistory(successAt(threePointFourDaysMs));
    const adp = countingSource();
    const result = await syncSchedule({
      ...syncInput(calendar, octoberFixture, now, history),
      adp,
      forced: true,
    });

    expect(result).toMatchObject({ ok: true, created: 5 });
    expect(adp.calls).toBe(1);
    expect(history.saved?.at).toBe(now);
  });

  it('treats the first Sync as due and stores its instant and summary', async () => {
    const calendar = memoryCalendar();
    const history = memoryHistory(null);
    const result = await syncSchedule(syncInput(calendar, octoberFixture, now, history));

    expect(result).toMatchObject({ ok: true, createdCalendar: true, created: 5 });
    expect(history.saved).toEqual({
      at: now,
      summary: { created: 5, updated: 0, restored: 0, deleted: 0 },
    });
  });

  it('leaves the last success untouched when a due Sync fails', async () => {
    const calendar = memoryCalendar();
    const previous = successAt(threePointSixDaysMs, { created: 2, updated: 1, restored: 0, deleted: 3 });
    const history = memoryHistory(previous);
    const result = await syncSchedule({
      ...syncInput(calendar, octoberFixture, now, history),
      adp: {
        async fetchMonthlyView() {
          return { kind: 'redirected' };
        },
      },
    });

    expect(result).toEqual({ ok: false, reason: 'needs-sign-in' });
    expect(calendar.calendars).toEqual([]);
    expect(history.saved).toEqual(previous);
  });

  it('starts success history and diagnostic I/O together', async () => {
    const calendar = memoryCalendar();
    const history = memoryHistory();
    const diagnostics = memoryDiagnostics();
    const started: string[] = [];
    const continuations: Array<() => void> = [];
    const block = <T>(name: string, value: T): Promise<T> => {
      started.push(name);
      return new Promise((resolve) => continuations.push(() => resolve(value)));
    };
    history.setLastSuccess = () => block('setLastSuccess', undefined);
    diagnostics.setSignInNotified = (notified) => (notified ? Promise.resolve() : block('setSignInNotified', undefined));
    diagnostics.getAttempts = () => block('getAttempts', []);

    const pending = syncSchedule({
      ...syncInput(calendar, octoberFixture, now, history),
      diagnostics,
      forced: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const observed = [...started];
    for (const finish of continuations) {
      finish();
    }
    const result = await pending;

    expect(observed).toEqual(['setLastSuccess', 'setSignInNotified', 'getAttempts']);
    expect(result).toMatchObject({ ok: true, created: 5 });
  });
});

describe('first Sync', () => {
  it('creates a private Shift Calendar and inserts future Shifts and the future Holiday', async () => {
    const calendar = memoryCalendar();
    const result = await syncSchedule(syncInput(calendar));

    expect(result).toEqual({
      ok: true,
      calendarId: 'cal-1',
      createdCalendar: true,
      created: 5,
      updated: 0,
      restored: 0,
      deleted: 0,
    });
    expect(calendar.calendars).toHaveLength(1);
    const created = calendar.calendars[0];
    expect(created).toMatchObject({
      name: SHIFT_CALENDAR_NAME,
      description: SHIFT_CALENDAR_DESCRIPTION,
      timeZone,
      private: true,
    });

    expect(created?.events.map((item) => item.id)).toEqual([
      'adpsshiftobj-4',
      'adpsshiftobj-5',
      'adpsshiftobj-6',
      'adpsshiftobj-7',
      'adph20261012',
    ]);

    const expected = [
      ['adpsshiftobj-4', '2026-10-05T17:00:00', '2026-10-05T22:30:00'],
      ['adpsshiftobj-5', '2026-10-06T17:00:00', '2026-10-06T22:30:00'],
      ['adpsshiftobj-6', '2026-10-08T17:00:00', '2026-10-08T22:30:00'],
      ['adpsshiftobj-7', '2026-10-09T15:30:00', '2026-10-09T22:30:00'],
    ] as const;
    for (const [id, start, end] of expected) {
      const item = created?.events.find((entry) => entry.id === id);
      expect(item, id).toMatchObject({
        title: 'Shift',
        status: 'confirmed',
        start: { dateTime: start, timeZone },
        end: { dateTime: end, timeZone },
      });
      expect(item?.transparency).toBeUndefined();
      expect(item?.start).not.toHaveProperty('date');
    }

    expect(event(calendar, 'adph20261012')).toEqual({
      id: 'adph20261012',
      title: 'Thanksgiving Day',
      status: 'confirmed',
      start: { date: '2026-10-12' },
      end: { date: '2026-10-13' },
      transparency: 'transparent',
    });

    const serialized = JSON.stringify(created?.events);
    expect(serialized).not.toContain('adpsshiftobj-1');
    expect(serialized).not.toContain('adpsshiftobj-2');
    expect(serialized).not.toContain('adpsshiftobj-3');
    expect(serialized).not.toContain('adph20260930');
    expect(serialized).not.toContain('Truth & Reconciliation Day');
    expect(serialized).not.toMatch(/position/i);
  });

  it('does not create a Shift Calendar when the ADP Session is dead', async () => {
    const calendar = memoryCalendar();
    const result = await syncSchedule({
      ...syncInput(calendar),
      adp: { async fetchMonthlyView() { return { kind: 'redirected' }; } },
    });

    expect(result).toEqual({ ok: false, reason: 'needs-sign-in' });
    expect(calendar.calendars).toEqual([]);
    expect(calendar.writes).toEqual([]);
  });
});

describe('Shift Calendar reconciliation', () => {
  it('makes no writes on a second Sync when ADP has not changed', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    calendar.writes.length = 0;

    const result = await syncSchedule(syncInput(calendar));

    expect(result).toEqual({
      ok: true,
      calendarId: 'cal-1',
      createdCalendar: false,
      created: 0,
      updated: 0,
      restored: 0,
      deleted: 0,
    });
    expect(calendar.writes).toEqual([]);
  });

  it('adopts an existing Shift Calendar on reinstall instead of duplicating events', async () => {
    const first = memoryCalendar();
    await syncSchedule(syncInput(first));
    const reinstall = memoryCalendar();
    reinstall.calendars.push({
      id: 'existing',
      name: SHIFT_CALENDAR_NAME,
      description: SHIFT_CALENDAR_DESCRIPTION,
      timeZone,
      private: true,
      events: storedEvents(first).map((item) => ({ ...item, start: { ...item.start }, end: { ...item.end } })),
    });

    const result = await syncSchedule(syncInput(reinstall));

    expect(result).toMatchObject({
      ok: true,
      calendarId: 'existing',
      createdCalendar: false,
      created: 0,
      updated: 0,
      restored: 0,
      deleted: 0,
    });
    expect(reinstall.writes).toEqual([]);
    expect(reinstall.calendars).toHaveLength(1);
    expect(storedEvents(reinstall).map((item) => item.id)).toEqual(storedEvents(first).map((item) => item.id));
  });

  it('adds, moves, and removes Shifts so the Shift Calendar matches ADP', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    calendar.writes.length = 0;
    const changed = mutate(octoberFixture, ({ shifts, shiftDefinitions }) => {
      const moved = shifts.find((item) => item.shiftObjectId === 'shiftobj-4');
      if (!moved) {
        throw new Error('missing shiftobj-4');
      }
      moved.shiftReferenceId = 'shiftref-new';
      shiftDefinitions.push({ shiftReferenceId: 'shiftref-new', inTime: '09:00:00', outTime: '13:00:00' });
      const removed = shifts.findIndex((item) => item.shiftObjectId === 'shiftobj-7');
      shifts.splice(removed, 1);
      shifts.push({
        shiftReferenceId: 'shiftref-1',
        shiftObjectId: 'shiftobj-8',
        shiftDate: '2026-10-10',
        shiftEndDate: '2026-10-10',
        inTimeHour: 170000,
        shiftWorkedTotalSeconds: 19800,
        status: 'P',
      });
    });

    const result = await syncSchedule(syncInput(calendar, changed));

    expect(result).toMatchObject({ ok: true, created: 1, updated: 1, restored: 0, deleted: 1 });
    expect(event(calendar, 'adpsshiftobj-4')).toMatchObject({
      title: 'Shift',
      status: 'confirmed',
      start: { dateTime: '2026-10-05T09:00:00', timeZone },
      end: { dateTime: '2026-10-05T13:00:00', timeZone },
    });
    expect(event(calendar, 'adpsshiftobj-7')?.status).toBe('cancelled');
    expect(event(calendar, 'adpsshiftobj-8')).toMatchObject({
      status: 'confirmed',
      start: { dateTime: '2026-10-10T17:00:00', timeZone },
      end: { dateTime: '2026-10-10T22:30:00', timeZone },
    });
    expect(event(calendar, 'adph20261012')?.status).toBe('confirmed');

    calendar.writes.length = 0;
    const again = await syncSchedule(syncInput(calendar, changed));
    expect(again).toMatchObject({ created: 0, updated: 0, restored: 0, deleted: 0 });
    expect(calendar.writes).toEqual([]);
  });

  it('overwrites a hand-edited future Shift with ADP', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const edited = event(calendar, 'adpsshiftobj-4');
    if (!edited) {
      throw new Error('missing shift');
    }
    edited.title = 'Night shift';
    edited.start = { dateTime: '2026-10-05T18:00:00', timeZone };
    edited.description = 'Edited by hand';
    calendar.writes.length = 0;

    const result = await syncSchedule(syncInput(calendar));

    expect(result).toMatchObject({ created: 0, updated: 1, restored: 0, deleted: 0 });
    expect(event(calendar, 'adpsshiftobj-4')).toMatchObject({
      title: 'Shift',
      status: 'confirmed',
      start: { dateTime: '2026-10-05T17:00:00', timeZone },
      end: { dateTime: '2026-10-05T22:30:00', timeZone },
    });
    expect(event(calendar, 'adpsshiftobj-4')?.description).toBeUndefined();
    expect(calendar.writes).toEqual([{ op: 'update', id: 'adpsshiftobj-4' }]);
  });

  it('restores a future Shift that was deleted by hand', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const deleted = event(calendar, 'adpsshiftobj-5');
    if (!deleted) {
      throw new Error('missing shift');
    }
    deleted.status = 'cancelled';
    calendar.writes.length = 0;

    const result = await syncSchedule(syncInput(calendar));

    expect(result).toMatchObject({ created: 0, updated: 0, restored: 1, deleted: 0 });
    expect(event(calendar, 'adpsshiftobj-5')).toMatchObject({
      title: 'Shift',
      status: 'confirmed',
      start: { dateTime: '2026-10-06T17:00:00', timeZone },
      end: { dateTime: '2026-10-06T22:30:00', timeZone },
    });
    expect(calendar.writes).toEqual([{ op: 'update', id: 'adpsshiftobj-5' }]);
    expect(calendar.conflicts).toBe(0);
  });

  it('updates when re-inserting a deleted id returns a conflict', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const deleted = event(calendar, 'adpsshiftobj-6');
    if (!deleted) {
      throw new Error('missing shift');
    }
    deleted.status = 'cancelled';
    calendar.writes.length = 0;
    const hidden = hideFromList(calendar, 'adpsshiftobj-6');

    const result = await syncSchedule(syncInput(hidden));

    expect(result).toMatchObject({ created: 0, updated: 0, restored: 1, deleted: 0 });
    expect(calendar.conflicts).toBe(1);
    expect(event(calendar, 'adpsshiftobj-6')).toMatchObject({
      status: 'confirmed',
      start: { dateTime: '2026-10-08T17:00:00', timeZone },
      end: { dateTime: '2026-10-08T22:30:00', timeZone },
    });
    expect(calendar.writes).toEqual([{ op: 'update', id: 'adpsshiftobj-6' }]);
  });

  it('restores only desired future shifts from ID-only tombstones', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    calendar.writes.length = 0;
    const list = calendar.list.bind(calendar);
    calendar.list = async (...args) => [
      ...(await list(...args)).filter((item) => item.id !== 'adpsshiftobj-5'),
      { id: 'adpsshiftobj-5', status: 'cancelled' },
      { id: 'past-or-removed', status: 'cancelled' },
    ];

    const result = await syncSchedule(syncInput(calendar));

    expect(result).toMatchObject({ ok: true, created: 0, updated: 0, restored: 1, deleted: 0 });
    expect(calendar.writes).toEqual([{ op: 'update', id: 'adpsshiftobj-5' }]);
  });

  it('leaves events that start before today untouched when the window rolls forward', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const past = structuredClone(event(calendar, 'adpsshiftobj-4'));
    calendar.calendars[0]?.events.push({
      id: 'adpsovernight-past',
      title: 'Past overnight',
      status: 'confirmed',
      start: { dateTime: '2026-10-05T22:00:00', timeZone },
      end: { dateTime: '2026-10-06T06:00:00', timeZone },
    });
    calendar.writes.length = 0;

    const result = await syncSchedule(syncInput(calendar, octoberFixture, '2026-10-06T17:00:00.000Z'));

    expect(result).toMatchObject({ ok: true, created: 0, updated: 0, restored: 0, deleted: 0 });
    expect(calendar.writes).toEqual([]);
    expect(event(calendar, 'adpsshiftobj-4')).toEqual(past);
    expect(event(calendar, 'adpsovernight-past')).toMatchObject({
      title: 'Past overnight',
      status: 'confirmed',
      start: { dateTime: '2026-10-05T22:00:00', timeZone },
      end: { dateTime: '2026-10-06T06:00:00', timeZone },
    });
    expect(event(calendar, 'adpsshiftobj-5')?.status).toBe('confirmed');
  });

  it('uses the conflict fallback when ADP moves a listed overnight Shift into today', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const overnight = event(calendar, 'adpsshiftobj-4');
    if (!overnight) {
      throw new Error('missing shiftobj-4');
    }
    overnight.start = { dateTime: '2026-10-05T22:00:00', timeZone };
    overnight.end = { dateTime: '2026-10-06T06:00:00', timeZone };
    const moved = mutate(octoberFixture, ({ shifts }) => {
      const shift = shifts.find((item) => item.shiftObjectId === 'shiftobj-4');
      if (!shift) {
        throw new Error('missing shiftobj-4');
      }
      shift.shiftDate = '2026-10-06';
      shift.shiftEndDate = '2026-10-06';
    });
    calendar.writes.length = 0;

    const result = await syncSchedule(syncInput(calendar, moved, '2026-10-06T17:00:00.000Z'));

    expect(result).toMatchObject({ ok: true, created: 0, updated: 0, restored: 1, deleted: 0 });
    expect(calendar.conflicts).toBe(1);
    expect(event(calendar, 'adpsshiftobj-4')).toMatchObject({
      status: 'confirmed',
      start: { dateTime: '2026-10-06T17:00:00', timeZone },
      end: { dateTime: '2026-10-06T22:30:00', timeZone },
    });
  });

  it('does not change the Shift Calendar when ADP does not return a schedule', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const before = JSON.stringify(storedEvents(calendar));
    calendar.writes.length = 0;

    const dead = await syncSchedule({
      ...syncInput(calendar),
      adp: { async fetchMonthlyView() { return { kind: 'non-json' }; } },
    });
    const empty = await syncSchedule(syncInput(calendar, noScheduleFixture));

    expect(dead).toEqual({ ok: false, reason: 'needs-sign-in' });
    expect(empty).toEqual({ ok: false, reason: 'no-schedule' });
    expect(calendar.writes).toEqual([]);
    expect(JSON.stringify(storedEvents(calendar))).toBe(before);
  });
});

describe('bounded-concurrency reconciliation', () => {
  function manyShiftsFixture(count: number): unknown {
    return mutate(octoberFixture, ({ shifts }) => {
      const base = shifts.find((item) => item.shiftObjectId === 'shiftobj-4');
      if (!base) {
        throw new Error('missing shiftobj-4');
      }
      shifts.length = 0;
      let day = 5;
      let month = 10;
      for (let i = 0; i < count; i += 1) {
        const date = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        shifts.push({ ...base, shiftObjectId: `shiftobj-many-${i}`, shiftDate: date, shiftEndDate: date });
        day += 1;
        if (month === 10 && day > 31) {
          day = 1;
          month = 11;
        }
      }
    });
  }

  it('keeps at most 6 writes in flight across 25 inserted events', async () => {
    const calendar = memoryCalendar();
    let inFlight = 0;
    let maxInFlight = 0;
    const insert = calendar.insert.bind(calendar);
    calendar.insert = async (calendarId, item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      await insert(calendarId, item);
      inFlight -= 1;
    };

    const result = await syncSchedule(syncInput(calendar, manyShiftsFixture(25)));

    expect(result).toMatchObject({ ok: true, created: 26 });
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(6);
  });

  it('runs restore, update, delete, and insert writes in one bounded pool', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const changed = mutate(octoberFixture, ({ shifts, shiftDefinitions }) => {
      const moved = shifts.find((item) => item.shiftObjectId === 'shiftobj-4');
      if (!moved) {
        throw new Error('missing shiftobj-4');
      }
      moved.shiftReferenceId = 'shiftref-new';
      shiftDefinitions.push({ shiftReferenceId: 'shiftref-new', inTime: '09:00:00', outTime: '13:00:00' });
      const removed = shifts.findIndex((item) => item.shiftObjectId === 'shiftobj-7');
      shifts.splice(removed, 1);
      shifts.push({
        shiftReferenceId: 'shiftref-1',
        shiftObjectId: 'shiftobj-8',
        shiftDate: '2026-10-10',
        shiftEndDate: '2026-10-10',
        inTimeHour: 170000,
        shiftWorkedTotalSeconds: 19800,
        status: 'P',
      });
    });
    const restoring = event(calendar, 'adpsshiftobj-5');
    if (!restoring) {
      throw new Error('missing shiftobj-5');
    }
    restoring.status = 'cancelled';
    calendar.writes.length = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 1));
    const insert = calendar.insert.bind(calendar);
    calendar.insert = async (calendarId, item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay();
      try {
        await insert(calendarId, item);
      } finally {
        inFlight -= 1;
      }
    };
    const update = calendar.update.bind(calendar);
    calendar.update = async (calendarId, item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay();
      try {
        await update(calendarId, item);
      } finally {
        inFlight -= 1;
      }
    };
    const remove = calendar.delete.bind(calendar);
    calendar.delete = async (calendarId, eventId) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay();
      try {
        await remove(calendarId, eventId);
      } finally {
        inFlight -= 1;
      }
    };

    const result = await syncSchedule(syncInput(calendar, changed));

    expect(result).toMatchObject({ ok: true, created: 1, updated: 1, restored: 1, deleted: 1 });
    expect(maxInFlight).toBe(4);
  });

  it('counts concurrent conflict fallbacks as restored', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    for (const id of ['adpsshiftobj-4', 'adpsshiftobj-5', 'adpsshiftobj-6']) {
      const stored = event(calendar, id);
      if (!stored) {
        throw new Error(`missing ${id}`);
      }
      stored.status = 'cancelled';
    }
    calendar.writes.length = 0;
    const list = calendar.list.bind(calendar);
    calendar.list = async (...args) =>
      (await list(...args)).filter((item) => !['adpsshiftobj-4', 'adpsshiftobj-5', 'adpsshiftobj-6'].includes(item.id));

    const result = await syncSchedule(syncInput(calendar));

    expect(result).toMatchObject({ ok: true, created: 0, updated: 0, restored: 3, deleted: 0 });
    expect(calendar.conflicts).toBe(3);
    for (const id of ['adpsshiftobj-4', 'adpsshiftobj-5', 'adpsshiftobj-6']) {
      expect(event(calendar, id)?.status).toBe('confirmed');
    }
  });

  it('propagates a mid-batch ShiftCalendarError as the Sync reason', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const edited = event(calendar, 'adpsshiftobj-4');
    const moved = event(calendar, 'adpsshiftobj-5');
    if (!edited || !moved) {
      throw new Error('missing shifts');
    }
    edited.title = 'Hand-edited';
    moved.title = 'Also hand-edited';
    calendar.writes.length = 0;
    const update = calendar.update.bind(calendar);
    calendar.update = async (calendarId, item) => {
      if (item.id === 'adpsshiftobj-5') {
        throw new ShiftCalendarError('google-error');
      }
      return update(calendarId, item);
    };

    const result = await syncSchedule(syncInput(calendar));

    expect(result).toEqual({ ok: false, reason: 'google-error' });
  });
});

describe('ADP Session re-auth', () => {
  function deadInput(instant: string, diagnostics: SyncDiagnostics, history: SyncHistory) {
    return {
      ...syncInput(throwingCalendar(), octoberFixture, instant, history),
      adp: {
        async fetchMonthlyView() {
          return { kind: 'redirected' as const };
        },
      },
      diagnostics,
    };
  }

  it('asks once when a due Sync finds the ADP Session dead, then clears that on success', async () => {
    const diagnostics = memoryDiagnostics();
    let signInRequests = 0;
    const setSignInNotified = diagnostics.setSignInNotified.bind(diagnostics);
    diagnostics.setSignInNotified = async (notified) => {
      if (notified && !(await diagnostics.getSignInNotified())) {
        signInRequests += 1;
      }
      await setSignInNotified(notified);
    };
    const history = memoryHistory(successAt(threePointSixDaysMs));

    const first = await syncSchedule(deadInput(now, diagnostics, history));
    const second = await syncSchedule(deadInput(now, diagnostics, history));

    expect(first).toEqual({ ok: false, reason: 'needs-sign-in' });
    expect(second).toEqual({ ok: false, reason: 'session-dead' });
    expect(signInRequests).toBe(1);
    expect(await diagnostics.getSignInNotified()).toBe(true);
    expect(await diagnostics.getAttempts()).toEqual([
      { at: now, sinceLastSuccessMs: threePointSixDaysMs, outcome: 'needs-sign-in' },
      { at: now, sinceLastSuccessMs: threePointSixDaysMs, outcome: 'session-dead' },
    ]);

    const calendar = memoryCalendar();
    const success = await syncSchedule({
      ...syncInput(calendar, octoberFixture, now, history),
      diagnostics,
      forced: true,
    });
    expect(success).toMatchObject({ ok: true, created: 5 });
    expect(await diagnostics.getSignInNotified()).toBe(false);
    expect((await diagnostics.getAttempts()).at(-1)).toEqual({
      at: now,
      sinceLastSuccessMs: threePointSixDaysMs,
      outcome: 'success',
    });

    const again = await syncSchedule({ ...deadInput(now, diagnostics, history), forced: true });
    expect(again).toEqual({ ok: false, reason: 'needs-sign-in' });
    expect(signInRequests).toBe(2);
  });

  it('does not ask or log when a Sync is not due', async () => {
    const diagnostics = memoryDiagnostics();
    const history = memoryHistory(successAt(threePointFourDaysMs));
    const result = await syncSchedule({
      ...deadInput(now, diagnostics, history),
      adp: {
        async fetchMonthlyView() {
          throw new Error('ADP should not be fetched');
        },
      },
    });

    expect(result).toEqual({ ok: true, skipped: 'not-due' });
    expect(await diagnostics.getSignInNotified()).toBe(false);
    expect(await diagnostics.getAttempts()).toEqual([]);
  });

  it('keeps the attempt log capped at the newest entries', async () => {
    const diagnostics = memoryDiagnostics();
    const history = memoryHistory(successAt(threePointSixDaysMs));
    const start = Date.parse(now);
    for (let i = 0; i < SYNC_ATTEMPT_CAP + 1; i += 1) {
      const instant = new Date(start + i * 1000).toISOString();
      await syncSchedule({ ...deadInput(instant, diagnostics, history), forced: true });
    }

    const attempts = await diagnostics.getAttempts();
    expect(attempts).toHaveLength(SYNC_ATTEMPT_CAP);
    expect(attempts[0]).toEqual({
      at: new Date(start + 1000).toISOString(),
      sinceLastSuccessMs: threePointSixDaysMs + 1000,
      outcome: 'session-dead',
    });
    expect(attempts.at(-1)).toEqual({
      at: new Date(start + SYNC_ATTEMPT_CAP * 1000).toISOString(),
      sinceLastSuccessMs: threePointSixDaysMs + SYNC_ATTEMPT_CAP * 1000,
      outcome: 'session-dead',
    });
    expect(attempts.some((attempt) => attempt.outcome === 'needs-sign-in')).toBe(false);
  });
});

describe('other Sync outcomes', () => {
  it('does not write the Shift Calendar for no schedule, an invalid Position, shape drift, or any other ADP error', async () => {
    const drifted = structuredClone(octoberFixture) as {
      data: { details: Array<Record<string, unknown>> };
    };
    delete drifted.data.details[0]?.shiftDefinitions;
    const cases: Array<{ body: unknown; reason: 'no-schedule' | 'position-invalid' | 'shape-drift' | 'adp-error' }> = [
      { body: noScheduleFixture, reason: 'no-schedule' },
      { body: positionInvalidBody, reason: 'position-invalid' },
      { body: drifted, reason: 'shape-drift' },
      { body: adpErrorFixture, reason: 'adp-error' },
    ];

    for (const item of cases) {
      const tracked = trackedState('POS-0001');
      const result = await syncSchedule({
        ...syncInput(throwingCalendar(), item.body),
        state: tracked.state,
      });
      expect(result).toMatchObject({ ok: false, reason: item.reason });
      expect(tracked.position()).toBe(item.reason === 'position-invalid' ? null : 'POS-0001');
    }
  });

  it('returns google-auth and does not write when the fake Shift Calendar revokes access', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const before = JSON.stringify(storedEvents(calendar));
    calendar.writes.length = 0;

    const result = await syncSchedule(syncInput(rejectingCalendar(calendar, 'google-auth')));

    expect(result).toEqual({ ok: false, reason: 'google-auth' });
    expect(calendar.writes).toEqual([]);
    expect(JSON.stringify(storedEvents(calendar))).toBe(before);
  });

  it('returns calendar-missing when the fake Shift Calendar reports that id gone, without writing', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const before = JSON.stringify(storedEvents(calendar));
    calendar.writes.length = 0;

    const result = await syncSchedule(syncInput(rejectingCalendar(calendar, 'calendar-missing')));

    expect(result).toEqual({ ok: false, reason: 'calendar-missing' });
    expect(calendar.writes).toEqual([]);
    expect(JSON.stringify(storedEvents(calendar))).toBe(before);
  });

  it('recreates a Shift Calendar the user deleted and inserts events on the next Sync', async () => {
    const calendar = memoryCalendar();
    await syncSchedule(syncInput(calendar));
    const previousId = calendar.calendars[0]?.id;
    calendar.calendars.length = 0;
    calendar.writes.length = 0;

    const result = await syncSchedule(syncInput(calendar));

    expect(result).toMatchObject({ ok: true, createdCalendar: true, created: 5, updated: 0, restored: 0, deleted: 0 });
    expect(calendar.calendars).toHaveLength(1);
    expect(calendar.calendars[0]?.id).not.toBe(previousId);
    expect(calendar.writes.length).toBeGreaterThan(0);
    expect(calendar.writes.every((write) => write.op === 'insert')).toBe(true);
  });
});

describe('ADP source and Position fast paths', () => {
  it('matches URL query semantics in calendar position requests', () => {
    const prefix = 'https://workforcenow.adp.com/mascsr/timeoffrequest/ess/metaservices/emppositions/getemployeepositions/?';
    expect(calendarPositionRequest(`${prefix}pfid=PF-SELECTED`)).toBe(true);
    expect(calendarPositionRequest(`${prefix}pfid&pfid=PF-SELECTED`)).toBe(false);
    expect(calendarPositionRequest(`${prefix}pfid= `)).toBe(false);
    expect(calendarPositionRequest(`${prefix}pfid=\t`)).toBe(false);
  });

  it('builds monthlyview URLs with form-encoded query values', () => {
    const expected = new URL('https://workforcenow.adp.com/mascsr/wfntlm/schedule/v1/monthlyview');
    expected.searchParams.set('positionid', 'POS 01!~');
    expected.searchParams.set('startdate', '2026-09-27');
    expected.searchParams.set('enddate', '2027-01-01');
    expected.searchParams.set('pfId', '');
    expected.searchParams.set('preventCache', '123');

    expect(buildMonthlyViewUrl('POS 01!~', '2026-09-27', '2027-01-01', 123)).toBe(expected.toString());
  });

  it('ignores noise iframes and still reads the schedule frame', () => {
    const noise = Array.from({ length: 10 }, (_, index) => `https://workforcenow.adp.com/theme/noise-${index}.html`);
    const scheduleFrame = `https://workforcenow.adp.com/theme/legacyAppShell.html?href=${encodeURIComponent(
      '/TLMWeb/MDFHost?pg=430&now=1&TLM_PFID=PF-0001&TLM_POSID=POS-0001',
    )}`;

    expect(readPositionId(noise)).toBeNull();
    expect(readPositionId([...noise, scheduleFrame])).toBe('POS-0001');
  });

  it('reads percent-encoded Position and href query keys', () => {
    expect(readPositionId(['https://workforcenow.adp.com/theme/legacyAppShell.html?TLM%5FPOSID=POS-0001'])).toBe('POS-0001');
    const encodedHrefKey = `https://workforcenow.adp.com/theme/legacyAppShell.html?%68ref=${encodeURIComponent(
      '/TLMWeb/MDFHost?TLM_POSID=POS-0001',
    )}`;
    expect(readPositionId([encodedHrefKey])).toBe('POS-0001');
  });

  it('matches URL whitespace normalization in plain iframe sources', () => {
    expect(readPositionId(['/TLMWeb/MDFHost?TLM_POSID=POS-0001 '])).toBe('POS-0001');
    expect(readPositionId(['/TLMWeb/MDFHost?TLM_POSID=POS-\n0001'])).toBe('POS-0001');
  });
});

function trackedState(initial: string | null): { state: StateStore; position: () => string | null } {
  let positionId = initial;
  return {
    state: {
      async getPositionId() {
        return positionId;
      },
      async setPositionId(next) {
        positionId = next;
      },
      async clearPositionId() {
        positionId = null;
      },
    },
    position: () => positionId,
  };
}

function rejectingCalendar(inner: MemoryCalendar, reason: 'google-auth' | 'calendar-missing'): ShiftCalendar {
  const reject = (): never => {
    throw new ShiftCalendarError(reason);
  };
  return {
    findByName: async () => reject(),
    create: async () => {
      inner.writes.push({ op: 'insert', id: 'calendar' });
      return reject();
    },
    list: async () => reject(),
    insert: async (_calendarId, event) => {
      inner.writes.push({ op: 'insert', id: event.id });
      reject();
    },
    update: async (_calendarId, event) => {
      inner.writes.push({ op: 'update', id: event.id });
      reject();
    },
    delete: async (_calendarId, eventId) => {
      inner.writes.push({ op: 'delete', id: eventId });
      reject();
    },
  };
}

function throwingCalendar(): ShiftCalendar {
  const fail = () => {
    throw new Error('a dead ADP Session must not touch the Shift Calendar');
  };
  return {
    findByName: fail,
    create: fail,
    list: fail,
    insert: fail,
    update: fail,
    delete: fail,
  };
}

function hideFromList(calendar: MemoryCalendar, id: string): ShiftCalendar {
  return {
    findByName: (name) => calendar.findByName(name),
    create: (input) => calendar.create(input),
    list: async (calendarId, range) => (await calendar.list(calendarId, range)).filter((item) => item.id !== id),
    insert: (calendarId, event) => calendar.insert(calendarId, event),
    update: (calendarId, event) => calendar.update(calendarId, event),
    delete: (calendarId, eventId) => calendar.delete(calendarId, eventId),
  };
}

function mutate(
  body: unknown,
  change: (detail: {
    shiftDefinitions: Array<Record<string, unknown>>;
    shifts: Array<Record<string, unknown>>;
  }) => void,
): unknown {
  const copy = structuredClone(body) as {
    data: {
      details: Array<{
        shiftDefinitions: Array<Record<string, unknown>>;
        positionShiftAssignments: Array<{ shifts: Array<Record<string, unknown>> }>;
      }>;
    };
  };
  const detail = copy.data.details[0];
  const assignment = detail?.positionShiftAssignments[0];
  if (!detail || !assignment) {
    throw new Error('fixture is missing schedule details');
  }
  change({ shiftDefinitions: detail.shiftDefinitions, shifts: assignment.shifts });
  return copy;
}
