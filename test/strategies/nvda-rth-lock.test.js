import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSignal } from '../../src/strategies/index.js';
import {
  NVDA_RTH_LOCK_PROFILE, evaluateNvdaRthLock, parsePhaseList
} from '../../src/strategies/nvda-rth-lock.js';
import { recordSettlement } from '../../src/risk.js';

const lockConfig = {
  tradingEnabled: true,
  amount: 9.99,
  paperBankroll: 1000,
  minTradeAmount: 9.99,
  maxOpenPositions: 1,
  maxConsecutiveLosses: 2,
  processedRounds: {},
  nvdaSessionStrategy: true,
  nvdaRthLockEnabled: true,
  nvdaRthLockPhases: 'core',
  nvdaRthLockEntryMinSeconds: 10,
  nvdaRthLockEntryMaxSeconds: 55,
  nvdaRthLockMinMultiplier: 1.05,
  nvdaRthLockMaxMultiplier: 1.35,
  nvdaRthLockMinExpectedEdge: 0.05,
  nvdaRthLockMinCellEdgeFraction: 0.35,
  nvdaRthLockMaxSpread: 0.04,
  nvdaRthLockStabilitySeconds: 60,
  nvdaRthLockMinStabilitySamples: 4,
  nvdaRthLockProbabilityCeiling: 0.95,
  nvdaRthLockMinProbability: 0.88,
  nvdaRthLockDriftBuffer: 0.7,
  nvdaRthLockProbeAmount: 9.99,
  nvdaRthLockProbeMinProbability: 0.92,
  nvdaRthLockKellyScale: 0.10,
  nvdaRthLockMaxBankrollFraction: 0.03,
  nvdaRthLockMaxTradeAmount: 25,
  nvdaRthLockMaxOpenPositions: 1,
  nvdaRthLockMaxConsecutiveLosses: 2,
  nvdaRthLockLossCooldownSeconds: 1800,
  nvdaRthLockMaxDailyLoss: 0,
  nvdaRthLockMaxDailyLossFraction: 0.03,
  nvdaRthLockMaxDailyStake: 0,
  nvdaRthLockMaxDailyStakeFraction: 0.12,
  nvdaRthLockMaxSameRangeExposureFraction: 0.03
};

const baseState = () => ({
  dailyStake: 0,
  dailyPnl: 0,
  consecutiveLosses: 0,
  remoteOpenPositions: 0,
  processedRounds: {},
  positions: [],
  profiles: {},
  availableBalance: 1000
});

const centeredMarket = (overrides = {}) => {
  const timestamp = Date.now();
  return {
    asset: 'nvda',
    roundId: 'rth-lock-1',
    price: 202.25,
    gridWidth: 0.5,
    multiplier: 1.15,
    secondsToClose: 40,
    timestamp,
    sessionPhase: 'core',
    ...overrides
  };
};

const steadyPrices = (price = 202.25, count = 5) => {
  const timestamp = Date.now();
  return Array.from({ length: count }, (_, index) => ({
    timestamp: timestamp - (count - 1 - index) * 10000,
    price
  }));
};

test('parsePhaseList normalises comma separated phases', () => {
  assert.deepEqual(parsePhaseList(' core , Early '), ['core', 'early']);
  assert.deepEqual(parsePhaseList(''), []);
});

test('locks in a centered cell close to settlement', () => {
  const result = evaluateNvdaRthLock({
    market: centeredMarket(),
    prices: steadyPrices(),
    state: baseState(),
    config: lockConfig
  });
  assert.equal(result.ok, true);
  assert.equal(result.order.strategyProfile, NVDA_RTH_LOCK_PROFILE);
  assert.equal(result.order.signalType, 'nvda_rth_lock');
  assert.equal(result.order.sessionPhase, 'core');
  assert.ok(result.order.quotedMultiplier >= 1.05);
  assert.ok(result.order.amount >= lockConfig.minTradeAmount);
  assert.ok(result.order.amount <= lockConfig.nvdaRthLockMaxTradeAmount);
});

test('rejects entries outside the lock window, wrong phase and cell edges', () => {
  assert.equal(evaluateNvdaRthLock({
    market: centeredMarket({ secondsToClose: 200 }),
    prices: steadyPrices(),
    state: baseState(),
    config: lockConfig
  }).reason, 'rth_lock_outside_entry_window');

  assert.equal(evaluateNvdaRthLock({
    market: centeredMarket({ sessionPhase: 'opening' }),
    prices: steadyPrices(),
    state: baseState(),
    config: lockConfig
  }).reason, 'rth_lock_phase_excluded');

  assert.equal(evaluateNvdaRthLock({
    market: centeredMarket({ price: 202.03 }),
    prices: steadyPrices(202.03),
    state: baseState(),
    config: lockConfig
  }).reason, 'rth_lock_near_cell_edge');
});

test('rejects unstable prices and rich quotes near settlement', () => {
  const timestamp = Date.now();
  const jumpy = [
    { timestamp: timestamp - 45000, price: 202.10 },
    { timestamp: timestamp - 30000, price: 202.20 },
    { timestamp: timestamp - 15000, price: 202.35 },
    { timestamp, price: 202.40 }
  ];
  assert.equal(evaluateNvdaRthLock({
    market: centeredMarket(),
    prices: jumpy,
    state: baseState(),
    config: lockConfig
  }).reason, 'rth_lock_price_unstable');

  assert.equal(evaluateNvdaRthLock({
    market: centeredMarket({ multiplier: 3.5 }),
    prices: steadyPrices(),
    state: baseState(),
    config: lockConfig
  }).reason, 'rth_lock_multiplier_too_high');
});

test('caps concurrent lock positions on its own budget', () => {
  const state = baseState();
  state.positions.push({
    asset: 'nvda', status: 'open', amount: 20, strategyProfile: NVDA_RTH_LOCK_PROFILE,
    range: { lower: 210, upper: 210.5 }
  });
  assert.equal(evaluateNvdaRthLock({
    market: centeredMarket(),
    prices: steadyPrices(),
    state,
    config: lockConfig
  }).reason, 'rth_lock_open_position_exists');
});

test('cools down only the lock profile after its own loss streak', () => {
  const state = baseState();
  const now = Date.now();
  for (const roundId of ['a', 'b']) {
    state.positions.push({
      id: roundId, asset: 'nvda', status: 'open', amount: 20, payout: 0,
      strategyProfile: NVDA_RTH_LOCK_PROFILE, range: { lower: 300, upper: 300.5 }
    });
    recordSettlement(state, roundId, 0, lockConfig, now);
  }
  const stats = state.profiles[NVDA_RTH_LOCK_PROFILE];
  assert.ok(stats.blockedUntil > now);
  assert.equal(stats.dailyPnl, -40);
  // Closed-session counters are untouched by profile cooldowns.
  assert.equal(state.lossStreakBlockedUntil || 0, 0);
  assert.equal(state.dailyPnl, 0);
  assert.equal(state.consecutiveLosses, 0);

  assert.equal(evaluateNvdaRthLock({
    market: centeredMarket(),
    prices: steadyPrices(),
    state,
    config: lockConfig
  }).reason, 'rth_lock_cooldown');
});

test('keeps trading RTH while the shared closed-session daily-loss circuit is blocked', () => {
  const state = baseState();
  state.dailyLossBlockedUntil = Date.now() + 3_600_000;
  state.dailyPnl = -500;
  const market = centeredMarket();
  const prices = steadyPrices();
  const rth = evaluateSignal({ market, prices, state, config: lockConfig });
  assert.equal(rth.ok, true);
  assert.equal(rth.order.strategyProfile, NVDA_RTH_LOCK_PROFILE);

  const closed = evaluateSignal({
    market: { ...market, sessionPhase: 'closed', secondsToClose: 400, roundId: 'closed-blocked' },
    prices,
    state,
    config: {
      ...lockConfig,
      entryMinSeconds: 300,
      entryMaxSeconds: 600,
      nvdaClosedEntryMinSeconds: 300,
      nvdaClosedEntryMaxSeconds: 480,
      nvdaClosedMaxSpread: 0.035,
      nvdaClosedMinCellEdgeFraction: 0.15,
      nvdaClosedKellyMultiplier: 0.75,
      nvdaClosedEdgePremium: 0.08,
      minCellEdgeFraction: 0,
      minMultiplier: 1.25,
      minExpectedEdge: 0.06,
      probabilityCeiling: 0.75,
      dynamicPositionSizing: false,
      kellyScale: 0.25,
      maxBankrollFraction: 0.08,
      stabilitySeconds: 60,
      minStabilitySamples: 2,
      maxPriceChange: 0.05,
      maxRegimeVolatilityRatio: 0.9,
      maxTrendEfficiency: 0.85,
      maxForecastMoveFraction: 0.3,
      multiplierEdgePenalty: 0,
      multiplierVolatilityPenalty: 0,
      maxSameRangeExposure: 0,
      maxSameRangeExposureFraction: 0,
      maxDailyStake: 0
    }
  });
  assert.equal(closed.reason, 'daily_loss_cooldown');
});

test('routes RTH sessions to the lock profile only when enabled', () => {
  const market = centeredMarket();
  const prices = steadyPrices();
  const routed = evaluateSignal({ market, prices, state: baseState(), config: lockConfig });
  assert.equal(routed.ok, true);
  assert.equal(routed.order.strategyProfile, NVDA_RTH_LOCK_PROFILE);

  const disabled = evaluateSignal({
    market, prices, state: baseState(),
    config: { ...lockConfig, nvdaRthLockEnabled: false }
  });
  assert.equal(disabled.reason, 'nvda_rth_lock_disabled');
});

test('leaves the closed session on the existing cell-survival path', () => {
  const timestamp = Date.now();
  const market = {
    asset: 'nvda', roundId: 'closed-1', price: 202.25, gridWidth: 0.5, multiplier: 2,
    secondsToClose: 400, timestamp, sessionPhase: 'closed'
  };
  const prices = [
    { timestamp: timestamp - 50000, price: 202.25 },
    { timestamp, price: 202.25 }
  ];
  const closedConfig = {
    ...lockConfig,
    entryMinSeconds: 300,
    entryMaxSeconds: 600,
    nvdaClosedEntryMinSeconds: 300,
    nvdaClosedEntryMaxSeconds: 480,
    nvdaClosedMaxSpread: 0.035,
    nvdaClosedMinCellEdgeFraction: 0.15,
    nvdaClosedKellyMultiplier: 0.75,
    nvdaClosedEdgePremium: 0.08,
    minCellEdgeFraction: 0,
    minMultiplier: 1.25,
    minExpectedEdge: 0.06,
    probabilityCeiling: 0.75,
    dynamicPositionSizing: false,
    kellyScale: 0.25,
    maxBankrollFraction: 0.08,
    stabilitySeconds: 60,
    minStabilitySamples: 2,
    maxPriceChange: 0.05,
    maxRegimeVolatilityRatio: 0.9,
    maxTrendEfficiency: 0.85,
    maxForecastMoveFraction: 0.3,
    multiplierEdgePenalty: 0,
    multiplierVolatilityPenalty: 0,
    maxSameRangeExposure: 0,
    maxSameRangeExposureFraction: 0,
    maxDailyStake: 0
  };
  const result = evaluateSignal({ market, prices, state: baseState(), config: closedConfig });
  assert.equal(result.ok, true);
  assert.equal(result.order.strategyProfile, 'cell_survival');
  assert.equal(result.order.signalType, 'cell_survival');
});
