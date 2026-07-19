import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculatePayoutQuote, candidateRowIndexes, isUsEquityRegularSession
} from '../src/adapters/live-market.js';

test('detects US equity regular session in New York time', () => {
  assert.equal(isUsEquityRegularSession(new Date('2026-07-20T14:00:00Z')), true);
  assert.equal(isUsEquityRegularSession(new Date('2026-07-20T21:00:00Z')), false);
  assert.equal(isUsEquityRegularSession(new Date('2026-07-19T14:00:00Z')), false);
  assert.equal(isUsEquityRegularSession(new Date('2026-07-03T14:00:00Z')), false);
  assert.equal(isUsEquityRegularSession(new Date('2026-12-25T15:00:00Z')), false);
});

test('quotes payout from the actual order amount', () => {
  const small = calculatePayoutQuote({ amount: 10, curve: 1, cellWeight: 10, columnAmount: 100 });
  const large = calculatePayoutQuote({ amount: 100, curve: 1, cellWeight: 10, columnAmount: 100 });
  assert.ok(small.multiplier > large.multiplier);
  assert.ok(Math.abs(small.payout / 10 - small.multiplier) < 1e-12);
  assert.ok(Math.abs(large.payout / 100 - large.multiplier) < 1e-12);
});

test('builds current and adjacent row candidates without negative indexes', () => {
  assert.deepEqual(candidateRowIndexes(100, 2), [98, 99, 100, 101, 102]);
  assert.deepEqual(candidateRowIndexes(0, 2), [0, 1, 2]);
});
