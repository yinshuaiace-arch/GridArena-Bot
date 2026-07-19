import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateTradeAmounts, dynamicRiskConfig } from '../src/sizing.js';

const config = {
  amount: 9.99,
  tradeBalanceFraction: 0,
  minTradeBalanceFraction: 0.03,
  maxTradeBalanceFraction: 0.30,
  minTradeAmount: 1,
  maxTradeAmount: 0,
  balanceReserveFraction: 0.05,
  candidateAmountSteps: 5,
  maxDailyLoss: 300,
  maxDailyLossFraction: 0.15,
  maxSameRangeExposure: 29.97,
  maxSameRangeExposureFraction: 0.04
};

test('sizes a trade and risk limits from current capital', () => {
  const result = dynamicRiskConfig(config, { availableBalance: 1_000, bankroll: 1_100 });
  assert.equal(result.amount, 330);
  assert.deepEqual(result.candidateAmounts, [33, 107.25, 181.5, 255.75, 330]);
  assert.equal(result.maxDailyLoss, 165);
  assert.equal(result.maxSameRangeExposure, 44);
});

test('uses the available balance reserve as a hard ceiling', () => {
  const result = dynamicRiskConfig(config, { availableBalance: 100, bankroll: 1_000 });
  assert.equal(result.amount, 95);
  assert.deepEqual(result.candidateAmounts, [30, 46.25, 62.5, 78.75, 95]);
});

test('skips trading when spendable balance is below the minimum', () => {
  const result = dynamicRiskConfig(config, { availableBalance: 20, bankroll: 1_000 });
  assert.equal(result.amount, 0);
});

test('keeps fixed risk settings when dynamic fractions are disabled', () => {
  const fixed = {
    ...config,
    tradeBalanceFraction: 0,
    minTradeBalanceFraction: 0,
    maxTradeBalanceFraction: 0,
    minTradeAmount: 1,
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
