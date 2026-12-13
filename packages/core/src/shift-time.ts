import { addDays } from './schedule-range.ts';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const HMS_RE = /^(\d{2}):(\d{2}):(\d{2})$/;

export function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function isIsoDate(value: string): boolean {
  return DATE_RE.test(value);
}

export function isHms(value: string): boolean {
  const match = HMS_RE.exec(value);
  if (!match) {
    return false;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  return hours <= 23 && minutes <= 59 && seconds <= 59;
}

export function timeFromHour(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 235959) {
    return null;
  }
  const digits = String(value).padStart(6, '0');
  const time = `${digits.slice(0, 2)}:${digits.slice(2, 4)}:${digits.slice(4, 6)}`;
  return isHms(time) ? time : null;
}

export function addSeconds(date: string, time: string, seconds: number): { date: string; time: string } | null {
  const match = HMS_RE.exec(time);
  if (!match || !Number.isFinite(seconds)) {
    return null;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const secs = Number(match[3]);
  if (hours > 23 || minutes > 59 || secs > 59) {
    return null;
  }
  let total = hours * 3600 + minutes * 60 + secs + seconds;
  const dayOffset = Math.floor(total / 86400);
  total -= dayOffset * 86400;
  return {
    date: addDays(date, dayOffset),
    time: `${pad2(Math.floor(total / 3600))}:${pad2(Math.floor((total % 3600) / 60))}:${pad2(total % 60)}`,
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
