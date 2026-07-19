import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

test('fails closed when trade amount exceeds the single-trade cap', () => {
  assert.throws(
    () => loadConfig({ TRADE_AMOUNT_USDG: '340.068', MAX_SINGLE_TRADE_USDG: '9.99' }),
    /TRADE_AMOUNT_USDG must not exceed MAX_SINGLE_TRADE_USDG/
  );
});

test('accepts the fixed 9.99 USDG risk profile', () => {
  const config = loadConfig({ TRADE_AMOUNT_USDG: '9.99', MAX_SINGLE_TRADE_USDG: '9.99' });
  assert.equal(config.amount, 9.99);
  assert.equal(config.maxSingleTrade, 9.99);
});
