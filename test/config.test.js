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
});

test('rejects invalid Kelly and bankroll fractions', () => {
  assert.throws(() => loadConfig({ KELLY_SCALE: '1.1' }), /KELLY_SCALE/);
  assert.throws(() => loadConfig({ MAX_BANKROLL_FRACTION: '0' }), /MAX_BANKROLL_FRACTION/);
  assert.throws(() => loadConfig({ MAX_DAILY_LOSS_FRACTION: '1.1' }), /MAX_DAILY_LOSS_FRACTION/);
  assert.throws(() => loadConfig({ DAILY_LOSS_COOLDOWN_SECONDS: '7201' }), /Cooldown seconds/);
});
