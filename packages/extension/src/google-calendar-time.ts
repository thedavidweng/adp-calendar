import { ShiftCalendarError } from '@adp-calendar/core/ports';

const BARE_DATE_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})$/;
const OFFSET_SUFFIX = /(?:Z|[+-]\d{2}:\d{2})$/;
const DATE_PARTS = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PARTS = /^(\d{2}):(\d{2}):(\d{2})$/;
const formatters = new Map<string, Intl.DateTimeFormat>();

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function localDateTime(dateTime: string, timeZone: string): string {
  const bare = BARE_DATE_TIME.exec(dateTime);
  if (bare?.[1]) {
    return bare[1];
  }
  if (!OFFSET_SUFFIX.test(dateTime)) {
    throw new ShiftCalendarError('google-error');
  }
  const instant = new Date(dateTime);
  if (Number.isNaN(instant.getTime())) {
    throw new ShiftCalendarError('google-error');
  }
  const wall = wallClock(instant, timeZone);
  return `${wall.year}-${pad2(wall.month)}-${pad2(wall.day)}T${pad2(wall.hour)}:${pad2(wall.minute)}:${pad2(wall.second)}`;
}

export function rfc3339At(date: string, time: string, timeZone: string): string {
  const dateMatch = DATE_PARTS.exec(date);
  const timeMatch = TIME_PARTS.exec(time);
  if (!dateMatch || !timeMatch) {
    throw new ShiftCalendarError('google-error');
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3]);
  const desired = Date.UTC(year, month - 1, day, hour, minute, second);
  let utc = desired;
  for (let pass = 0; pass < 3; pass += 1) {
    const wall = wallClock(new Date(utc), timeZone);
    const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
    const next = utc - (asUtc - desired);
    if (next === utc) {
      break;
    }
    utc = next;
  }
  const wall = wallClock(new Date(utc), timeZone);
  const offsetMinutes = Math.round(
    (Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second) - utc) / 60000,
  );
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${date}T${time}${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

export function wallClock(instant: Date, timeZone: string): WallClock {
  const parts = formatterFor(timeZone).formatToParts(instant);
  let year = NaN;
  let month = NaN;
  let day = NaN;
  let hour = NaN;
  let minute = NaN;
  let second = NaN;
  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number(part.value);
        break;
      case 'month':
        month = Number(part.value);
        break;
      case 'day':
        day = Number(part.value);
        break;
      case 'hour':
        hour = Number(part.value);
        break;
      case 'minute':
        minute = Number(part.value);
        break;
      case 'second':
        second = Number(part.value);
        break;
    }
  }
  if ([year, month, day, hour, minute, second].some((part) => Number.isNaN(part))) {
    throw new ShiftCalendarError('google-error');
  }
  if (hour === 24) {
    hour = 0;
  }
  return { year, month, day, hour, minute, second };
}

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}
