import { isRecord, unwrapMonthlyViewDetails } from './adp-envelope.ts';
import { addDays } from './schedule-range.ts';
import { compareWall, addSeconds, isHms, isIsoDate, timeFromHour } from './shift-time.ts';

export interface ShiftEvent {
  uid: string;
  title: string;
  description?: string;
  start: string;
  end: string;
}

export interface HolidayEvent {
  uid: string;
  title: string;
  date: string;
}

export type ParseShiftsResult =
  | { ok: true; shifts: ShiftEvent[]; holidays: HolidayEvent[] }
  | { ok: false; reason: 'no-schedule' }
  | { ok: false; reason: 'position-invalid' }
  | { ok: false; reason: 'shape-drift' }
  | { ok: false; reason: 'adp-error'; description: string };

interface ShiftDefinition {
  inTime: string;
  outTime: string;
  title: string;
  baseDescription: string | undefined;
  overnight: boolean;
}

export function parseShifts(body: unknown): ParseShiftsResult {
  const envelope = unwrapMonthlyViewDetails(body);
  if (!envelope.ok) {
    return envelope;
  }

  const shifts: ShiftEvent[] = [];
  const holidays: HolidayEvent[] = [];
  const seenShifts = new Set<string>();
  const seenHolidays = new Set<string>();
  const usedHolidayIds = new Set<string>();
  for (const detail of envelope.details) {
    if (!isRecord(detail) || !Array.isArray(detail.shiftDefinitions) || !Array.isArray(detail.positionShiftAssignments)) {
      return { ok: false, reason: 'shape-drift' };
    }
    const definitions = new Map<string, ShiftDefinition>();
    for (const raw of detail.shiftDefinitions) {
      if (!readDefinition(raw, definitions)) {
        return { ok: false, reason: 'shape-drift' };
      }
    }
    for (const assignment of detail.positionShiftAssignments) {
      if (!isRecord(assignment) || !Array.isArray(assignment.shifts)) {
        return { ok: false, reason: 'shape-drift' };
      }
      for (const rawShift of assignment.shifts) {
        const shift = readShift(rawShift, definitions);
        if (!shift) {
          return { ok: false, reason: 'shape-drift' };
        }
        if (seenShifts.has(shift.uid)) {
          return { ok: false, reason: 'shape-drift' };
        }
        seenShifts.add(shift.uid);
        shifts.push(shift);
      }
      if (assignment.holidays !== undefined) {
        if (!Array.isArray(assignment.holidays)) {
          return { ok: false, reason: 'shape-drift' };
        }
        for (const rawHoliday of assignment.holidays) {
          if (
            !isRecord(rawHoliday) ||
            typeof rawHoliday.date !== 'string' ||
            !isIsoDate(rawHoliday.date) ||
            typeof rawHoliday.description !== 'string'
          ) {
            return { ok: false, reason: 'shape-drift' };
          }
          const date = rawHoliday.date;
          const title = rawHoliday.description.trim() || 'Holiday';
          const key = `${date}\n${title}`;
          if (seenHolidays.has(key)) {
            continue;
          }
          seenHolidays.add(key);
          holidays.push({ title, date, uid: holidayUid(date, usedHolidayIds) });
        }
      }
    }
  }
  return { ok: true, shifts, holidays };
}

function readDefinition(value: unknown, definitions: Map<string, ShiftDefinition>): boolean {
  if (!isRecord(value) || typeof value.shiftReferenceId !== 'string' || value.shiftReferenceId.length === 0) {
    return false;
  }
  if (typeof value.inTime !== 'string' || typeof value.outTime !== 'string' || !isHms(value.inTime) || !isHms(value.outTime)) {
    return false;
  }
  const templateName = text(value.templateName);
  const payCodeDesc = text(value.payCodeDesc);
  const departmentDesc = text(value.departmentDesc);
  const workedJobDesc = text(value.workedJobDesc);
  const locationDesc = text(value.locationDesc);
  definitions.set(value.shiftReferenceId, {
    inTime: value.inTime,
    outTime: value.outTime,
    title: templateName || payCodeDesc || 'Shift',
    baseDescription: baseDescription(departmentDesc, workedJobDesc, locationDesc, payCodeDesc),
    overnight: value.outTime <= value.inTime,
  });
  return true;
}

function holidayUid(date: string, used: Set<string>): string {
  const stamp = `${date.slice(0, 4)}${date.slice(5, 7)}${date.slice(8, 10)}`;
  let id = `adph${stamp}`;
  let extra = 2;
  while (used.has(id)) {
    id = `adph${stamp}-${extra}`;
    extra += 1;
  }
  used.add(id);
  return `${id}@adp-schedule-export`;
}

function readShift(value: unknown, definitions: Map<string, ShiftDefinition>): ShiftEvent | null {
  if (!isRecord(value)) {
    return null;
  }
  const shiftObjectId = value.shiftObjectId;
  const shiftDate = value.shiftDate;
  const shiftEndDate = value.shiftEndDate;
  const shiftReferenceId = value.shiftReferenceId;
  if (typeof shiftObjectId !== 'string' || shiftObjectId.length === 0) {
    return null;
  }
  if (typeof shiftDate !== 'string' || !isIsoDate(shiftDate)) {
    return null;
  }
  if (typeof shiftEndDate !== 'string' || (shiftEndDate !== shiftDate && !isIsoDate(shiftEndDate))) {
    return null;
  }
  if (typeof shiftReferenceId !== 'string') {
    return null;
  }

  const definition = definitions.get(shiftReferenceId);
  let startDate = shiftDate;
  let startTime: string;
  let endDate = shiftEndDate;
  let endTime: string;
  if (definition) {
    // Wall times are the Shift Definition span. Do not subtract mealDeductSeconds.
    startTime = definition.inTime;
    endTime = definition.outTime;
    if (shiftEndDate === shiftDate) {
      if (definition.overnight) {
        endDate = addDays(endDate, 1);
      }
    } else if (compareWall(endDate, endTime, startDate, startTime) <= 0) {
      endDate = addDays(endDate, 1);
    }
  } else {
    const fallbackStart = timeFromHour(value.inTimeHour);
    if (!fallbackStart || typeof value.shiftWorkedTotalSeconds !== 'number') {
      return null;
    }
    startTime = fallbackStart;
    const end = addSeconds(startDate, startTime, value.shiftWorkedTotalSeconds);
    if (!end) {
      return null;
    }
    endDate = end.date;
    endTime = end.time;
  }

  const description = shiftDescription(definition, value.status);
  return {
    uid: `adps${shiftObjectId}@adp-schedule-export`,
    title: definition?.title ?? 'Shift',
    ...(description ? { description } : {}),
    start: `${startDate}T${startTime}`,
    end: `${endDate}T${endTime}`,
  };
}

function baseDescription(department: string, job: string, location: string, payCode: string): string | undefined {
  let description = department ? `Department: ${department}` : '';
  if (job) {
    description += description ? `\nJob: ${job}` : `Job: ${job}`;
  }
  if (location) {
    description += description ? `\nLocation: ${location}` : `Location: ${location}`;
  }
  if (payCode) {
    description += description ? `\nPay code: ${payCode}` : `Pay code: ${payCode}`;
  }
  return description || undefined;
}

function shiftDescription(definition: ShiftDefinition | undefined, status: unknown): string | undefined {
  if (typeof status !== 'string' || status === 'P') {
    return definition?.baseDescription;
  }
  const statusLine = `Status: ${status}`;
  return definition?.baseDescription ? `${definition.baseDescription}\n${statusLine}` : statusLine;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
