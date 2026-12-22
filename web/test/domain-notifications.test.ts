import { test } from 'bun:test';
import assert from 'node:assert';
import { NotifCalc } from '../lib/domain/notifications';

test('NotifCalc: bug events, involvement, permissions, test case reminders', () => {
  const texts = (r: ReturnType<typeof NotifCalc.build>) => r.events.map(e => e.text);

  const bugs = [{
    id: 'BUG-1', title: 'Gagal bayar', tester: 'qa@x.com', assignee: 'dev@x.com', fileId: 'F1',
    reportDate: '2026-01-01T00:00:00Z',
    assignments: [{ at: '2026-01-01T00:00:10Z', to: 'dev@x.com', by: 'qa@x.com' }],
    activity: [
      { at: '2026-01-02T00:00:00Z', from: 'OPEN', to: 'IN_PROGRESS', email: 'dev@x.com', note: 'mulai' },
      { at: '2026-01-03T00:00:00Z', from: 'IN_PROGRESS', to: 'CLOSED', email: 'dev@x.com', note: 'fixed' }
    ]
  }, {
    id: 'BUG-2', title: 'Orang lain', tester: 'other@x.com', assignee: 'other2@x.com',
    activity: [{ at: '2026-01-02T00:00:00Z', from: 'OPEN', to: 'CLOSED', email: 'other2@x.com' }]
  }];

  // Creator gets the status changes made by others, never BUG-2 (not involved)
  const qa = NotifCalc.build({ bugs, me: 'QA@x.com' });
  assert.strictEqual(qa.events.length, 2);
  assert.ok(texts(qa)[0].includes('ditandai sebagai CLOSED oleh dev'), 'newest first + fixed label');
  assert.strictEqual(qa.events[0].target.fileId, 'F1');

  // Assignee gets "new bug assigned", but not their own status changes
  const dev = NotifCalc.build({ bugs, me: 'dev@x.com' });
  assert.strictEqual(dev.events.length, 1);
  assert.ok(texts(dev)[0].startsWith('Bug BUG-1 baru telah dilaporkan dan ditugaskan kepada Anda oleh qa'));

  // Uninvolved user: nothing; no user: nothing
  assert.strictEqual(NotifCalc.build({ bugs, me: 'nobody@x.com' }).events.length, 0);
  assert.strictEqual(NotifCalc.build({ bugs, me: '' }).events.length, 0);
  assert.strictEqual(NotifCalc.build({ bugs, me: 'qa@x.com', canBug: false }).events.length, 0, 'respects bugreport_read');

  // Test cases: per-file reminder for the creator/uploader only
  const testcases = [
    { id: 'TC-1', status: 'Open', createdBy: 'dev@x.com', fileId: 'F1' },
    { id: 'TC-2', status: 'Open', createdBy: 'DEV@x.com', fileId: 'F1' },
    { id: 'TC-3', status: 'Open', createdBy: 'dev@x.com', fileId: 'F2' },
    { id: 'TC-4', status: 'Passed', createdBy: 'dev@x.com', fileId: 'F1' },  // already run: no reminder
    { id: 'TC-5', status: 'Open', createdBy: 'qa@x.com', fileId: 'F1' }       // someone else's
  ];
  const devTc = NotifCalc.build({ testcases, me: 'dev@x.com' });
  assert.strictEqual(devTc.events.length, 0, 'no test case events, reminders only');
  assert.strictEqual(JSON.stringify(devTc.reminders.map(({ fileId, count }) => ({ fileId, count }))), JSON.stringify([{ fileId: 'F1', count: 2 }, { fileId: 'F2', count: 1 }]));
  assert.strictEqual(NotifCalc.build({ testcases, me: 'qa@x.com' }).reminders.length, 1);
  assert.strictEqual(NotifCalc.build({ testcases, me: 'dev@x.com', canTc: false }).reminders.length, 0);

  // A reminder is dated today 00:00 WIB (or its newest item), so it is new once a day
  const now = Date.parse('2026-03-05T03:00:00Z'); // 10:00 WIB
  assert.strictEqual(NotifCalc.build({ testcases, me: 'dev@x.com', now }).reminders[0].at, '2026-03-04T17:00:00.000Z');

  // Past the due time; and the review result goes to whoever ran the test case
  const late = NotifCalc.build({ bugs: [{ ...bugs[1], tester: 'qa@x.com', activity: [] }], me: 'qa@x.com', overdueAt: () => '2026-01-05T00:00:00.000Z' });
  assert.deepStrictEqual(late.events.map(e => [e.head, e.at]), [['Bug Lewat SLA', '2026-01-05T00:00:00.000Z']]);
  const decided = [{ id: 'TC-9', code: 'LOG-0009', status: 'Passed', fileId: 'F1', executedBy: 'dev@x.com', approval: { result: 'returned', by: 'qa@x.com', at: '2026-01-06T00:00:00Z', note: 'evidence kurang' } }];
  const [d] = NotifCalc.build({ testcases: decided, me: 'dev@x.com' }).events;
  assert.deepStrictEqual([d.head, d.target.type, d.reject, d.note], ['Test Case Dikembalikan', 'testcase', true, 'evidence kurang']);
  assert.strictEqual(NotifCalc.build({ testcases: decided, me: 'dev@x.com', approvalOn: () => false }).events.length, 0, 'review off in that workspace');

});
