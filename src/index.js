import { loadConfig } from './config.js';
import { StateStore } from './state.js';
import { evaluateSignal } from './strategies/index.js';
import {
  countActiveOpenPositions, isStaleOpenPosition, recordOpened, recordSettlement,
  sharedDailyPnl, updateDailyLossCircuit, updateLossStreakCircuit, walletDailyPnl
} from './risk.js';
import { settlementEdgeSnapshot } from './edge-report.js';
import { PaperExecutor } from './adapters/paper.js';
import { FileMarket } from './adapters/file-market.js';
import { LiveMarket } from './adapters/live-market.js';
import fs from 'fs';
import path from 'path';

const config = loadConfig();
const store = new StateStore(config.stateFile);
const api = config.marketFile ? new FileMarket(config.marketFile) : new LiveMarket(config);
const executor = config.mode === 'paper'
  ? new PaperExecutor(config)
  : new (await import('./adapters/viem-executor.js')).ViemExecutor(config);
const prices = [];
let stopping = false;
const shadowLogPath = path.resolve(path.dirname(config.stateFile || './data/state.json'), 'lock-shadow.jsonl');

const log = (event, data = {}) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...data }));

const appendShadow = (market, decision) => {
  if (!config.btcSettlementLockDryRun || !decision?.shadow) return;
  const row = {
    time: new Date().toISOString(),
    asset: market.asset,
    roundId: market.roundId,
    secondsToClose: market.secondsToClose,
    price: market.price,
    multiplier: market.multiplier,
    wouldEnter: Boolean(decision.shadow.ok),
    reason: decision.shadow.ok ? 'accept' : decision.shadow.reason,
    order: decision.shadow.ok ? {
      amount: decision.shadow.order.amount,
      quotedMultiplier: decision.shadow.order.quotedMultiplier,
      survivalProbability: decision.shadow.order.survivalProbability,
      expectedEdge: decision.shadow.order.expectedEdge,
      cellEdgeFraction: decision.shadow.order.cellEdgeFraction,
      range: decision.shadow.order.range
    } : undefined
  };
  fs.mkdirSync(path.dirname(shadowLogPath), { recursive: true });
  fs.appendFileSync(shadowLogPath, `${JSON.stringify(row)}\n`);
  log('btc_lock_shadow', row);
};

async function tick() {
  const state = await store.load();
  if (state.pendingEdgeReport) {
    log('daily_edge_report', state.pendingEdgeReport);
    state.pendingEdgeReport = null;
  }
  if (config.tradingEnabled === false) {
    return log('skip', { reason: 'trading_disabled', asset: config.asset });
  }
  state.availableBalance = await executor.availableBalance();
  if (config.mode === 'live') {
    const remote = await executor.positions();
    state.walletDailyPnl = walletDailyPnl(remote);
    const nowMs = Date.now();
    const staleSeconds = Number(config.staleOpenPositionSeconds ?? 900);
    const remoteOpen = remote.filter(item => String(item.status).toLowerCase() === 'open');
    const staleRemote = remoteOpen.filter(item => isStaleOpenPosition(item, nowMs, staleSeconds));
    state.remoteOpenPositions = countActiveOpenPositions(remote, { now: nowMs, staleSeconds });
    if (staleRemote.length) {
      log('stale_open_ignored', {
        ignored: staleRemote.length,
        activeOpen: state.remoteOpenPositions,
        staleSeconds,
        ids: staleRemote.slice(0, 5).map(item => item.id)
      });
    }
    for (const local of state.positions.filter(item => item.status === 'open')) {
      const match = remote.find(item => String(item.id).toLowerCase() === String(local.id).toLowerCase());
      const status = String(match?.status || '').toLowerCase();
      if (['won', 'lost', 'refunded'].includes(status)) {
        recordSettlement(state, local.id,
          Number(match.payout || (status === 'refunded' ? local.amount : 0)), config);
        log('position_settled', settlementEdgeSnapshot(local));
      }
    }
    if (config.autoClaim) {
      const claim = await executor.claimAll(config.asset);
      if (claim.claimed) log('rewards_claimed', claim);
    }
  }
  const closedDailyPnl = sharedDailyPnl(state, state.walletDailyPnl);
  const dailyCircuit = updateDailyLossCircuit(
    state, closedDailyPnl, state.availableBalance, config
  );
  if (dailyCircuit.resumed) log('daily_loss_cooldown_resumed');
  if (dailyCircuit.blocked && dailyCircuit.changed) {
    log('daily_loss_cooldown', {
      scope: 'shared_closed',
      dailyPnl: closedDailyPnl,
      resumesAt: new Date(dailyCircuit.resumesAt).toISOString()
    });
  }
  const circuit = updateLossStreakCircuit(state, config);
  if (config.mode === 'live' || circuit.changed || dailyCircuit.changed) await store.save(state);
  if (circuit.resumed) log('loss_streak_resumed');
  if (circuit.blocked && circuit.changed) {
    log('loss_streak_cooldown', {
      scope: 'shared_closed',
      resumesAt: new Date(circuit.resumesAt).toISOString()
    });
  }
  // Shared circuits only gate closed/legacy paths inside evaluateSignal.
  // Isolated RTH lock keeps trading on its own profile budgets.
  const markets = api.currentMarkets ? await api.currentMarkets() : [await api.currentMarket()];
  for (const market of markets) market.timestamp ||= Date.now();
  const marketSample = markets[0];
  prices.push({ timestamp: marketSample.timestamp, price: marketSample.price });
  const oldest = Date.now() - Math.max(
    config.stabilitySeconds * 2000,
    ((Number(config.btcContractionWindowSeconds || 0) + Number(config.btcPriorWindowSeconds || 0)) * 1000) || 0,
    600000
  );
  while (prices[0]?.timestamp < oldest) prices.shift();

  const evaluated = markets.map(market => {
    const decision = evaluateSignal({ market, prices, state, config });
    appendShadow(market, decision);
    return { market, decision };
  });
  const selected = evaluated
    .filter(item => item.decision.ok)
    .sort((a, b) => b.decision.order.expectedEdge - a.decision.order.expectedEdge)[0];
  if (!selected) {
    const best = evaluated.sort((a, b) => b.market.multiplier - a.market.multiplier)[0];
    return log('skip', { reason: best.decision.reason, roundId: best.market.roundId });
  }
  const { decision } = selected;

  const result = await executor.open(decision.order);
  recordOpened(state, decision.order, result);
  await store.save(state);
  log(config.mode === 'paper' ? 'paper_open' : 'position_opened', {
    order: {
      asset: decision.order.asset,
      roundId: decision.order.roundId,
      amount: decision.order.amount,
      quotedMultiplier: decision.order.quotedMultiplier,
      requiredMultiplier: decision.order.requiredMultiplier,
      survivalProbability: decision.order.survivalProbability,
      expectedEdge: decision.order.expectedEdge,
      strategyProfile: decision.order.strategyProfile,
      signalType: decision.order.signalType,
      sizingTier: decision.order.sizingTier,
      secondsToClose: decision.order.secondsToClose,
      sessionPhase: decision.order.sessionPhase,
      contractionRatio: decision.order.contractionRatio,
      cellEdgeFraction: decision.order.cellEdgeFraction
    },
    result
  });
}

async function main() {
  log('started', { mode: config.mode, asset: config.asset });
  while (!stopping) {
    try { await tick(); }
    catch (error) { log('error', { message: error.message }); }
    if (config.runOnce) break;
    await new Promise(resolve => setTimeout(resolve, config.pollIntervalMs));
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; });
await main();
