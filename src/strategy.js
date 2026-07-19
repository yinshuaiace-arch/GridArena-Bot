export function priceRange(price, width = 0.5) {
  const lower = Math.floor((price + Number.EPSILON) / width) * width;
  return { lower: Number(lower.toFixed(8)), upper: Number((lower + width).toFixed(8)) };
}

export function evaluateSignal({ market, prices, state, config }) {
  if (!market?.roundId || !Number.isFinite(market.price)) return { ok: false, reason: 'invalid_market' };
  if (state.processedRounds[market.roundId]) return { ok: false, reason: 'round_already_processed' };
  if (state.remoteOpenPositions > 0 || state.positions.some(position => position.status === 'open')) {
    return { ok: false, reason: 'open_position_exists' };
  }
  if (state.dailyStake + config.amount > config.maxDailyStake) return { ok: false, reason: 'daily_stake_limit' };
  if (state.dailyPnl <= -config.maxDailyLoss) return { ok: false, reason: 'daily_loss_limit' };
  if (state.consecutiveLosses >= config.maxConsecutiveLosses) return { ok: false, reason: 'loss_streak_limit' };
  if (market.secondsToClose < config.entryMinSeconds || market.secondsToClose > config.entryMaxSeconds) {
    return { ok: false, reason: 'outside_entry_window' };
  }
  if (market.multiplier < config.minMultiplier) return { ok: false, reason: 'multiplier_too_low' };

  const cutoff = market.timestamp - config.stabilitySeconds * 1000;
  const recent = prices.filter(sample => sample.timestamp >= cutoff);
  if (recent.length < 2) return { ok: false, reason: 'insufficient_price_history' };
  const spread = Math.max(...recent.map(x => x.price)) - Math.min(...recent.map(x => x.price));
  if (spread > config.maxPriceChange) return { ok: false, reason: 'price_unstable' };

  return {
    ok: true,
    order: {
      asset: market.asset,
      roundId: market.roundId,
      timebucket: market.timebucket,
      rowIndex: market.rowIndex,
      range: priceRange(market.price, market.gridWidth || 0.5),
      amount: config.amount,
      quotedMultiplier: market.multiplier,
      expiresAt: market.closeTimestamp
    }
  };
}
