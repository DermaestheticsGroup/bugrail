import { test } from 'bun:test';
import assert from 'node:assert';
import { needsEvidence, statusTransitionRule } from '../lib/domain/status';


test('status transition rules', () => {
  // Dev flow: no note
  assert.deepStrictEqual({ ...statusTransitionRule('OPEN', 'IN_PROGRESS', false) }, { ok: true, needNote: false });
  assert.deepStrictEqual({ ...statusTransitionRule('IN_PROGRESS', 'RETEST', false) }, { ok: true, needNote: true }, 'say what to check');
  assert.deepStrictEqual({ ...statusTransitionRule('RETEST', 'OPEN', false) }, { ok: true, needNote: false });
  // Outside the dev flow: note required
  assert.deepStrictEqual({ ...statusTransitionRule('RETEST', 'CLOSED', false) }, { ok: true, needNote: true });
  assert.deepStrictEqual({ ...statusTransitionRule('OPEN', 'REJECTED', false) }, { ok: true, needNote: true });

  // QA: only from Retest to Open/Blocked/Resolved/Closed/Rejected, always with a note
  ['OPEN', 'BLOCKED', 'RESOLVED', 'CLOSED', 'REJECTED'].forEach(to =>
    assert.deepStrictEqual({ ...statusTransitionRule('RETEST', to, true) }, { ok: true, needNote: true }, to));
  assert.strictEqual(statusTransitionRule('RETEST', 'IN_PROGRESS', true).ok, false);
  assert.strictEqual(statusTransitionRule('OPEN', 'IN_PROGRESS', true).ok, false);
  assert.strictEqual(statusTransitionRule('CLOSED', 'OPEN', true).ok, false);

  // Evidence: closing always; handing over for retest; QA sending back or rejecting
  assert.deepStrictEqual([needsEvidence('RETEST', 'CLOSED', false), needsEvidence('OPEN', 'RETEST', false), needsEvidence('RETEST', 'OPEN', true), needsEvidence('RETEST', 'REJECTED', true)], [true, true, true, true]);
  assert.deepStrictEqual([needsEvidence('OPEN', 'IN_PROGRESS', false), needsEvidence('RETEST', 'OPEN', false), needsEvidence('RETEST', 'BLOCKED', true)], [false, false, false]);

});
