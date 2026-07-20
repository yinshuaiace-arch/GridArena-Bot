import test from 'node:test';
import assert from 'node:assert/strict';
import { selectNvdaOpenSignal, summarizeNvdaCandles } from '../src/nvda-open-signal.js';

test('detects a volume-confirmed opening range breakout', () => {
  const signal = selectNvdaOpenSignal({
    price: 206.2, vwap: 205.7, atr: 0.4, emaFast: 206, emaSlow: 205.8,
    openingHigh: 206, openingLow: 204.8, volumeRatio: 1.5
  });
  assert.equal(signal.type, 'opening_range_breakout');
  assert.equal(signal.direction, 1);
  assert.ok(signal.targetPrice > 206.2);
  assert.ok(signal.confidence >= 0.78);
});

test('detects a VWAP pullback in an established trend', () => {
  const signal = selectNvdaOpenSignal({
    price: 205.52, vwap: 205.5, atr: 0.5, emaFast: 205.7, emaSlow: 205.5,
    openingHigh: 206, openingLow: 204.8, volumeRatio: 1
  });
  assert.equal(signal.type, 'vwap_pullback');
  assert.equal(signal.direction, 1);
});

test('disables low-volume mean reversion by default', () => {
  const metrics = {
    price: 204, vwap: 205.5, atr: 0.5, emaFast: 204.9, emaSlow: 205,
    openingHigh: 206, openingLow: 204.8, volumeRatio: 0.5
  };
  assert.equal(selectNvdaOpenSignal(metrics), null);
  const enabled = selectNvdaOpenSignal(metrics, 0.5, { enableMeanReversion: true });
  assert.equal(enabled.type, 'low_volume_mean_reversion');
  assert.ok(enabled.confidence < 0.62);
});

test('summarizes regular-session candles into VWAP and trend metrics', () => {
  const start = Date.parse('2026-07-20T13:30:00Z');
  const candles = Array.from({ length: 12 }, (_, index) => ({
    closeTime: start + index * 300000,
    openPrice: 205 + index * 0.05,
    highPrice: 205.2 + index * 0.05,
    lowPrice: 204.9 + index * 0.05,
    closePrice: 205.1 + index * 0.05,
    volume: index === 11 ? 2000 : 1000
  }));
  const metrics = summarizeNvdaCandles(candles);
  assert.ok(metrics.vwap > 205);
  assert.ok(metrics.emaFast > metrics.emaSlow);
  assert.ok(metrics.volumeRatio > 1);
});
