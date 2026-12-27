import type { ListedShiftCalendarEvent, ShiftCalendarEvent, ShiftCalendarWhen } from './ports.ts';

export const CONCURRENCY = 6;

export type ReconciliationWrite =
  | { op: 'restore' | 'update' | 'insert'; event: ShiftCalendarEvent }
  | { op: 'delete'; id: string };

export function planReconciliation(
  listed: readonly ListedShiftCalendarEvent[],
  desired: readonly ShiftCalendarEvent[],
  today: string,
): ReconciliationWrite[] {
  const wanted = new Map<string, ShiftCalendarEvent>();
  for (const event of desired) {
    wanted.set(event.id, event);
  }
  const restores: ReconciliationWrite[] = [];
  const updates: ReconciliationWrite[] = [];
  const deletes: ReconciliationWrite[] = [];

  for (const event of listed) {
    const want = wanted.get(event.id);
    if (event.status === 'cancelled') {
      if (want) {
        wanted.delete(event.id);
        restores.push({ op: 'restore', event: want });
      }
      continue;
    }
    if (startsBeforeToday(event, today)) {
      continue;
    }
    if (!want) {
      deletes.push({ op: 'delete', id: event.id });
      continue;
    }
    wanted.delete(event.id);
    if (!sameEvent(event, want)) {
      updates.push({ op: 'update', event: want });
    }
  }

  const writes = [...restores, ...updates, ...deletes];
  for (const event of wanted.values()) {
    writes.push({ op: 'insert', event });
  }
  return writes;
}

export async function runBounded<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  if (items.length === 1) {
    await worker(items[0] as T);
    return;
  }
  let next = 0;
  let failed = false;
  const lanes = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failed && next < items.length) {
      const index = next;
      next += 1;
      try {
        await worker(items[index] as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  });
  await Promise.all(lanes);
}

function startsBeforeToday(event: ShiftCalendarEvent, today: string): boolean {
  return 'date' in event.start ? event.start.date < today : event.start.dateTime < today;
}

function sameEvent(existing: ShiftCalendarEvent, desired: ShiftCalendarEvent): boolean {
  return (
    existing.title === desired.title &&
    (existing.description ?? '') === (desired.description ?? '') &&
    sameWhen(existing.start, desired.start) &&
    sameWhen(existing.end, desired.end) &&
    transparency(existing) === transparency(desired)
  );
}

function sameWhen(existing: ShiftCalendarWhen, desired: ShiftCalendarWhen): boolean {
  if ('dateTime' in existing && 'dateTime' in desired) {
    return existing.dateTime === desired.dateTime && existing.timeZone === desired.timeZone;
  }
  return 'date' in existing && 'date' in desired && existing.date === desired.date;
}

function transparency(event: ShiftCalendarEvent): 'transparent' | 'opaque' {
  return event.transparency === 'transparent' ? 'transparent' : 'opaque';
}
