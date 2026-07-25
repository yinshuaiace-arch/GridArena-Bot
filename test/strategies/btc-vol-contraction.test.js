import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSignal } from '../../src/strategies/index.js';
import {
  evaluateBtcVolContractionV2,
  isVolatilityContracted,
  measureContractionWindows,
  parseUtcHourBlacklist,
  parseUtcHourList
} from '../../src/strategies/btc-vol-contraction.js';

const baseConfig = {
  tradingEnabled: true,
  amount: 9.99,
  dynamicPositionSizing: true,
  paperBankroll: 1000,
  minTradeAmount: 9.99,
  kellyScale: 0.1,
  maxBankrollFraction: 0.05,
  btcKellyScale: 0.1,
  btcMaxBankrollFraction: 0.05,
  btcMaxSameRangeExposureFraction: 0.08,
  btcMaxTradeAmount: 50,
  btcMinMultiplier: 1.8,
  btcMinExpectedEdge: 0.12,
  btcProbabilityCeiling: 0.65,
  btcEntryMinSeconds: 240,
  btcEntryMaxSeconds: 720,
  btcContractionWindowSeconds: 180,
  btcPriorWindowSeconds: 180,
  btcMinContractionSamples: 4,
  btcMaxContractionSpread: 50,
  btcMinPriorSpread: 60,
  btcContractionRatio: 1.25,
  btcMaxContractionDrift: 25,
  btcMinCellEdgeFraction: 0.2,
  btcUtcHourBlacklist: '13,14,15',
  multiplierEdgePenalty: 0.08,
  multiplierVolatilityPenalty: 0.05,
  maxSameRangeExposure: 0,
  maxSameRangeExposureFraction: 0.08,
  maxDailyStake: 0,
  maxDailyStakeFraction: 0,
  maxOpenPositions: 1,
  maxConsecutiveLosses: 1,
  recoveryKellyMultiplier: 0.4
};

const state = {
  dailyStake: 0, dailyPnl: 0, consecutiveLosses: 0, remoteOpenPositions: 0,
  processedRounds: {}, positions: []
};

const makePrices = (timestamp, priorSpread, recentSpread) => {
  const prices = [];
  // prior window: 360s..180s ago, wide swing
  for (let index = 0; index < 6; index += 1) {
    const t = timestamp - 360000 + index * 30000;
    const price = 64550 + (index % 2 === 0 ? -priorSpread / 2 : priorSpread / 2);
    prices.push({ timestamp: t, price });
  }
  // recent window: last 180s, tight
  for (let index = 0; index < 6; index += 1) {
    const t = timestamp - 150000 + index * 25000;
    const price = 64550 + (index % 2 === 0 ? -recentSpread / 2 : recentSpread / 2);
    prices.push({ timestamp: t, price });
  }
  prices.push({ timestamp, price: 64550 });
  return prices;
};

test('parses UTC hour blacklist defaults', () => {
  assert.deepEqual(parseUtcHourBlacklist(''), [13, 14, 15]);
  assert.deepEqual(parseUtcHourBlacklist('1,2,25,x'), [1, 2]);
  assert.deepEqual(parseUtcHourList(''), []);
  assert.deepEqual(parseUtcHourList('0,1,8'), [0, 1, 8]);
});

test('detects volatility contraction across prior and recent windows', () => {
  const timestamp = Date.UTC(2026, 6, 20, 8, 0, 0);
  const windows = measureContractionWindows(makePrices(timestamp, 120, 30), timestamp, baseConfig);
  const result = isVolatilityContracted(windows, baseConfig);
  assert.equal(result.ok, true);
  assert.ok(result.contractionRatio > 1);
});

test('opens a BTC vol-contraction v2 trade when conditions align', () => {
  const timestamp = Date.UTC(2026, 6, 20, 8, 0, 0);
  const market = {
    asset: 'btc', roundId: 'btc-v2-ok', price: 64550, gridWidth: 100, multiplier: 2.2,
    secondsToClose: 400, timestamp, rowIndex: 645
  };
  const result = evaluateBtcVolContractionV2({
    market, prices: makePrices(timestamp, 120, 30),
    state: { ...state, availableBalance: 1000 }, config: baseConfig
  });
  assert.equal(result.ok, true);
  assert.equal(result.order.strategyProfile, 'btc_vol_contraction_v2');
  assert.ok(result.order.amount <= 50);
  assert.ok(result.order.quotedMultiplier >= 1.8);
});

test('rejects blacklisted UTC hours and non-contracted ranges', () => {
  const badHour = Date.UTC(2026, 6, 20, 14, 0, 0);
  const market = {
    asset: 'btc', roundId: 'btc-v2-hour', price: 64550, gridWidth: 100, multiplier: 2.2,
    secondsToClose: 400, timestamp: badHour, rowIndex: 645
  };
  assert.equal(evaluateBtcVolContractionV2({
    market, prices: makePrices(badHour, 120, 30), state, config: baseConfig
  }).reason, 'btc_hour_blacklist');

  const goodHour = Date.UTC(2026, 6, 20, 8, 0, 0);
  assert.equal(evaluateBtcVolContractionV2({
    market: { ...market, roundId: 'btc-v2-wide', timestamp: goodHour },
    prices: makePrices(goodHour, 40, 80), state, config: baseConfig
  }).reason, 'btc_not_contracted');
});

test('evaluateSignal routes BTC to vol-contraction v2 by default', () => {
  const timestamp = Date.UTC(2026, 6, 20, 8, 0, 0);
  const market = {
    asset: 'btc', roundId: 'btc-route', price: 64550, gridWidth: 100, multiplier: 2.2,
    secondsToClose: 400, timestamp, rowIndex: 645
  };
  const result = evaluateSignal({
    market, prices: makePrices(timestamp, 120, 30),
    state: { ...state, availableBalance: 1000 },
    config: { ...baseConfig, btcStrategy: 'vol_contraction_v2', probabilityCeiling: 0.65 }
  });
  assert.equal(result.ok, true);
  assert.equal(result.order.signalType, 'btc_vol_contraction_v2');
});

test('rejects hours outside optional UTC whitelist', () => {
  const timestamp = Date.UTC(2026, 6, 20, 10, 0, 0);
  const market = {
    asset: 'btc', roundId: 'btc-v2-whitelist', price: 64550, gridWidth: 100, multiplier: 2.2,
    secondsToClose: 400, timestamp, rowIndex: 645
  };
  assert.equal(evaluateBtcVolContractionV2({
    market, prices: makePrices(timestamp, 120, 30), state,
    config: { ...baseConfig, btcUtcHourWhitelist: '0,1,2,3,4,5,6,7,8' }
  }).reason, 'btc_hour_whitelist');
});

test('rejects low multipliers under vol-contraction v2', () => {
  const timestamp = Date.UTC(2026, 6, 20, 8, 0, 0);
  const market = {
    asset: 'btc', roundId: 'btc-v2-low-mult', price: 64550, gridWidth: 100, multiplier: 1.4,
    secondsToClose: 400, timestamp, rowIndex: 645
  };
  assert.equal(evaluateBtcVolContractionV2({
    market, prices: makePrices(timestamp, 120, 30),
    state: { ...state, availableBalance: 1000 },
    config: { ...baseConfig, dynamicPositionSizing: false }
  }).reason, 'multiplier_too_low');
});
