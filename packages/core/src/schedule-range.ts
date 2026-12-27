const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const FORMATTER_CACHE_CAP = 64;
const formatters = new Map<string, Intl.DateTimeFormat>();
let mruTimeZone = '';
let mruFormatter: Intl.DateTimeFormat | undefined;

export const TWO_DIGIT: readonly string[] = Array.from({ length: 100 }, (_, index) => String(index).padStart(2, '0'));

const COMMON_MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334] as const;
const LEAP_MONTH_START = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335] as const;

function monthTable(starts: readonly number[], daysInYear: number): number[] {
  const table: number[] = [];
  for (let month = 1; month <= 12; month += 1) {
    const end = month === 12 ? daysInYear : starts[month]!;
    for (let day = starts[month - 1]!; day < end; day += 1) {
      table[day] = month;
    }
  }
  return table;
}

const COMMON_YEAR_MONTHS = monthTable(COMMON_MONTH_START, 365);
const LEAP_YEAR_MONTHS = monthTable(LEAP_MONTH_START, 366);

const WEEKDAY_INDEX = new Map(
  WEEKDAYS.map((weekday, index) => [
    weekday.charCodeAt(0) * 65536 + weekday.charCodeAt(1) * 256 + weekday.charCodeAt(2),
    index,
  ]),
);

export function localToday(now: Date, timeZone: string): string {
  return zonedParts(now, timeZone).today;
}

export function scheduleWindow(now: Date, timeZone: string): { startDate: string; endDate: string } {
  const { today, weekdayIndex } = zonedParts(now, timeZone);
  return {
    startDate: addDays(today, -weekdayIndex),
    endDate: addDays(today, 90),
  };
}

export function scheduleWindowWithToday(now: Date, timeZone: string): { startDate: string; endDate: string; today: string } {
  const { today, weekdayIndex } = zonedParts(now, timeZone);
  return {
    startDate: addDays(today, -weekdayIndex),
    endDate: addDays(today, 90),
    today,
  };
}

function zonedFormatter(timeZone: string): Intl.DateTimeFormat {
  if (mruFormatter && timeZone === mruTimeZone) {
    return mruFormatter;
  }
  const cached = formatters.get(timeZone);
  if (cached) {
    formatters.delete(timeZone);
    formatters.set(timeZone, cached);
    mruTimeZone = timeZone;
    mruFormatter = cached;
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
  mruTimeZone = timeZone;
  mruFormatter = formatter;
  return formatter;
}

export function digit2(value: string, index: number): number {
  const tens = value.charCodeAt(index) - 48;
  const ones = value.charCodeAt(index + 1) - 48;
  if (tens < 0 || tens > 9 || ones < 0 || ones > 9) {
    return -1;
  }
  return tens * 10 + ones;
}

export function parseIsoDate(value: string): number {
  if (value.length !== 10 || value.charCodeAt(4) !== 45 || value.charCodeAt(7) !== 45) {
    return -1;
  }
  const yearHigh = digit2(value, 0);
  const yearLow = digit2(value, 2);
  const month = digit2(value, 5);
  const day = digit2(value, 8);
  if (yearHigh < 0 || yearLow < 0 || month < 0 || day < 0) {
    return -1;
  }
  return (yearHigh * 100 + yearLow) * 10000 + month * 100 + day;
}

function zonedParts(now: Date, timeZone: string): { today: string; weekdayIndex: number } {
  const formatted = zonedFormatter(timeZone).format(now);
  if (
    formatted.length < 12 ||
    formatted.charCodeAt(3) !== 44 ||
    formatted.charCodeAt(4) !== 32 ||
    formatted.charCodeAt(7) !== 47 ||
    formatted.charCodeAt(10) !== 47
  ) {
    throw new Error('Could not read the clock in the configured time zone');
  }
  const month = digit2(formatted, 5);
  const day = digit2(formatted, 8);
  let year = 0;
  for (let index = 11; index < formatted.length; index += 1) {
    const digit = formatted.charCodeAt(index) - 48;
    if (digit < 0 || digit > 9) {
      throw new Error('Could not read the clock in the configured time zone');
    }
    year = year * 10 + digit;
  }
  if (month < 0 || day < 0) {
    throw new Error('Could not read the clock in the configured time zone');
  }
  const weekdayIndex = WEEKDAY_INDEX.get(
    formatted.charCodeAt(0) * 65536 + formatted.charCodeAt(1) * 256 + formatted.charCodeAt(2),
  );
  if (weekdayIndex === undefined) {
    throw new Error(`Unexpected weekday ${formatted.slice(0, 3)}`);
  }
  return {
    today: `${padYear(year)}-${TWO_DIGIT[month]!}-${TWO_DIGIT[day]!}`,
    weekdayIndex,
  };
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function civilYearStart(year: number): number {
  const previous = year - 1;
  return previous * 365 + Math.floor(previous / 4) - Math.floor(previous / 100) + Math.floor(previous / 400);
}

function padYear(year: number): string {
  return year >= 1000 && year <= 9999 ? String(year) : String(year).padStart(4, '0');
}

function daysInCivilMonth(year: number, month: number): number {
  if (month === 2) {
    return isLeapYear(year) ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function isCivilDate(year: number, month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInCivilMonth(year, month);
}

export function addDays(isoDate: string, days: number): string {
  const packed = parseIsoDate(isoDate);
  if (packed < 0) {
    throw new Error(`Bad date ${isoDate}`);
  }
  let year = Math.floor(packed / 10000);
  let month = Math.floor(packed / 100) % 100;
  const day = packed % 100;
  if ((days === 0 || days === 1) && isCivilDate(year, month, day)) {
    if (days === 0) {
      return isoDate;
    }
    if (day < daysInCivilMonth(year, month)) {
      return `${padYear(year)}-${TWO_DIGIT[month]!}-${TWO_DIGIT[day + 1]!}`;
    }
    if (month < 12) {
      return `${padYear(year)}-${TWO_DIGIT[month + 1]!}-01`;
    }
    return `${padYear(year + 1)}-01-01`;
  }
  if (!Number.isFinite(days)) {
    return 'NaN-NaN-NaN';
  }
  if (month < 1 || month > 12) {
    const zeroMonth = month - 1;
    const yearOffset = Math.floor(zeroMonth / 12);
    year += yearOffset;
    month = zeroMonth - yearOffset * 12 + 1;
  }
  const leap = isLeapYear(year);
  const ordinal =
    civilYearStart(year) +
    (leap ? LEAP_MONTH_START[month - 1]! : COMMON_MONTH_START[month - 1]!) +
    day -
    1 +
    Math.floor(days);
  let resultYear = Math.floor((ordinal * 400) / 146097) + 1;
  let resultYearStart = civilYearStart(resultYear);
  if (ordinal < resultYearStart) {
    do {
      resultYear -= 1;
      resultYearStart = civilYearStart(resultYear);
    } while (ordinal < resultYearStart);
  } else {
    let nextYearStart = civilYearStart(resultYear + 1);
    while (ordinal >= nextYearStart) {
      resultYear += 1;
      resultYearStart = nextYearStart;
      nextYearStart = civilYearStart(resultYear + 1);
    }
  }
  const resultLeap = isLeapYear(resultYear);
  const dayOfYear = ordinal - resultYearStart;
  const monthStarts = resultLeap ? LEAP_MONTH_START : COMMON_MONTH_START;
  const yearMonths = resultLeap ? LEAP_YEAR_MONTHS : COMMON_YEAR_MONTHS;
  const resultMonth = yearMonths[dayOfYear]!;
  const resultDay = dayOfYear - monthStarts[resultMonth - 1]! + 1;
  return `${padYear(resultYear)}-${TWO_DIGIT[resultMonth]!}-${TWO_DIGIT[resultDay]!}`;
}
