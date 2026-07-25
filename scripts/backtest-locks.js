#!/usr/bin/env node
/**
 * Proxy backtest for nvda_rth_lock + btc_settlement_lock.
 *
 * 5m OHLC cannot observe 15–60s clocks. Two settlement bounds:
 * - close_only: win if bar close stays in entry cell (optimistic / biased high)
 * - full_bar_adverse: close AND bar high/low must stay in cell (pessimistic)
 *
 * Real live edge sits somewhere between; tick data would be required to pin it.
 */
import fs from 'fs';
import path from 'path';
import { usEquitySessionPhase } from '../src/adapters/live-market.js';
import { estimateLockProbability } from '../src/strategies/nvda-rth-lock.js';
import { estimateBtcLockProbability } from '../src/strategies/btc-settlement-lock.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'data', 'backtest');
const round = (value, digits = 2) => Number((+value).toFixed(digits));
const pct = (a, b) => (b ? round((100 * a) / b, 1) : 0);

const loadCandles = file => {
  const payload = JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8'));
  return payload.candles || payload;
};

const cellOf = (price, step) => {
  const lower = Math.floor((price + Number.EPSILON) / step) * step;
  return { lower: Number(lower.toFixed(8)), upper: Number((lower + step).toFixed(8)) };
};
const cellContains = (cell, price) => price >= cell.lower && price < cell.upper + 1e-12;
const cellMetrics = (price, width) => {
  const range = cellOf(price, width);
  const edgeDistance = Math.min(price - range.lower, range.upper - price);
  const edgeFraction = Math.max(0, Math.min(0.5, edgeDistance / width));
  return { range, edgeDistance, edgeFraction };
};

const summarize = (trades, label, stake = 10) => {
  if (!trades.length) {
    return { label, n: 0, wins: 0, losses: 0, wr: 0, pnl: 0, roi: 0, stake: 0, avgProb: 0 };
  }
  const wins = trades.filter(trade => trade.win).length;
  const pnl = trades.reduce((sum, trade) => sum + (trade.win ? stake * (trade.mult - 1) : -stake), 0);
  const totalStake = stake * trades.length;
  return {
    label,
    n: trades.length,
    wins,
    losses: trades.length - wins,
    wr: pct(wins, trades.length),
    pnl: round(pnl),
    roi: pct(pnl, totalStake),
    stake: round(totalStake),
    avgProb: round(trades.reduce((sum, trade) => sum + trade.prob, 0) / trades.length, 3),
    breakevenWr: round(100 / trades[0].mult, 1)
  };
};

const interpolatePrice = (bar, secondsToClose, barSeconds = 300) => {
  const open = Number(bar.openPrice);
  const close = Number(bar.closePrice);
  const elapsedFrac = Math.max(0, Math.min(1, (barSeconds - secondsToClose) / barSeconds));
  return open + (close - open) * elapsedFrac;
};

const syntheticSamples = (bar, now, stabilitySeconds, entryPrice) => {
  const open = Number(bar.openPrice);
  const high = Number(bar.highPrice);
  const low = Number(bar.lowPrice);
  const close = Number(bar.closePrice);
  const mid = (open + close) / 2;
  return [
    { timestamp: now - stabilitySeconds * 1000, price: mid },
    { timestamp: now - stabilitySeconds * 500, price: (high + low) / 2 },
    { timestamp: now, price: entryPrice }
  ];
};

const survived = (mode, metrics, bar, entryPrice) => {
  const high = Number(bar.highPrice);
  const low = Number(bar.lowPrice);
  const close = Number(bar.closePrice);
  if (mode === 'close_only') return cellContains(metrics.range, close);
  // full_bar_adverse
  return cellContains(metrics.range, close)
    && cellContains(metrics.range, high)
    && cellContains(metrics.range, low);
};

const runNvda = (candles, { mode, mult, secondsToClose = 45 }) => {
  const trades = [];
  for (let index = 2; index < candles.length; index += 1) {
    const bar = candles[index];
    const ts = new Date(bar.openTime || bar.timebucket);
    if (usEquitySessionPhase(ts) !== 'core') continue;
    const entryPrice = interpolatePrice(bar, secondsToClose);
    const metrics = cellMetrics(entryPrice, 0.5);
    if (metrics.edgeFraction < 0.28) continue;
    const barRange = Number(bar.highPrice) - Number(bar.lowPrice);
    if (barRange * (60 / 300) > 0.06) continue;
    const now = ts.getTime() + (300 - secondsToClose) * 1000;
    const samples = syntheticSamples(bar, now, 60, entryPrice);
    const market = { price: entryPrice, secondsToClose, gridWidth: 0.5 };
    const { probability, driftPerSecond } = estimateLockProbability({
      market, metrics, samples, ceiling: 0.95
    });
    if (Math.abs(driftPerSecond * secondsToClose) > metrics.edgeDistance) continue;
    if (probability * mult - 1 < 0.02) continue;
    trades.push({
      win: survived(mode, metrics, bar, entryPrice),
      mult,
      prob: probability
    });
  }
  return trades;
};

const runBtc = (candles, { mode, mult, secondsToClose = 37, sampleEvery = 1 }) => {
  const trades = [];
  for (let index = 2; index < candles.length; index += sampleEvery) {
    const bar = candles[index];
    const ts = new Date(bar.openTime || bar.timebucket);
    const entryPrice = interpolatePrice(bar, secondsToClose);
    const metrics = cellMetrics(entryPrice, 100);
    if (metrics.edgeFraction < 0.28) continue;
    const barRange = Number(bar.highPrice) - Number(bar.lowPrice);
    if (barRange * (60 / 300) > 40) continue;
    const now = ts.getTime() + (300 - secondsToClose) * 1000;
    const samples = syntheticSamples(bar, now, 60, entryPrice);
    const market = { price: entryPrice, secondsToClose, gridWidth: 100 };
    const { probability, driftPerSecond } = estimateBtcLockProbability({
      market, metrics, samples, ceiling: 0.95
    });
    if (Math.abs(driftPerSecond * secondsToClose) > metrics.edgeDistance) continue;
    if (probability * mult - 1 < 0.02) continue;
    trades.push({
      win: survived(mode, metrics, bar, entryPrice),
      mult,
      prob: probability
    });
  }
  return trades;
};

const manifest = JSON.parse(fs.readFileSync(path.join(DATA, 'long-fetch-manifest.json'), 'utf8'));
const nvda5m = loadCandles(manifest.files.nvda5m.file);
const btc5m = loadCandles(manifest.files.btc.file);
console.log({ nvda5m: nvda5m.length, btc5m: btc5m.length });

const mults = [1.10, 1.15, 1.25];
const modes = ['close_only', 'full_bar_adverse'];
const results = {
  generatedAt: new Date().toISOString(),
  assumption: '5m proxy; entry=linear OHLC at secondsToClose; filters mirror live lock; $10 flat stake; bounds=close_only vs full_bar_adverse.',
  nvda_rth_lock: {},
  btc_settlement_lock: {}
};

for (const mode of modes) {
  results.nvda_rth_lock[mode] = {};
  results.btc_settlement_lock[mode] = {};
  for (const mult of mults) {
    results.nvda_rth_lock[mode][`m${mult}`] = summarize(
      runNvda(nvda5m, { mode, mult }),
      `nvda_${mode}_m${mult}`
    );
    results.btc_settlement_lock[mode][`m${mult}`] = summarize(
      runBtc(btc5m, { mode, mult, sampleEvery: 1 }),
      `btc_${mode}_m${mult}`
    );
  }
}

const out = path.join(DATA, 'lock-strategy-backtest.json');
fs.writeFileSync(out, JSON.stringify(results, null, 2));

const line = (label, s) => `${label}: n=${s.n} WR=${s.wr}% pnl=${s.pnl} ROI=${s.roi}% (BE≈${s.breakevenWr || round(100 / 1.15, 1)}%)`;

console.log('\nNVDA RTH lock @ core / 45s left');
for (const mode of modes) {
  console.log(`  [${mode}]`);
  for (const mult of mults) console.log('   ', line(`m${mult}`, results.nvda_rth_lock[mode][`m${mult}`]));
}
console.log('\nBTC settlement lock @ 37s left');
for (const mode of modes) {
  console.log(`  [${mode}]`);
  for (const mult of mults) console.log('   ', line(`m${mult}`, results.btc_settlement_lock[mode][`m${mult}`]));
}
console.log(`\nwrote ${out}`);
