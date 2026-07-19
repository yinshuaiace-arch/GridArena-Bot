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
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t
    - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
};

export function estimateHitProbability({ market, prices, volatilityFloorFraction = 0.02 }) {
  const width = market.gridWidth || 0.5;
  const range = market.range || priceRange(market.price, width);
  const ordered = [...prices].sort((a, b) => a.timestamp - b.timestamp);
  let varianceRate = 0;
  let observations = 0;
  for (let index = 1; index < ordered.length; index += 1) {
    const elapsedSeconds = (ordered[index].timestamp - ordered[index - 1].timestamp) / 1000;
    if (elapsedSeconds <= 0) continue;
    const change = ordered[index].price - ordered[index - 1].price;
    varianceRate += change ** 2 / elapsedSeconds;
    observations += 1;
  }
  if (observations > 0) varianceRate /= observations;
  const horizonSeconds = Math.max(1, market.secondsToClose);
  const observedSigma = Math.sqrt(Math.max(0, varianceRate) * horizonSeconds);
  const sigma = Math.max(observedSigma, width * volatilityFloorFraction, Number.EPSILON);
  const probability = normalCdf((range.upper - market.price) / sigma)
    - normalCdf((range.lower - market.price) / sigma);
  return Math.max(0, Math.min(1, probability));
}

export function calibrateHitProbability({ rawProbability, state, config }) {
  const binWidth = config.calibrationBinWidth || 0.1;
  const comparable = (state.positions || []).filter(position => (
    position.status !== 'open'
    && typeof position.hit === 'boolean'
    && Number.isFinite(position.rawHitProbability)
    && Math.abs(position.rawHitProbability - rawProbability) <= binWidth
  ));
  const priorStrength = config.calibrationPriorStrength ?? 20;
  if (!comparable.length || priorStrength + comparable.length <= 0) {
    return { probability: rawProbability, sampleSize: 0 };
  }
  const hits = comparable.filter(position => position.hit).length;
  const probability = (rawProbability * priorStrength + hits) / (priorStrength + comparable.length);
  return { probability: Math.max(0, Math.min(1, probability)), sampleSize: comparable.length };
}

export function selectBestEvaluatedSignal(evaluated) {
  return evaluated
    .filter(item => item.decision.ok)
    .sort((a, b) => b.decision.score - a.decision.score)[0];
}

export function evaluateSignal({ market, prices, state, config }) {
  if (!market?.roundId || !Number.isFinite(market.price)) return { ok: false, reason: 'invalid_market' };
  if (config.requireMarketClosed && market.marketClosed !== true) return { ok: false, reason: 'market_open' };
  if (state.processedRounds[market.roundId]) return { ok: false, reason: 'round_already_processed' };
  if (!Number.isFinite(config.amount) || config.amount <= 0) return { ok: false, reason: 'insufficient_balance' };
  const amount = market.quotedAmount ?? config.amount;
  const allowedAmounts = config.candidateAmounts?.length ? config.candidateAmounts : [config.amount];
  if (!allowedAmounts.some(candidate => Math.abs(candidate - amount) <= 1e-6)) {
    return { ok: false, reason: 'quote_amount_mismatch' };
  }
  const currentMetrics = cellMetrics(market.price, market.gridWidth || 0.5);
  const targetRange = market.range || currentMetrics.range;
  if ((market.rowOffset || 0) === 0 && currentMetrics.edgeFraction < config.minCellEdgeFraction) {
    return { ok: false, reason: 'price_near_cell_edge' };
  }
  const localOpenPositions = state.positions.filter(position => position.status === 'open').length;
  const openPositions = Math.max(state.remoteOpenPositions || 0, localOpenPositions);
  if (openPositions >= config.maxOpenPositions) {
    return { ok: false, reason: 'open_position_exists' };
  }
  if (config.maxDailyStake > 0 && state.dailyStake + amount > config.maxDailyStake) {
    return { ok: false, reason: 'daily_stake_limit' };
  }
  if (state.dailyPnl <= -config.maxDailyLoss) return { ok: false, reason: 'daily_loss_limit' };
  if (state.consecutiveLosses >= config.maxConsecutiveLosses) return { ok: false, reason: 'loss_streak_limit' };
  const sameRangeExposure = state.positions
    .filter(position => position.status === 'open' && position.asset === market.asset
      && position.range?.lower === targetRange.lower && position.range?.upper === targetRange.upper)
    .reduce((sum, position) => sum + Number(position.amount || 0), 0);
  if (config.maxSameRangeExposure > 0 && sameRangeExposure + amount > config.maxSameRangeExposure + 1e-9) {
    return { ok: false, reason: 'same_range_exposure_limit' };
  }
  if (market.secondsToClose < config.entryMinSeconds || market.secondsToClose > config.entryMaxSeconds) {
    return { ok: false, reason: 'outside_entry_window' };
  }
  const evaluationTimestamp = prices[prices.length - 1]?.timestamp || market.timestamp;
  const cutoff = evaluationTimestamp - config.stabilitySeconds * 1000;
  const recent = prices.filter(sample => sample.timestamp >= cutoff);
  if (recent.length < 2) return { ok: false, reason: 'insufficient_price_history' };
  const spread = Math.max(...recent.map(x => x.price)) - Math.min(...recent.map(x => x.price));
  if (spread > config.maxPriceChange) return { ok: false, reason: 'price_unstable' };
  const volatilityRatio = config.maxPriceChange > 0 ? Math.min(1, spread / config.maxPriceChange) : 0;
  const requiredMultiplier = config.minMultiplier
    + (1 - currentMetrics.centerScore) * config.multiplierEdgePenalty
    + volatilityRatio * config.multiplierVolatilityPenalty;
  if (market.multiplier < requiredMultiplier) return { ok: false, reason: 'multiplier_too_low' };
  const rawHitProbability = estimateHitProbability({
    market,
    prices: recent,
    volatilityFloorFraction: config.forecastVolatilityFloorFraction
  });
  const calibrated = calibrateHitProbability({ rawProbability: rawHitProbability, state, config });
  const hitProbability = calibrated.probability;
  if (hitProbability < (config.minHitProbability || 0)) {
    return { ok: false, reason: 'hit_probability_too_low' };
  }
  const expectedReturn = hitProbability * market.multiplier - 1;
  if (expectedReturn < (config.minExpectedReturn || 0)) {
    return { ok: false, reason: 'expected_return_too_low' };
  }

  const quotedPayout = market.quotedPayout ?? amount * market.multiplier;
  const expectedProfit = hitProbability * quotedPayout - amount;

  return {
    ok: true,
    order: {
      asset: market.asset,
      roundId: market.roundId,
      timebucket: market.timebucket,
      rowIndex: market.rowIndex,
      range: targetRange,
      rowOffset: market.rowOffset || 0,
      amount,
      quotedMultiplier: market.multiplier,
      quotedPayout,
      rawHitProbability: Number(rawHitProbability.toFixed(6)),
      hitProbability: Number(hitProbability.toFixed(6)),
      calibrationSampleSize: calibrated.sampleSize,
      expectedReturn: Number(expectedReturn.toFixed(6)),
      expectedProfit: Number(expectedProfit.toFixed(6)),
      secondsToClose: market.secondsToClose,
      requiredMultiplier: Number(requiredMultiplier.toFixed(6)),
      cellEdgeFraction: Number(currentMetrics.edgeFraction.toFixed(6)),
      expiresAt: market.closeTimestamp
    },
    score: expectedProfit
  };
}
