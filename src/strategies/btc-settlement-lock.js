/**
 * BTC settlement "lock-in" secondary profile (modelled on leaderboard #9).
 *
 * Enters only in the final ~15–60s, accepts a low multiplier, requires a
 * well-centered cell, probes small unless survival odds are decisive.
 *
 * Independent from vol_contraction_v2: own helpers, own budgets, own cooldowns.
 */

import { parseUtcHourList } from './btc-vol-contraction.js';

const PROFILE = 'btc_settlement_lock';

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

export function estimateBtcLockProbability({ market, metrics, samples, ceiling }) {
  const horizon = Math.max(1, Number(market.secondsToClose));
  const width = market.gridWidth || 100;
  const ordered = [...samples].sort((a, b) => a.timestamp - b.timestamp);
  const changes = ordered.slice(1).map((sample, index) => sample.price - ordered[index].price);
  const duration = Math.max(1, (ordered.at(-1).timestamp - ordered[0].timestamp) / 1000);
  const averageStepSeconds = duration / Math.max(1, changes.length);
  const meanChange = changes.reduce((sum, value) => sum + value, 0) / Math.max(1, changes.length);
  const variance = changes.reduce((sum, value) => sum + (value - meanChange) ** 2, 0)
    / Math.max(1, changes.length - 1);
  const driftPerSecond = (ordered.at(-1).price - ordered[0].price) / duration;
  const sigmaPerSecond = Math.sqrt(Math.max(0, variance) / averageStepSeconds);
  const forecastPrice = market.price + driftPerSecond * horizon * 0.5;
  const terminalSigma = Math.max(sigmaPerSecond * Math.sqrt(horizon), width * 0.005);
  const raw = normalCdf((metrics.range.upper - forecastPrice) / terminalSigma)
    - normalCdf((metrics.range.lower - forecastPrice) / terminalSigma);
  return {
    probability: Math.max(0.01, Math.min(ceiling, raw)),
    driftPerSecond,
    terminalSigma
  };
}

const profileState = state => state.profiles?.[PROFILE] || {};

export function btcLockGuardReason({ state, config, bankroll, now }) {
  const stats = profileState(state);
  if (Number(stats.blockedUntil || 0) > now) return 'btc_lock_cooldown';
  if (Number(stats.dailyLossBlockedUntil || 0) > now) return 'btc_lock_daily_loss_cooldown';

  const maxLosses = Number(config.btcSettlementLockMaxConsecutiveLosses ?? 2);
  if (Number(stats.consecutiveLosses || 0) >= maxLosses) return 'btc_lock_loss_streak';

  const dailyLossLimit = minimumPositive(
    Number(config.btcSettlementLockMaxDailyLoss || 0),
    bankroll * Number(config.btcSettlementLockMaxDailyLossFraction || 0)
  );
  if (Number.isFinite(dailyLossLimit) && Number(stats.dailyPnl || 0) <= -dailyLossLimit) {
    return 'btc_lock_daily_loss';
  }
  return null;
}

export function evaluateBtcSettlementLock({ market, prices, state, config }) {
  const now = Number(market.timestamp || Date.now());
  if (state.processedRounds[market.roundId]) return { ok: false, reason: 'round_already_processed' };

  const hour = new Date(now).getUTCHours();
  const blacklist = parseUtcHourList(config.btcSettlementLockUtcHourBlacklist ?? '');
  const whitelist = parseUtcHourList(config.btcSettlementLockUtcHourWhitelist ?? '');
  if (blacklist.includes(hour)) return { ok: false, reason: 'btc_lock_utc_hour_blacklisted' };
  if (whitelist.length && !whitelist.includes(hour)) {
    return { ok: false, reason: 'btc_lock_utc_hour_not_whitelisted' };
  }

  const secondsToClose = Number(market.secondsToClose);
  const entryMin = Number(config.btcSettlementLockEntryMinSeconds ?? 20);
  const entryMax = Number(config.btcSettlementLockEntryMaxSeconds ?? 50);
  if (!(secondsToClose >= entryMin && secondsToClose <= entryMax)) {
    return { ok: false, reason: 'btc_lock_outside_entry_window' };
  }

  const gridWidth = market.gridWidth || 100;
  const metrics = cellMetrics(market.price, gridWidth);
  const minEdgeFraction = Number(config.btcSettlementLockMinCellEdgeFraction ?? 0.28);
  if (metrics.edgeFraction < minEdgeFraction) return { ok: false, reason: 'btc_lock_near_cell_edge' };

  const stabilitySeconds = Number(config.btcSettlementLockStabilitySeconds ?? 60);
  const recent = prices.filter(sample => sample.timestamp >= now - stabilitySeconds * 1000);
  if (recent.length < Number(config.btcSettlementLockMinStabilitySamples ?? 3)) {
    return { ok: false, reason: 'btc_lock_insufficient_history' };
  }
  const spread = Math.max(...recent.map(sample => sample.price))
    - Math.min(...recent.map(sample => sample.price));
  if (spread > Number(config.btcSettlementLockMaxSpread ?? 40)) {
    return { ok: false, reason: 'btc_lock_price_unstable' };
  }

  const bankroll = Number(state.availableBalance || config.paperBankroll || config.amount);
  const guard = btcLockGuardReason({ state, config, bankroll, now });
  if (guard) return { ok: false, reason: guard };

  // Do not stack on top of the primary vol-contraction book.
  const mainOpen = state.positions.filter(position => position.status === 'open'
    && (String(position.asset || '').toLowerCase() === 'btc'
      || String(position.asset || '').toLowerCase() === 'bitcoin')
    && position.strategyProfile !== PROFILE).length;
  if (mainOpen > 0) return { ok: false, reason: 'btc_lock_main_position_open' };

  const openLockPositions = state.positions
    .filter(position => position.status === 'open' && position.strategyProfile === PROFILE).length;
  if (openLockPositions >= Number(config.btcSettlementLockMaxOpenPositions ?? 1)) {
    return { ok: false, reason: 'btc_lock_open_position_exists' };
  }

  const rangeKey = `${market.asset}:${metrics.range.lower}:${metrics.range.upper}`;
  if (Number(state.rangeLosses?.[rangeKey]?.blockedUntil || 0) > now) {
    return { ok: false, reason: 'range_loss_cooldown' };
  }

  const ceiling = Number(config.btcSettlementLockProbabilityCeiling ?? 0.95);
  const { probability, driftPerSecond, terminalSigma } = estimateBtcLockProbability({
    market, metrics, samples: recent, ceiling
  });

  const forecastMove = Math.abs(driftPerSecond * secondsToClose);
  // Keep a buffer vs the cell wall — raw equality is too loose near settlement.
  const driftBuffer = Number(config.btcSettlementLockDriftBuffer ?? 0.7);
  if (forecastMove > metrics.edgeDistance * driftBuffer) {
    return { ok: false, reason: 'btc_lock_drift_leaves_cell' };
  }
  const minProbability = Number(config.btcSettlementLockMinProbability ?? 0.88);
  if (probability < minProbability) return { ok: false, reason: 'btc_lock_probability_too_low' };
  // Entire stability window must remain inside the cell.
  if (recent.some(sample => sample.price < metrics.range.lower || sample.price >= metrics.range.upper)) {
    return { ok: false, reason: 'btc_lock_path_left_cell' };
  }

  const sameRangeExposure = state.positions
    .filter(position => position.status === 'open' && position.asset === market.asset
      && position.range?.lower === metrics.range.lower && position.range?.upper === metrics.range.upper)
    .reduce((sum, position) => sum + Number(position.amount || 0), 0);

  const stats = profileState(state);
  const probeAmount = Math.max(
    Number(config.minTradeAmount ?? 9.99),
    Number(config.btcSettlementLockProbeAmount ?? config.minTradeAmount ?? 9.99)
  );
  const decisive = probability >= Number(config.btcSettlementLockProbeMinProbability ?? 0.85);

  const tradeCap = Number(config.btcSettlementLockMaxTradeAmount ?? 50);
  const dailyStakeLimit = minimumPositive(
    Number(config.btcSettlementLockMaxDailyStake || 0),
    bankroll * Number(config.btcSettlementLockMaxDailyStakeFraction || 0)
  );
  const rangeLimit = minimumPositive(
    bankroll * Number(config.btcSettlementLockMaxSameRangeExposureFraction || 0)
  );
  const riskCapacity = Math.max(0, Math.min(
    bankroll,
    tradeCap > 0 ? tradeCap : Infinity,
    dailyStakeLimit - Number(stats.dailyStake || 0),
    rangeLimit - sameRangeExposure
  ));
  if (riskCapacity + 1e-9 < probeAmount) return { ok: false, reason: 'btc_lock_no_risk_capacity' };

  let amount = decisive ? riskCapacity : Math.min(probeAmount, riskCapacity);
  let multiplier = quoteMultiplier(market, amount);
  if (decisive) {
    const kellyScale = Number(config.btcSettlementLockKellyScale ?? 0.12)
      * (state.recoveryMode ? Number(config.recoveryKellyMultiplier ?? 0.4) : 1);
    const maxFraction = Number(config.btcSettlementLockMaxBankrollFraction ?? 0.04);
    for (let iteration = 0; iteration < 2; iteration += 1) {
      const scaledKelly = Math.min(maxFraction, fullKellyFraction(probability, multiplier) * kellyScale);
      amount = Math.min(bankroll * scaledKelly, riskCapacity);
      multiplier = quoteMultiplier(market, amount);
    }
    if (amount < probeAmount) {
      amount = Math.min(probeAmount, riskCapacity);
      multiplier = quoteMultiplier(market, amount);
    }
  }
  amount = Number(Math.floor(amount * 1e6) / 1e6);
  if (amount + 1e-9 < Number(config.minTradeAmount ?? 9.99)) {
    return { ok: false, reason: 'btc_lock_below_minimum' };
  }

  const minMultiplier = Number(config.btcSettlementLockMinMultiplier ?? 1.02);
  const maxMultiplier = Number(config.btcSettlementLockMaxMultiplier ?? 1.45);
  if (!Number.isFinite(multiplier) || multiplier < minMultiplier) {
    return { ok: false, reason: 'btc_lock_multiplier_too_low' };
  }
  if (multiplier > maxMultiplier) return { ok: false, reason: 'btc_lock_multiplier_too_high' };

  const expectedEdge = probability * multiplier - 1;
  if (expectedEdge < Number(config.btcSettlementLockMinExpectedEdge ?? 0.02)) {
    return { ok: false, reason: 'btc_lock_expected_edge_too_low' };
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
      requiredMultiplier: Number(minMultiplier.toFixed(6)),
      survivalProbability: Number(probability.toFixed(6)),
      expectedEdge: Number(expectedEdge.toFixed(6)),
      kellyFraction: Number((amount / bankroll).toFixed(6)),
      kellyScale: Number(Number(config.btcSettlementLockKellyScale ?? 0.12).toFixed(6)),
      sizingTier: decisive ? 'decisive' : 'probe',
      recoveryMode: Boolean(state.recoveryMode),
      sessionPhase: null,
      signalType: 'btc_settlement_lock',
      strategyProfile: PROFILE,
      targetPrice: Number(market.price.toFixed(6)),
      regime: 'settlement_lock',
      cellEdgeFraction: Number(metrics.edgeFraction.toFixed(6)),
      secondsToClose: Number(secondsToClose.toFixed(3)),
      terminalSigma: Number(terminalSigma.toFixed(6)),
      expiresAt: market.closeTimestamp
    }
  };
}

export const BTC_SETTLEMENT_LOCK_PROFILE = PROFILE;

/** True when the market clock sits inside the secondary lock window. */
export function inBtcSettlementLockWindow(market, config) {
  const seconds = Number(market?.secondsToClose);
  const entryMin = Number(config.btcSettlementLockEntryMinSeconds ?? 20);
  const entryMax = Number(config.btcSettlementLockEntryMaxSeconds ?? 50);
  return Number.isFinite(seconds) && seconds >= entryMin && seconds <= entryMax;
}
