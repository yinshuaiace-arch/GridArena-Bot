import test from 'node:test';
import assert from 'node:assert/strict';
import { recordSettlement, updateLossStreakCircuit } from '../src/risk.js';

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

test('records platform hit separately from economic profit', () => {
  const state = {
    positions: [{ id: 'p1', amount: 10, status: 'open' }],
    dailyPnl: 0,
    consecutiveLosses: 0,
    lossStreakBlockedUntil: 0
  };
  assert.equal(recordSettlement(state, 'p1', 7, 'won'), true);
  assert.equal(state.positions[0].hit, true);
  assert.equal(state.positions[0].status, 'lost');
  assert.equal(state.positions[0].pnl, -3);
});
