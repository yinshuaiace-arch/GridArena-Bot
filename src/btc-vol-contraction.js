const priceRange = (price, width = 100) => {
  const lower = Math.floor((price + Number.EPSILON) / width) * width;
  return { lower: Number(lower.toFixed(8)), upper: Number((lower + width).toFixed(8)) };
};

const cellMetrics = (price, width) => {
  const range = priceRange(price, width);
  const edgeDistance = Math.min(price - range.lower, range.upper - price);
  const edgeFraction = Math.max(0, Math.min(0.5, edgeDistance / width));
  const centerScore = Math.max(0, Math.min(1, edgeFraction / 0.5));
  return { range, edgeDistance, edgeFraction, centerScore };
};

const normalCdf = value => {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * x);
  const erf = sign * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t
    - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
  return 0.5 * (1 + erf);
};

const estimateCellProbability = ({ market, metrics, regime, config }) => {
  const horizon = Math.max(1, market.secondsToClose);
  const width = market.gridWidth || 100;
  const forecastPrice = market.price + regime.driftPerSecond * horizon * 0.5;
  const terminalSigma = Math.max(regime.sigmaPerSecond * Math.sqrt(horizon), width * 0.02);
  const raw = normalCdf((metrics.range.upper - forecastPrice) / terminalSigma)
    - normalCdf((metrics.range.lower - forecastPrice) / terminalSigma);
  return Math.max(0.01, Math.min(config.probabilityCeiling, raw));
};

const quoteMultiplier = (market, amount) => {
  if (!market.quote || !Number.isFinite(amount) || amount <= 0) return market.multiplier;
  const feeAdjusted = amount * 0.999;
  const newWeight = feeAdjusted * market.quote.curve;
  const payout = market.quote.cellWeight + newWeight > 0
    ? (market.quote.columnAmount + feeAdjusted) * newWeight / (market.quote.cellWeight + newWeight)
    : 0;
  return payout / amount;
};

const fullKellyFraction = (probability, multiplier) => {
  if (multiplier <= 1) return 0;
  return Math.max(0, (probability * multiplier - 1) / (multiplier - 1));
};

const minimumPositive = (...values) => {
  const enabled = values.filter(value => Number.isFinite(value) && value > 0);
  return enabled.length ? Math.min(...enabled) : Infinity;
};

const spreadOf = samples => {
  if (!samples.length) return null;
  return Math.max(...samples.map(sample => sample.price))
    - Math.min(...samples.map(sample => sample.price));
};

export function parseUtcHourList(value, { defaultHours = [] } = {}) {
  if (Array.isArray(value)) {
    return value.map(Number).filter(hour => Number.isInteger(hour) && hour >= 0 && hour <= 23);
  }
  if (value == null || value === '') return [...defaultHours];
  return String(value).split(',')
    .map(part => Number(part.trim()))
    .filter(hour => Number.isInteger(hour) && hour >= 0 && hour <= 23);
}

export function parseUtcHourBlacklist(value) {
  return parseUtcHourList(value, { defaultHours: [13, 14, 15] });
}

export function measureContractionWindows(prices, timestamp, config = {}) {
  const recentSeconds = Number(config.btcContractionWindowSeconds ?? 180);
  const priorSeconds = Number(config.btcPriorWindowSeconds ?? 180);
  const minSamples = Math.max(2, Number(config.btcMinContractionSamples ?? 4));
  const recentCutoff = timestamp - recentSeconds * 1000;
  const priorCutoff = timestamp - (recentSeconds + priorSeconds) * 1000;
  const recent = prices
    .filter(sample => sample.timestamp >= recentCutoff && sample.timestamp <= timestamp)
    .sort((a, b) => a.timestamp - b.timestamp);
  const prior = prices
    .filter(sample => sample.timestamp >= priorCutoff && sample.timestamp < recentCutoff)
    .sort((a, b) => a.timestamp - b.timestamp);
  return {
    recent,
    prior,
    recentSpread: recent.length >= minSamples ? spreadOf(recent) : null,
    priorSpread: prior.length >= minSamples ? spreadOf(prior) : null,
    minSamples
  };
}

export function isVolatilityContracted(windows, config = {}) {
  const maxRecent = Number(config.btcMaxContractionSpread ?? 50);
  const minPrior = Number(config.btcMinPriorSpread ?? 60);
  const ratio = Number(config.btcContractionRatio ?? 1.25);
  if (!Number.isFinite(windows.recentSpread) || windows.recentSpread > maxRecent) {
    return { ok: false, reason: 'btc_not_contracted' };
  }
  if (!Number.isFinite(windows.priorSpread)) {
    return { ok: false, reason: 'btc_insufficient_prior_history' };
  }
  const contracted = windows.priorSpread >= minPrior
    || windows.priorSpread >= windows.recentSpread * ratio;
  if (!contracted) return { ok: false, reason: 'btc_no_prior_expansion' };
  return {
    ok: true,
    recentSpread: windows.recentSpread,
    priorSpread: windows.priorSpread,
    contractionRatio: windows.recentSpread > 0 ? windows.priorSpread / windows.recentSpread : Infinity
  };
}

/**
 * BTC Vol-contraction v2: trade only after volatility collapses into the cell,
 * with a high multiplier floor, mid-horizon entry, and tiny size.
 */
export function evaluateBtcVolContractionV2({ market, prices, state, config }) {
  if (config.tradingEnabled === false) return { ok: false, reason: 'trading_disabled' };
  if (!market?.roundId || !Number.isFinite(market.price)) return { ok: false, reason: 'invalid_market' };
  if (state.processedRounds[market.roundId]) return { ok: false, reason: 'round_already_processed' };

  const timestamp = Number(market.timestamp || Date.now());
  const hourUtc = new Date(timestamp).getUTCHours();
  const whitelist = parseUtcHourList(config.btcUtcHourWhitelist);
  if (whitelist.length && !whitelist.includes(hourUtc)) {
    return { ok: false, reason: 'btc_hour_whitelist' };
  }
  const blacklist = parseUtcHourBlacklist(config.btcUtcHourBlacklist);
  if (blacklist.includes(hourUtc)) return { ok: false, reason: 'btc_hour_blacklist' };

  const gridWidth = market.gridWidth || 100;
  const metrics = cellMetrics(market.price, gridWidth);
  const minEdge = Number(config.btcMinCellEdgeFraction ?? config.minCellEdgeFraction ?? 0.2);
  if (metrics.edgeFraction < minEdge) return { ok: false, reason: 'price_near_cell_edge' };

  const rangeKey = `${market.asset}:${metrics.range.lower}:${metrics.range.upper}`;
  const rangeRisk = state.rangeLosses?.[rangeKey];
  if (Number(rangeRisk?.blockedUntil || 0) > timestamp) {
    return { ok: false, reason: 'range_loss_cooldown' };
  }

  const localOpenPositions = state.positions.filter(position => position.status === 'open').length;
  const openPositions = Math.max(state.remoteOpenPositions || 0, localOpenPositions);
  if (openPositions >= config.maxOpenPositions) {
    return { ok: false, reason: 'open_position_exists' };
  }
  if (state.consecutiveLosses >= config.maxConsecutiveLosses) {
    return { ok: false, reason: 'loss_streak_limit' };
  }

  const entryMin = Number(config.btcEntryMinSeconds ?? config.entryMinSeconds ?? 240);
  const entryMax = Number(config.btcEntryMaxSeconds ?? config.entryMaxSeconds ?? 720);
  if (market.secondsToClose < entryMin || market.secondsToClose > entryMax) {
    return { ok: false, reason: 'outside_entry_window' };
  }

  const windows = measureContractionWindows(prices, timestamp, config);
  if (windows.recentSpread == null) return { ok: false, reason: 'insufficient_price_history' };
  const contraction = isVolatilityContracted(windows, config);
  if (!contraction.ok) return { ok: false, reason: contraction.reason };

  const sameRangeExposure = state.positions
    .filter(position => position.status === 'open' && position.asset === market.asset
      && position.range?.lower === metrics.range.lower && position.range?.upper === metrics.range.upper)
    .reduce((sum, position) => sum + Number(position.amount || 0), 0);

  const bankroll = Number(state.availableBalance || config.paperBankroll || config.amount);
  const regime = {
    type: 'quiet',
    spread: contraction.recentSpread,
    volatilityRatio: contraction.recentSpread / Math.max(1, Number(config.btcMaxContractionSpread ?? 50)),
    trendEfficiency: 0,
    driftPerSecond: 0,
    sigmaPerSecond: Math.max(contraction.recentSpread / Math.sqrt(Math.max(1,
      Number(config.btcContractionWindowSeconds ?? 180))), gridWidth * 0.001),
    forecastMoveFraction: 0
  };

  const netMove = windows.recent.at(-1).price - windows.recent[0].price;
  const maxDrift = Number(config.btcMaxContractionDrift ?? 25);
  if (Math.abs(netMove) > maxDrift) return { ok: false, reason: 'btc_contraction_drift' };

  const probabilityCeiling = Number(config.btcProbabilityCeiling ?? config.probabilityCeiling ?? 0.65);
  const probability = estimateCellProbability({
    market,
    metrics,
    regime,
    config: { ...config, probabilityCeiling }
  });

  const requiredMultiplier = Number(config.btcMinMultiplier ?? config.minMultiplier ?? 1.8)
    + (1 - metrics.centerScore) * Number(config.multiplierEdgePenalty ?? 0)
    + Math.min(1, contraction.recentSpread / Math.max(1, Number(config.btcMaxContractionSpread ?? 50)))
      * Number(config.multiplierVolatilityPenalty ?? 0);

  const tradeCap = Number(config.btcMaxTradeAmount ?? config.maxTradeAmount ?? 50);
  const maxBankrollFraction = Math.min(
    Number(config.maxBankrollFraction ?? 0.05),
    Number(config.btcMaxBankrollFraction ?? 0.05)
  );
  const sameRangeFraction = Math.min(
    Number(config.maxSameRangeExposureFraction || Infinity),
    Number(config.btcMaxSameRangeExposureFraction ?? 0.08)
  );
  const kellyScale = Number(config.btcKellyScale ?? config.kellyScale ?? 0.1)
    * (state.recoveryMode ? Number(config.recoveryKellyMultiplier ?? 0.4) : 1);

  let amount = config.amount;
  let multiplier = quoteMultiplier(market, amount);
  let effectiveKellyScale = kellyScale;

  if (config.dynamicPositionSizing) {
    const dailyStakeLimit = minimumPositive(config.maxDailyStake, bankroll * config.maxDailyStakeFraction);
    const rangeLimit = minimumPositive(config.maxSameRangeExposure, bankroll * sameRangeFraction);
    const absoluteCap = tradeCap > 0 ? tradeCap : Infinity;
    const riskCapacity = Math.max(0, Math.min(
      bankroll,
      absoluteCap,
      dailyStakeLimit - state.dailyStake,
      rangeLimit - sameRangeExposure
    ));
    for (let iteration = 0; iteration < 2; iteration += 1) {
      const scaledKelly = Math.min(maxBankrollFraction,
        fullKellyFraction(probability, multiplier) * effectiveKellyScale);
      amount = Math.min(bankroll * scaledKelly, riskCapacity);
      multiplier = quoteMultiplier(market, amount);
    }
    amount = Number(Math.floor(amount * 1e6) / 1e6);
    if (amount + 1e-9 < config.minTradeAmount) return { ok: false, reason: 'kelly_below_minimum' };
  } else {
    if (tradeCap > 0 && amount > tradeCap) {
      amount = tradeCap;
      multiplier = quoteMultiplier(market, amount);
    }
    if (config.maxDailyStake > 0 && state.dailyStake + amount > config.maxDailyStake) {
      return { ok: false, reason: 'daily_stake_limit' };
    }
    if (config.maxSameRangeExposure > 0 && sameRangeExposure + amount > config.maxSameRangeExposure + 1e-9) {
      return { ok: false, reason: 'same_range_exposure_limit' };
    }
  }

  if (multiplier < requiredMultiplier) return { ok: false, reason: 'multiplier_too_low' };
  const expectedEdge = probability * multiplier - 1;
  const minExpectedEdge = Number(config.btcMinExpectedEdge ?? config.minExpectedEdge ?? 0.12);
  if (expectedEdge < minExpectedEdge) return { ok: false, reason: 'expected_edge_too_low' };

  return {
    ok: true,
    order: {
      asset: market.asset,
      roundId: market.roundId,
      timebucket: market.timebucket,
      rowIndex: market.rowIndex,
      range: metrics.range,
      amount,
      quotedMultiplier: Number(multiplier.toFixed(6)),
      requiredMultiplier: Number(requiredMultiplier.toFixed(6)),
      survivalProbability: Number(probability.toFixed(6)),
      expectedEdge: Number(expectedEdge.toFixed(6)),
      kellyFraction: Number((amount / bankroll).toFixed(6)),
      kellyScale: Number(effectiveKellyScale.toFixed(6)),
      recoveryMode: Boolean(state.recoveryMode),
      sessionPhase: null,
      signalType: 'btc_vol_contraction_v2',
      strategyProfile: 'btc_vol_contraction_v2',
      targetPrice: Number(market.price.toFixed(6)),
      regime: 'contraction',
      cellEdgeFraction: Number(metrics.edgeFraction.toFixed(6)),
      contractionRatio: Number(contraction.contractionRatio.toFixed(4)),
      recentSpread: Number(contraction.recentSpread.toFixed(4)),
      priorSpread: Number(contraction.priorSpread.toFixed(4)),
      expiresAt: market.closeTimestamp
    }
  };
}
