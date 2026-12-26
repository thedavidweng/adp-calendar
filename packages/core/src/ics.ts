import { tzlib_get_ical_block } from 'timezones-ical-library';
import { addDays, TWO_DIGIT } from './schedule-range.ts';
import type { HolidayEvent, ShiftEvent } from './shifts.ts';

const vtimezones = new Map<string, string>();

export function shiftsToIcs(
  shifts: readonly ShiftEvent[],
  holidays: readonly HolidayEvent[],
  timeZone: string,
): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//adp-calendar//schedule-export//EN',
    'NAME:ADP Shifts',
    'X-WR-CALNAME:ADP Shifts',
  ];
  appendVtimezone(lines, timeZone);
  lines.push(foldLine(`TIMEZONE-ID:${timeZone}`), foldLine(`X-WR-TIMEZONE:${timeZone}`));
  const stamp = dtstamp();
  for (const shift of shifts) {
    const [start, end] = orderedEndpoints(shift.start, shift.end);
    lines.push(
      'BEGIN:VEVENT',
      foldLine(`UID:${shift.uid}`),
      'SEQUENCE:0',
      `DTSTAMP:${stamp}`,
      foldLine(`DTSTART;TZID=${timeZone}:${start}`),
      foldLine(`DTEND;TZID=${timeZone}:${end}`),
      foldLine(`SUMMARY:${escapeText(shift.title)}`),
    );
    if (shift.description) {
      lines.push(foldLine(`DESCRIPTION:${escapeText(shift.description)}`));
    }
    lines.push('STATUS:CONFIRMED', 'END:VEVENT');
  }
  for (const holiday of holidays) {
    lines.push(
      'BEGIN:VEVENT',
      foldLine(`UID:${holiday.uid}`),
      'SEQUENCE:0',
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compactDate(holiday.date)}`,
      `DTEND;VALUE=DATE:${compactDate(addDays(holiday.date, 1))}`,
      'X-MICROSOFT-CDO-ALLDAYEVENT:TRUE',
      'X-MICROSOFT-MSNCALENDAR-ALLDAYEVENT:TRUE',
      foldLine(`SUMMARY:${escapeText(holiday.title)}`),
      'TRANSP:TRANSPARENT',
      'STATUS:CONFIRMED',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function appendVtimezone(lines: string[], timeZone: string): void {
  for (const line of vtimezone(timeZone).split('\n')) {
    lines.push(foldLine(line));
  }
}

function compactDateTime(value: string): string {
  return (
    value.slice(0, 4) +
    value.slice(5, 7) +
    value.slice(8, 10) +
    'T' +
    value.slice(11, 13) +
    value.slice(14, 16) +
    value.slice(17, 19)
  );
}

function orderedEndpoints(startValue: string, endValue: string): [string, string] {
  const start = compactDateTime(startValue);
  const end = compactDateTime(endValue);
  return end < start ? [end, start] : [start, end];
}

function compactDate(value: string): string {
  return value.slice(0, 4) + value.slice(5, 7) + value.slice(8, 10);
}

function dtstamp(): string {
  const now = new Date();
  const year = now.getFullYear();
  const paddedYear = year >= 1000 && year <= 9999 ? String(year) : String(year).padStart(4, '0');
  return `${paddedYear}${TWO_DIGIT[now.getMonth() + 1]!}${TWO_DIGIT[now.getDate()]!}T${TWO_DIGIT[now.getHours()]!}${TWO_DIGIT[now.getMinutes()]!}${TWO_DIGIT[now.getSeconds()]!}`;
}

function escapeText(value: string): string {
  let output = '';
  let start = 0;
  let changed = false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    let replacement = '';
    if (code === 92) {
      replacement = '\\\\';
    } else if (code === 59) {
      replacement = '\\;';
    } else if (code === 44) {
      replacement = '\\,';
    } else if (code === 10) {
      replacement = '\\n';
    } else if (code === 13) {
      replacement = '\\n';
    } else {
      continue;
    }
    const end = index;
    if (code === 13 && value.charCodeAt(index + 1) === 10) {
      index += 1;
    }
    output += value.slice(start, end) + replacement;
    start = index + 1;
    changed = true;
  }
  return changed ? output + value.slice(start) : value;
}

function encodedCharBytes(value: string, index: number): number {
  const code = value.charCodeAt(index);
  if (code < 0x80) {
    return 1;
  }
  if (code < 0x800) {
    return 2;
  }
  if (code >= 0xd800 && code <= 0xdbff) {
    const next = value.charCodeAt(index + 1);
    return next >= 0xdc00 && next <= 0xdfff ? 4 : 3;
  }
  return 3;
}

function foldLine(line: string): string {
  let totalBytes = 0;
  let needsFold = false;
  for (let index = 0; index < line.length; index += 1) {
    const size = encodedCharBytes(line, index);
    totalBytes += size;
    if (totalBytes > 75) {
      needsFold = true;
      break;
    }
    if (size === 4) {
      index += 1;
    }
  }
  if (!needsFold) {
    return line;
  }

  let folded = '';
  let octets = 0;
  let capacity = 75;
  for (let index = 0; index < line.length; index += 1) {
    const size = encodedCharBytes(line, index);
    if (octets + size > capacity) {
      folded += '\r\n ';
      octets = 0;
      capacity = 74;
    }
    folded += line[index];
    if (size === 4) {
      index += 1;
      folded += line[index];
    }
    octets += size;
  }
  return folded;
}

function vtimezone(timeZone: string): string {
  const cached = vtimezones.get(timeZone);
  if (cached) {
    return cached;
  }
  const block = tzlib_get_ical_block(timeZone);
  const text = Array.isArray(block) ? block[0] : block;
  if (!text || !text.includes('BEGIN:VTIMEZONE')) {
    throw new Error(`No VTIMEZONE for ${timeZone}`);
  }
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  vtimezones.set(timeZone, normalized);
  return normalized;
}
