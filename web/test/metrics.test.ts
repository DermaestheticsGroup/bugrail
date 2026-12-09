import { describe, expect, test } from 'bun:test';
import { dailyStats, queueStats, sumDays, wibDay } from '../lib/domain/metrics';
import type { TcEvent } from '../lib/domain/review';

const e = (id: string, tc: string, at: string, over: Partial<TcEvent>): TcEvent => ({ id, testcase_id: tc, kind: 'run', at, email: 'x', ...over });

describe('wibDay', () => {
  test('00:30 WIB is that WIB day, not the previous UTC day', () => {
    expect(wibDay('2026-12-08T17:30:00Z')).toBe('2026-12-09');
    expect(wibDay('2026-12-08T16:59:59Z')).toBe('2026-12-08');
    expect(wibDay('nope')).toBe('');
  });
});

describe('dailyStats', () => {
  const ev = [
    e('1', 'a', '2026-12-01T02:00:00Z', { status: 'Passed' }),
    e('2', 'a', '2026-12-01T03:00:00Z', { status: 'Passed' }), // same case run twice: counts once
    e('3', 'a', '2026-12-01T04:00:00Z', { kind: 'review', decision: 'rejected', reason: 'result_wrong' }),
    e('4', 'a', '2026-12-03T04:00:00Z', { kind: 'review', decision: 'approved' }), // later decision keeps the earlier one
    e('5', 'b', '2026-12-02T18:00:00Z', { kind: 'review', decision: 'returned', reason: 'evidence_missing' }), // 01:00 WIB on the 3rd
    e('migrated:c:review', 'c', '2026-12-02T01:00:00Z', { kind: 'review', decision: 'approved' }),
  ];
  const d = dailyStats(ev, '2026-12-01', '2026-12-03');
  test('every day in range is present, even empty ones', () => expect(d.map((x) => x.day)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']));
  test('re-decisions count on the day they were made', () => {
    expect(d[0]).toMatchObject({ submitted: 1, rejected: 1, approved: 0 });
    expect(d[2]).toMatchObject({ approved: 1, returned: 1 });
  });
  test('migrated days are flagged approximate', () => expect(d.map((x) => x.migrated)).toEqual([false, true, false]));
  test('sumDays adds up', () => expect(sumDays(d)).toEqual({ submitted: 1, approved: 2, returned: 1, rejected: 1 }));
});

describe('queueStats', () => {
  test('cases without events are the vendor\'s; reasons count open returns', () => {
    const q = queueStats(['a', 'b', 'c'], [
      e('1', 'a', '2026-12-01T00:00:00Z', { status: 'Passed' }),
      e('2', 'b', '2026-12-01T00:00:00Z', { kind: 'review', decision: 'returned', reason: 'evidence_missing' }),
    ]);
    expect(q).toEqual({ vendor: 2, internal: 1, done: 0, total: 3, reasons: { evidence_missing: 1 } });
  });
});
