import { evaluateBtcVolContractionV2 } from './btc-vol-contraction.js';

export function priceRange(price, width = 0.5) {
  const lower = Math.floor((price + Number.EPSILON) / width) * width;
  return { lower: Number(lower.toFixed(8)), upper: Number((lower + width).toFixed(8)) };
}

export function cellMetrics(price, width) {
  const range = priceRange(price, width);
  const edgeDistance = Math.min(price - range.lower, range.upper - price);
  const edgeFraction = Math.max(0, Math.min(0.5, edgeDistance / width));
  const centerScore = Math.max(0, Math.min(1, edgeFraction / 0.5));
  return { range, edgeDistance, edgeFraction, centerScore };
}

const normalCdf = value => {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * x);
  const erf = sign * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t
    - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
  return 0.5 * (1 + erf);
};

const minimumPositive = (...values) => {
  const enabled = values.filter(value => Number.isFinite(value) && value > 0);
  return enabled.length ? Math.min(...enabled) : Infinity;
};

export function classifyRegime(prices, market, config) {
  const samples = [...prices].sort((a, b) => a.timestamp - b.timestamp);
  const changes = samples.slice(1).map((sample, index) => sample.price - samples[index].price);
  const duration = Math.max(1, (samples.at(-1).timestamp - samples[0].timestamp) / 1000);
  const averageStepSeconds = duration / Math.max(1, changes.length);
  const meanChange = changes.reduce((sum, value) => sum + value, 0) / Math.max(1, changes.length);
  const variance = changes.reduce((sum, value) => sum + (value - meanChange) ** 2, 0)
    / Math.max(1, changes.length - 1);
  const spread = Math.max(...samples.map(sample => sample.price)) - Math.min(...samples.map(sample => sample.price));
  const path = changes.reduce((sum, value) => sum + Math.abs(value), 0);
  const netMove = samples.at(-1).price - samples[0].price;
  const trendEfficiency = path > 0 ? Math.abs(netMove) / path : 0;
  const driftPerSecond = netMove / duration;
  const sigmaPerSecond = Math.sqrt(Math.max(0, variance) / averageStepSeconds);
  const gridWidth = market.gridWidth || 0.5;
  const forecastMoveFraction = Math.abs(driftPerSecond * market.secondsToClose) / gridWidth;
  const volatilityRatio = config.maxPriceChange > 0 ? spread / config.maxPriceChange : 0;
  const volatile = volatilityRatio > config.maxRegimeVolatilityRatio;
  const trending = trendEfficiency > config.maxTrendEfficiency
    && forecastMoveFraction > config.maxForecastMoveFraction;
  return {
    type: volatile ? 'volatile' : trending ? 'trending' : spread < config.maxPriceChange * 0.35 ? 'quiet' : 'range',
    spread, volatilityRatio, trendEfficiency, driftPerSecond, sigmaPerSecond, forecastMoveFraction
  };
}

export function estimateCellProbability({ market, metrics, regime, config }) {
  const horizon = Math.max(1, market.secondsToClose);
  const width = market.gridWidth || 0.5;
  const forecastPrice = market.price + regime.driftPerSecond * horizon * 0.5;
  const terminalSigma = Math.max(regime.sigmaPerSecond * Math.sqrt(horizon), width * 0.02);
  const raw = normalCdf((metrics.range.upper - forecastPrice) / terminalSigma)
    - normalCdf((metrics.range.lower - forecastPrice) / terminalSigma);
  return Math.max(0.01, Math.min(config.probabilityCeiling, raw));
}

export function quoteMultiplier(market, amount) {
  if (!market.quote || !Number.isFinite(amount) || amount <= 0) return market.multiplier;
  const feeAdjusted = amount * 0.999;
  const newWeight = feeAdjusted * market.quote.curve;
  const payout = market.quote.cellWeight + newWeight > 0
    ? (market.quote.columnAmount + feeAdjusted) * newWeight / (market.quote.cellWeight + newWeight)
    : 0;
  return payout / amount;
}

export function fullKellyFraction(probability, multiplier) {
  if (multiplier <= 1) return 0;
  return Math.max(0, (probability * multiplier - 1) / (multiplier - 1));
}

export function evaluateSignal({ market, prices, state, config }) {
  if (config.tradingEnabled === false) return { ok: false, reason: 'trading_disabled' };
  if (!market?.roundId || !Number.isFinite(market.price)) return { ok: false, reason: 'invalid_market' };
  if (config.requireMarketClosed && market.marketClosed !== true) return { ok: false, reason: 'market_open' };
  if (state.processedRounds[market.roundId]) return { ok: false, reason: 'round_already_processed' };
  const asset = String(market.asset || '').toLowerCase();
  const isBitcoin = asset === 'btc' || asset === 'bitcoin';
  if (isBitcoin && (config.btcStrategy || 'vol_contraction_v2') === 'vol_contraction_v2') {
    return evaluateBtcVolContractionV2({ market, prices, state, config });
  }
  const isNvda = asset === 'nvda' || asset === 'nvidia';
  const isNvdaSession = isNvda && config.nvdaSessionStrategy
    && market.sessionPhase && market.sessionPhase !== 'closed';
  const openTradingEnabled = config.nvdaOpenTradingEnabled === true;
  const allowOpenFallback = openTradingEnabled && config.nvdaOpenAllowCellSurvivalFallback === true;
  const useOpenSignal = openTradingEnabled && isNvdaSession && Boolean(market.openSignal);
  if (isNvda && config.nvdaSessionStrategy) {
    if (market.sessionPhase === 'opening') return { ok: false, reason: 'nvda_opening_buffer' };
  }
  if (isNvdaSession && !openTradingEnabled) {
    return { ok: false, reason: 'nvda_open_trading_disabled' };
  }
  if (isNvdaSession && !market.openSignal && !allowOpenFallback) {
    return { ok: false, reason: 'no_nvda_open_signal' };
  }
  const signalPrice = useOpenSignal ? market.openSignal.targetPrice : market.price;
  const metrics = cellMetrics(signalPrice, market.gridWidth || 0.5);
  const rangeKey = `${market.asset}:${metrics.range.lower}:${metrics.range.upper}`;
  const rangeRisk = state.rangeLosses?.[rangeKey];
  if (Number(rangeRisk?.blockedUntil || 0) > Number(market.timestamp || Date.now())) {
    return { ok: false, reason: 'range_loss_cooldown' };
  }
  if (metrics.edgeFraction < config.minCellEdgeFraction) return { ok: false, reason: 'price_near_cell_edge' };
  const isNvdaClosed = isNvda && config.nvdaSessionStrategy && market.sessionPhase === 'closed';
  if (isNvdaClosed) {
    const closedMinEdge = Number(config.nvdaClosedMinCellEdgeFraction ?? config.minCellEdgeFraction ?? 0.15);
    if (metrics.edgeFraction < closedMinEdge) return { ok: false, reason: 'price_near_cell_edge' };
  }
  const localOpenPositions = state.positions.filter(position => position.status === 'open').length;
  const openPositions = Math.max(state.remoteOpenPositions || 0, localOpenPositions);
  if (openPositions >= config.maxOpenPositions) {
    return { ok: false, reason: 'open_position_exists' };
  }
  if (state.consecutiveLosses >= config.maxConsecutiveLosses) return { ok: false, reason: 'loss_streak_limit' };
  const sameRangeExposure = state.positions
    .filter(position => position.status === 'open' && position.asset === market.asset
      && position.range?.lower === metrics.range.lower && position.range?.upper === metrics.range.upper)
    .reduce((sum, position) => sum + Number(position.amount || 0), 0);
  const entryMin = isNvdaClosed
    ? Number(config.nvdaClosedEntryMinSeconds ?? config.entryMinSeconds)
    : config.entryMinSeconds;
  const entryMax = isNvdaClosed
    ? Number(config.nvdaClosedEntryMaxSeconds ?? config.entryMaxSeconds)
    : config.entryMaxSeconds;
  if (market.secondsToClose < entryMin || market.secondsToClose > entryMax) {
    return { ok: false, reason: 'outside_entry_window' };
  }
  const cutoff = market.timestamp - config.stabilitySeconds * 1000;
  const recent = prices.filter(sample => sample.timestamp >= cutoff);
  if (recent.length < config.minStabilitySamples) return { ok: false, reason: 'insufficient_price_history' };
  const spread = Math.max(...recent.map(x => x.price)) - Math.min(...recent.map(x => x.price));
  const maxSpread = isNvdaClosed
    ? Number(config.nvdaClosedMaxSpread ?? config.maxPriceChange)
    : config.maxPriceChange;
  if (spread > maxSpread) return { ok: false, reason: 'price_unstable' };
  const bankroll = Number(state.availableBalance || config.paperBankroll || config.amount);
  const regime = classifyRegime(recent, market, config);
  if (!useOpenSignal && regime.type === 'volatile') return { ok: false, reason: 'volatile_regime' };
  const cellCenter = (metrics.range.lower + metrics.range.upper) / 2;
  const trendingAway = regime.type === 'trending'
    && Math.sign(regime.driftPerSecond) === Math.sign(market.price - cellCenter);
  if (!useOpenSignal && trendingAway) return { ok: false, reason: 'trending_away_from_cell' };

  const volatilityRatio = maxSpread > 0 ? Math.min(1, spread / maxSpread) : 0;
  const requiredMultiplier = (useOpenSignal ? config.nvdaOpenMinMultiplier : config.minMultiplier)
    + (1 - metrics.centerScore) * config.multiplierEdgePenalty
    + volatilityRatio * config.multiplierVolatilityPenalty;
  const probability = useOpenSignal ? market.openSignal.confidence
    : estimateCellProbability({ market, metrics, regime, config });
  const sessionKellyMultiplier = isNvda && market.sessionPhase === 'early'
    ? Number(config.nvdaEarlyKellyMultiplier ?? 0.5)
    : isNvda && market.sessionPhase === 'closing'
      ? Number(config.nvdaClosingKellyMultiplier ?? 0.5)
      : isNvdaClosed
        ? Number(config.nvdaClosedKellyMultiplier ?? 0.75)
        : isNvdaSession && market.sessionPhase === 'core'
          ? Number(config.nvdaCoreKellyMultiplier ?? 1)
          : 1;
  const sessionEdgePremium = isNvda && market.sessionPhase === 'early'
    ? Number(config.nvdaEarlyEdgePremium ?? 0.10)
    : isNvda && market.sessionPhase === 'closing'
      ? Number(config.nvdaClosingEdgePremium ?? 0.08)
      : isNvdaClosed
        ? Number(config.nvdaClosedEdgePremium ?? 0.08) : 0;
  let amount = config.amount;
  let multiplier = quoteMultiplier(market, amount);
  let effectiveKellyScale = config.kellyScale;
  const tradeCap = Number(config.maxTradeAmount || 0);
  if (config.dynamicPositionSizing) {
    const maxBankrollFraction = useOpenSignal ? config.nvdaOpenMaxBankrollFraction : isBitcoin
      ? Math.min(config.maxBankrollFraction, Number(config.btcMaxBankrollFraction ?? 0.12))
      : config.maxBankrollFraction;
    const sameRangeFraction = isBitcoin
      ? Math.min(config.maxSameRangeExposureFraction || Infinity,
        Number(config.btcMaxSameRangeExposureFraction ?? 0.15))
      : config.maxSameRangeExposureFraction;
    const regimeKellyScale = useOpenSignal ? config.nvdaOpenKellyScale
      : isBitcoin && regime.type === 'trending'
      ? Math.min(config.kellyScale, Number(config.btcTrendKellyScale ?? 0.12))
      : config.kellyScale;
    const preliminaryEdge = probability * multiplier - 1;
    const highEdgeBoost = !isBitcoin && preliminaryEdge >= Number(config.highEdgeThreshold ?? 0.35)
      ? Number(config.highEdgeKellyBoost ?? 1.15) : 1;
    effectiveKellyScale = regimeKellyScale
      * (state.recoveryMode ? Number(config.recoveryKellyMultiplier ?? 0.4) : 1)
      * highEdgeBoost * sessionKellyMultiplier;
    const dailyStakeLimit = minimumPositive(config.maxDailyStake, bankroll * config.maxDailyStakeFraction);
    const rangeLimit = minimumPositive(config.maxSameRangeExposure,
      bankroll * sameRangeFraction);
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
  const minimumExpectedEdge = useOpenSignal ? config.nvdaOpenMinExpectedEdge : config.minExpectedEdge;
  if (expectedEdge < minimumExpectedEdge + sessionEdgePremium) {
    return { ok: false, reason: 'expected_edge_too_low' };
  }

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
      sessionPhase: market.sessionPhase || null,
      signalType: useOpenSignal ? market.openSignal.type : 'cell_survival',
      strategyProfile: useOpenSignal ? 'nvda_open_session'
        : isNvdaSession ? 'nvda_open_cell_survival' : 'cell_survival',
      targetPrice: Number(signalPrice.toFixed(6)),
      regime: regime.type,
      cellEdgeFraction: Number(metrics.edgeFraction.toFixed(6)),
      expiresAt: market.closeTimestamp
    }
  };
}
