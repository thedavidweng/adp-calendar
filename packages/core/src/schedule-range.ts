const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FORMATTER_CACHE_CAP = 64;
const formatters = new Map<string, Intl.DateTimeFormat>();

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function localToday(now: Date, timeZone: string): string {
  return zonedParts(now, timeZone).today;
}

export function scheduleWindow(now: Date, timeZone: string): { startDate: string; endDate: string } {
  const { today, weekday } = zonedParts(now, timeZone);
  const weekdayIndex = WEEKDAYS.indexOf(weekday as (typeof WEEKDAYS)[number]);
  if (weekdayIndex < 0) {
    throw new Error(`Unexpected weekday ${weekday}`);
  }

  return {
    startDate: addDays(today, -weekdayIndex),
    endDate: addDays(today, 90),
  };
}

function zonedFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached) {
    formatters.delete(timeZone);
    formatters.set(timeZone, cached);
    return cached;
  }
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  if (formatters.size >= FORMATTER_CACHE_CAP) {
    const oldest = formatters.keys().next().value;
    if (oldest !== undefined) {
      formatters.delete(oldest);
    }
  }
  formatters.set(timeZone, formatter);
  return formatter;
}

function zonedParts(now: Date, timeZone: string): { today: string; weekday: string } {
  const parts = zonedFormatter(timeZone).formatToParts(now);
  let year: string | undefined;
  let month: string | undefined;
  let day: string | undefined;
  let weekday: string | undefined;
  for (const part of parts) {
    if (part.type === 'year') {
      year = part.value;
    } else if (part.type === 'month') {
      month = part.value;
    } else if (part.type === 'day') {
      day = part.value;
    } else if (part.type === 'weekday') {
      weekday = part.value;
    }
  }
  if (!year || !month || !day || !weekday) {
    throw new Error('Could not read the clock in the configured time zone');
  }
  return { today: `${year}-${month}-${day}`, weekday };
}

export function addDays(isoDate: string, days: number): string {
  const match = ISO_DATE_RE.exec(isoDate);
  if (!match) {
    throw new Error(`Bad date ${isoDate}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}
