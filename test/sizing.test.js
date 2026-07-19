import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateTradeAmounts, dynamicRiskConfig } from '../src/sizing.js';

const config = {
  amount: 9.99,
  tradeBalanceFraction: 0.01,
  minTradeAmount: 50,
  maxTradeAmount: 500,
  balanceReserveFraction: 0.05,
  maxDailyLoss: 300,
  maxDailyLossFraction: 0.15,
  maxSameRangeExposure: 29.97,
  maxSameRangeExposureFraction: 0.04
};

test('sizes a trade and risk limits from current capital', () => {
  const result = dynamicRiskConfig(config, { availableBalance: 1_000, bankroll: 1_100 });
  assert.equal(result.amount, 50);
  assert.equal(result.maxDailyLoss, 165);
  assert.equal(result.maxSameRangeExposure, 50);
});

test('applies the trade cap and preserves a balance reserve', () => {
  assert.equal(dynamicRiskConfig(config, { availableBalance: 100_000, bankroll: 100_000 }).amount, 500);
  const aggressive = { ...config, tradeBalanceFraction: 1, maxTradeAmount: 0 };
  assert.equal(dynamicRiskConfig(aggressive, { availableBalance: 100, bankroll: 100 }).amount, 95);
});

test('uses the minimum when the percentage amount is too small', () => {
  const result = dynamicRiskConfig(config, { availableBalance: 100, bankroll: 100 });
  assert.equal(result.amount, 50);
});

test('skips trading when spendable balance is below the minimum', () => {
  const result = dynamicRiskConfig(config, { availableBalance: 50, bankroll: 50 });
  assert.equal(result.amount, 0);
});

test('keeps fixed risk settings when dynamic fractions are disabled', () => {
  const fixed = {
    ...config,
    tradeBalanceFraction: 0,
    maxDailyLossFraction: 0,
    maxSameRangeExposureFraction: 0
  };
  const result = dynamicRiskConfig(fixed, { availableBalance: 100, bankroll: 100 });
  assert.equal(result.amount, 9.99);
  assert.equal(result.maxDailyLoss, 300);
  assert.equal(result.maxSameRangeExposure, 29.97);
});

test('generates bounded candidate amounts up to the risk-sized maximum', () => {
  assert.deepEqual(candidateTradeAmounts({
    amount: 100, minTradeAmount: 50, candidateAmountSteps: 3
  }), [50, 75, 100]);
  assert.deepEqual(candidateTradeAmounts({
    amount: 50, minTradeAmount: 50, candidateAmountSteps: 5
  }), [50]);
});
