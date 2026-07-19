import test from 'node:test';
import assert from 'node:assert/strict';
import { updateLossStreakCircuit } from '../src/risk.js';

test('starts a persistent cooldown when the loss streak limit is reached', () => {
  const now = 1_000_000;
  const state = { consecutiveLosses: 5, lossStreakBlockedUntil: 0 };
  const result = updateLossStreakCircuit(state, { maxConsecutiveLosses: 5, lossStreakCooldownSeconds: 7200 }, now);
  assert.deepEqual(result, { blocked: true, changed: true, resumesAt: now + 7_200_000 });
  assert.equal(state.lossStreakBlockedUntil, now + 7_200_000);
});

test('automatically resets the streak after cooldown expiry', () => {
  const now = 9_000_000;
  const state = { consecutiveLosses: 5, lossStreakBlockedUntil: now - 1 };
  const result = updateLossStreakCircuit(state, { maxConsecutiveLosses: 5, lossStreakCooldownSeconds: 7200 }, now);
  assert.deepEqual(result, { blocked: false, changed: true, resumed: true });
  assert.equal(state.consecutiveLosses, 0);
  assert.equal(state.lossStreakBlockedUntil, 0);
});
