import { parsePhaseList } from './strategies/nvda-rth-lock.js';

const NVDA_RTH_PHASES = ['opening', 'early', 'core', 'closing'];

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
    tradingEnabled: env.TRADING_ENABLED !== 'false',
    apiBase: env.GRIDARENA_API_BASE || 'https://api-server-production-1dbf.up.railway.app',
    gridWs: env.GRIDARENA_GRID_WS || 'wss://grid-live-weights-production.up.railway.app/ws/v1/app',
    rpcUrl: env.RPC_URL || 'https://rpc.testnet.chain.robinhood.com',
    privateKey: env.PRIVATE_KEY || '',
    arenaContract: env.ARENA_CONTRACT || '0x03DD61cdeF772cC21579f0921D86538A6f3c383a',
    usdgContract: env.USDG_CONTRACT || '0x915Ef7c9F9f80a69e3BE47A38EE0Bb47607103ec',
    asset: (env.ASSET || 'nvda').toLowerCase(),
    amount: number(env, 'TRADE_AMOUNT_USDG', 9.99),
    dynamicPositionSizing: env.DYNAMIC_POSITION_SIZING === 'true',
    paperBankroll: number(env, 'PAPER_BANKROLL_USDG', 1000),
    minTradeAmount: number(env, 'MIN_TRADE_AMOUNT_USDG', 9.99),
    maxTradeAmount: number(env, 'MAX_TRADE_AMOUNT_USDG', 0),
    kellyScale: number(env, 'KELLY_SCALE', 0.25),
    maxBankrollFraction: number(env, 'MAX_BANKROLL_FRACTION', 0.15),
    btcTrendKellyScale: number(env, 'BTC_TREND_KELLY_SCALE', 0.12),
    btcMaxBankrollFraction: number(env, 'BTC_MAX_BANKROLL_FRACTION', 0.12),
    btcMaxSameRangeExposureFraction: number(env, 'BTC_MAX_SAME_RANGE_EXPOSURE_FRACTION', 0.15),
    btcStrategy: env.BTC_STRATEGY || 'vol_contraction_v2',
    btcKellyScale: number(env, 'BTC_KELLY_SCALE', 0.12),
    btcMaxTradeAmount: number(env, 'BTC_MAX_TRADE_AMOUNT_USDG', 50),
    btcMinMultiplier: number(env, 'BTC_MIN_MULTIPLIER', 1.8),
    btcMinExpectedEdge: number(env, 'BTC_MIN_EXPECTED_EDGE', 0.12),
    btcProbabilityCeiling: number(env, 'BTC_PROBABILITY_CEILING', 0.65),
    btcEntryMinSeconds: number(env, 'BTC_ENTRY_MIN_SECONDS', 240),
    btcEntryMaxSeconds: number(env, 'BTC_ENTRY_MAX_SECONDS', 480),
    btcContractionWindowSeconds: number(env, 'BTC_CONTRACTION_WINDOW_SECONDS', 180),
    btcPriorWindowSeconds: number(env, 'BTC_PRIOR_WINDOW_SECONDS', 180),
    btcMinContractionSamples: number(env, 'BTC_MIN_CONTRACTION_SAMPLES', 4),
    btcMaxContractionSpread: number(env, 'BTC_MAX_CONTRACTION_SPREAD', 50),
    btcMinPriorSpread: number(env, 'BTC_MIN_PRIOR_SPREAD', 60),
    btcContractionRatio: number(env, 'BTC_CONTRACTION_RATIO', 1.25),
    btcMaxContractionDrift: number(env, 'BTC_MAX_CONTRACTION_DRIFT', 25),
    btcMinCellEdgeFraction: number(env, 'BTC_MIN_CELL_EDGE_FRACTION', 0.18),
    btcUtcHourBlacklist: env.BTC_UTC_HOUR_BLACKLIST || '13,14,15',
    btcUtcHourWhitelist: env.BTC_UTC_HOUR_WHITELIST || '',
    btcSettlementLockEnabled: env.BTC_SETTLEMENT_LOCK_ENABLED === 'true',
    // Shadow evaluate+log only; never opens positions. Mutually exclusive with enabled.
    btcSettlementLockDryRun: env.BTC_SETTLEMENT_LOCK_DRY_RUN === 'true',
    btcSettlementLockEntryMinSeconds: number(env, 'BTC_SETTLEMENT_LOCK_ENTRY_MIN_SECONDS', 20),
    btcSettlementLockEntryMaxSeconds: number(env, 'BTC_SETTLEMENT_LOCK_ENTRY_MAX_SECONDS', 50),
    btcSettlementLockMinMultiplier: number(env, 'BTC_SETTLEMENT_LOCK_MIN_MULTIPLIER', 1.05),
    btcSettlementLockMaxMultiplier: number(env, 'BTC_SETTLEMENT_LOCK_MAX_MULTIPLIER', 1.35),
    btcSettlementLockMinExpectedEdge: number(env, 'BTC_SETTLEMENT_LOCK_MIN_EXPECTED_EDGE', 0.05),
    btcSettlementLockMinCellEdgeFraction: number(env, 'BTC_SETTLEMENT_LOCK_MIN_CELL_EDGE_FRACTION', 0.35),
    btcSettlementLockMaxSpread: number(env, 'BTC_SETTLEMENT_LOCK_MAX_SPREAD', 25),
    btcSettlementLockStabilitySeconds: number(env, 'BTC_SETTLEMENT_LOCK_STABILITY_SECONDS', 60),
    btcSettlementLockMinStabilitySamples: number(env, 'BTC_SETTLEMENT_LOCK_MIN_STABILITY_SAMPLES', 4),
    btcSettlementLockProbabilityCeiling: number(env, 'BTC_SETTLEMENT_LOCK_PROBABILITY_CEILING', 0.95),
    btcSettlementLockMinProbability: number(env, 'BTC_SETTLEMENT_LOCK_MIN_PROBABILITY', 0.88),
    btcSettlementLockDriftBuffer: number(env, 'BTC_SETTLEMENT_LOCK_DRIFT_BUFFER', 0.7),
    btcSettlementLockProbeAmount: number(env, 'BTC_SETTLEMENT_LOCK_PROBE_AMOUNT_USDG', 9.99),
    btcSettlementLockProbeMinProbability: number(env, 'BTC_SETTLEMENT_LOCK_PROBE_MIN_PROBABILITY', 0.92),
    btcSettlementLockKellyScale: number(env, 'BTC_SETTLEMENT_LOCK_KELLY_SCALE', 0.08),
    btcSettlementLockMaxBankrollFraction: number(env, 'BTC_SETTLEMENT_LOCK_MAX_BANKROLL_FRACTION', 0.02),
    btcSettlementLockMaxTradeAmount: number(env, 'BTC_SETTLEMENT_LOCK_MAX_TRADE_AMOUNT_USDG', 25),
    btcSettlementLockMaxOpenPositions: number(env, 'BTC_SETTLEMENT_LOCK_MAX_OPEN_POSITIONS', 1),
    btcSettlementLockMaxConsecutiveLosses: number(env, 'BTC_SETTLEMENT_LOCK_MAX_CONSECUTIVE_LOSSES', 1),
    btcSettlementLockLossCooldownSeconds: number(env, 'BTC_SETTLEMENT_LOCK_LOSS_COOLDOWN_SECONDS', 3600),
    btcSettlementLockMaxDailyLoss: number(env, 'BTC_SETTLEMENT_LOCK_MAX_DAILY_LOSS_USDG', 0),
    btcSettlementLockMaxDailyLossFraction: number(env, 'BTC_SETTLEMENT_LOCK_MAX_DAILY_LOSS_FRACTION', 0.03),
    btcSettlementLockMaxDailyStake: number(env, 'BTC_SETTLEMENT_LOCK_MAX_DAILY_STAKE_USDG', 0),
    btcSettlementLockMaxDailyStakeFraction: number(env, 'BTC_SETTLEMENT_LOCK_MAX_DAILY_STAKE_FRACTION', 0.10),
    btcSettlementLockMaxSameRangeExposureFraction: number(env, 'BTC_SETTLEMENT_LOCK_MAX_SAME_RANGE_EXPOSURE_FRACTION', 0.02),
    btcSettlementLockUtcHourBlacklist: env.BTC_SETTLEMENT_LOCK_UTC_HOUR_BLACKLIST || '',
    btcSettlementLockUtcHourWhitelist: env.BTC_SETTLEMENT_LOCK_UTC_HOUR_WHITELIST || '',
    recoveryKellyMultiplier: number(env, 'RECOVERY_KELLY_MULTIPLIER', 0.4),
    highEdgeThreshold: number(env, 'HIGH_EDGE_THRESHOLD', 0.35),
    highEdgeKellyBoost: number(env, 'HIGH_EDGE_KELLY_BOOST', 1.15),
    nvdaSessionStrategy: env.NVDA_SESSION_STRATEGY === 'true',
    nvdaEarlyKellyMultiplier: number(env, 'NVDA_EARLY_KELLY_MULTIPLIER', 0.5),
    nvdaClosingKellyMultiplier: number(env, 'NVDA_CLOSING_KELLY_MULTIPLIER', 0.5),
    nvdaClosedKellyMultiplier: number(env, 'NVDA_CLOSED_KELLY_MULTIPLIER', 0.75),
    nvdaCoreKellyMultiplier: number(env, 'NVDA_CORE_KELLY_MULTIPLIER', 1.15),
    nvdaEarlyEdgePremium: number(env, 'NVDA_EARLY_EDGE_PREMIUM', 0.10),
    nvdaClosingEdgePremium: number(env, 'NVDA_CLOSING_EDGE_PREMIUM', 0.08),
    nvdaClosedEdgePremium: number(env, 'NVDA_CLOSED_EDGE_PREMIUM', 0.08),
    nvdaClosedMaxSpread: number(env, 'NVDA_CLOSED_MAX_SPREAD', 0.035),
    nvdaClosedMinCellEdgeFraction: number(env, 'NVDA_CLOSED_MIN_CELL_EDGE_FRACTION', 0.15),
    nvdaClosedEntryMinSeconds: number(env, 'NVDA_CLOSED_ENTRY_MIN_SECONDS', 300),
    nvdaClosedEntryMaxSeconds: number(env, 'NVDA_CLOSED_ENTRY_MAX_SECONDS', 480),
    nvdaRthLockEnabled: env.NVDA_RTH_LOCK_ENABLED === 'true',
    nvdaRthLockPhases: env.NVDA_RTH_LOCK_PHASES || 'core',
    nvdaRthLockEntryMinSeconds: number(env, 'NVDA_RTH_LOCK_ENTRY_MIN_SECONDS', 10),
    nvdaRthLockEntryMaxSeconds: number(env, 'NVDA_RTH_LOCK_ENTRY_MAX_SECONDS', 55),
    nvdaRthLockMinMultiplier: number(env, 'NVDA_RTH_LOCK_MIN_MULTIPLIER', 1.05),
    nvdaRthLockMaxMultiplier: number(env, 'NVDA_RTH_LOCK_MAX_MULTIPLIER', 1.35),
    nvdaRthLockMinExpectedEdge: number(env, 'NVDA_RTH_LOCK_MIN_EXPECTED_EDGE', 0.05),
    nvdaRthLockMinCellEdgeFraction: number(env, 'NVDA_RTH_LOCK_MIN_CELL_EDGE_FRACTION', 0.35),
    nvdaRthLockMaxSpread: number(env, 'NVDA_RTH_LOCK_MAX_SPREAD', 0.04),
    nvdaRthLockStabilitySeconds: number(env, 'NVDA_RTH_LOCK_STABILITY_SECONDS', 60),
    nvdaRthLockMinStabilitySamples: number(env, 'NVDA_RTH_LOCK_MIN_STABILITY_SAMPLES', 4),
    nvdaRthLockProbabilityCeiling: number(env, 'NVDA_RTH_LOCK_PROBABILITY_CEILING', 0.95),
    nvdaRthLockMinProbability: number(env, 'NVDA_RTH_LOCK_MIN_PROBABILITY', 0.88),
    nvdaRthLockDriftBuffer: number(env, 'NVDA_RTH_LOCK_DRIFT_BUFFER', 0.7),
    nvdaRthLockProbeAmount: number(env, 'NVDA_RTH_LOCK_PROBE_AMOUNT_USDG', 9.99),
    nvdaRthLockProbeMinProbability: number(env, 'NVDA_RTH_LOCK_PROBE_MIN_PROBABILITY', 0.92),
    nvdaRthLockKellyScale: number(env, 'NVDA_RTH_LOCK_KELLY_SCALE', 0.10),
    nvdaRthLockMaxBankrollFraction: number(env, 'NVDA_RTH_LOCK_MAX_BANKROLL_FRACTION', 0.03),
    nvdaRthLockMaxTradeAmount: number(env, 'NVDA_RTH_LOCK_MAX_TRADE_AMOUNT_USDG', 25),
    nvdaRthLockMaxOpenPositions: number(env, 'NVDA_RTH_LOCK_MAX_OPEN_POSITIONS', 1),
    nvdaRthLockMaxConsecutiveLosses: number(env, 'NVDA_RTH_LOCK_MAX_CONSECUTIVE_LOSSES', 1),
    nvdaRthLockLossCooldownSeconds: number(env, 'NVDA_RTH_LOCK_LOSS_COOLDOWN_SECONDS', 3600),
    nvdaRthLockMaxDailyLoss: number(env, 'NVDA_RTH_LOCK_MAX_DAILY_LOSS_USDG', 0),
    nvdaRthLockMaxDailyLossFraction: number(env, 'NVDA_RTH_LOCK_MAX_DAILY_LOSS_FRACTION', 0.03),
    nvdaRthLockMaxDailyStake: number(env, 'NVDA_RTH_LOCK_MAX_DAILY_STAKE_USDG', 0),
    nvdaRthLockMaxDailyStakeFraction: number(env, 'NVDA_RTH_LOCK_MAX_DAILY_STAKE_FRACTION', 0.12),
    nvdaRthLockMaxSameRangeExposureFraction: number(env, 'NVDA_RTH_LOCK_MAX_SAME_RANGE_EXPOSURE_FRACTION', 0.03),
    minExpectedEdge: number(env, 'MIN_EXPECTED_EDGE', 0.05),
    probabilityCeiling: number(env, 'PROBABILITY_CEILING', 0.88),
    minMultiplier: number(env, 'MIN_MULTIPLIER', 1.15),
    requireMarketClosed: env.REQUIRE_MARKET_CLOSED === 'true',
    minCellEdgeFraction: number(env, 'MIN_CELL_EDGE_FRACTION', 0),
    multiplierEdgePenalty: number(env, 'MULTIPLIER_EDGE_PENALTY', 0),
    multiplierVolatilityPenalty: number(env, 'MULTIPLIER_VOLATILITY_PENALTY', 0),
    maxSameRangeExposure: number(env, 'MAX_SAME_RANGE_EXPOSURE_USDG', 0),
    maxSameRangeExposureFraction: number(env, 'MAX_SAME_RANGE_EXPOSURE_FRACTION', 0),
    entryMinSeconds: number(env, 'ENTRY_MIN_SECONDS', 45),
    entryMaxSeconds: number(env, 'ENTRY_MAX_SECONDS', 600),
    maxDailyStake: number(env, 'MAX_DAILY_STAKE_USDG', 100),
    maxDailyStakeFraction: number(env, 'MAX_DAILY_STAKE_FRACTION', 0),
    maxDailyLoss: number(env, 'MAX_DAILY_LOSS_USDG', 30),
    maxDailyLossFraction: number(env, 'MAX_DAILY_LOSS_FRACTION', 0),
    dailyLossCooldownSeconds: number(env, 'DAILY_LOSS_COOLDOWN_SECONDS', 7200),
    maxConsecutiveLosses: number(env, 'MAX_CONSECUTIVE_LOSSES', 2),
    lossStreakCooldownSeconds: number(env, 'LOSS_STREAK_COOLDOWN_SECONDS', 7200),
    rangeMaxConsecutiveLosses: number(env, 'RANGE_MAX_CONSECUTIVE_LOSSES', 2),
    rangeLossCooldownSeconds: number(env, 'RANGE_LOSS_COOLDOWN_SECONDS', 7200),
    maxOpenPositions: number(env, 'MAX_OPEN_POSITIONS', 3),
    // Open positions past settlement + this grace are ignored for MAX_OPEN_POSITIONS.
    staleOpenPositionSeconds: number(env, 'STALE_OPEN_POSITION_SECONDS', 900),
    lookaheadRounds: number(env, 'LOOKAHEAD_ROUNDS', 0),
    pollIntervalMs: number(env, 'POLL_INTERVAL_MS', 10000),
    stabilitySeconds: number(env, 'PRICE_STABILITY_SECONDS', 60),
    minStabilitySamples: number(env, 'MIN_STABILITY_SAMPLES', 2),
    maxPriceChange: number(env, 'MAX_PRICE_CHANGE', 0.05),
    maxRegimeVolatilityRatio: number(env, 'MAX_REGIME_VOLATILITY_RATIO', 0.9),
    maxTrendEfficiency: number(env, 'MAX_TREND_EFFICIENCY', 0.85),
    maxForecastMoveFraction: number(env, 'MAX_FORECAST_MOVE_FRACTION', 0.3),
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
  if (config.minTradeAmount <= 0 || config.paperBankroll <= 0) {
    throw new Error('MIN_TRADE_AMOUNT_USDG and PAPER_BANKROLL_USDG must be positive');
  }
  if (config.maxTradeAmount < 0) {
    throw new Error('MAX_TRADE_AMOUNT_USDG must not be negative');
  }
  if (config.maxTradeAmount > 0 && config.maxTradeAmount < config.minTradeAmount) {
    throw new Error('MAX_TRADE_AMOUNT_USDG must be 0 or at least MIN_TRADE_AMOUNT_USDG');
  }
  for (const [name, value] of [
    ['KELLY_SCALE', config.kellyScale],
    ['MAX_BANKROLL_FRACTION', config.maxBankrollFraction],
    ['BTC_TREND_KELLY_SCALE', config.btcTrendKellyScale],
    ['BTC_MAX_BANKROLL_FRACTION', config.btcMaxBankrollFraction],
    ['BTC_KELLY_SCALE', config.btcKellyScale],
    ['BTC_PROBABILITY_CEILING', config.btcProbabilityCeiling],
    ['RECOVERY_KELLY_MULTIPLIER', config.recoveryKellyMultiplier],
    ['NVDA_EARLY_KELLY_MULTIPLIER', config.nvdaEarlyKellyMultiplier],
    ['NVDA_CLOSING_KELLY_MULTIPLIER', config.nvdaClosingKellyMultiplier],
    ['NVDA_CLOSED_KELLY_MULTIPLIER', config.nvdaClosedKellyMultiplier],
    ['PROBABILITY_CEILING', config.probabilityCeiling]
  ]) {
    if (value <= 0 || value > 1) throw new Error(`${name} must be greater than 0 and at most 1`);
  }
  if (!['vol_contraction_v2', 'legacy'].includes(config.btcStrategy)) {
    throw new Error('BTC_STRATEGY must be vol_contraction_v2 or legacy');
  }
  if (config.btcMinMultiplier <= 1) throw new Error('BTC_MIN_MULTIPLIER must exceed 1');
  if (config.btcMinExpectedEdge < 0) throw new Error('BTC_MIN_EXPECTED_EDGE must not be negative');
  if (config.btcMaxTradeAmount < 0) throw new Error('BTC_MAX_TRADE_AMOUNT_USDG must not be negative');
  if (config.btcEntryMinSeconds >= config.btcEntryMaxSeconds) {
    throw new Error('BTC_ENTRY_MIN_SECONDS must be lower than BTC_ENTRY_MAX_SECONDS');
  }
  if (config.btcSettlementLockEnabled && config.btcSettlementLockDryRun) {
    throw new Error('BTC_SETTLEMENT_LOCK_ENABLED and BTC_SETTLEMENT_LOCK_DRY_RUN are mutually exclusive');
  }
  if (config.btcSettlementLockEntryMinSeconds < 1
    || config.btcSettlementLockEntryMinSeconds >= config.btcSettlementLockEntryMaxSeconds) {
    throw new Error('BTC_SETTLEMENT_LOCK_ENTRY_MIN_SECONDS must be at least 1 and below the max');
  }
  if (config.btcSettlementLockEntryMaxSeconds >= config.btcEntryMinSeconds) {
    throw new Error('BTC settlement-lock window must end before BTC_ENTRY_MIN_SECONDS');
  }
  if (config.btcSettlementLockMinMultiplier <= 1) {
    throw new Error('BTC_SETTLEMENT_LOCK_MIN_MULTIPLIER must exceed 1');
  }
  if (config.btcSettlementLockMaxMultiplier < config.btcSettlementLockMinMultiplier) {
    throw new Error('BTC_SETTLEMENT_LOCK_MAX_MULTIPLIER must not be below the min');
  }
  if (config.btcSettlementLockMinExpectedEdge < 0) {
    throw new Error('BTC_SETTLEMENT_LOCK_MIN_EXPECTED_EDGE must not be negative');
  }
  if (config.btcSettlementLockMinCellEdgeFraction < 0
    || config.btcSettlementLockMinCellEdgeFraction >= 0.5) {
    throw new Error('BTC_SETTLEMENT_LOCK_MIN_CELL_EDGE_FRACTION must be from 0 up to, but not including, 0.5');
  }
  if (config.btcSettlementLockMaxSpread <= 0) {
    throw new Error('BTC_SETTLEMENT_LOCK_MAX_SPREAD must be positive');
  }
  if (config.btcSettlementLockStabilitySeconds < 10) {
    throw new Error('BTC_SETTLEMENT_LOCK_STABILITY_SECONDS must be at least 10');
  }
  if (!Number.isInteger(config.btcSettlementLockMinStabilitySamples)
    || config.btcSettlementLockMinStabilitySamples < 2) {
    throw new Error('BTC_SETTLEMENT_LOCK_MIN_STABILITY_SAMPLES must be an integer of at least 2');
  }
  if (config.btcSettlementLockProbeAmount < config.minTradeAmount) {
    throw new Error('BTC_SETTLEMENT_LOCK_PROBE_AMOUNT_USDG must be at least MIN_TRADE_AMOUNT_USDG');
  }
  if (config.btcSettlementLockMaxTradeAmount < config.btcSettlementLockProbeAmount) {
    throw new Error('BTC_SETTLEMENT_LOCK_MAX_TRADE_AMOUNT_USDG must be at least the probe amount');
  }
  if (!Number.isInteger(config.btcSettlementLockMaxOpenPositions)
    || config.btcSettlementLockMaxOpenPositions < 1) {
    throw new Error('BTC_SETTLEMENT_LOCK_MAX_OPEN_POSITIONS must be a positive integer');
  }
  if (!Number.isInteger(config.btcSettlementLockMaxConsecutiveLosses)
    || config.btcSettlementLockMaxConsecutiveLosses < 1) {
    throw new Error('BTC_SETTLEMENT_LOCK_MAX_CONSECUTIVE_LOSSES must be a positive integer');
  }
  if (config.btcSettlementLockLossCooldownSeconds < 0
    || config.btcSettlementLockLossCooldownSeconds > 7200) {
    throw new Error('BTC_SETTLEMENT_LOCK_LOSS_COOLDOWN_SECONDS must be from 0 to 7200');
  }
  if (config.btcSettlementLockMaxDailyLoss < 0 || config.btcSettlementLockMaxDailyStake < 0) {
    throw new Error('BTC settlement-lock daily budgets must not be negative');
  }
  for (const [name, value] of [
    ['BTC_SETTLEMENT_LOCK_PROBABILITY_CEILING', config.btcSettlementLockProbabilityCeiling],
    ['BTC_SETTLEMENT_LOCK_MIN_PROBABILITY', config.btcSettlementLockMinProbability],
    ['BTC_SETTLEMENT_LOCK_PROBE_MIN_PROBABILITY', config.btcSettlementLockProbeMinProbability],
    ['BTC_SETTLEMENT_LOCK_KELLY_SCALE', config.btcSettlementLockKellyScale],
    ['BTC_SETTLEMENT_LOCK_MAX_BANKROLL_FRACTION', config.btcSettlementLockMaxBankrollFraction],
    ['BTC_SETTLEMENT_LOCK_DRIFT_BUFFER', config.btcSettlementLockDriftBuffer]
  ]) {
    if (value <= 0 || value > 1) throw new Error(`${name} must be greater than 0 and at most 1`);
  }
  for (const [name, value] of [
    ['BTC_SETTLEMENT_LOCK_MAX_DAILY_LOSS_FRACTION', config.btcSettlementLockMaxDailyLossFraction],
    ['BTC_SETTLEMENT_LOCK_MAX_DAILY_STAKE_FRACTION', config.btcSettlementLockMaxDailyStakeFraction],
    ['BTC_SETTLEMENT_LOCK_MAX_SAME_RANGE_EXPOSURE_FRACTION',
      config.btcSettlementLockMaxSameRangeExposureFraction]
  ]) {
    if (value < 0 || value > 1) throw new Error(`${name} must be from 0 to 1`);
  }
  if (config.btcSettlementLockMinProbability > config.btcSettlementLockProbabilityCeiling) {
    throw new Error('BTC_SETTLEMENT_LOCK_MIN_PROBABILITY must not exceed the probability ceiling');
  }
  if (config.btcSettlementLockProbeMinProbability > config.btcSettlementLockProbabilityCeiling) {
    throw new Error('BTC_SETTLEMENT_LOCK_PROBE_MIN_PROBABILITY must not exceed the probability ceiling');
  }
  if (config.btcSettlementLockMinProbability > config.btcSettlementLockProbeMinProbability) {
    throw new Error('BTC_SETTLEMENT_LOCK_MIN_PROBABILITY must not exceed PROBE_MIN_PROBABILITY');
  }
  if (config.btcContractionWindowSeconds < 30 || config.btcPriorWindowSeconds < 30) {
    throw new Error('BTC contraction windows must be at least 30 seconds');
  }
  if (config.btcMaxContractionSpread <= 0 || config.btcMinPriorSpread < 0
    || config.btcContractionRatio < 1 || config.btcMaxContractionDrift <= 0) {
    throw new Error('BTC contraction thresholds are invalid');
  }
  if (config.nvdaClosedMaxSpread <= 0) {
    throw new Error('NVDA_CLOSED_MAX_SPREAD must be positive');
  }
  if (config.nvdaClosedMinCellEdgeFraction < 0 || config.nvdaClosedMinCellEdgeFraction >= 0.5) {
    throw new Error('NVDA_CLOSED_MIN_CELL_EDGE_FRACTION must be from 0 up to, but not including, 0.5');
  }
  if (config.nvdaClosedEntryMinSeconds >= config.nvdaClosedEntryMaxSeconds) {
    throw new Error('NVDA_CLOSED_ENTRY_MIN_SECONDS must be lower than NVDA_CLOSED_ENTRY_MAX_SECONDS');
  }
  if (config.btcMinCellEdgeFraction < 0 || config.btcMinCellEdgeFraction >= 0.5) {
    throw new Error('BTC_MIN_CELL_EDGE_FRACTION must be from 0 up to, but not including, 0.5');
  }
  if (!Number.isInteger(config.btcMinContractionSamples) || config.btcMinContractionSamples < 2) {
    throw new Error('BTC_MIN_CONTRACTION_SAMPLES must be an integer of at least 2');
  }
  if (config.nvdaCoreKellyMultiplier <= 0 || config.nvdaCoreKellyMultiplier > 1.5) {
    throw new Error('NVDA_CORE_KELLY_MULTIPLIER must be greater than 0 and at most 1.5');
  }
  if (config.minExpectedEdge < 0
    || config.nvdaEarlyEdgePremium < 0 || config.nvdaClosingEdgePremium < 0
    || config.nvdaClosedEdgePremium < 0) {
    throw new Error('Expected-edge limits must not be negative');
  }
  const rthPhases = parsePhaseList(config.nvdaRthLockPhases);
  if (!rthPhases.length || rthPhases.some(phase => !NVDA_RTH_PHASES.includes(phase))) {
    throw new Error(`NVDA_RTH_LOCK_PHASES must be a comma list of ${NVDA_RTH_PHASES.join(', ')}`);
  }
  if (config.nvdaRthLockEntryMinSeconds < 1
    || config.nvdaRthLockEntryMinSeconds >= config.nvdaRthLockEntryMaxSeconds) {
    throw new Error('NVDA_RTH_LOCK_ENTRY_MIN_SECONDS must be at least 1 and below the max');
  }
  if (config.nvdaRthLockMinMultiplier <= 1) throw new Error('NVDA_RTH_LOCK_MIN_MULTIPLIER must exceed 1');
  if (config.nvdaRthLockMaxMultiplier < config.nvdaRthLockMinMultiplier) {
    throw new Error('NVDA_RTH_LOCK_MAX_MULTIPLIER must not be below NVDA_RTH_LOCK_MIN_MULTIPLIER');
  }
  if (config.nvdaRthLockMinExpectedEdge < 0) {
    throw new Error('NVDA_RTH_LOCK_MIN_EXPECTED_EDGE must not be negative');
  }
  if (config.nvdaRthLockMinCellEdgeFraction < 0 || config.nvdaRthLockMinCellEdgeFraction >= 0.5) {
    throw new Error('NVDA_RTH_LOCK_MIN_CELL_EDGE_FRACTION must be from 0 up to, but not including, 0.5');
  }
  if (config.nvdaRthLockMaxSpread <= 0) throw new Error('NVDA_RTH_LOCK_MAX_SPREAD must be positive');
  if (config.nvdaRthLockStabilitySeconds < 10) {
    throw new Error('NVDA_RTH_LOCK_STABILITY_SECONDS must be at least 10');
  }
  if (!Number.isInteger(config.nvdaRthLockMinStabilitySamples) || config.nvdaRthLockMinStabilitySamples < 2) {
    throw new Error('NVDA_RTH_LOCK_MIN_STABILITY_SAMPLES must be an integer of at least 2');
  }
  if (config.nvdaRthLockProbeAmount < config.minTradeAmount) {
    throw new Error('NVDA_RTH_LOCK_PROBE_AMOUNT_USDG must be at least MIN_TRADE_AMOUNT_USDG');
  }
  if (config.nvdaRthLockMaxTradeAmount < config.nvdaRthLockProbeAmount) {
    throw new Error('NVDA_RTH_LOCK_MAX_TRADE_AMOUNT_USDG must be at least the probe amount');
  }
  if (!Number.isInteger(config.nvdaRthLockMaxOpenPositions) || config.nvdaRthLockMaxOpenPositions < 1) {
    throw new Error('NVDA_RTH_LOCK_MAX_OPEN_POSITIONS must be a positive integer');
  }
  if (!Number.isInteger(config.nvdaRthLockMaxConsecutiveLosses)
    || config.nvdaRthLockMaxConsecutiveLosses < 1) {
    throw new Error('NVDA_RTH_LOCK_MAX_CONSECUTIVE_LOSSES must be a positive integer');
  }
  if (config.nvdaRthLockLossCooldownSeconds < 0 || config.nvdaRthLockLossCooldownSeconds > 7200) {
    throw new Error('NVDA_RTH_LOCK_LOSS_COOLDOWN_SECONDS must be from 0 to 7200');
  }
  if (config.nvdaRthLockMaxDailyLoss < 0 || config.nvdaRthLockMaxDailyStake < 0) {
    throw new Error('NVDA RTH lock daily budgets must not be negative');
  }
  for (const [name, value] of [
    ['NVDA_RTH_LOCK_PROBABILITY_CEILING', config.nvdaRthLockProbabilityCeiling],
    ['NVDA_RTH_LOCK_MIN_PROBABILITY', config.nvdaRthLockMinProbability],
    ['NVDA_RTH_LOCK_PROBE_MIN_PROBABILITY', config.nvdaRthLockProbeMinProbability],
    ['NVDA_RTH_LOCK_KELLY_SCALE', config.nvdaRthLockKellyScale],
    ['NVDA_RTH_LOCK_MAX_BANKROLL_FRACTION', config.nvdaRthLockMaxBankrollFraction],
    ['NVDA_RTH_LOCK_DRIFT_BUFFER', config.nvdaRthLockDriftBuffer]
  ]) {
    if (value <= 0 || value > 1) throw new Error(`${name} must be greater than 0 and at most 1`);
  }
  for (const [name, value] of [
    ['NVDA_RTH_LOCK_MAX_DAILY_LOSS_FRACTION', config.nvdaRthLockMaxDailyLossFraction],
    ['NVDA_RTH_LOCK_MAX_DAILY_STAKE_FRACTION', config.nvdaRthLockMaxDailyStakeFraction],
    ['NVDA_RTH_LOCK_MAX_SAME_RANGE_EXPOSURE_FRACTION', config.nvdaRthLockMaxSameRangeExposureFraction]
  ]) {
    if (value < 0 || value > 1) throw new Error(`${name} must be from 0 to 1`);
  }
  if (config.nvdaRthLockMinProbability > config.nvdaRthLockProbabilityCeiling) {
    throw new Error('NVDA_RTH_LOCK_MIN_PROBABILITY must not exceed the probability ceiling');
  }
  if (config.nvdaRthLockProbeMinProbability > config.nvdaRthLockProbabilityCeiling) {
    throw new Error('NVDA_RTH_LOCK_PROBE_MIN_PROBABILITY must not exceed the probability ceiling');
  }
  if (config.nvdaRthLockMinProbability > config.nvdaRthLockProbeMinProbability) {
    throw new Error('NVDA_RTH_LOCK_MIN_PROBABILITY must not exceed PROBE_MIN_PROBABILITY');
  }
  if (config.highEdgeThreshold < config.minExpectedEdge || config.highEdgeKellyBoost < 1
    || config.highEdgeKellyBoost > 2) {
    throw new Error('High-edge sizing requires a valid threshold and a boost from 1 to 2');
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
  for (const [name, value] of [
    ['MAX_DAILY_STAKE_FRACTION', config.maxDailyStakeFraction],
    ['MAX_DAILY_LOSS_FRACTION', config.maxDailyLossFraction],
    ['MAX_SAME_RANGE_EXPOSURE_FRACTION', config.maxSameRangeExposureFraction],
    ['BTC_MAX_SAME_RANGE_EXPOSURE_FRACTION', config.btcMaxSameRangeExposureFraction],
    ['MAX_REGIME_VOLATILITY_RATIO', config.maxRegimeVolatilityRatio],
    ['MAX_TREND_EFFICIENCY', config.maxTrendEfficiency],
    ['MAX_FORECAST_MOVE_FRACTION', config.maxForecastMoveFraction]
  ]) {
    if (value < 0 || value > 1) throw new Error(`${name} must be from 0 to 1`);
  }
  if (!Number.isInteger(config.maxOpenPositions) || config.maxOpenPositions < 1) {
    throw new Error('MAX_OPEN_POSITIONS must be a positive integer');
  }
  if (!Number.isFinite(config.staleOpenPositionSeconds) || config.staleOpenPositionSeconds < 60) {
    throw new Error('STALE_OPEN_POSITION_SECONDS must be at least 60');
  }
  if (config.lossStreakCooldownSeconds < 0 || config.dailyLossCooldownSeconds < 0
    || config.rangeLossCooldownSeconds < 0 || config.lossStreakCooldownSeconds > 7200
    || config.dailyLossCooldownSeconds > 7200 || config.rangeLossCooldownSeconds > 7200) {
    throw new Error('Cooldown seconds must be from 0 to 7200');
  }
  if (!Number.isInteger(config.rangeMaxConsecutiveLosses) || config.rangeMaxConsecutiveLosses < 1) {
    throw new Error('RANGE_MAX_CONSECUTIVE_LOSSES must be a positive integer');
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
