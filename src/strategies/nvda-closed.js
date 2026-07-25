/**
 * NVDA closed-session (and generic cell-survival fallback) profile.
 * Runtime profile string stays `cell_survival`.
 */

import {
  cellMetrics,
  classifyRegime,
  estimateCellProbability,
  fullKellyFraction,
  minimumPositive,
  quoteMultiplier
} from './shared.js';

export function evaluateNvdaClosed({ market, prices, state, config }) {
  const asset = String(market.asset || '').toLowerCase();
  const isBitcoin = asset === 'btc' || asset === 'bitcoin';
  const isNvda = asset === 'nvda' || asset === 'nvidia';
  const metrics = cellMetrics(market.price, market.gridWidth || 0.5);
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
  if (regime.type === 'volatile') return { ok: false, reason: 'volatile_regime' };
  const cellCenter = (metrics.range.lower + metrics.range.upper) / 2;
  const trendingAway = regime.type === 'trending'
    && Math.sign(regime.driftPerSecond) === Math.sign(market.price - cellCenter);
  if (trendingAway) return { ok: false, reason: 'trending_away_from_cell' };

  const volatilityRatio = maxSpread > 0 ? Math.min(1, spread / maxSpread) : 0;
  const requiredMultiplier = config.minMultiplier
    + (1 - metrics.centerScore) * config.multiplierEdgePenalty
    + volatilityRatio * config.multiplierVolatilityPenalty;
  const probability = estimateCellProbability({ market, metrics, regime, config });
  const sessionKellyMultiplier = isNvdaClosed
    ? Number(config.nvdaClosedKellyMultiplier ?? 0.75)
    : 1;
  const sessionEdgePremium = isNvdaClosed
    ? Number(config.nvdaClosedEdgePremium ?? 0.08) : 0;
  let amount = config.amount;
  let multiplier = quoteMultiplier(market, amount);
  let effectiveKellyScale = config.kellyScale;
  const tradeCap = Number(config.maxTradeAmount || 0);
  if (config.dynamicPositionSizing) {
    const maxBankrollFraction = isBitcoin
      ? Math.min(config.maxBankrollFraction, Number(config.btcMaxBankrollFraction ?? 0.12))
      : config.maxBankrollFraction;
    const sameRangeFraction = isBitcoin
      ? Math.min(config.maxSameRangeExposureFraction || Infinity,
        Number(config.btcMaxSameRangeExposureFraction ?? 0.15))
      : config.maxSameRangeExposureFraction;
    const regimeKellyScale = isBitcoin && regime.type === 'trending'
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
  if (expectedEdge < config.minExpectedEdge + sessionEdgePremium) {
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
      signalType: 'cell_survival',
      strategyProfile: 'cell_survival',
      targetPrice: Number(market.price.toFixed(6)),
      regime: regime.type,
      cellEdgeFraction: Number(metrics.edgeFraction.toFixed(6)),
      expiresAt: market.closeTimestamp
    }
  };
}
