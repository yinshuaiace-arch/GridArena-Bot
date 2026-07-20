import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cellMetrics, classifyRegime, evaluateSignal, fullKellyFraction, priceRange, quoteMultiplier
} from '../src/strategy.js';

const config = {
  amount: 9.99, minMultiplier: 1.15, entryMinSeconds: 45, entryMaxSeconds: 180,
  dynamicPositionSizing: false, paperBankroll: 1000, minTradeAmount: 9.99,
  kellyScale: 0.25, maxBankrollFraction: 0.15, minExpectedEdge: 0, probabilityCeiling: 0.88,
  maxDailyStake: 100, maxDailyLoss: 30, maxConsecutiveLosses: 2,
  maxDailyStakeFraction: 0, maxDailyLossFraction: 0,
  maxOpenPositions: 1,
  requireMarketClosed: false, minCellEdgeFraction: 0,
  multiplierEdgePenalty: 0, multiplierVolatilityPenalty: 0,
  maxSameRangeExposure: 0, maxSameRangeExposureFraction: 0,
  stabilitySeconds: 60, minStabilitySamples: 2, maxPriceChange: 0.05,
  maxRegimeVolatilityRatio: 1, maxTrendEfficiency: 1, maxForecastMoveFraction: 1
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

test('waits for the configured number of stability samples', () => {
  const timestamp = Date.now();
  const market = { asset: 'btc', roundId: 'btc-samples', price: 64550, gridWidth: 100, multiplier: 2,
    secondsToClose: 90, timestamp };
  const prices = [
    { timestamp: timestamp - 30000, price: 64548 },
    { timestamp: timestamp - 20000, price: 64550 },
    { timestamp: timestamp - 10000, price: 64549 },
    { timestamp, price: 64550 }
  ];
  const btcConfig = { ...config, btcStrategy: 'legacy', minStabilitySamples: 5, maxPriceChange: 15 };
  assert.equal(evaluateSignal({ market, prices, state, config: btcConfig }).reason, 'insufficient_price_history');
  assert.equal(evaluateSignal({ market, prices: [{ timestamp: timestamp - 40000, price: 64550 }, ...prices],
    state, config: btcConfig }).ok, true);
});

test('caps a high-edge BTC trade at the asset-specific bankroll limit', () => {
  const timestamp = Date.now();
  const market = { asset: 'btc', roundId: 'btc-kelly', price: 64550, gridWidth: 100, multiplier: 2,
    secondsToClose: 90, timestamp };
  const prices = Array.from({ length: 5 }, (_, index) => ({
    timestamp: timestamp - (4 - index) * 10000, price: 64550
  }));
  const aggressiveConfig = {
    ...config, btcStrategy: 'legacy', dynamicPositionSizing: true, minStabilitySamples: 5, maxPriceChange: 15,
    minExpectedEdge: 0.05, minMultiplier: 1.2, kellyScale: 0.33, maxBankrollFraction: 0.2,
    maxDailyStake: 0, maxDailyStakeFraction: 0, maxDailyLoss: 0, maxDailyLossFraction: 0.3,
    maxSameRangeExposure: 0,
    maxSameRangeExposureFraction: 0.3, maxRegimeVolatilityRatio: 0.9,
    maxTrendEfficiency: 0.85, maxForecastMoveFraction: 0.3
  };
  const result = evaluateSignal({ market, prices, state: { ...state, availableBalance: 1000 }, config: aggressiveConfig });
  assert.equal(result.ok, true);
  assert.equal(result.order.amount, 120);
  assert.equal(result.order.survivalProbability, 0.88);
  assert.equal(result.order.expectedEdge, 0.76);
});

test('rejects low expected value even when the minimum multiplier passes', () => {
  const timestamp = Date.now();
  const market = { asset: 'btc', roundId: 'btc-low-ev', price: 64550, gridWidth: 100, multiplier: 1.1,
    secondsToClose: 90, timestamp };
  const prices = [{ timestamp: timestamp - 50000, price: 64550 }, { timestamp, price: 64550 }];
  const evConfig = { ...config, btcStrategy: 'legacy', minMultiplier: 1, minExpectedEdge: 0.05, maxPriceChange: 15 };
  assert.equal(evaluateSignal({ market, prices, state, config: evConfig }).reason, 'expected_edge_too_low');
});

test('filters a strong BTC trend moving away from the current cell center', () => {
  const timestamp = Date.now();
  const prices = [64560, 64565, 64570, 64575, 64580].map((price, index) => ({
    timestamp: timestamp - (4 - index) * 10000, price
  }));
  const market = { asset: 'btc', roundId: 'btc-trend', price: 64580, gridWidth: 100, multiplier: 2,
    secondsToClose: 90, timestamp };
  const regimeConfig = { ...config, btcStrategy: 'legacy', minStabilitySamples: 5, maxPriceChange: 100,
    maxRegimeVolatilityRatio: 0.9, maxTrendEfficiency: 0.85, maxForecastMoveFraction: 0.3 };
  assert.equal(classifyRegime(prices, market, regimeConfig).type, 'trending');
  assert.equal(evaluateSignal({ market, prices, state, config: regimeConfig }).reason, 'trending_away_from_cell');
});

test('uses the standard Kelly formula before applying the configured scale', () => {
  assert.ok(Math.abs(fullKellyFraction(0.7, 1.6) - 0.2) < 1e-9);
  assert.equal(fullKellyFraction(0.5, 1.5), 0);
});

test('re-quotes larger Kelly positions against grid liquidity', () => {
  const market = { multiplier: 2, quote: { cellWeight: 100, columnAmount: 200, curve: 1 } };
  assert.ok(quoteMultiplier(market, 150) < quoteMultiplier(market, 9.99));
});

test('enforces the tighter BTC same-range exposure budget', () => {
  const timestamp = Date.now();
  const market = { asset: 'btc', roundId: 'btc-range-budget', price: 64550, gridWidth: 100, multiplier: 2,
    secondsToClose: 90, timestamp };
  const prices = Array.from({ length: 5 }, (_, index) => ({
    timestamp: timestamp - (4 - index) * 10000, price: 64550
  }));
  const budgetConfig = {
    ...config, btcStrategy: 'legacy', dynamicPositionSizing: true, minStabilitySamples: 5, maxPriceChange: 15,
    minExpectedEdge: 0.05, minMultiplier: 1.2, maxOpenPositions: 2,
    maxDailyStake: 0, maxDailyStakeFraction: 0, maxDailyLoss: 0, maxDailyLossFraction: 0.3,
    maxSameRangeExposure: 0, maxSameRangeExposureFraction: 0.3,
    maxRegimeVolatilityRatio: 0.9, maxTrendEfficiency: 0.85, maxForecastMoveFraction: 0.3
  };
  const exposedState = { ...state, availableBalance: 1000, positions: [
    { asset: 'btc', status: 'open', amount: 150, range: { lower: 64500, upper: 64600 } }
  ] };
  const result = evaluateSignal({ market, prices, state: exposedState, config: budgetConfig });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'kelly_below_minimum');
});

test('rejects a price range during its loss cooldown', () => {
  const timestamp = Date.now();
  const market = { asset: 'btc', roundId: 'btc-range-cooldown', price: 64350, gridWidth: 100,
    multiplier: 2, secondsToClose: 90, timestamp };
  const blockedState = { ...state, rangeLosses: {
    'btc:64300:64400': { consecutiveLosses: 2, blockedUntil: timestamp + 1000 }
  } };
  assert.equal(evaluateSignal({ market, prices: [], state: blockedState, config: { ...config, btcStrategy: 'legacy' } }).reason,
    'range_loss_cooldown');
});

test('uses 40% Kelly sizing for the first trade after a cooldown', () => {
  const timestamp = Date.now();
  const market = { asset: 'btc', roundId: 'btc-recovery', price: 64550, gridWidth: 100,
    multiplier: 2, secondsToClose: 90, timestamp };
  const prices = Array.from({ length: 5 }, (_, index) => ({
    timestamp: timestamp - (4 - index) * 10000, price: 64550
  }));
  const recoveryConfig = { ...config, btcStrategy: 'legacy', dynamicPositionSizing: true, minStabilitySamples: 5,
    maxPriceChange: 15, minExpectedEdge: 0.05, minMultiplier: 1.2, kellyScale: 0.33,
    maxBankrollFraction: 0.2, maxDailyStake: 0, maxSameRangeExposureFraction: 0.3,
    recoveryKellyMultiplier: 0.4 };
  const result = evaluateSignal({ market, prices,
    state: { ...state, availableBalance: 1000, recoveryMode: true }, config: recoveryConfig });
  assert.equal(result.ok, true);
  assert.equal(result.order.kellyScale, 0.132);
  assert.ok(result.order.amount < 120);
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

test('uses the opening buffer while preserving the existing closed-session strategy', () => {
  const timestamp = Date.now();
  const prices = [{ timestamp: timestamp - 50000, price: 202.25 }, { timestamp, price: 202.25 }];
  const market = { asset: 'nvda', roundId: 'nvda-session', price: 202.25, multiplier: 2,
    secondsToClose: 150, timestamp, sessionPhase: 'opening' };
  const openSignal = { type: 'vwap_pullback', targetPrice: 202.3, confidence: 0.7 };
  const sessionConfig = { ...config, nvdaSessionStrategy: true, nvdaOpenTradingEnabled: true,
    nvdaOpenMinMultiplier: 1.2, nvdaOpenMinExpectedEdge: 0.12 };
  assert.equal(evaluateSignal({ market, prices, state, config: sessionConfig }).reason,
    'nvda_opening_buffer');
  assert.equal(evaluateSignal({ market: { ...market, sessionPhase: 'closed' }, prices, state,
    config: sessionConfig }).ok, true);
  assert.equal(evaluateSignal({ market: { ...market, sessionPhase: 'core', openSignal }, prices, state,
    config: sessionConfig }).ok, true);
  assert.equal(evaluateSignal({
    market: { ...market, sessionPhase: 'core', openSignal }, prices, state,
    config: { ...sessionConfig, nvdaOpenTradingEnabled: false }
  }).reason, 'nvda_open_trading_disabled');
});

test('halves NVDA Kelly sizing during early and closing volatility windows', () => {
  const timestamp = Date.now();
  const prices = Array.from({ length: 5 }, (_, index) => ({
    timestamp: timestamp - (4 - index) * 10000, price: 202.25
  }));
  const market = { asset: 'nvda', roundId: 'nvda-early', price: 202.25, multiplier: 2,
    secondsToClose: 150, timestamp, sessionPhase: 'early',
    openSignal: { type: 'opening_range_breakout', targetPrice: 202.3, confidence: 0.8 } };
  const sessionConfig = { ...config, dynamicPositionSizing: true, nvdaSessionStrategy: true,
    nvdaOpenTradingEnabled: true,
    minStabilitySamples: 5, maxPriceChange: 1, maxDailyStake: 0,
    maxSameRangeExposureFraction: 0.3, highEdgeThreshold: 0.35, highEdgeKellyBoost: 1.15,
    nvdaEarlyKellyMultiplier: 0.5, nvdaEarlyEdgePremium: 0.1,
    nvdaOpenKellyScale: 0.25, nvdaOpenMaxBankrollFraction: 0.15,
    nvdaOpenMinExpectedEdge: 0.12, nvdaOpenMinMultiplier: 1.2 };
  const result = evaluateSignal({ market, prices, state: { ...state, availableBalance: 1000 },
    config: sessionConfig });
  assert.equal(result.ok, true);
  assert.equal(result.order.sessionPhase, 'early');
  assert.equal(result.order.kellyScale, 0.14375);
});

test('honors an absolute max trade amount cap', () => {
  const timestamp = Date.now();
  const market = { asset: 'btc', roundId: 'btc-cap', price: 64550, gridWidth: 100, multiplier: 2,
    secondsToClose: 90, timestamp };
  const prices = Array.from({ length: 5 }, (_, index) => ({
    timestamp: timestamp - (4 - index) * 10000, price: 64550
  }));
  const cappedConfig = {
    ...config, btcStrategy: 'legacy', dynamicPositionSizing: true, minStabilitySamples: 5, maxPriceChange: 15,
    minExpectedEdge: 0.05, minMultiplier: 1.2, kellyScale: 0.33, maxBankrollFraction: 0.2,
    maxTradeAmount: 50, maxDailyStake: 0, maxDailyStakeFraction: 0,
    maxSameRangeExposureFraction: 0.3, maxRegimeVolatilityRatio: 0.9,
    maxTrendEfficiency: 0.85, maxForecastMoveFraction: 0.3
  };
  const result = evaluateSignal({ market, prices, state: { ...state, availableBalance: 1000 },
    config: cappedConfig });
  assert.equal(result.ok, true);
  assert.equal(result.order.amount, 50);
});

test('rejects signals when trading is disabled', () => {
  const timestamp = Date.now();
  const market = { asset: 'nvda', roundId: 'disabled', price: 202.06, multiplier: 1.54,
    secondsToClose: 90, timestamp };
  const prices = [{ timestamp: timestamp - 55000, price: 202.05 }, { timestamp, price: 202.06 }];
  assert.equal(evaluateSignal({
    market, prices, state, config: { ...config, tradingEnabled: false }
  }).reason, 'trading_disabled');
});

test('falls back to cell survival during RTH when no open signal exists', () => {
  const timestamp = Date.now();
  const prices = [{ timestamp: timestamp - 50000, price: 202.25 }, { timestamp, price: 202.25 }];
  const market = { asset: 'nvda', roundId: 'nvda-fallback', price: 202.25, multiplier: 2,
    secondsToClose: 150, timestamp, sessionPhase: 'core' };
  const sessionConfig = { ...config, nvdaSessionStrategy: true, nvdaOpenTradingEnabled: true,
    nvdaOpenAllowCellSurvivalFallback: true,
    nvdaOpenMinMultiplier: 1.2, nvdaOpenMinExpectedEdge: 0.12, minExpectedEdge: 0.05 };
  const allowed = evaluateSignal({ market, prices, state, config: sessionConfig });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.order.strategyProfile, 'nvda_open_cell_survival');
  assert.equal(allowed.order.signalType, 'cell_survival');
  assert.equal(evaluateSignal({
    market, prices, state,
    config: { ...sessionConfig, nvdaOpenAllowCellSurvivalFallback: false }
  }).reason, 'no_nvda_open_signal');
});
