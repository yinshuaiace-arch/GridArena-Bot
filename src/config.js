const number = (env, name, fallback) => {
  const value = env[name] === undefined ? fallback : Number(env[name]);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number`);
  return value;
};

export function loadConfig(env = process.env) {
  const mode = env.MODE || "paper";
  if (!['paper', 'live'].includes(mode)) throw new Error('MODE must be paper or live');

  const config = {
    mode,
    apiBase: env.GRIDARENA_API_BASE || 'https://api-server-production-1dbf.up.railway.app',
    gridWs: env.GRIDARENA_GRID_WS || 'wss://grid-live-weights-production.up.railway.app/ws/v1/app',
    rpcUrl: env.RPC_URL || 'https://rpc.testnet.chain.robinhood.com',
    privateKey: env.PRIVATE_KEY || '',
    arenaContract: env.ARENA_CONTRACT || '0x03DD61cdeF772cC21579f0921D86538A6f3c383a',
    usdgContract: env.USDG_CONTRACT || '0x915Ef7c9F9f80a69e3BE47A38EE0Bb47607103ec',
    asset: (env.ASSET || 'nvda').toLowerCase(),
    amount: number(env, 'TRADE_AMOUNT_USDG', 9.99),
    minMultiplier: number(env, 'MIN_MULTIPLIER', 1.15),
    entryMinSeconds: number(env, 'ENTRY_MIN_SECONDS', 45),
    entryMaxSeconds: number(env, 'ENTRY_MAX_SECONDS', 180),
    maxDailyStake: number(env, 'MAX_DAILY_STAKE_USDG', 100),
    maxDailyLoss: number(env, 'MAX_DAILY_LOSS_USDG', 30),
    maxConsecutiveLosses: number(env, 'MAX_CONSECUTIVE_LOSSES', 2),
    pollIntervalMs: number(env, 'POLL_INTERVAL_MS', 10000),
    stabilitySeconds: number(env, 'PRICE_STABILITY_SECONDS', 60),
    maxPriceChange: number(env, 'MAX_PRICE_CHANGE', 0.05),
    stateFile: env.STATE_FILE || './data/state.json',
    marketFile: env.MARKET_FILE || '',
    runOnce: env.RUN_ONCE === 'true',
    autoClaim: env.AUTO_CLAIM !== 'false'
  };

  if (config.entryMinSeconds >= config.entryMaxSeconds) {
    throw new Error('ENTRY_MIN_SECONDS must be lower than ENTRY_MAX_SECONDS');
  }
  if (mode === 'live' && (!config.rpcUrl || !config.privateKey || !config.arenaContract)) {
    throw new Error('Live mode requires RPC_URL, PRIVATE_KEY and ARENA_CONTRACT');
  }
  return config;
}
