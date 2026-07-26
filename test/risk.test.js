import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countActiveOpenPositions, effectiveOpenPositionCount, isStaleOpenPosition,
  recordOpened, recordSettlement, sharedDailyPnl,
  updateDailyLossCircuit, updateLossStreakCircuit, walletDailyPnl
} from '../src/risk.js';
import { NVDA_RTH_LOCK_PROFILE } from '../src/strategies/nvda-rth-lock.js';

test('treats open positions past settlement grace as stale', () => {
  const now = Date.parse('2026-07-26T10:00:00Z');
  const stale = {
    status: 'open',
    timebucket: '2026-07-25T16:30:00Z'
  };
  const fresh = {
    status: 'open',
    timebucket: '2026-07-26T09:55:00Z'
  };
  assert.equal(isStaleOpenPosition(stale, now, 900), true);
  assert.equal(isStaleOpenPosition(fresh, now, 900), false);
  assert.equal(countActiveOpenPositions([stale, fresh], { now, staleSeconds: 900 }), 1);
});

test('does not let stale remote opens block max-open gate', () => {
  const now = Date.parse('2026-07-26T10:00:00Z');
  const state = {
    remoteOpenPositions: 0,
    positions: [{
      status: 'open',
      expiresAt: '2026-07-25T16:30:00Z',
      amount: 100,
      asset: 'nvda'
    }]
  };
  assert.equal(effectiveOpenPositionCount(state, { staleOpenPositionSeconds: 900 }, now), 0);
  assert.equal(effectiveOpenPositionCount({
    ...state,
    remoteOpenPositions: 1,
    positions: [{ status: 'open', expiresAt: now + 60_000 }]
  }, { staleOpenPositionSeconds: 900 }, now), 1);
});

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
  assert.equal(state.recoveryMode, true);
});

test('blocks a repeatedly losing range and clears recovery mode after a win', () => {
  const now = 10_000;
  const config = { rangeMaxConsecutiveLosses: 2, rangeLossCooldownSeconds: 7200 };
  const range = { lower: 64300, upper: 64400 };
  const state = { dailyPnl: 0, consecutiveLosses: 0, recoveryMode: true, positions: [
    { id: 'loss-1', asset: 'btc', range, amount: 100, status: 'open' },
    { id: 'loss-2', asset: 'btc', range, amount: 100, status: 'open' },
    { id: 'win-1', asset: 'btc', range, amount: 100, status: 'open' }
  ] };
  recordSettlement(state, 'loss-1', 0, config, now);
  recordSettlement(state, 'loss-2', 0, config, now);
  assert.equal(state.rangeLosses['btc:64300:64400'].blockedUntil, now + 7_200_000);
  recordSettlement(state, 'win-1', 150, config, now);
  assert.equal(state.recoveryMode, false);
  assert.equal(state.rangeLosses['btc:64300:64400'], undefined);
});

test('can cool down a range after the first loss', () => {
  const now = 20_000;
  const config = { rangeMaxConsecutiveLosses: 1, rangeLossCooldownSeconds: 7200 };
  const range = { lower: 203.5, upper: 204 };
  const state = { dailyPnl: 0, consecutiveLosses: 0, positions: [
    { id: 'loss-1', asset: 'nvda', range, amount: 100, status: 'open' }
  ] };
  recordSettlement(state, 'loss-1', 0, config, now);
  assert.equal(state.rangeLosses['nvda:203.5:204'].consecutiveLosses, 1);
  assert.equal(state.rangeLosses['nvda:203.5:204'].blockedUntil, now + 7_200_000);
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

test('keeps RTH lock PnL and streaks out of the shared closed-session circuits', () => {
  const now = 30_000;
  const state = {
    day: '2026-07-19',
    dailyPnl: 0,
    dailyStake: 0,
    consecutiveLosses: 0,
    lossStreakBlockedUntil: 0,
    availableBalance: 1000,
    processedRounds: {},
    profiles: {},
    positions: []
  };
  const config = {
    nvdaRthLockMaxConsecutiveLosses: 3,
    nvdaRthLockLossCooldownSeconds: 1800,
    nvdaRthLockMaxDailyLoss: 0,
    nvdaRthLockMaxDailyLossFraction: 0.05,
    rangeMaxConsecutiveLosses: 2,
    rangeLossCooldownSeconds: 7200
  };

  recordOpened(state, {
    roundId: 'rth-1', amount: 40, strategyProfile: NVDA_RTH_LOCK_PROFILE,
    range: { lower: 202, upper: 202.5 }, asset: 'nvda'
  }, { id: 'rth-1' });
  assert.equal(state.dailyStake, 0);
  assert.equal(state.profiles[NVDA_RTH_LOCK_PROFILE].dailyStake, 40);

  recordSettlement(state, 'rth-1', 0, config, now);
  assert.equal(state.dailyPnl, 0);
  assert.equal(state.consecutiveLosses, 0);
  assert.equal(state.profiles[NVDA_RTH_LOCK_PROFILE].dailyPnl, -40);
  assert.equal(state.profiles[NVDA_RTH_LOCK_PROFILE].consecutiveLosses, 1);

  // Wallet API total includes the RTH loss; shared circuit must strip it back out.
  assert.equal(sharedDailyPnl(state, -40), 0);
  assert.equal(sharedDailyPnl(state, null), 0);

  state.positions.push({
    id: 'closed-1', asset: 'nvda', status: 'open', amount: 100,
    strategyProfile: 'cell_survival', range: { lower: 203, upper: 203.5 }
  });
  recordSettlement(state, 'closed-1', 0, config, now);
  assert.equal(state.dailyPnl, -100);
  assert.equal(state.consecutiveLosses, 1);
  assert.equal(sharedDailyPnl(state, -140), -100);
});
