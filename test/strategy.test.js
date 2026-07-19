import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSignal, priceRange } from '../src/strategy.js';

const config = {
  amount: 9.99, minMultiplier: 1.15, entryMinSeconds: 45, entryMaxSeconds: 180,
  maxDailyStake: 100, maxDailyLoss: 30, maxConsecutiveLosses: 2,
  stabilitySeconds: 60, maxPriceChange: 0.05
};
const state = { dailyStake: 0, dailyPnl: 0, consecutiveLosses: 0, remoteOpenPositions: 0, processedRounds: {}, positions: [] };

test('maps NVDA price into a half-dollar range', () => {
  assert.deepEqual(priceRange(202.06), { lower: 202, upper: 202.5 });
  assert.deepEqual(priceRange(201.99), { lower: 201.5, upper: 202 });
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
