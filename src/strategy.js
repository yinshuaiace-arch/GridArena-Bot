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

export function evaluateSignal({ market, prices, state, config }) {
  if (!market?.roundId || !Number.isFinite(market.price)) return { ok: false, reason: 'invalid_market' };
  if (config.amount > config.maxSingleTrade + 1e-9) return { ok: false, reason: 'single_trade_limit' };
  if (config.requireMarketClosed && market.marketClosed !== true) return { ok: false, reason: 'market_open' };
  if (state.processedRounds[market.roundId]) return { ok: false, reason: 'round_already_processed' };
  const metrics = cellMetrics(market.price, market.gridWidth || 0.5);
  if (metrics.edgeFraction < config.minCellEdgeFraction) return { ok: false, reason: 'price_near_cell_edge' };
  const localOpenPositions = state.positions.filter(position => position.status === 'open').length;
  const openPositions = Math.max(state.remoteOpenPositions || 0, localOpenPositions);
  if (openPositions >= config.maxOpenPositions) {
    return { ok: false, reason: 'open_position_exists' };
  }
  if (config.maxDailyStake > 0 && state.dailyStake + config.amount > config.maxDailyStake) {
    return { ok: false, reason: 'daily_stake_limit' };
  }
  if (state.dailyPnl <= -config.maxDailyLoss) return { ok: false, reason: 'daily_loss_limit' };
  if (state.consecutiveLosses >= config.maxConsecutiveLosses) return { ok: false, reason: 'loss_streak_limit' };
  const sameRangeExposure = state.positions
    .filter(position => position.status === 'open' && position.asset === market.asset
      && position.range?.lower === metrics.range.lower && position.range?.upper === metrics.range.upper)
    .reduce((sum, position) => sum + Number(position.amount || 0), 0);
  if (config.maxSameRangeExposure > 0 && sameRangeExposure + config.amount > config.maxSameRangeExposure + 1e-9) {
    return { ok: false, reason: 'same_range_exposure_limit' };
  }
  if (market.secondsToClose < config.entryMinSeconds || market.secondsToClose > config.entryMaxSeconds) {
    return { ok: false, reason: 'outside_entry_window' };
  }
  const cutoff = market.timestamp - config.stabilitySeconds * 1000;
  const recent = prices.filter(sample => sample.timestamp >= cutoff);
  if (recent.length < config.minStabilitySamples) return { ok: false, reason: 'insufficient_price_history' };
  const spread = Math.max(...recent.map(x => x.price)) - Math.min(...recent.map(x => x.price));
  if (spread > config.maxPriceChange) return { ok: false, reason: 'price_unstable' };
  const volatilityRatio = config.maxPriceChange > 0 ? Math.min(1, spread / config.maxPriceChange) : 0;
  const requiredMultiplier = config.minMultiplier
    + (1 - metrics.centerScore) * config.multiplierEdgePenalty
    + volatilityRatio * config.multiplierVolatilityPenalty;
  if (market.multiplier < requiredMultiplier) return { ok: false, reason: 'multiplier_too_low' };

  return {
    ok: true,
    order: {
      asset: market.asset,
      roundId: market.roundId,
      timebucket: market.timebucket,
      rowIndex: market.rowIndex,
      range: metrics.range,
      amount: config.amount,
      quotedMultiplier: market.multiplier,
      requiredMultiplier: Number(requiredMultiplier.toFixed(6)),
      cellEdgeFraction: Number(metrics.edgeFraction.toFixed(6)),
      expiresAt: market.closeTimestamp
    }
  };
}
