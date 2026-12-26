import { ShiftCalendarError } from '@adp-calendar/core/ports';

const TWO_DIGIT = Array.from({ length: 100 }, (_, value) => String(value).padStart(2, '0'));
const FORMATTER_CACHE_LIMIT = 64;
const formatters = new Map<string, Intl.DateTimeFormat>();
const scratchWall: WallClock = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function localDateTime(dateTime: string, timeZone: string): string {
  if (isBareDateTime(dateTime)) {
    return dateTime;
  }
  if (!hasOffsetSuffix(dateTime)) {
    throw new ShiftCalendarError('google-error');
  }
  const parsed = rfc3339EpochMs(dateTime);
  let instant: number | Date = parsed;
  if (Number.isNaN(parsed)) {
    const fallback = new Date(dateTime);
    if (Number.isNaN(fallback.getTime())) {
      throw new ShiftCalendarError('google-error');
    }
    instant = fallback;
  }
  const wall = scratchWallClock(instant, timeZone);
  return `${wall.year}-${TWO_DIGIT[wall.month]!}-${TWO_DIGIT[wall.day]!}T${TWO_DIGIT[wall.hour]!}:${TWO_DIGIT[wall.minute]!}:${TWO_DIGIT[wall.second]!}`;
}

export function rfc3339At(date: string, time: string, timeZone: string): string {
  if (date.length !== 10 || time.length !== 8 || date.charCodeAt(4) !== 45 || date.charCodeAt(7) !== 45 || time.charCodeAt(2) !== 58 || time.charCodeAt(5) !== 58) {
    throw new ShiftCalendarError('google-error');
  }
  const year = fourDigitsAt(date, 0);
  const month = twoDigitsAt(date, 5);
  const day = twoDigitsAt(date, 8);
  const hour = twoDigitsAt(time, 0);
  const minute = twoDigitsAt(time, 3);
  const second = twoDigitsAt(time, 6);
  if (year < 0 || month < 0 || day < 0 || hour < 0 || minute < 0 || second < 0) {
    throw new ShiftCalendarError('google-error');
  }
  const desired = Date.UTC(year, month - 1, day, hour, minute, second);
  let utc = desired;
  let converged = false;
  let offsetWallUtc = 0;
  for (let pass = 0; pass < 3; pass += 1) {
    const wall = scratchWallClock(utc, timeZone);
    const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
    const next = utc - (asUtc - desired);
    if (next === utc) {
      converged = true;
      offsetWallUtc = asUtc;
      break;
    }
    utc = next;
  }
  if (!converged) {
    const wall = scratchWallClock(utc, timeZone);
    offsetWallUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  }
  const offsetMinutes = Math.round((offsetWallUtc - utc) / 60000);
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${date}T${time}${sign}${TWO_DIGIT[Math.floor(abs / 60)]!}:${TWO_DIGIT[abs % 60]!}`;
}

export function wallClock(instant: Date, timeZone: string): WallClock {
  const wall = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  if (!wallClockInto(instant, timeZone, wall)) {
    throw new ShiftCalendarError('google-error');
  }
  return wall;
}

function isBareDateTime(text: string): boolean {
  return text.length === 19 &&
    text.charCodeAt(4) === 45 &&
    text.charCodeAt(7) === 45 &&
    text.charCodeAt(10) === 84 &&
    text.charCodeAt(13) === 58 &&
    text.charCodeAt(16) === 58 &&
    fourDigitsAt(text, 0) >= 0 &&
    twoDigitsAt(text, 5) >= 0 &&
    twoDigitsAt(text, 8) >= 0 &&
    twoDigitsAt(text, 11) >= 0 &&
    twoDigitsAt(text, 14) >= 0 &&
    twoDigitsAt(text, 17) >= 0;
}

function hasOffsetSuffix(text: string): boolean {
  const length = text.length;
  if (length > 0 && text.charCodeAt(length - 1) === 90) {
    return true;
  }
  if (length < 6) {
    return false;
  }
  const sign = text.charCodeAt(length - 6);
  return (sign === 43 || sign === 45) &&
    text.charCodeAt(length - 3) === 58 &&
    twoDigitsAt(text, length - 5) >= 0 &&
    twoDigitsAt(text, length - 2) >= 0;
}

function rfc3339EpochMs(text: string): number {
  const length = text.length;
  if ((length !== 20 && length !== 25) ||
    text.charCodeAt(4) !== 45 ||
    text.charCodeAt(7) !== 45 ||
    text.charCodeAt(10) !== 84 ||
    text.charCodeAt(13) !== 58 ||
    text.charCodeAt(16) !== 58
  ) {
    return NaN;
  }
  const year = fourDigitsAt(text, 0);
  const month = twoDigitsAt(text, 5);
  const day = twoDigitsAt(text, 8);
  const hour = twoDigitsAt(text, 11);
  const minute = twoDigitsAt(text, 14);
  const second = twoDigitsAt(text, 17);
  if (year < 100 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return NaN;
  }
  const localUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  if (length === 20) {
    return text.charCodeAt(19) === 90 ? localUtc : NaN;
  }
  const sign = text.charCodeAt(19);
  const offsetHour = twoDigitsAt(text, 20);
  const offsetMinute = twoDigitsAt(text, 23);
  if ((sign !== 43 && sign !== 45) || text.charCodeAt(22) !== 58 || offsetHour < 0 || offsetHour > 23 || offsetMinute < 0 || offsetMinute > 59) {
    return NaN;
  }
  const offsetMs = (offsetHour * 60 + offsetMinute) * 60000;
  return sign === 43 ? localUtc - offsetMs : localUtc + offsetMs;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function scratchWallClock(instant: number | Date, timeZone: string): WallClock {
  if (!wallClockInto(instant, timeZone, scratchWall)) {
    throw new ShiftCalendarError('google-error');
  }
  return scratchWall;
}

function wallClockInto(instant: number | Date, timeZone: string, wall: WallClock): boolean {
  const text = formatterFor(timeZone).format(instant);
  const yearEnd = text.length - 10;
  if (
    yearEnd <= 6 ||
    text.charCodeAt(2) !== 47 ||
    text.charCodeAt(5) !== 47 ||
    text.charCodeAt(yearEnd) !== 44 ||
    text.charCodeAt(yearEnd + 1) !== 32 ||
    text.charCodeAt(yearEnd + 4) !== 58 ||
    text.charCodeAt(yearEnd + 7) !== 58
  ) {
    return false;
  }
  const month = twoDigitsAt(text, 0);
  const day = twoDigitsAt(text, 3);
  const year = digitsBetween(text, 6, yearEnd);
  let hour = twoDigitsAt(text, yearEnd + 2);
  const minute = twoDigitsAt(text, yearEnd + 5);
  const second = twoDigitsAt(text, yearEnd + 8);
  if (year < 0 || month < 0 || day < 0 || hour < 0 || minute < 0 || second < 0) {
    return false;
  }
  if (hour === 24) {
    hour = 0;
  }
  wall.year = year;
  wall.month = month;
  wall.day = day;
  wall.hour = hour;
  wall.minute = minute;
  wall.second = second;
  return true;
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
    if (formatters.size >= FORMATTER_CACHE_LIMIT) {
      const oldest = formatters.keys().next().value as string | undefined;
      if (oldest !== undefined) {
        formatters.delete(oldest);
      }
    }
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function digitsBetween(text: string, start: number, end: number): number {
  let value = 0;
  for (let index = start; index < end; index += 1) {
    const digit = text.charCodeAt(index) - 48;
    if (digit < 0 || digit > 9) {
      return -1;
    }
    value = value * 10 + digit;
  }
  return end > start ? value : -1;
}

function twoDigitsAt(text: string, index: number): number {
  const tens = text.charCodeAt(index) - 48;
  const ones = text.charCodeAt(index + 1) - 48;
  if (tens < 0 || tens > 9 || ones < 0 || ones > 9) {
    return -1;
  }
  return tens * 10 + ones;
}

function fourDigitsAt(text: string, index: number): number {
  const first = twoDigitsAt(text, index);
  const second = twoDigitsAt(text, index + 2);
  if (first < 0 || second < 0) {
    return -1;
  }
  return first * 100 + second;
}
