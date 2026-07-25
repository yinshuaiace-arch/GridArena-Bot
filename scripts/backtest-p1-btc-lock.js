#!/usr/bin/env node
/**
 * P1 reliable backtest for BTC settlement-lock (model wallet #9).
 *
 * Reliability contract (intentionally strict):
 * - Outcomes: GridArena settled won/lost only (real stake / payout).
 * - Entry clock: timebucket - createdAt (no proxy bars).
 * - Path filters: Binance BTCUSDT aggTrades at entry (GridArena tracks Binance-like index;
 *   Coinbase diverges — do not use Coinbase for this replay).
 * - NO win-multiplier entry filters (winMult is only known after wins → look-ahead).
 * - Chronological holdout on #9; OOS late-window books from other leaderboard wallets.
 *
 * Usage: node scripts/backtest-p1-btc-lock.js
 * Output: data/backtest/p1-btc-lock.json
 */
import fs from 'fs';
import path from 'path';
import { loadConfig } from '../src/config.js';
import { evaluateBtcSettlementLock } from '../src/strategies/btc-settlement-lock.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'data/backtest/p1-btc-lock.json');
const API = process.env.GRIDARENA_API_BASE || 'https://api-server-production-1dbf.up.railway.app';
const REF9 = '0x31652d22606f520011642614ddc8d8e8ed94b6f8';
const UNIT = 10;

const round = (v, d = 2) => Number((+v).toFixed(d));
const median = values => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

const decodeCell = (position) => {
  const width = Number(position.bucketSize || 100);
  let lower = Number(position.priceRangeLow);
  let upper = Number(position.priceRangeHigh);
  // API stores BTC cells as USD/1e6 (e.g. 0.0641 → 64100).
  if (Number.isFinite(lower) && Number.isFinite(upper) && upper > lower && upper < 10) {
    lower *= 1e6;
    upper *= 1e6;
  }
  if (!(Number.isFinite(lower) && Number.isFinite(upper) && upper > lower)) return null;
  return { lower, upper, width: width > 0 ? width : upper - lower };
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
    await sleep(350 * attempt);
    return fetchPositions(address, attempt + 1);
  }
};

const normalizeBtc = (position, address) => {
  const status = String(position.status || '').toLowerCase();
  if (!['won', 'lost'].includes(status)) return null;
  if (!String(position.asset || '').toUpperCase().includes('BTC')) return null;
  const amount = Number(position.amount || 0);
  const payout = Number(position.payout || 0);
  if (!(amount > 0)) return null;
  const createdAt = new Date(position.createdAt).getTime();
  const closeAt = new Date(position.timebucket).getTime();
  if (!Number.isFinite(createdAt) || !Number.isFinite(closeAt)) return null;
  const entrySec = (closeAt - createdAt) / 1000;
  if (!(entrySec >= 0 && entrySec < 7200)) return null;
  const cell = decodeCell(position);
  if (!cell) return null;
  return {
    id: position.id,
    address,
    status,
    won: status === 'won',
    amount,
    payout,
    pnl: payout - amount,
    createdAt,
    closeAt,
    entrySec,
    cell,
    utcHour: new Date(createdAt).getUTCHours(),
    winMult: status === 'won' ? payout / amount : null
  };
};

const tradeCache = new Map();
const fetchAggTrades = async (startMs, endMs, attempt = 1) => {
  const key = `${startMs}-${endMs}`;
  if (tradeCache.has(key)) return tradeCache.get(key);
  const url = new URL('https://api.binance.com/api/v3/aggTrades');
  url.searchParams.set('symbol', 'BTCUSDT');
  url.searchParams.set('startTime', String(startMs));
  url.searchParams.set('endTime', String(endMs));
  url.searchParams.set('limit', '1000');
  try {
    const response = await fetch(url, { headers: { 'User-Agent': 'gridarena-p1' } });
    if (!response.ok) throw new Error(`binance ${response.status}`);
    const rows = await response.json();
    const samples = (Array.isArray(rows) ? rows : []).map(row => ({
      timestamp: Number(row.T),
      price: Number(row.p)
    })).filter(s => Number.isFinite(s.timestamp) && Number.isFinite(s.price));
    tradeCache.set(key, samples);
    return samples;
  } catch (error) {
    if (attempt >= 4) throw error;
    await sleep(400 * attempt);
    return fetchAggTrades(startMs, endMs, attempt + 1);
  }
};

const summarize = (rows, label) => {
  const stake = rows.reduce((s, r) => s + r.amount, 0);
  const pnl = rows.reduce((s, r) => s + r.pnl, 0);
  const wins = rows.filter(r => r.won);
  const unitPnl = rows.reduce((s, r) => s + (r.won ? UNIT * ((r.winMult || 1) - 1) : -UNIT), 0);
  const unitStake = rows.length * UNIT;
  const winMults = wins.map(r => r.winMult).filter(Number.isFinite);
  return {
    label,
    n: rows.length,
    wins: wins.length,
    losses: rows.length - wins.length,
    wr: rows.length ? round(100 * wins.length / rows.length, 1) : 0,
    stake: round(stake),
    pnl: round(pnl),
    roi: stake ? round(100 * pnl / stake, 1) : null,
    equalStakePnl: round(unitPnl),
    equalStakeRoi: unitStake ? round(100 * unitPnl / unitStake, 1) : null,
    medEntrySec: round(median(rows.map(r => r.entrySec)) || 0, 0),
    medStake: round(median(rows.map(r => r.amount)) || 0, 2),
    winMedMult: winMults.length ? round(median(winMults), 3) : null,
    beWrAtMedMult: winMults.length ? round(100 / median(winMults), 1) : null
  };
};

const bootstrapEqualStakeRoi = (rows, draws = 2000) => {
  if (rows.length < 8) return null;
  const unit = rows.map(r => (r.won ? (r.winMult || 1) - 1 : -1));
  const samples = [];
  for (let i = 0; i < draws; i += 1) {
    let sum = 0;
    for (let j = 0; j < unit.length; j += 1) {
      sum += unit[Math.floor(Math.random() * unit.length)];
    }
    samples.push(100 * sum / unit.length);
  }
  samples.sort((a, b) => a - b);
  return {
    mean: round(samples.reduce((a, b) => a + b, 0) / samples.length, 2),
    p05: round(samples[Math.floor(draws * 0.05)], 2),
    p50: round(samples[Math.floor(draws * 0.5)], 2),
    p95: round(samples[Math.floor(draws * 0.95)], 2),
    probPositive: round(100 * samples.filter(v => v > 0).length / samples.length, 1)
  };
};

const emptyState = () => ({
  processedRounds: {},
  positions: [],
  profiles: {},
  rangeLosses: {},
  availableBalance: 5000,
  recoveryMode: false
});

const replayPathFilter = async (trade, config) => {
  const stabilitySeconds = Number(config.btcSettlementLockStabilitySeconds ?? 60);
  const startMs = trade.createdAt - stabilitySeconds * 1000;
  const endMs = trade.createdAt + 1000;
  let samples;
  try {
    samples = await fetchAggTrades(startMs, endMs);
  } catch (error) {
    return { ok: false, reason: `price_fetch_failed:${error.message}`, price: null };
  }
  if (samples.length < Number(config.btcSettlementLockMinStabilitySamples ?? 4)) {
    return { ok: false, reason: 'btc_lock_insufficient_history', price: samples.at(-1)?.price ?? null, samples: samples.length };
  }
  // Price nearest to entry.
  let price = samples[0].price;
  let best = Math.abs(samples[0].timestamp - trade.createdAt);
  for (const sample of samples) {
    const distance = Math.abs(sample.timestamp - trade.createdAt);
    if (distance < best) {
      best = distance;
      price = sample.price;
    }
  }
  const recent = samples.filter(s => s.timestamp >= startMs && s.timestamp <= trade.createdAt + 50);
  // Neutral quoted mult inside configured band — never use realized winMult.
  const midMult = (
    Number(config.btcSettlementLockMinMultiplier)
    + Number(config.btcSettlementLockMaxMultiplier)
  ) / 2;
  const market = {
    asset: 'btc',
    roundId: `replay:${trade.id}`,
    timebucket: new Date(trade.closeAt).toISOString(),
    rowIndex: 0,
    price,
    gridWidth: trade.cell.width,
    secondsToClose: trade.entrySec,
    timestamp: trade.createdAt,
    closeTimestamp: trade.closeAt,
    multiplier: midMult,
    quote: null
  };
  const decision = evaluateBtcSettlementLock({
    market,
    prices: recent,
    state: emptyState(),
    config
  });
  return {
    ok: decision.ok,
    reason: decision.ok ? 'accept' : decision.reason,
    price: round(price, 2),
    samples: recent.length,
    survivalProbability: decision.order?.survivalProbability ?? null,
    cellEdgeFraction: decision.order?.cellEdgeFraction ?? null,
    // Diagnostic only — not used for accept:
    cellContainsPrice: price >= trade.cell.lower && price < trade.cell.upper,
    chosenCell: trade.cell
  };
};

const loadOosAddresses = () => {
  const board = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/backtest/leaderboard-btc.json'), 'utf8'));
  const ranked = [...(board.byScore || [])]
    .filter(w => Number(w.btcN || 0) >= 30)
    .map(w => String(w.addr).toLowerCase())
    .filter(addr => addr !== REF9.toLowerCase());
  return [...new Set(ranked)].slice(0, 12);
};

async function main() {
  // Path-replay uses live lock gates; never enable live or dry-run trading here.
  process.env.BTC_SETTLEMENT_LOCK_ENABLED = 'false';
  process.env.BTC_SETTLEMENT_LOCK_DRY_RUN = 'false';
  process.env.MODE ||= 'paper';
  process.env.ASSET ||= 'btc';
  const config = loadConfig(process.env);

  console.log('fetching #9…');
  const refRaw = await fetchPositions(REF9);
  const refAll = refRaw.map(p => normalizeBtc(p, REF9)).filter(Boolean)
    .sort((a, b) => a.createdAt - b.createdAt);

  const windowV2 = refAll.filter(t => t.entrySec >= 20 && t.entrySec <= 50);
  const windowWide = refAll.filter(t => t.entrySec >= 15 && t.entrySec <= 60);
  const midControl = refAll.filter(t => t.entrySec >= 240 && t.entrySec <= 480);

  console.log(`#9 BTC settled=${refAll.length} late20-50=${windowV2.length} late15-60=${windowWide.length}`);
  console.log('replaying Binance path filters on late20-50 (no winMult)…');

  const replayed = [];
  for (let i = 0; i < windowV2.length; i += 1) {
    const trade = windowV2[i];
    const path = await replayPathFilter(trade, config);
    replayed.push({ ...trade, path });
    if ((i + 1) % 10 === 0 || i === windowV2.length - 1) {
      console.log(`  path ${i + 1}/${windowV2.length}`);
    }
    await sleep(80);
  }

  const accepted = replayed.filter(t => t.path.ok);
  const rejected = replayed.filter(t => !t.path.ok);
  const rejectReasons = {};
  for (const trade of rejected) {
    rejectReasons[trade.path.reason] = (rejectReasons[trade.path.reason] || 0) + 1;
  }

  const cut = Math.max(1, Math.floor(replayed.length * 0.7));
  const train = replayed.slice(0, cut);
  const holdout = replayed.slice(cut);
  const trainAcc = train.filter(t => t.path.ok);
  const holdAcc = holdout.filter(t => t.path.ok);

  console.log('fetching OOS wallets (time-window only, no path / no winMult)…');
  const oosAddrs = loadOosAddresses();
  const oosLate = [];
  const oosMid = [];
  let oosErrors = 0;
  for (const addr of oosAddrs) {
    try {
      const items = await fetchPositions(addr);
      const trades = items.map(p => normalizeBtc(p, addr)).filter(Boolean);
      oosLate.push(...trades.filter(t => t.entrySec >= 20 && t.entrySec <= 50));
      oosMid.push(...trades.filter(t => t.entrySec >= 240 && t.entrySec <= 480));
      await sleep(120);
    } catch {
      oosErrors += 1;
    }
  }

  const perWallet = (rows, minN = 5) => {
    const by = new Map();
    for (const row of rows) {
      if (!by.has(row.address)) by.set(row.address, []);
      by.get(row.address).push(row);
    }
    const list = [...by.entries()]
      .map(([address, listRows]) => ({ address, ...summarize(listRows, address) }))
      .filter(w => w.n >= minN);
    const profitable = list.filter(w => w.pnl > 0).length;
    return {
      walletsGeMin: list.length,
      profitableWallets: profitable,
      profitableShare: list.length ? round(100 * profitable / list.length, 1) : null,
      medianRoi: round(median(list.map(w => w.roi).filter(Number.isFinite)) || 0, 1),
      medianEqualStakeRoi: round(median(list.map(w => w.equalStakeRoi).filter(Number.isFinite)) || 0, 1)
    };
  };

  const refLateSummary = summarize(windowV2, 'ref9_late_20_50');
  const acceptedSummary = summarize(accepted, 'ref9_path_accept');
  const holdSummary = summarize(holdAcc, 'ref9_holdout_path_accept');
  const oosLateSummary = summarize(oosLate, 'oos_late_20_50_time_only');
  const oosMidSummary = summarize(oosMid, 'oos_mid_240_480_control');

  const bootRef = bootstrapEqualStakeRoi(windowV2);
  const bootAcc = bootstrapEqualStakeRoi(accepted);
  const bootHold = bootstrapEqualStakeRoi(holdAcc);
  const bootOos = bootstrapEqualStakeRoi(oosLate);

  // Strict go/no-go — all must hold for "paper candidate".
  const gates = {
    refLateEqualStakePositive: (refLateSummary.equalStakeRoi || 0) > 0,
    refLateBootstrapP05Positive: Boolean(bootRef && bootRef.p05 > 0),
    pathAcceptNotEmpty: accepted.length >= 8,
    pathAcceptEqualStakePositive: (acceptedSummary.equalStakeRoi || 0) > 0,
    pathAcceptBootstrapP05NonNegative: Boolean(bootAcc && bootAcc.p05 >= 0),
    holdoutAcceptN: holdAcc.length >= 3,
    holdoutEqualStakePositive: holdAcc.length >= 3 ? (holdSummary.equalStakeRoi || 0) > 0 : false,
    oosLateEqualStakePositive: (oosLateSummary.equalStakeRoi || 0) > 0,
    oosWalletMajorityProfitable: (perWallet(oosLate).profitableShare || 0) >= 50,
    noWinMultInAcceptRules: true
  };
  const passCount = Object.values(gates).filter(Boolean).length;
  const gateTotal = Object.keys(gates).length;
  const verdict = passCount === gateTotal
    ? 'PAPER_CANDIDATE'
    : passCount >= gateTotal - 2
      ? 'KEEP_RESEARCHING'
      : 'DO_NOT_ENABLE';

  const report = {
    generatedAt: new Date().toISOString(),
    reliability: {
      outcomes: 'GridArena settled won/lost (real amount/payout)',
      entryClock: 'timebucket - createdAt',
      pathPrice: 'Binance BTCUSDT aggTrades (not Coinbase)',
      forbidden: [
        'OHLC proxy settlement',
        'winMult / payout-based entry filters (look-ahead)',
        'treating Top100 average low-mult pool as #9 skill'
      ],
      limitations: [
        'Cannot reconstruct GridArena quote curve / exact quoted multiplier at entry',
        'Replay uses neutral mid-band multiplier so path/prob gates dominate',
        'OOS wallets: time window only (path replay not applied — API cost / rate limits)',
        '#9 sample is still small; holdout even smaller',
        'Subset of #9 book ≠ live fill quality if we select different cells'
      ]
    },
    referenceWallet: REF9,
    configSnapshot: {
      entryMin: config.btcSettlementLockEntryMinSeconds,
      entryMax: config.btcSettlementLockEntryMaxSeconds,
      minProb: config.btcSettlementLockMinProbability,
      maxSpread: config.btcSettlementLockMaxSpread,
      minEdgeFraction: config.btcSettlementLockMinCellEdgeFraction,
      driftBuffer: config.btcSettlementLockDriftBuffer,
      multBand: [config.btcSettlementLockMinMultiplier, config.btcSettlementLockMaxMultiplier]
    },
    factualBooks: {
      ref9_all_btc: summarize(refAll, 'ref9_all_btc'),
      ref9_late_15_60: summarize(windowWide, 'ref9_late_15_60'),
      ref9_late_20_50: refLateSummary,
      ref9_mid_240_480: summarize(midControl, 'ref9_mid_240_480')
    },
    pathReplay: {
      attempted: replayed.length,
      accepted: accepted.length,
      rejected: rejected.length,
      acceptRate: replayed.length ? round(100 * accepted.length / replayed.length, 1) : 0,
      rejectReasons,
      acceptedBook: acceptedSummary,
      rejectedBook: summarize(rejected, 'ref9_path_reject'),
      bootstrapAcceptedEqualStakeRoi: bootAcc,
      bootstrapLateEqualStakeRoi: bootRef,
      // How often #9's chosen cell contained Binance price at entry
      cellContainsPriceRate: replayed.length
        ? round(100 * replayed.filter(t => t.path.cellContainsPrice).length / replayed.length, 1)
        : null
    },
    chronologicalHoldout: {
      trainN: train.length,
      holdoutN: holdout.length,
      trainAccepted: summarize(trainAcc, 'train_accept'),
      holdoutAccepted: holdSummary,
      bootstrapHoldoutAccepted: bootHold
    },
    oosTimeWindow: {
      walletsRequested: oosAddrs.length,
      fetchErrors: oosErrors,
      late20_50: oosLateSummary,
      mid240_480_control: oosMidSummary,
      lateWalletDispersion: perWallet(oosLate),
      midWalletDispersion: perWallet(oosMid),
      bootstrapLateEqualStakeRoi: bootOos
    },
    gates,
    passCount: `${passCount}/${gateTotal}`,
    verdict,
    nextStep: verdict === 'PAPER_CANDIDATE'
      ? 'Enable BTC_SETTLEMENT_LOCK_DRY_RUN=true on BTC process; keep ENABLED=false. Collect shadow logs ≥2 weeks before any live size.'
      : 'Keep ENABLED=false. Continue dry-run research only; do not size live lock.'
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  // Compact trade dump for audit (no secrets).
  fs.writeFileSync(
    path.join(ROOT, 'data/backtest/p1-btc-lock-trades.json'),
    JSON.stringify({
      generatedAt: report.generatedAt,
      trades: replayed.map(t => ({
        id: t.id,
        createdAt: new Date(t.createdAt).toISOString(),
        entrySec: round(t.entrySec, 1),
        won: t.won,
        amount: t.amount,
        pnl: round(t.pnl, 2),
        winMult: t.winMult != null ? round(t.winMult, 3) : null,
        cell: t.cell,
        pathOk: t.path.ok,
        pathReason: t.path.reason,
        binancePrice: t.path.price,
        cellContainsPrice: t.path.cellContainsPrice,
        survivalProbability: t.path.survivalProbability
      }))
    }, null, 2)
  );

  console.log('\n=== P1 VERDICT ===');
  console.log(JSON.stringify({
    verdict,
    passCount: report.passCount,
    refLate: refLateSummary,
    pathAccept: acceptedSummary,
    holdoutAccept: holdSummary,
    oosLate: oosLateSummary,
    gates
  }, null, 2));
  console.log(`wrote ${OUT}`);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
