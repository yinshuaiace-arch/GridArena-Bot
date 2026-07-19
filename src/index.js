import { loadConfig } from './config.js';
import { StateStore } from './state.js';
import { evaluateSignal } from './strategy.js';
import { recordOpened, recordSettlement } from './risk.js';
import { PaperExecutor } from './adapters/paper.js';
import { FileMarket } from './adapters/file-market.js';
import { LiveMarket } from './adapters/live-market.js';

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
  if (config.mode === 'live') {
    const remote = await executor.positions();
    state.remoteOpenPositions = remote.filter(item => String(item.status).toLowerCase() === 'open').length;
    for (const local of state.positions.filter(item => item.status === 'open')) {
      const match = remote.find(item => String(item.id).toLowerCase() === String(local.id).toLowerCase());
      const status = String(match?.status || '').toLowerCase();
      if (['won', 'lost', 'refunded'].includes(status)) {
        recordSettlement(state, local.id, Number(match.payout || (status === 'refunded' ? local.amount : 0)));
        log('position_settled', { id: local.id, status, payout: match.payout });
      }
    }
    await store.save(state);
    if (config.autoClaim) {
      const claim = await executor.claimAll(config.asset);
      if (claim.claimed) log('rewards_claimed', claim);
    }
  }
  const market = await api.currentMarket();
  market.timestamp ||= Date.now();
  prices.push({ timestamp: market.timestamp, price: market.price });
  const oldest = Date.now() - Math.max(config.stabilitySeconds * 2000, 300000);
  while (prices[0]?.timestamp < oldest) prices.shift();

  const decision = evaluateSignal({ market, prices, state, config });
  if (!decision.ok) return log('skip', { reason: decision.reason, roundId: market.roundId });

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
