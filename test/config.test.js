import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

test('loads the aggressive quarter-Kelly profile', () => {
  const config = loadConfig({
    DYNAMIC_POSITION_SIZING: 'true', KELLY_SCALE: '0.25', MAX_BANKROLL_FRACTION: '0.15',
    MIN_EXPECTED_EDGE: '0.05', MAX_DAILY_STAKE_USDG: '0', MAX_DAILY_STAKE_FRACTION: '1',
    MAX_DAILY_LOSS_USDG: '0', MAX_DAILY_LOSS_FRACTION: '0.10',
    MAX_SAME_RANGE_EXPOSURE_USDG: '0', MAX_SAME_RANGE_EXPOSURE_FRACTION: '0.20'
  });
  assert.equal(config.dynamicPositionSizing, true);
  assert.equal(config.kellyScale, 0.25);
  assert.equal(config.maxBankrollFraction, 0.15);
  assert.equal(config.minExpectedEdge, 0.05);
  assert.equal(config.maxDailyStakeFraction, 1);
  assert.equal(config.maxDailyLossFraction, 0.1);
  assert.equal(config.maxSameRangeExposureFraction, 0.2);
});

test('rejects invalid Kelly and bankroll fractions', () => {
  assert.throws(() => loadConfig({ KELLY_SCALE: '1.1' }), /KELLY_SCALE/);
  assert.throws(() => loadConfig({ MAX_BANKROLL_FRACTION: '0' }), /MAX_BANKROLL_FRACTION/);
  assert.throws(() => loadConfig({ MAX_DAILY_LOSS_FRACTION: '1.1' }), /MAX_DAILY_LOSS_FRACTION/);
});
