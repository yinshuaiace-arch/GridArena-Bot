import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSignal } from '../../src/strategies/index.js';
import {
  BTC_SETTLEMENT_LOCK_PROFILE, evaluateBtcSettlementLock, inBtcSettlementLockWindow
} from '../../src/strategies/btc-settlement-lock.js';
import { recordSettlement } from '../../src/risk.js';

const lockConfig = {
  tradingEnabled: true,
  amount: 9.99,
  paperBankroll: 1000,
  minTradeAmount: 9.99,
  maxOpenPositions: 1,
  maxConsecutiveLosses: 2,
  btcStrategy: 'vol_contraction_v2',
  btcEntryMinSeconds: 240,
  btcEntryMaxSeconds: 480,
  btcSettlementLockEnabled: true,
  btcSettlementLockEntryMinSeconds: 20,
  btcSettlementLockEntryMaxSeconds: 50,
  btcSettlementLockMinMultiplier: 1.05,
  btcSettlementLockMaxMultiplier: 1.35,
  btcSettlementLockMinExpectedEdge: 0.05,
  btcSettlementLockMinCellEdgeFraction: 0.35,
  btcSettlementLockMaxSpread: 25,
  btcSettlementLockStabilitySeconds: 60,
  btcSettlementLockMinStabilitySamples: 4,
  btcSettlementLockProbabilityCeiling: 0.95,
  btcSettlementLockMinProbability: 0.88,
  btcSettlementLockDriftBuffer: 0.7,
  btcSettlementLockProbeAmount: 9.99,
  btcSettlementLockProbeMinProbability: 0.92,
  btcSettlementLockKellyScale: 0.08,
  btcSettlementLockMaxBankrollFraction: 0.02,
  btcSettlementLockMaxTradeAmount: 25,
  btcSettlementLockMaxOpenPositions: 1,
  btcSettlementLockMaxConsecutiveLosses: 2,
  btcSettlementLockLossCooldownSeconds: 1800,
  btcSettlementLockMaxDailyLoss: 0,
  btcSettlementLockMaxDailyLossFraction: 0.03,
  btcSettlementLockMaxDailyStake: 0,
  btcSettlementLockMaxDailyStakeFraction: 0.1,
  btcSettlementLockMaxSameRangeExposureFraction: 0.02,
  btcSettlementLockUtcHourBlacklist: '',
  btcSettlementLockUtcHourWhitelist: '',
  // primary fields unused by lock but required if fallthrough
  btcMinMultiplier: 1.8,
  btcMinExpectedEdge: 0.12,
  btcProbabilityCeiling: 0.65,
  btcMaxContractionSpread: 50,
  btcMinPriorSpread: 60,
  btcContractionRatio: 1.25,
  btcMaxContractionDrift: 25,
  btcMinCellEdgeFraction: 0.2,
  btcUtcHourBlacklist: '13,14,15',
  btcContractionWindowSeconds: 180,
  btcPriorWindowSeconds: 180,
  btcMinContractionSamples: 4,
  multiplierEdgePenalty: 0,
  multiplierVolatilityPenalty: 0,
  maxSameRangeExposure: 0,
  maxSameRangeExposureFraction: 0,
  maxDailyStake: 0,
  maxDailyStakeFraction: 0,
  dynamicPositionSizing: true,
  kellyScale: 0.1,
  btcKellyScale: 0.1,
  maxBankrollFraction: 0.05,
  btcMaxBankrollFraction: 0.05,
  btcMaxTradeAmount: 50,
  stabilitySeconds: 60,
  minStabilitySamples: 3,
  maxPriceChange: 50
};

const baseState = () => ({
  day: '2026-07-25',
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
    asset: 'btc',
    roundId: 'btc-lock-1',
    price: 64550,
    gridWidth: 100,
    multiplier: 1.15,
    secondsToClose: 40,
    timestamp,
    ...overrides
  };
};

const steadyPrices = (price = 64550, count = 5) => {
  const timestamp = Date.now();
  return Array.from({ length: count }, (_, index) => ({
    timestamp: timestamp - (count - 1 - index) * 10000,
    price
  }));
};

test('detects the settlement-lock window without overlapping the primary entry band', () => {
  assert.equal(inBtcSettlementLockWindow({ secondsToClose: 40 }, lockConfig), true);
  assert.equal(inBtcSettlementLockWindow({ secondsToClose: 300 }, lockConfig), false);
  assert.ok(lockConfig.btcSettlementLockEntryMaxSeconds < lockConfig.btcEntryMinSeconds);
});

test('locks in a centered BTC cell close to settlement', () => {
  const result = evaluateBtcSettlementLock({
    market: centeredMarket(),
    prices: steadyPrices(),
    state: baseState(),
    config: lockConfig
  });
  assert.equal(result.ok, true);
  assert.equal(result.order.strategyProfile, BTC_SETTLEMENT_LOCK_PROFILE);
  assert.equal(result.order.signalType, 'btc_settlement_lock');
  assert.ok(result.order.amount >= lockConfig.minTradeAmount);
  assert.ok(result.order.amount <= lockConfig.btcSettlementLockMaxTradeAmount);
});

test('rejects outside window, cell edges and rich quotes', () => {
  assert.equal(evaluateBtcSettlementLock({
    market: centeredMarket({ secondsToClose: 200 }),
    prices: steadyPrices(),
    state: baseState(),
    config: lockConfig
  }).reason, 'btc_lock_outside_entry_window');

  assert.equal(evaluateBtcSettlementLock({
    market: centeredMarket({ price: 64505 }),
    prices: steadyPrices(64505),
    state: baseState(),
    config: lockConfig
  }).reason, 'btc_lock_near_cell_edge');

  assert.equal(evaluateBtcSettlementLock({
    market: centeredMarket({ multiplier: 2.2 }),
    prices: steadyPrices(),
    state: baseState(),
    config: lockConfig
  }).reason, 'btc_lock_multiplier_too_high');
});

test('does not stack on top of an open primary BTC position', () => {
  const state = baseState();
  state.positions.push({
    asset: 'btc', status: 'open', amount: 20,
    strategyProfile: 'btc_vol_contraction_v2',
    range: { lower: 64000, upper: 64100 }
  });
  assert.equal(evaluateBtcSettlementLock({
    market: centeredMarket(),
    prices: steadyPrices(),
    state,
    config: lockConfig
  }).reason, 'btc_lock_main_position_open');
});

test('routes late BTC clocks to settlement-lock and mid clocks to vol-contraction', () => {
  const prices = steadyPrices();
  const late = evaluateSignal({
    market: centeredMarket({ secondsToClose: 40 }),
    prices,
    state: baseState(),
    config: lockConfig
  });
  assert.equal(late.ok, true);
  assert.equal(late.order.strategyProfile, BTC_SETTLEMENT_LOCK_PROFILE);

  const mid = evaluateSignal({
    market: centeredMarket({
      roundId: 'btc-mid',
      secondsToClose: 300,
      // Force vol-contraction reject for clarity (insufficient contraction history),
      // proving we did NOT enter settlement-lock.
    }),
    prices: [{ timestamp: Date.now() - 1000, price: 64550 }, { timestamp: Date.now(), price: 64550 }],
    state: baseState(),
    config: lockConfig
  });
  assert.notEqual(mid.order?.strategyProfile, BTC_SETTLEMENT_LOCK_PROFILE);
  assert.ok(mid.reason);
});

test('keeps trading settlement-lock while shared closed circuits are blocked', () => {
  const state = baseState();
  state.dailyLossBlockedUntil = Date.now() + 3_600_000;
  const result = evaluateSignal({
    market: centeredMarket(),
    prices: steadyPrices(),
    state,
    config: lockConfig
  });
  assert.equal(result.ok, true);
  assert.equal(result.order.strategyProfile, BTC_SETTLEMENT_LOCK_PROFILE);
});

test('cools down only the settlement-lock profile after its own loss streak', () => {
  const state = baseState();
  const now = Date.now();
  for (const id of ['a', 'b']) {
    state.positions.push({
      id, asset: 'btc', status: 'open', amount: 20,
      strategyProfile: BTC_SETTLEMENT_LOCK_PROFILE,
      range: { lower: 65000, upper: 65100 }
    });
    recordSettlement(state, id, 0, lockConfig, now);
  }
  assert.equal(state.dailyPnl, 0);
  assert.equal(state.consecutiveLosses, 0);
  assert.ok(state.profiles[BTC_SETTLEMENT_LOCK_PROFILE].blockedUntil > now);
  assert.equal(evaluateBtcSettlementLock({
    market: centeredMarket(),
    prices: steadyPrices(),
    state,
    config: lockConfig
  }).reason, 'btc_lock_cooldown');
});

test('leaves primary vol-contraction untouched when settlement-lock is disabled', () => {
  const result = evaluateSignal({
    market: centeredMarket({ secondsToClose: 40 }),
    prices: steadyPrices(),
    state: baseState(),
    config: { ...lockConfig, btcSettlementLockEnabled: false }
  });
  // Disabled lock falls through to primary, which rejects this late window.
  assert.notEqual(result.order?.strategyProfile, BTC_SETTLEMENT_LOCK_PROFILE);
});

test('dry-run shadows lock decisions without opening', () => {
  const result = evaluateSignal({
    market: centeredMarket({ secondsToClose: 40 }),
    prices: steadyPrices(),
    state: baseState(),
    config: {
      ...lockConfig,
      btcSettlementLockEnabled: false,
      btcSettlementLockDryRun: true
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'btc_lock_dry_run_would_enter');
  assert.equal(result.shadow.ok, true);
  assert.equal(result.shadow.order.strategyProfile, BTC_SETTLEMENT_LOCK_PROFILE);
});
