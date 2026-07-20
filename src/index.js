import { loadConfig } from './config.js';
import { StateStore } from './state.js';
import { evaluateSignal } from './strategy.js';
import {
  recordOpened, recordSettlement, updateDailyLossCircuit, updateLossStreakCircuit, walletDailyPnl
} from './risk.js';
import { settlementEdgeSnapshot } from './edge-report.js';
import { PaperExecutor } from './adapters/paper.js';
import { FileMarket } from './adapters/file-market.js';
import { LiveMarket } from './adapters/live-market.js';

const config = loadConfig();
const store = new StateStore(config.stateFile);
const api = config.marketFile ? new FileMarket(config.marketFile) : new LiveMarket(config);
const executor = config.mode === 'paper'
  ? new PaperExecutor(config)
  : new (await import('./adapters/viem-executor.js')).ViemExecutor(config);
const prices = [];
let stopping = false;

const log = (event, data = {}) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...data }));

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
    state.remoteOpenPositions = remote.filter(item => String(item.status).toLowerCase() === 'open').length;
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
  const dailyCircuit = updateDailyLossCircuit(
    state, state.walletDailyPnl ?? state.dailyPnl, state.availableBalance, config
  );
  if (dailyCircuit.resumed) log('daily_loss_cooldown_resumed');
  if (dailyCircuit.blocked) {
    if (config.mode === 'live' || dailyCircuit.changed) await store.save(state);
    return log('skip', { reason: 'daily_loss_cooldown', resumesAt: new Date(dailyCircuit.resumesAt).toISOString() });
  }
  const circuit = updateLossStreakCircuit(state, config);
  if (config.mode === 'live' || circuit.changed || dailyCircuit.changed) await store.save(state);
  if (circuit.resumed) log('loss_streak_resumed');
  if (circuit.blocked) {
    return log('skip', { reason: 'loss_streak_cooldown', resumesAt: new Date(circuit.resumesAt).toISOString() });
  }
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

  const evaluated = markets.map(market => ({ market, decision: evaluateSignal({ market, prices, state, config }) }));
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
