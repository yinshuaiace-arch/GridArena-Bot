import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

test('loads the aggressive one-third-Kelly profile', () => {
  const config = loadConfig({
    DYNAMIC_POSITION_SIZING: 'true', KELLY_SCALE: '0.33', MAX_BANKROLL_FRACTION: '0.20',
    MIN_EXPECTED_EDGE: '0.05', MAX_DAILY_STAKE_USDG: '0', MAX_DAILY_STAKE_FRACTION: '0',
    MAX_DAILY_LOSS_USDG: '0', MAX_DAILY_LOSS_FRACTION: '0.30',
    DAILY_LOSS_COOLDOWN_SECONDS: '7200',
    MAX_SAME_RANGE_EXPOSURE_USDG: '0', MAX_SAME_RANGE_EXPOSURE_FRACTION: '0.30'
  });
  assert.equal(config.dynamicPositionSizing, true);
  assert.equal(config.kellyScale, 0.33);
  assert.equal(config.maxBankrollFraction, 0.2);
  assert.equal(config.minExpectedEdge, 0.05);
  assert.equal(config.maxDailyStakeFraction, 0);
  assert.equal(config.maxDailyLossFraction, 0.3);
  assert.equal(config.dailyLossCooldownSeconds, 7200);
  assert.equal(config.maxSameRangeExposureFraction, 0.3);
  assert.equal(config.btcMaxBankrollFraction, 0.12);
  assert.equal(config.btcMaxSameRangeExposureFraction, 0.15);
  assert.equal(config.recoveryKellyMultiplier, 0.4);
  assert.equal(config.tradingEnabled, true);
  assert.equal(config.maxTradeAmount, 0);
  assert.equal(config.nvdaClosedKellyMultiplier, 0.75);
  assert.equal(config.nvdaOpenTradingEnabled, false);
});

test('loads profit-guard caps and can disable trading', () => {
  const config = loadConfig({
    TRADING_ENABLED: 'false',
    MAX_TRADE_AMOUNT_USDG: '100',
    PROBABILITY_CEILING: '0.75',
    MIN_MULTIPLIER: '1.25',
    ENTRY_MIN_SECONDS: '300',
    ENTRY_MAX_SECONDS: '900',
    RANGE_MAX_CONSECUTIVE_LOSSES: '1',
    NVDA_CLOSED_KELLY_MULTIPLIER: '0.5',
    NVDA_CLOSED_EDGE_PREMIUM: '0.05',
    NVDA_OPEN_TRADING_ENABLED: 'true'
  });
  assert.equal(config.tradingEnabled, false);
  assert.equal(config.maxTradeAmount, 100);
  assert.equal(config.probabilityCeiling, 0.75);
  assert.equal(config.minMultiplier, 1.25);
  assert.equal(config.entryMinSeconds, 300);
  assert.equal(config.entryMaxSeconds, 900);
  assert.equal(config.rangeMaxConsecutiveLosses, 1);
  assert.equal(config.nvdaClosedEdgePremium, 0.05);
  assert.equal(config.nvdaOpenTradingEnabled, true);
});

test('rejects invalid Kelly and bankroll fractions', () => {
  assert.throws(() => loadConfig({ KELLY_SCALE: '1.1' }), /KELLY_SCALE/);
  assert.throws(() => loadConfig({ MAX_BANKROLL_FRACTION: '0' }), /MAX_BANKROLL_FRACTION/);
  assert.throws(() => loadConfig({ MAX_DAILY_LOSS_FRACTION: '1.1' }), /MAX_DAILY_LOSS_FRACTION/);
  assert.throws(() => loadConfig({ DAILY_LOSS_COOLDOWN_SECONDS: '7201' }), /Cooldown seconds/);
  assert.throws(() => loadConfig({ MAX_TRADE_AMOUNT_USDG: '5', MIN_TRADE_AMOUNT_USDG: '9.99' }),
    /MAX_TRADE_AMOUNT_USDG/);
});
