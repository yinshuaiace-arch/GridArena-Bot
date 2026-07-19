import test from 'node:test';
import assert from 'node:assert/strict';
import { updateDailyLossCircuit, updateLossStreakCircuit, walletDailyPnl } from '../src/risk.js';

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

test('computes wallet-wide daily net PnL across BTC and NVDA', () => {
  const positions = [
    { asset: 'nvda', status: 'won', amount: 339.389, payout: 1307.279, createdAt: '2026-07-19T10:00:00Z' },
    { asset: 'btc', status: 'lost', amount: 340.068, payout: 0, createdAt: '2026-07-19T11:00:00Z' },
    { asset: 'btc', status: 'lost', amount: 50, payout: 0, createdAt: '2026-07-18T11:00:00Z' },
    { asset: 'nvda', status: 'open', amount: 100, payout: 0, createdAt: '2026-07-19T12:00:00Z' }
  ];
  assert.equal(walletDailyPnl(positions, new Date('2026-07-19T15:00:00Z')), 627.822);
});

test('returns null when the API has no dated settlements', () => {
  assert.equal(walletDailyPnl([{ status: 'won', amount: 10, payout: 20 }]), null);
});

test('turns a 30% wallet daily loss into a two-hour cooldown, not a day-long stop', () => {
  const now = 1_000_000;
  const state = { day: '2026-07-19', dailyLossBlockedUntil: 0, dailyLossTriggeredDay: '' };
  const config = { maxDailyLoss: 0, maxDailyLossFraction: 0.3, dailyLossCooldownSeconds: 7200 };
  const blocked = updateDailyLossCircuit(state, -300, 1000, config, now);
  assert.deepEqual(blocked, { blocked: true, changed: true, resumesAt: now + 7_200_000 });

  const resumed = updateDailyLossCircuit(state, -350, 1000, config, now + 7_200_001);
  assert.deepEqual(resumed, { blocked: false, changed: true, resumed: true });
  assert.deepEqual(updateDailyLossCircuit(state, -400, 1000, config, now + 7_200_002),
    { blocked: false, changed: false });
});

test('does not cool down a wallet that remains profitable after an asset loss', () => {
  const state = { day: '2026-07-19', dailyLossBlockedUntil: 0, dailyLossTriggeredDay: '' };
  const config = { maxDailyLoss: 0, maxDailyLossFraction: 0.3, dailyLossCooldownSeconds: 7200 };
  assert.deepEqual(updateDailyLossCircuit(state, 627.822, 1000, config), { blocked: false, changed: false });
});
