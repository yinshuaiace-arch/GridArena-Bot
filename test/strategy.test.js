import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calibrateHitProbability, cellMetrics, estimateHitProbability, evaluateSignal, priceRange,
  selectBestEvaluatedSignal
} from '../src/strategy.js';

const config = {
  amount: 9.99, minMultiplier: 1.15, entryMinSeconds: 45, entryMaxSeconds: 180,
  maxDailyStake: 100, maxDailyLoss: 30, maxConsecutiveLosses: 2,
  maxOpenPositions: 1,
  requireMarketClosed: false, minCellEdgeFraction: 0,
  multiplierEdgePenalty: 0, multiplierVolatilityPenalty: 0, maxSameRangeExposure: 0,
  stabilitySeconds: 60, maxPriceChange: 0.05
};
const state = { dailyStake: 0, dailyPnl: 0, consecutiveLosses: 0, remoteOpenPositions: 0, processedRounds: {}, positions: [] };

test('maps NVDA price into a half-dollar range', () => {
  assert.deepEqual(priceRange(202.06), { lower: 202, upper: 202.5 });
  assert.deepEqual(priceRange(201.99), { lower: 201.5, upper: 202 });
});

test('measures distance from the selected cell edge', () => {
  assert.equal(cellMetrics(202.25, 0.5).edgeFraction, 0.5);
  assert.ok(Math.abs(cellMetrics(202.05, 0.5).edgeFraction - 0.1) < 1e-9);
});

test('opens only for stable price in the entry window', () => {
  const timestamp = Date.now();
  const market = { asset: 'nvda', roundId: 'r1', price: 202.06, multiplier: 1.54, secondsToClose: 90, timestamp, closeTimestamp: timestamp + 90000 };
  const prices = [{ timestamp: timestamp - 55000, price: 202.05 }, { timestamp, price: 202.06 }];
  const result = evaluateSignal({ market, prices, state, config });
  assert.equal(result.ok, true);
  assert.deepEqual(result.order.range, { lower: 202, upper: 202.5 });
});

test('rejects unstable prices and repeated rounds', () => {
  const timestamp = Date.now();
  const market = { asset: 'nvda', roundId: 'r1', price: 202.06, multiplier: 1.54, secondsToClose: 90, timestamp };
  const prices = [{ timestamp: timestamp - 50000, price: 201.9 }, { timestamp, price: 202.06 }];
  assert.equal(evaluateSignal({ market, prices, state, config }).reason, 'price_unstable');
  assert.equal(evaluateSignal({ market, prices, state: { ...state, processedRounds: { r1: 'tx' } }, config }).reason, 'round_already_processed');
});

test('allows another round below the configured open-position limit', () => {
  const timestamp = Date.now();
  const market = { asset: 'nvda', roundId: 'r2', price: 202.06, multiplier: 1.54, secondsToClose: 150, timestamp };
  const prices = [{ timestamp: timestamp - 50000, price: 202.05 }, { timestamp, price: 202.06 }];
  const oneOpen = { ...state, remoteOpenPositions: 1 };
  assert.equal(evaluateSignal({ market, prices, state: oneOpen, config: { ...config, maxOpenPositions: 2 } }).ok, true);
  assert.equal(evaluateSignal({ market, prices, state: oneOpen, config }).reason, 'open_position_exists');
});

test('zero daily stake limit allows unlimited cumulative stake', () => {
  const timestamp = Date.now();
  const market = { asset: 'nvda', roundId: 'r3', price: 202.06, multiplier: 1.54, secondsToClose: 150, timestamp };
  const prices = [{ timestamp: timestamp - 50000, price: 202.05 }, { timestamp, price: 202.06 }];
  const highStake = { ...state, dailyStake: 100000 };
  assert.equal(evaluateSignal({ market, prices, state: highStake, config: { ...config, maxDailyStake: 0 } }).ok, true);
  assert.equal(evaluateSignal({ market, prices, state: highStake, config }).reason, 'daily_stake_limit');
});

test('requires a closed market and rejects only the configured edge band', () => {
  const timestamp = Date.now();
  const prices = [{ timestamp: timestamp - 50000, price: 202.25 }, { timestamp, price: 202.25 }];
  const market = { asset: 'nvda', roundId: 'r4', price: 202.25, multiplier: 1.2, secondsToClose: 150, timestamp, marketClosed: false };
  const closedConfig = { ...config, requireMarketClosed: true, minCellEdgeFraction: 0.1 };
  assert.equal(evaluateSignal({ market, prices, state, config: closedConfig }).reason, 'market_open');
  assert.equal(evaluateSignal({ market: { ...market, marketClosed: true }, prices, state, config: closedConfig }).ok, true);
  assert.equal(evaluateSignal({ market: { ...market, marketClosed: true, price: 202.01 }, prices, state, config: closedConfig }).reason, 'price_near_cell_edge');
});

test('raises minimum multiplier near an edge and caps same-range exposure', () => {
  const timestamp = Date.now();
  const market = { asset: 'nvda', roundId: 'r5', price: 202.1, multiplier: 1.16, secondsToClose: 150, timestamp, marketClosed: true, gridWidth: 0.5 };
  const prices = [{ timestamp: timestamp - 50000, price: 202.1 }, { timestamp, price: 202.1 }];
  const dynamicConfig = { ...config, minMultiplier: 1.12, multiplierEdgePenalty: 0.08, minCellEdgeFraction: 0.1 };
  assert.equal(evaluateSignal({ market, prices, state, config: dynamicConfig }).reason, 'multiplier_too_low');
  const exposedState = { ...state, positions: [
    { asset: 'nvda', status: 'open', amount: 9.99, range: { lower: 202, upper: 202.5 } },
    { asset: 'nvda', status: 'open', amount: 9.99, range: { lower: 202, upper: 202.5 } }
  ] };
  assert.equal(evaluateSignal({ market: { ...market, multiplier: 2 }, prices, state: exposedState,
    config: { ...dynamicConfig, maxOpenPositions: 3, maxSameRangeExposure: 19.98 } }).reason, 'same_range_exposure_limit');
});

test('rejects a quote calculated for a different amount', () => {
  const timestamp = Date.now();
  const market = {
    asset: 'nvda', roundId: 'r6', price: 202.25, multiplier: 2, quotedAmount: 9.99,
    secondsToClose: 90, timestamp, gridWidth: 0.5
  };
  const prices = [{ timestamp: timestamp - 50000, price: 202.25 }, { timestamp, price: 202.25 }];
  assert.equal(evaluateSignal({
    market, prices, state, config: { ...config, amount: 20 }
  }).reason, 'quote_amount_mismatch');
});

test('ranks actual odds by probability-adjusted expected return', () => {
  const timestamp = Date.now();
  const prices = [
    { timestamp: timestamp - 10000, price: 202.2 },
    { timestamp, price: 202.25 }
  ];
  const shortMarket = {
    asset: 'nvda', roundId: 'short', price: 202.25, multiplier: 1.4, quotedAmount: 9.99,
    secondsToClose: 60, timestamp, gridWidth: 0.5
  };
  const longMarket = {
    ...shortMarket, roundId: 'long', multiplier: 1.8, secondsToClose: 600
  };
  const shortProbability = estimateHitProbability({ market: shortMarket, prices });
  const longProbability = estimateHitProbability({ market: longMarket, prices });
  assert.ok(shortProbability > longProbability);

  const scoringConfig = {
    ...config, entryMaxSeconds: 1000, minMultiplier: 1.1,
    minExpectedReturn: -1, minHitProbability: 0, forecastVolatilityFloorFraction: 0.02,
    maxPriceChange: 1
  };
  const evaluated = [shortMarket, longMarket].map(market => ({
    market, decision: evaluateSignal({ market, prices, state, config: scoringConfig })
  }));
  assert.equal(selectBestEvaluatedSignal(evaluated).market.roundId, 'short');
});

test('assigns lower probability to an adjacent price cell', () => {
  const timestamp = Date.now();
  const prices = [{ timestamp: timestamp - 10000, price: 202.24 }, { timestamp, price: 202.25 }];
  const current = {
    price: 202.25, range: { lower: 202, upper: 202.5 }, gridWidth: 0.5, secondsToClose: 60
  };
  const adjacent = {
    ...current, range: { lower: 202.5, upper: 203 }
  };
  assert.ok(estimateHitProbability({ market: current, prices })
    > estimateHitProbability({ market: adjacent, prices }));
});

test('selects the amount with the highest expected dollar profit', () => {
  const timestamp = Date.now();
  const prices = [{ timestamp: timestamp - 50000, price: 202.25 }, { timestamp, price: 202.25 }];
  const markets = [
    { amount: 10, payout: 20 },
    { amount: 20, payout: 35 },
    { amount: 100, payout: 110 }
  ].map(({ amount, payout }) => ({
    asset: 'nvda', roundId: 'amount-choice', price: 202.25, multiplier: payout / amount,
    quotedAmount: amount, quotedPayout: payout, secondsToClose: 90, timestamp, gridWidth: 0.5
  }));
  const sizingConfig = {
    ...config, amount: 100, candidateAmounts: [10, 20, 100], minExpectedReturn: -1,
    maxDailyStake: 0
  };
  const evaluated = markets.map(market => ({
    market, decision: evaluateSignal({ market, prices, state, config: sizingConfig })
  }));
  assert.equal(selectBestEvaluatedSignal(evaluated).decision.order.amount, 20);
});

test('calibrates model probability from settled outcomes with a prior', () => {
  const calibrationState = {
    positions: [true, true, true, false].map(hit => ({
      status: hit ? 'won' : 'lost', hit, rawHitProbability: 0.7
    }))
  };
  const result = calibrateHitProbability({
    rawProbability: 0.7,
    state: calibrationState,
    config: { calibrationPriorStrength: 2, calibrationBinWidth: 0.1 }
  });
  assert.equal(result.sampleSize, 4);
  assert.ok(Math.abs(result.probability - (4.4 / 6)) < 1e-12);
});
