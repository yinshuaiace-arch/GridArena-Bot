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
    tradeBalanceFraction: number(env, 'TRADE_BALANCE_FRACTION', 0),
    minTradeBalanceFraction: number(env, 'MIN_TRADE_BALANCE_FRACTION', 0),
    maxTradeBalanceFraction: number(env, 'MAX_TRADE_BALANCE_FRACTION', 0),
    minTradeAmount: number(env, 'MIN_TRADE_AMOUNT_USDG', 1),
    maxTradeAmount: number(env, 'MAX_TRADE_AMOUNT_USDG', 0),
    balanceReserveFraction: number(env, 'BALANCE_RESERVE_FRACTION', 0.05),
    candidateAmountSteps: number(env, 'CANDIDATE_AMOUNT_STEPS', 5),
    adjacentRowRadius: number(env, 'ADJACENT_ROW_RADIUS', 0),
    minMultiplier: number(env, 'MIN_MULTIPLIER', 1.15),
    requireMarketClosed: env.REQUIRE_MARKET_CLOSED === 'true',
    minCellEdgeFraction: number(env, 'MIN_CELL_EDGE_FRACTION', 0),
    multiplierEdgePenalty: number(env, 'MULTIPLIER_EDGE_PENALTY', 0),
    multiplierVolatilityPenalty: number(env, 'MULTIPLIER_VOLATILITY_PENALTY', 0),
    minHitProbability: number(env, 'MIN_HIT_PROBABILITY', 0),
    minExpectedReturn: number(env, 'MIN_EXPECTED_RETURN', 0),
    forecastVolatilityFloorFraction: number(env, 'FORECAST_VOLATILITY_FLOOR_FRACTION', 0.02),
    calibrationPriorStrength: number(env, 'CALIBRATION_PRIOR_STRENGTH', 20),
    calibrationBinWidth: number(env, 'CALIBRATION_BIN_WIDTH', 0.1),
    maxSameRangeExposure: number(env, 'MAX_SAME_RANGE_EXPOSURE_USDG', 0),
    maxSameRangeExposureFraction: number(env, 'MAX_SAME_RANGE_EXPOSURE_FRACTION', 0),
    entryMinSeconds: number(env, 'ENTRY_MIN_SECONDS', 45),
    entryMaxSeconds: number(env, 'ENTRY_MAX_SECONDS', 180),
    maxDailyStake: number(env, 'MAX_DAILY_STAKE_USDG', 100),
    maxDailyLoss: number(env, 'MAX_DAILY_LOSS_USDG', 30),
    maxDailyLossFraction: number(env, 'MAX_DAILY_LOSS_FRACTION', 0),
    maxConsecutiveLosses: number(env, 'MAX_CONSECUTIVE_LOSSES', 2),
    lossStreakCooldownSeconds: number(env, 'LOSS_STREAK_COOLDOWN_SECONDS', 7200),
    maxOpenPositions: number(env, 'MAX_OPEN_POSITIONS', 1),
    lookaheadRounds: number(env, 'LOOKAHEAD_ROUNDS', 0),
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
  if (config.minCellEdgeFraction < 0 || config.minCellEdgeFraction >= 0.5) {
    throw new Error('MIN_CELL_EDGE_FRACTION must be from 0 up to, but not including, 0.5');
  }
  if (config.multiplierEdgePenalty < 0 || config.multiplierVolatilityPenalty < 0) {
    throw new Error('Dynamic multiplier penalties must not be negative');
  }
  if (config.minHitProbability < 0 || config.minHitProbability > 1) {
    throw new Error('MIN_HIT_PROBABILITY must be between 0 and 1');
  }
  if (config.minExpectedReturn < -1) {
    throw new Error('MIN_EXPECTED_RETURN must be at least -1');
  }
  if (config.forecastVolatilityFloorFraction < 0) {
    throw new Error('FORECAST_VOLATILITY_FLOOR_FRACTION must not be negative');
  }
  if (config.calibrationPriorStrength < 0) {
    throw new Error('CALIBRATION_PRIOR_STRENGTH must not be negative');
  }
  if (config.calibrationBinWidth <= 0 || config.calibrationBinWidth > 1) {
    throw new Error('CALIBRATION_BIN_WIDTH must be greater than 0 and at most 1');
  }
  if (config.maxSameRangeExposure < 0) {
    throw new Error('MAX_SAME_RANGE_EXPOSURE_USDG must not be negative');
  }
  for (const [name, value] of [
    ['TRADE_BALANCE_FRACTION', config.tradeBalanceFraction],
    ['MIN_TRADE_BALANCE_FRACTION', config.minTradeBalanceFraction],
    ['MAX_TRADE_BALANCE_FRACTION', config.maxTradeBalanceFraction],
    ['BALANCE_RESERVE_FRACTION', config.balanceReserveFraction],
    ['MAX_SAME_RANGE_EXPOSURE_FRACTION', config.maxSameRangeExposureFraction],
    ['MAX_DAILY_LOSS_FRACTION', config.maxDailyLossFraction]
  ]) {
    if (value < 0 || value > 1) throw new Error(`${name} must be between 0 and 1`);
  }
  if (config.maxTradeBalanceFraction > 0
    && config.minTradeBalanceFraction > config.maxTradeBalanceFraction) {
    throw new Error('MIN_TRADE_BALANCE_FRACTION must not exceed MAX_TRADE_BALANCE_FRACTION');
  }
  if (config.minTradeAmount < 0 || config.maxTradeAmount < 0) {
    throw new Error('Trade amount limits must not be negative');
  }
  if (config.maxTradeAmount > 0 && config.maxTradeAmount < config.minTradeAmount) {
    throw new Error('MAX_TRADE_AMOUNT_USDG must be at least MIN_TRADE_AMOUNT_USDG');
  }
  if (!Number.isInteger(config.candidateAmountSteps) || config.candidateAmountSteps < 1
    || config.candidateAmountSteps > 10) {
    throw new Error('CANDIDATE_AMOUNT_STEPS must be an integer from 1 to 10');
  }
  if (!Number.isInteger(config.adjacentRowRadius) || config.adjacentRowRadius < 0
    || config.adjacentRowRadius > 4) {
    throw new Error('ADJACENT_ROW_RADIUS must be an integer from 0 to 4');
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
  if (mode === 'live' && (!config.rpcUrl || !config.privateKey || !config.arenaContract)) {
    throw new Error('Live mode requires RPC_URL, PRIVATE_KEY and ARENA_CONTRACT');
  }
  return config;
}
