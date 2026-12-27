import { addDays, digit2, parseIsoDate, TWO_DIGIT } from './schedule-range.ts';

export function pad2(value: number): string {
  return Number.isInteger(value) && value >= 0 && value <= 99 ? TWO_DIGIT[value]! : String(value).padStart(2, '0');
}

export function isIsoDate(value: string): boolean {
  return parseIsoDate(value) >= 0;
}

function parseHms(value: string): number {
  if (value.length !== 8 || value.charCodeAt(2) !== 58 || value.charCodeAt(5) !== 58) {
    return -1;
  }
  const hours = digit2(value, 0);
  const minutes = digit2(value, 3);
  const seconds = digit2(value, 6);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) {
    return -1;
  }
  return hours * 10000 + minutes * 100 + seconds;
}

export function isHms(value: string): boolean {
  return parseHms(value) >= 0;
}

export function timeFromHour(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 235959) {
    return null;
  }
  const hours = Math.floor(value / 10000);
  const minutes = Math.floor(value / 100) % 100;
  const seconds = value % 100;
  if (hours > 23 || minutes > 59 || seconds > 59) {
    return null;
  }
  return `${TWO_DIGIT[hours]!}:${TWO_DIGIT[minutes]!}:${TWO_DIGIT[seconds]!}`;
}

export function addSeconds(date: string, time: string, seconds: number): { date: string; time: string } | null {
  const packed = parseHms(time);
  if (packed < 0 || !Number.isFinite(seconds)) {
    return null;
  }
  const hours = Math.floor(packed / 10000);
  const minutes = Math.floor(packed / 100) % 100;
  const secs = packed % 100;
  let total = hours * 3600 + minutes * 60 + secs + seconds;
  const dayOffset = Math.floor(total / 86400);
  total -= dayOffset * 86400;
  return {
    date: addDays(date, dayOffset),
    time: `${TWO_DIGIT[Math.floor(total / 3600)]!}:${TWO_DIGIT[Math.floor((total % 3600) / 60)]!}:${TWO_DIGIT[total % 60]!}`,
  };
}

export function compareWall(dateA: string, timeA: string, dateB: string, timeB: string): number {
  if (dateA !== dateB) {
    return dateA < dateB ? -1 : 1;
  }
  if (timeA !== timeB) {
    return timeA < timeB ? -1 : 1;
  }
  return 0;
}
