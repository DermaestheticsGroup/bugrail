// Date maths for the calendar in components/controls.tsx. Days are plain "YYYY-MM-DD" strings, so no timezone can move them.
const DAY_MS = 86_400_000;
const toMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const fromMs = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(toMs(v)) && fromMs(toMs(v)) === v;
export const addDays = (day: string, n: number) => fromMs(toMs(day) + n * DAY_MS);

// Same day in another month, or that month's last day when it is shorter (31 Jan + 1 month = 28 Feb).
export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return fromMs(Date.UTC(y, m - 1 + n, Math.min(d, last)));
}

// Six weeks from the Monday on or before the 1st, so the calendar never changes height.
export function monthGrid(day: string): string[] {
  const first = `${day.slice(0, 8)}01`;
  const start = addDays(first, -((new Date(toMs(first)).getUTCDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export const inRange = (day: string, min?: string, max?: string) => (!min || day >= min.slice(0, 10)) && (!max || day <= max.slice(0, 10));
export const clampDay = (day: string, min?: string, max?: string) => (min && day < min.slice(0, 10) ? min.slice(0, 10) : max && day > max.slice(0, 10) ? max.slice(0, 10) : day);

const fmt = (o: Intl.DateTimeFormatOptions) => (day: string) => new Date(toMs(day)).toLocaleDateString('id-ID', { timeZone: 'UTC', ...o });
export const dayLabel = fmt({ day: 'numeric', month: 'short', year: 'numeric' });
export const dayLong = fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const monthLabel = fmt({ month: 'long', year: 'numeric' });
