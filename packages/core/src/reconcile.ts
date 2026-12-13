import type { ListedShiftCalendarEvent, ShiftCalendarEvent, ShiftCalendarWhen } from './ports.ts';

export const CONCURRENCY = 6;

export interface ReconciliationPlan {
  toRestore: ShiftCalendarEvent[];
  toDelete: string[];
  toUpdate: ShiftCalendarEvent[];
  toInsert: ShiftCalendarEvent[];
}

export function planReconciliation(
  listed: readonly ListedShiftCalendarEvent[],
  desired: readonly ShiftCalendarEvent[],
  today: string,
): ReconciliationPlan {
  const wanted = new Map(desired.map((event) => [event.id, event]));
  const seen = new Set<string>();
  const plan: ReconciliationPlan = { toRestore: [], toDelete: [], toUpdate: [], toInsert: [] };

  for (const event of listed) {
    const want = wanted.get(event.id);
    if (event.status === 'cancelled') {
      if (want) {
        seen.add(event.id);
        plan.toRestore.push(want);
      }
      continue;
    }
    if (startDate(event) < today) {
      continue;
    }
    if (!want) {
      plan.toDelete.push(event.id);
      continue;
    }
    seen.add(event.id);
    if (!sameEvent(event, want)) {
      plan.toUpdate.push(want);
    }
  }

  for (const event of desired) {
    if (!seen.has(event.id)) {
      plan.toInsert.push(event);
    }
  }

  return plan;
}

export async function runBounded<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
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

function startDate(event: ShiftCalendarEvent): string {
  return 'date' in event.start ? event.start.date : event.start.dateTime.slice(0, 10);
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
  if ('date' in existing || 'date' in desired) {
    return 'date' in existing && 'date' in desired && existing.date === desired.date;
  }
  return existing.dateTime === desired.dateTime && existing.timeZone === desired.timeZone;
}

function transparency(event: ShiftCalendarEvent): 'transparent' | 'opaque' {
  return event.transparency === 'transparent' ? 'transparent' : 'opaque';
}
