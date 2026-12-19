const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timezone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timezone, fmt);
  }
  return fmt;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function localTimeParts(
  date: Date,
  timezone: string,
): { day: number; hhmm: string; minuteKey: string } {
  const parts = getFormatter(timezone).formatToParts(date);
  let weekday = 'Sun';
  let year = '1970';
  let month = '01';
  let dayOfMonth = '01';
  let hour = '00';
  let minute = '00';
  for (const part of parts) {
    switch (part.type) {
      case 'weekday':
        weekday = part.value;
        break;
      case 'year':
        year = part.value;
        break;
      case 'month':
        month = part.value;
        break;
      case 'day':
        dayOfMonth = part.value;
        break;
      case 'hour':
        hour = part.value === '24' ? '00' : part.value;
        break;
      case 'minute':
        minute = part.value;
        break;
      default:
        break;
    }
  }
  const day = WEEKDAY_MAP[weekday] ?? 0;
  const hhmm = `${hour}:${minute}`;
  return { day, hhmm, minuteKey: `${year}-${month}-${dayOfMonth}T${hhmm}` };
}
