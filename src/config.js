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
    maxSingleTrade: number(env, 'MAX_SINGLE_TRADE_USDG', 9.99),
    minMultiplier: number(env, 'MIN_MULTIPLIER', 1.15),
    requireMarketClosed: env.REQUIRE_MARKET_CLOSED === 'true',
    minCellEdgeFraction: number(env, 'MIN_CELL_EDGE_FRACTION', 0),
    multiplierEdgePenalty: number(env, 'MULTIPLIER_EDGE_PENALTY', 0),
    multiplierVolatilityPenalty: number(env, 'MULTIPLIER_VOLATILITY_PENALTY', 0),
    maxSameRangeExposure: number(env, 'MAX_SAME_RANGE_EXPOSURE_USDG', 0),
    entryMinSeconds: number(env, 'ENTRY_MIN_SECONDS', 45),
    entryMaxSeconds: number(env, 'ENTRY_MAX_SECONDS', 180),
    maxDailyStake: number(env, 'MAX_DAILY_STAKE_USDG', 100),
    maxDailyLoss: number(env, 'MAX_DAILY_LOSS_USDG', 30),
    maxConsecutiveLosses: number(env, 'MAX_CONSECUTIVE_LOSSES', 2),
    lossStreakCooldownSeconds: number(env, 'LOSS_STREAK_COOLDOWN_SECONDS', 7200),
    maxOpenPositions: number(env, 'MAX_OPEN_POSITIONS', 1),
    lookaheadRounds: number(env, 'LOOKAHEAD_ROUNDS', 0),
    pollIntervalMs: number(env, 'POLL_INTERVAL_MS', 10000),
    stabilitySeconds: number(env, 'PRICE_STABILITY_SECONDS', 60),
    minStabilitySamples: number(env, 'MIN_STABILITY_SAMPLES', 2),
    maxPriceChange: number(env, 'MAX_PRICE_CHANGE', 0.05),
    stateFile: env.STATE_FILE || './data/state.json',
    marketFile: env.MARKET_FILE || '',
    runOnce: env.RUN_ONCE === 'true',
    autoClaim: env.AUTO_CLAIM !== 'false'
  };

  if (config.entryMinSeconds >= config.entryMaxSeconds) {
    throw new Error('ENTRY_MIN_SECONDS must be lower than ENTRY_MAX_SECONDS');
  }
  if (config.amount <= 0) {
    throw new Error('TRADE_AMOUNT_USDG must be positive');
  }
  if (config.maxSingleTrade <= 0) {
    throw new Error('MAX_SINGLE_TRADE_USDG must be positive');
  }
  if (config.amount > config.maxSingleTrade + 1e-9) {
    throw new Error('TRADE_AMOUNT_USDG must not exceed MAX_SINGLE_TRADE_USDG');
  }
  if (config.minCellEdgeFraction < 0 || config.minCellEdgeFraction >= 0.5) {
    throw new Error('MIN_CELL_EDGE_FRACTION must be from 0 up to, but not including, 0.5');
  }
  if (config.multiplierEdgePenalty < 0 || config.multiplierVolatilityPenalty < 0) {
    throw new Error('Dynamic multiplier penalties must not be negative');
  }
  if (config.maxSameRangeExposure < 0) {
    throw new Error('MAX_SAME_RANGE_EXPOSURE_USDG must not be negative');
  }
  if (!Number.isInteger(config.maxOpenPositions) || config.maxOpenPositions < 1) {
    throw new Error('MAX_OPEN_POSITIONS must be a positive integer');
  }
  if (config.lossStreakCooldownSeconds < 0) {
    throw new Error('LOSS_STREAK_COOLDOWN_SECONDS must not be negative');
  }
  if (!Number.isInteger(config.lookaheadRounds) || config.lookaheadRounds < 0 || config.lookaheadRounds > 6) {
    throw new Error('LOOKAHEAD_ROUNDS must be an integer from 0 to 6');
  }
  if (!Number.isInteger(config.minStabilitySamples) || config.minStabilitySamples < 2) {
    throw new Error('MIN_STABILITY_SAMPLES must be an integer of at least 2');
  }
  if (mode === 'live' && (!config.rpcUrl || !config.privateKey || !config.arenaContract)) {
    throw new Error('Live mode requires RPC_URL, PRIVATE_KEY and ARENA_CONTRACT');
  }
  return config;
}
