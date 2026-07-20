#!/usr/bin/env node
/**
 * Comparative backtest: baseline vs proposed config arms.
 * Settlement ≈ close of bar at entry + leadBars; fixed multiplier scenarios.
 */
import fs from 'fs';
import path from 'path';
import { summarizeNvdaCandles, selectNvdaOpenSignal } from '../src/nvda-open-signal.js';
import { usEquitySessionPhase } from '../src/adapters/live-market.js';
import {
  parseUtcHourBlacklist,
  parseUtcHourList
} from '../src/btc-vol-contraction.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'data', 'backtest');

const round = (value, digits = 2) => Number((+value).toFixed(digits));
const pct = (a, b) => (b ? round((100 * a) / b, 1) : 0);

const loadCandles = file => {
  const payload = JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8'));
  return payload.candles || payload;
};

const summarize = (trades, label, stake = 10) => {
  if (!trades.length) {
    return { label, n: 0, wins: 0, losses: 0, wr: 0, pnl: 0, roi: 0, stake: 0, avgLeadBars: 0 };
  }
  const wins = trades.filter(trade => trade.win).length;
  const losses = trades.length - wins;
  const pnl = trades.reduce((sum, trade) => sum + (trade.win ? stake * (trade.mult - 1) : -stake), 0);
  const totalStake = stake * trades.length;
  return {
    label,
    n: trades.length,
    wins,
    losses,
    wr: pct(wins, trades.length),
    pnl: round(pnl),
    roi: pct(pnl, totalStake),
    stake: round(totalStake),
    avgLeadBars: round(trades.reduce((sum, trade) => sum + trade.leadBars, 0) / trades.length, 2)
  };
};

const cellContains = (cell, price) => price >= cell.lower && price < cell.upper + 1e-12;

const nvdaClosedSurvival = (candles, { leadBars, maxSpread, mult, sampleEvery = 1 }) => {
  const trades = [];
  for (let index = 60; index < candles.length - leadBars; index += sampleEvery) {
    const bar = candles[index];
    const ts = new Date(bar.openTime || bar.timebucket);
    if (usEquitySessionPhase(ts) !== 'closed') continue;
    const window = candles.slice(Math.max(0, index - 6), index + 1);
    const highs = window.map(item => Number(item.highPrice));
    const lows = window.map(item => Number(item.lowPrice));
    const spread = Math.max(...highs) - Math.min(...lows);
    if (spread > maxSpread) continue;
    const price = Number(bar.closePrice);
    const cell = bar.cell || {
      lower: Math.floor((price + Number.EPSILON) / 0.5) * 0.5,
      upper: Math.floor((price + Number.EPSILON) / 0.5) * 0.5 + 0.5
    };
    const edge = Math.min(price - cell.lower, cell.upper - price) / 0.5;
    if (edge < 0.1) continue;
    const settle = Number(candles[index + leadBars].closePrice);
    trades.push({ win: cellContains(cell, settle), mult, leadBars, t: bar.openTime });
  }
  return trades;
};

const nvdaOpenSignals = (candles, { leadBars, mult, allowFallback }) => {
  const trades = [];
  for (let index = 80; index < candles.length - leadBars; index += 1) {
    const bar = candles[index];
    const ts = new Date(bar.openTime || bar.timebucket);
    const phase = usEquitySessionPhase(ts);
    if (!['early', 'core', 'closing'].includes(phase)) continue;
    const slice = candles.slice(Math.max(0, index - 79), index + 1).map(item => {
      const openMs = new Date(item.openTime || item.timebucket).getTime();
      return {
        openTime: openMs,
        closeTime: openMs + 5 * 60 * 1000,
        openPrice: item.openPrice,
        highPrice: item.highPrice,
        lowPrice: item.lowPrice,
        closePrice: item.closePrice,
        volume: item.volume
      };
    });
    const metrics = summarizeNvdaCandles(slice);
    const signal = selectNvdaOpenSignal(metrics, 0.5, {
      enableMeanReversion: false
    });
    if (!signal && !allowFallback) continue;
    const price = Number(bar.closePrice);
    const target = Number(signal?.targetPrice ?? price);
    const step = 0.5;
    const lower = Math.floor((target + Number.EPSILON) / step) * step;
    const cell = { lower, upper: lower + step };
    const settle = Number(candles[index + leadBars].closePrice);
    trades.push({
      win: cellContains(cell, settle),
      mult,
      leadBars,
      t: bar.openTime,
      type: signal?.type || 'fallback'
    });
  }
  return trades;
};

const btcVolV2 = (candles, {
  leadBars,
  mult,
  entryMinBars = 1,
  entryMaxBars = 2,
  whitelist = '',
  blacklist = '13,14,15',
  sampleEvery = 1,
  // 5m proxy: one-bar range stands in for the live ~3m contraction window.
  maxContractionSpread = 50,
  minPriorSpread = 60,
  contractionRatio = 1.25,
  maxDrift = 25,
  minEdgeFrac = 0.2
}) => {
  const white = parseUtcHourList(whitelist);
  const black = parseUtcHourBlacklist(blacklist);
  const trades = [];

  for (let index = 2; index < candles.length - Math.max(leadBars, entryMaxBars); index += sampleEvery) {
    if (leadBars < entryMinBars || leadBars > entryMaxBars) continue;

    const bar = candles[index];
    const prev = candles[index - 1];
    const ts = new Date(bar.openTime || bar.timebucket).getTime();
    const hour = new Date(ts).getUTCHours();
    if (white.length && !white.includes(hour)) continue;
    if (black.includes(hour)) continue;

    const price = Number(bar.closePrice);
    const cell = bar.cell || {
      lower: Math.floor((price + Number.EPSILON) / 100) * 100,
      upper: Math.floor((price + Number.EPSILON) / 100) * 100 + 100
    };
    const edgeFrac = Math.min(price - cell.lower, cell.upper - price) / 100;
    if (edgeFrac < minEdgeFrac) continue;

    const recentSpread = Number(bar.highPrice) - Number(bar.lowPrice);
    const priorSpread = Number(prev.highPrice) - Number(prev.lowPrice);
    if (!(recentSpread <= maxContractionSpread)) continue;
    const contracted = priorSpread >= minPriorSpread || priorSpread >= recentSpread * contractionRatio;
    if (!contracted) continue;
    if (Math.abs(Number(bar.closePrice) - Number(bar.openPrice)) > maxDrift) continue;

    const settle = Number(candles[index + leadBars].closePrice);
    trades.push({ win: cellContains(cell, settle), mult, leadBars, t: bar.openTime });
  }
  return trades;
};

const ARMS = {
  baseline: {
    nvdaEntryLead: 2, // ~10m on 5m bars
    nvdaOpenFallback: true,
    nvdaOpenMult: 1.6,
    nvdaClosedMult: 1.5,
    btcLead: 2,
    btcEntryMinBars: 1,
    btcEntryMaxBars: 2,
    btcWhitelist: '',
    btcMult: 1.8
  },
  proposed: {
    nvdaEntryLead: 1, // ~5m
    nvdaOpenFallback: false,
    nvdaOpenMult: 1.6,
    nvdaClosedMult: 1.5,
    btcLead: 1,
    btcEntryMinBars: 1,
    btcEntryMaxBars: 1,
    btcWhitelist: '0,1,2,3,4,5,6,7,8',
    btcMult: 1.8
  }
};

const runArm = (name, arm, { nvda5m, nvda1h, btc5m }) => {
  const nvdaClosed5m = summarize(
    nvdaClosedSurvival(nvda5m, {
      leadBars: arm.nvdaEntryLead,
      maxSpread: 1.5,
      mult: arm.nvdaClosedMult,
      sampleEvery: 1
    }),
    `${name}_nvda_closed_5m`
  );
  const nvdaOpen5m = summarize(
    nvdaOpenSignals(nvda5m, {
      leadBars: arm.nvdaEntryLead,
      mult: arm.nvdaOpenMult,
      allowFallback: arm.nvdaOpenFallback
    }),
    `${name}_nvda_open_5m`
  );
  const nvdaClosed1h = summarize(
    nvdaClosedSurvival(nvda1h, {
      leadBars: 1,
      maxSpread: 3.0,
      mult: arm.nvdaClosedMult,
      sampleEvery: 1
    }),
    `${name}_nvda_closed_1h`
  );
  const btc = summarize(
    btcVolV2(btc5m, {
      leadBars: arm.btcLead,
      mult: arm.btcMult,
      entryMinBars: arm.btcEntryMinBars,
      entryMaxBars: arm.btcEntryMaxBars,
      whitelist: arm.btcWhitelist,
      sampleEvery: 1
    }),
    `${name}_btc_vol_v2`
  );

  return {
    name,
    arm,
    nvda_closed_5m: nvdaClosed5m,
    nvda_open_5m: nvdaOpen5m,
    nvda_closed_1h_proxy: nvdaClosed1h,
    btc_vol_v2: btc,
    combined_5m_pnl: round(nvdaClosed5m.pnl + nvdaOpen5m.pnl + btc.pnl)
  };
};

const manifestPath = path.join(DATA, 'long-fetch-manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error('Missing long-fetch-manifest.json — run scripts/fetch-long-ohlcv.js first');
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

console.log('loading datasets...');
const nvda5m = loadCandles(manifest.files.nvda5m.file);
const nvda1h = loadCandles(manifest.files.nvda1h.file);
const btc5m = loadCandles(manifest.files.btc.file);
console.log({
  nvda5m: nvda5m.length,
  nvda1h: nvda1h.length,
  btc5m: btc5m.length
});

const results = {
  generatedAt: new Date().toISOString(),
  data: manifest.files,
  assumption: 'Fixed multipliers; settlement = close of entry+lead bar; BTC/NVDA prices are exchange/Yahoo proxies, not GridArena odds.',
  arms: {}
};

for (const [name, arm] of Object.entries(ARMS)) {
  console.log(`running arm ${name}...`);
  results.arms[name] = runArm(name, arm, { nvda5m, nvda1h, btc5m });
}

const out = path.join(DATA, 'long-strategy-compare.json');
fs.writeFileSync(out, JSON.stringify(results, null, 2));
console.log(JSON.stringify({
  baseline: {
    closed5m: results.arms.baseline.nvda_closed_5m,
    open5m: results.arms.baseline.nvda_open_5m,
    closed1h: results.arms.baseline.nvda_closed_1h_proxy,
    btc: results.arms.baseline.btc_vol_v2,
    combined: results.arms.baseline.combined_5m_pnl
  },
  proposed: {
    closed5m: results.arms.proposed.nvda_closed_5m,
    open5m: results.arms.proposed.nvda_open_5m,
    closed1h: results.arms.proposed.nvda_closed_1h_proxy,
    btc: results.arms.proposed.btc_vol_v2,
    combined: results.arms.proposed.combined_5m_pnl
  }
}, null, 2));
console.log(`wrote ${out}`);
