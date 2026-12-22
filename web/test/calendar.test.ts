import { describe, expect, test } from 'bun:test';
import { addDays, addMonths, clampDay, inRange, isDay, monthGrid } from '../lib/client/calendar';

describe('calendar', () => {
  test('the grid is six weeks from a Monday and holds the whole month', () => {
    const g = monthGrid('2026-12-22'); // 1 Dec 2026 is a Tuesday
    expect(g).toHaveLength(42);
    expect(g[0]).toBe('2026-11-30');
    expect(g[41]).toBe('2027-01-10');
    expect(monthGrid('2027-02-10')[0]).toBe('2027-02-01'); // 1 Feb 2027 is itself a Monday
  });
  test('days cross month, year and leap-day edges', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
  test('a shorter month takes its last day, in both directions and across years', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2028-03-31', -1)).toBe('2028-02-29');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonths('2027-01-15', -12)).toBe('2026-01-15');
  });
  test('limits accept a date-time and are inclusive', () => {
    expect(inRange('2026-12-22', '2026-12-22T10:00', '2026-12-22')).toBe(true);
    expect(inRange('2026-12-21', '2026-12-22')).toBe(false);
    expect(clampDay('2026-01-01', '2026-02-01', '2026-03-01')).toBe('2026-02-01');
    expect(clampDay('2026-04-01', '2026-02-01', '2026-03-01')).toBe('2026-03-01');
  });
  test('impossible dates are refused', () => {
    expect(isDay('2026-02-30')).toBe(false);
    expect(isDay('')).toBe(false);
    expect(isDay('2026-02-28')).toBe(true);
  });
});
