// Exit-receipt admission for recoveryEvidence: malformed receipts must reject
// with G_LOCAL_RESUME_INVALID, and a known failed/signalled invocation must
// return only null evidence, never a fabricated success.
import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryEvidence } from '../scripts/g-local-core-recovery.mjs';

const plan = {};
const mission = {};

const rejectsInvalid = (name, exit) => {
  test(name, async () => {
    await assert.rejects(
      () => recoveryEvidence(plan, mission, null, exit),
      error => {
        assert.equal(error.code, 'G_LOCAL_RESUME_INVALID');
        return true;
      },
    );
  });
};

// --- Untrustworthy exit receipts must never be admitted. ---

rejectsInvalid('rejects receipt with a null code and a null signal', { code: null, signal: null });
rejectsInvalid('rejects receipt with a missing code field', {});
rejectsInvalid('rejects receipt with exit code 0 alongside a SIGTERM signal', { code: 0, signal: 'SIGTERM' });
rejectsInvalid('rejects negative exit code -1', { code: -1, signal: null });
rejectsInvalid('rejects fractional exit code 1.5', { code: 1.5, signal: null });
rejectsInvalid('rejects string exit code "1"', { code: '1', signal: null });
rejectsInvalid('rejects NaN exit code', { code: NaN, signal: null });
rejectsInvalid('rejects Infinity exit code', { code: Infinity, signal: null });
rejectsInvalid('rejects exit code beyond safe integer range', { code: Number.MAX_SAFE_INTEGER + 1, signal: null });
rejectsInvalid('rejects null code paired with an empty signal', { code: null, signal: '' });
rejectsInvalid('rejects an undefined invocation receipt', undefined);

// --- Contradictory receipts: success claimed with no retained evidence. ---

test('successful exit code 0 without retained evidence rejects', async () => {
  await assert.rejects(
    () => recoveryEvidence(plan, mission, null, { code: 0, signal: null }),
    error => {
      assert.equal(error.code, 'G_LOCAL_RESUME_INVALID');
      return true;
    },
  );
});

// --- Known failures retain a signalled outcome with only null evidence. ---

const assertNullEvidence = async (exit) => {
  const result = await recoveryEvidence(plan, mission, null, exit);
  assert.deepEqual(result, { summary: null, summarySha256: null });
  assert.equal(result.summary, null);
  assert.equal(result.summarySha256, null);
  assert.equal(Object.hasOwn(result, 'fullSuccess'), false);
  assert.equal(Object.hasOwn(result, 'verdict'), false);
  assert.equal(Object.hasOwn(result, 'attemptOutcome'), false);
  return result;
};

test('known failing exit code 7 retains only null evidence', async () => {
  await assertNullEvidence({ code: 7, signal: null });
});

test('known failing exit code 7 with omitted signal retains only null evidence', async () => {
  await assertNullEvidence({ code: 7 });
});

test('known SIGTERM termination retains only the same null evidence object', async () => {
  const result = await assertNullEvidence({ code: null, signal: 'SIGTERM' });
  assert.deepEqual(result, { summary: null, summarySha256: null });
});

// --- A valid nonzero exit with a relative runRoot must reject path
// admission before any filesystem inspection occurs. ---

test('valid nonzero exit with a relative runRoot rejects path admission', async () => {
  await assert.rejects(
    () => recoveryEvidence(plan, mission, 'relative/runs/dir', { code: 7, signal: null }),
    error => {
      assert.equal(error.code, 'G_LOCAL_RESUME_INVALID');
      return true;
    },
  );
});
