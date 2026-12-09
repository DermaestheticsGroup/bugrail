import { describe, expect, test } from 'bun:test';
import { courtTime, slaStats, workingDaysBetween } from '../lib/domain/sla';
import type { TcEvent } from '../lib/domain/review';

const NO_HOLIDAYS = new Set<string>();
const e = (id: string, at: string, over: Partial<TcEvent>): TcEvent => ({ id, testcase_id: 't', kind: 'run', at, email: 'x', ...over });

describe('workingDaysBetween (WIB)', () => {
  test('same day 0, Friday to Monday 1, weekends and holidays skipped', () => {
    expect(workingDaysBetween('2026-12-07T02:00:00Z', '2026-12-07T09:00:00Z', NO_HOLIDAYS)).toBe(0);
    expect(workingDaysBetween('2026-12-04T02:00:00Z', '2026-12-07T02:00:00Z', NO_HOLIDAYS)).toBe(1); // Fri -> Mon
    expect(workingDaysBetween('2026-12-23T02:00:00Z', '2026-12-28T02:00:00Z', new Set(['2026-12-24', '2026-12-25']))).toBe(1);
  });
  test('uses the WIB day: 23:30 WIB Monday to 08:00 WIB Tuesday is one day', () => {
    expect(workingDaysBetween('2026-12-07T16:30:00Z', '2026-12-08T01:00:00Z', NO_HOLIDAYS)).toBe(1);
  });
});

describe('courtTime', () => {
  const ev = [
    e('1', '2026-12-01T02:00:00Z', { status: 'Passed' }), // Tue: QA's clock starts
    e('2', '2026-12-03T02:00:00Z', { kind: 'review', decision: 'returned', reason: 'evidence_missing' }), // Thu: 2 days QA, vendor's starts
    e('3', '2026-12-08T02:00:00Z', { status: 'Passed', evidence: 'new' }), // next Tue: 3 days vendor, QA's starts
  ];
  test('time is split by court and the running clock is reported', () => {
    const t = courtTime(ev, '2026-12-11T02:00:00Z', NO_HOLIDAYS); // Fri
    expect([t.internal, t.vendor]).toEqual([5, 3]);
    expect(t.open).toEqual({ court: 'internal', since: '2026-12-08T02:00:00Z', days: 3, overdue: true });
  });
  test('an approved case stops every clock', () => {
    const t = courtTime([...ev, e('4', '2026-12-09T02:00:00Z', { kind: 'review', decision: 'approved' })], '2026-12-31T02:00:00Z', NO_HOLIDAYS);
    expect(t.open).toBeNull();
    expect([t.internal, t.vendor]).toEqual([3, 3]);
  });
  test('a reset to Open hands the case back to the vendor', () => {
    const t = courtTime([
      e('1', '2026-12-07T02:00:00Z', { status: 'Passed' }), // Mon
      e('2', '2026-12-08T02:00:00Z', { status: 'Open' }), // Tue
    ], '2026-12-11T02:00:00Z', NO_HOLIDAYS); // Fri
    expect(t.internal).toBe(1);
    expect(t.open).toEqual({ court: 'vendor', since: '2026-12-08T02:00:00Z', days: 3, overdue: false });
  });
});

describe('slaStats', () => {
  test('counts open and overdue per court', () => {
    const s = slaStats([
      [e('1', '2026-12-01T02:00:00Z', { status: 'Passed' })],
      [e('2', '2026-12-10T02:00:00Z', { kind: 'review', decision: 'returned', reason: 'tc_incomplete' })],
      [],
    ], '2026-12-11T02:00:00Z', NO_HOLIDAYS);
    expect(s.internal).toMatchObject({ open: 1, overdue: 1 });
    expect(s.vendor).toMatchObject({ open: 1, overdue: 0 });
  });
  test('a same-day decision counts as 0 days in the average', () => {
    const s = slaStats([
      [e('1', '2026-12-07T02:00:00Z', { status: 'Passed' }), e('2', '2026-12-07T05:00:00Z', { kind: 'review', decision: 'approved' })],
      [e('3', '2026-12-07T02:00:00Z', { status: 'Passed' }), e('4', '2026-12-09T02:00:00Z', { kind: 'review', decision: 'approved' })],
    ], '2026-12-11T02:00:00Z', NO_HOLIDAYS);
    expect(s.internal.avgDays).toBe(1);
    expect(s.vendor.avgDays).toBe(0);
  });
});
