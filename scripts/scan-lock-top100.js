#!/usr/bin/env node
/**
 * Full Top100 scan: real GridArena settled trades filtered to our lock windows.
 * Outputs data/backtest/lock-top100-scan.json
 */
import fs from 'fs';
import path from 'path';
import { usEquitySessionPhase } from '../src/adapters/live-market.js';

const API = process.env.GRIDARENA_API_BASE || 'https://api-server-production-1dbf.up.railway.app';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'data/backtest/lock-top100-scan.json');
const CONCURRENCY = 6;

const round = (v, d = 2) => Number((+v).toFixed(d));
const median = values => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

const loadAddresses = () => {
  const btc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/backtest/leaderboard-btc.json'), 'utf8'));
  const nv = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/backtest/leaderboard-nvda-open.json'), 'utf8'));
  const set = new Set();
  for (const section of ['byScore', 'byQuality', 'byPnl']) {
    for (const w of btc[section] || []) set.add(String(w.addr).toLowerCase());
  }
  for (const w of [...(nv.all || []), ...(nv.topOpen || []), ...(nv.qualityOpen || [])]) {
    set.add(String(w.addr).toLowerCase());
  }
  return [...set];
};

const fetchPositions = async (address, attempt = 1) => {
  try {
    const response = await fetch(`${API}/api/v1/position/${address}?limit=500`);
    const payload = await response.json();
    if (!response.ok || !payload.success) {
      throw new Error(`${response.status} ${JSON.stringify(payload).slice(0, 120)}`);
    }
    return payload.result?.items || [];
  } catch (error) {
    if (attempt >= 4) throw error;
    await sleep(400 * attempt);
    return fetchPositions(address, attempt + 1);
  }
};

const normalize = (position, address) => {
  const status = String(position.status || '').toLowerCase();
  if (!['won', 'lost'].includes(status)) return null;
  const amount = Number(position.amount || 0);
  const payout = Number(position.payout || 0);
  if (!(amount > 0)) return null;
  const created = new Date(position.createdAt).getTime();
  const close = new Date(position.timebucket).getTime();
  if (!Number.isFinite(created) || !Number.isFinite(close)) return null;
  const entrySec = (close - created) / 1000;
  if (!(entrySec >= 0 && entrySec < 7200)) return null;
  const assetRaw = String(position.asset || '').toLowerCase();
  const isBtc = assetRaw.includes('btc');
  const isNvda = assetRaw.includes('nvda');
  if (!isBtc && !isNvda) return null;
  const impliedMult = status === 'won' ? payout / amount : null;
  const phase = isNvda ? usEquitySessionPhase(new Date(created)) : null;
  return {
    address,
    asset: isBtc ? 'btc' : 'nvda',
    status,
    won: status === 'won',
    lost: status === 'lost',
    amount,
    payout,
    pnl: payout - amount,
    entrySec,
    impliedMult,
    phase,
    bucketSize: Number(position.bucketSize || 0)
  };
};

const summarize = (rows, label) => {
  const stake = rows.reduce((s, r) => s + r.amount, 0);
  const pnl = rows.reduce((s, r) => s + r.pnl, 0);
  const wins = rows.filter(r => r.won);
  const winMults = wins.map(r => r.impliedMult).filter(Number.isFinite);
  const wallets = new Set(rows.map(r => r.address));
  return {
    label,
    n: rows.length,
    wallets: wallets.size,
    wins: wins.length,
    losses: rows.length - wins.length,
    wr: rows.length ? round(100 * wins.length / rows.length, 1) : 0,
    stake: round(stake),
    pnl: round(pnl),
    roi: stake ? round(100 * pnl / stake, 1) : 0,
    medStake: round(median(rows.map(r => r.amount)) || 0, 2),
    medEntrySec: round(median(rows.map(r => r.entrySec)) || 0, 0),
    winMedMult: round(median(winMults) || 0, 3),
    winAvgMult: winMults.length ? round(winMults.reduce((a, b) => a + b, 0) / winMults.length, 3) : null,
    beWrAtMedMult: winMults.length ? round(100 / median(winMults), 1) : null
  };
};

const perWallet = (rows, minN = 5) => {
  const by = new Map();
  for (const row of rows) {
    if (!by.has(row.address)) by.set(row.address, []);
    by.get(row.address).push(row);
  }
  return [...by.entries()]
    .map(([address, list]) => ({ address, ...summarize(list, address) }))
    .filter(w => w.n >= minN)
    .sort((a, b) => b.pnl - a.pnl);
};

const mapPool = async (addresses, mapper) => {
  const out = [];
  let index = 0;
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (index < addresses.length) {
      const i = index++;
      const address = addresses[i];
      try {
        const items = await fetchPositions(address);
        out.push(mapper(address, items));
      } catch (error) {
        out.push({ address, error: String(error.message || error), items: [] });
      }
      if ((i + 1) % 10 === 0) console.error(`fetched ${i + 1}/${addresses.length}`);
    }
  });
  await Promise.all(workers);
  return out;
};

const addresses = loadAddresses();
console.error(`scanning ${addresses.length} wallets...`);

const fetched = await mapPool(addresses, (address, items) => ({
  address,
  items: items.map(item => normalize(item, address)).filter(Boolean)
}));

const all = fetched.flatMap(entry => entry.items || []);
const errors = fetched.filter(entry => entry.error).length;

// Strategy-aligned cohorts
const btcLock = all.filter(t => t.asset === 'btc' && t.entrySec >= 15 && t.entrySec <= 60);
const btcLockLowMult = btcLock.filter(t => t.lost || (t.won && t.impliedMult <= 1.45));
const btcLockVeryLow = btcLock.filter(t => t.lost || (t.won && t.impliedMult <= 1.25));
const btcLock15_90 = all.filter(t => t.asset === 'btc' && t.entrySec >= 15 && t.entrySec <= 90);
// Optimized v2: narrower late window + tighter max win mult
const btcLockV2 = all.filter(t => t.asset === 'btc' && t.entrySec >= 20 && t.entrySec <= 50);
const btcLockV2Tight = btcLockV2.filter(t => t.lost || (t.won && t.impliedMult >= 1.05 && t.impliedMult <= 1.30));

const nvdaCoreLock = all.filter(t =>
  t.asset === 'nvda' && t.phase === 'core' && t.entrySec >= 15 && t.entrySec <= 75
);
const nvdaCoreLowMult = nvdaCoreLock.filter(t => t.lost || (t.won && t.impliedMult <= 1.6));
const nvdaOpenLate = all.filter(t =>
  t.asset === 'nvda' && t.phase && t.phase !== 'closed' && t.entrySec >= 10 && t.entrySec <= 90
);
const nvdaOpenVeryLate = all.filter(t =>
  t.asset === 'nvda' && t.phase && t.phase !== 'closed' && t.entrySec >= 5 && t.entrySec <= 60
);
const nvdaOpenLowMult = nvdaOpenLate.filter(t => t.lost || (t.won && t.impliedMult <= 1.6));
// Optimized v2: later core window + tighter mult band
const nvdaCoreV2 = all.filter(t =>
  t.asset === 'nvda' && t.phase === 'core' && t.entrySec >= 10 && t.entrySec <= 55
);
const nvdaCoreV2Tight = nvdaCoreV2.filter(t => t.lost || (t.won && t.impliedMult >= 1.05 && t.impliedMult <= 1.35));

// Controls: mid-window (not our lock)
const btcMid = all.filter(t => t.asset === 'btc' && t.entrySec >= 240 && t.entrySec <= 480);
const nvdaClosed = all.filter(t => t.asset === 'nvda' && t.phase === 'closed');

const profitableShare = rows => {
  const wallets = perWallet(rows, 3);
  if (!wallets.length) return null;
  const profitable = wallets.filter(w => w.pnl > 0).length;
  return {
    walletsGe3: wallets.length,
    profitableWallets: profitable,
    profitableShare: round(100 * profitable / wallets.length, 1),
    top5: wallets.slice(0, 5).map(w => ({
      address: w.address,
      n: w.n, wr: w.wr, pnl: w.pnl, roi: w.roi, medMult: w.winMedMult
    })),
    bottom5: wallets.slice(-5).reverse().map(w => ({
      address: w.address,
      n: w.n, wr: w.wr, pnl: w.pnl, roi: w.roi, medMult: w.winMedMult
    }))
  };
};

const report = {
  generatedAt: new Date().toISOString(),
  source: 'GridArena /api/v1/position/{addr} for Top100 wallets from leaderboard snapshots',
  reliability: [
    'Settled won/lost only; real amount/payout.',
    'entrySec = timebucket - createdAt.',
    'Multiplier only known on wins (payout/amount); low-mult cohorts keep ALL losses in window.',
    'Cannot verify cell-centering / 60s stability / quote curve from API — time+asset(+win mult) only.',
    'Each wallet capped at latest 500 positions.'
  ],
  scan: {
    walletsRequested: addresses.length,
    walletsOk: addresses.length - errors,
    fetchErrors: errors,
    settledTrades: all.length,
    btcTrades: all.filter(t => t.asset === 'btc').length,
    nvdaTrades: all.filter(t => t.asset === 'nvda').length
  },
  cohorts: {
    // before
    btc_v1_15_60s: summarize(btcLock, 'btc_v1_15_60s'),
    btc_v1_15_60s_m_le_1_45: summarize(btcLockLowMult, 'btc_v1_15_60s_m<=1.45'),
    btc_v1_15_60s_m_le_1_25: summarize(btcLockVeryLow, 'btc_v1_15_60s_m<=1.25'),
    // after (optimized)
    btc_v2_20_50s: summarize(btcLockV2, 'btc_v2_20_50s'),
    btc_v2_20_50s_m_1_05_1_30: summarize(btcLockV2Tight, 'btc_v2_20_50s_m_1.05_1.30'),
    btc_mid_240_480s_control: summarize(btcMid, 'btc_240_480s_control'),
    nvda_v1_core_15_75s: summarize(nvdaCoreLock, 'nvda_v1_core_15_75s'),
    nvda_v1_core_15_75s_m_le_1_6: summarize(nvdaCoreLowMult, 'nvda_v1_core_m<=1.6'),
    nvda_v2_core_10_55s: summarize(nvdaCoreV2, 'nvda_v2_core_10_55s'),
    nvda_v2_core_10_55s_m_1_05_1_35: summarize(nvdaCoreV2Tight, 'nvda_v2_core_m_1.05_1.35'),
    nvda_open_5_60s: summarize(nvdaOpenVeryLate, 'nvda_open_5_60s'),
    nvda_closed_control: summarize(nvdaClosed, 'nvda_closed_control')
  },
  walletDispersion: {
    btc_v1_m_le_1_45: profitableShare(btcLockLowMult),
    btc_v2_m_1_05_1_30: profitableShare(btcLockV2Tight),
    nvda_v1_core: profitableShare(nvdaCoreLock),
    nvda_v2_core_tight: profitableShare(nvdaCoreV2Tight)
  },
  verdictInputs: {
    before: { btc: '15-60s / maxWinMult 1.45', nvda: 'core 15-75s / maxWinMult 1.6' },
    after: { btc: '20-50s / winMult 1.05-1.30', nvda: 'core 10-55s / winMult 1.05-1.35' },
    codeExtras: [
      'minProbability 0.88',
      'driftBuffer 0.7',
      'path must stay in cell',
      'smaller caps / 1-loss cooldown',
      'locks default OFF'
    ]
  }
};

fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  scan: report.scan,
  cohorts: report.cohorts,
  walletDispersion: Object.fromEntries(
    Object.entries(report.walletDispersion).map(([k, v]) => [k, v && {
      walletsGe3: v.walletsGe3,
      profitableShare: v.profitableShare,
      top1: v.top5?.[0],
      worst: v.bottom5?.[0]
    }])
  )
}, null, 2));
console.error(`wrote ${OUT}`);
