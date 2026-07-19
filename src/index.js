import { loadConfig } from './config.js';
import { StateStore } from './state.js';
import { evaluateSignal, selectBestEvaluatedSignal } from './strategy.js';
import { recordOpened, recordSettlement, updateLossStreakCircuit } from './risk.js';
import { PaperExecutor } from './adapters/paper.js';
import { FileMarket } from './adapters/file-market.js';
import { LiveMarket } from './adapters/live-market.js';
import { dynamicRiskConfig } from './sizing.js';

const config = loadConfig();
const store = new StateStore(config.stateFile);
const api = config.marketFile ? new FileMarket(config.marketFile) : new LiveMarket(config);
const executor = config.mode === 'paper'
  ? new PaperExecutor()
  : new (await import('./adapters/viem-executor.js')).ViemExecutor(config);
const prices = [];
let stopping = false;

const log = (event, data = {}) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...data }));

async function tick() {
  const state = await store.load();
  let runtimeConfig = config;
  if (config.mode === 'live') {
    const remote = await executor.positions();
    const remoteOpen = remote.filter(item => String(item.status).toLowerCase() === 'open');
    state.remoteOpenPositions = remoteOpen.length;
    for (const local of state.positions.filter(item => item.status === 'open')) {
      const match = remote.find(item => String(item.id).toLowerCase() === String(local.id).toLowerCase());
      const status = String(match?.status || '').toLowerCase();
      if (['won', 'lost', 'refunded'].includes(status)) {
        recordSettlement(
          state,
          local.id,
          Number(match.payout || (status === 'refunded' ? local.amount : 0)),
          status
        );
        log('position_settled', { id: local.id, status, payout: match.payout });
      }
    }
    if (config.autoClaim) {
      const claim = await executor.claimAll(config.asset);
      if (claim.claimed) log('rewards_claimed', claim);
    }
    const availableBalance = await executor.balance();
    const openStake = remoteOpen.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const bankroll = availableBalance + openStake;
    runtimeConfig = dynamicRiskConfig(config, { availableBalance, bankroll });
    log('risk_snapshot', {
      availableBalance: Number(availableBalance.toFixed(6)),
      bankroll: Number(bankroll.toFixed(6)),
      tradeAmount: runtimeConfig.amount,
      candidateAmounts: runtimeConfig.candidateAmounts,
      maxDailyLoss: runtimeConfig.maxDailyLoss,
      maxSameRangeExposure: runtimeConfig.maxSameRangeExposure
    });
  }
  const circuit = updateLossStreakCircuit(state, runtimeConfig);
  if (config.mode === 'live' || circuit.changed) await store.save(state);
  if (circuit.resumed) log('loss_streak_resumed');
  if (circuit.blocked) {
    return log('skip', { reason: 'loss_streak_cooldown', resumesAt: new Date(circuit.resumesAt).toISOString() });
  }
  const markets = api.currentMarkets
    ? await api.currentMarkets(runtimeConfig.candidateAmounts)
    : [await api.currentMarket(runtimeConfig.amount)];
  for (const market of markets) market.timestamp ||= Date.now();
  const marketSample = markets[0];
  prices.push({ timestamp: Date.now(), price: marketSample.price });
  const oldest = Date.now() - Math.max(runtimeConfig.stabilitySeconds * 2000, 300000);
  while (prices[0]?.timestamp < oldest) prices.shift();

  const evaluated = markets.map(market => ({
    market,
    decision: evaluateSignal({ market, prices, state, config: runtimeConfig })
  }));
  const selected = selectBestEvaluatedSignal(evaluated);
  if (!selected) {
    const best = evaluated[0];
    const rejectionCounts = evaluated.reduce((counts, item) => {
      counts[item.decision.reason] = (counts[item.decision.reason] || 0) + 1;
      return counts;
    }, {});
    return log('skip', {
      reason: best.decision.reason,
      roundId: best.market.roundId,
      candidates: evaluated.length,
      rejectionCounts
    });
  }
  const { decision } = selected;

  const result = await executor.open(decision.order);
  recordOpened(state, decision.order, result);
  await store.save(state);
  log(config.mode === 'paper' ? 'paper_open' : 'position_opened', { order: decision.order, result });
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
