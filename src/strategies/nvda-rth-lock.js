/**
 * NVDA regular-trading-hours "lock-in" profile.
 *
 * Modelled on observed leaderboard behaviour: enter very close to settlement,
 * accept a low multiplier, demand a well-centered cell, probe small when the
 * survival estimate is merely good and only size up when it is decisive.
 *
 * Fully self-contained: helpers are duplicated locally (like the BTC module) so
 * the closed-session cell-survival path is never touched by changes here.
 */

const PROFILE = 'nvda_rth_lock';

const priceRange = (price, width = 0.5) => {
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

export const parsePhaseList = value => String(value ?? '')
  .split(',')
  .map(item => item.trim().toLowerCase())
  .filter(Boolean);

/** Terminal survival odds for the remaining seconds, from observed drift/vol. */
export function estimateLockProbability({ market, metrics, samples, ceiling }) {
  const horizon = Math.max(1, Number(market.secondsToClose));
  const width = market.gridWidth || 0.5;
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
    sigmaPerSecond,
    terminalSigma
  };
}

const profileState = state => state.profiles?.[PROFILE] || {};

/** Profile-scoped guards so RTH losses never cool down the closed-session bot. */
export function lockGuardReason({ state, config, bankroll, now }) {
  const stats = profileState(state);
  if (Number(stats.blockedUntil || 0) > now) return 'rth_lock_cooldown';
  if (Number(stats.dailyLossBlockedUntil || 0) > now) return 'rth_lock_daily_loss_cooldown';

  const maxLosses = Number(config.nvdaRthLockMaxConsecutiveLosses ?? 2);
  if (Number(stats.consecutiveLosses || 0) >= maxLosses) return 'rth_lock_loss_streak';

  const dailyLossLimit = minimumPositive(
    Number(config.nvdaRthLockMaxDailyLoss || 0),
    bankroll * Number(config.nvdaRthLockMaxDailyLossFraction || 0)
  );
  if (Number.isFinite(dailyLossLimit) && Number(stats.dailyPnl || 0) <= -dailyLossLimit) {
    return 'rth_lock_daily_loss';
  }
  return null;
}

export function evaluateNvdaRthLock({ market, prices, state, config }) {
  const now = Number(market.timestamp || Date.now());
  const phase = String(market.sessionPhase || '');
  const allowedPhases = parsePhaseList(config.nvdaRthLockPhases ?? 'core');
  if (!allowedPhases.includes(phase)) return { ok: false, reason: 'rth_lock_phase_excluded' };
  if (state.processedRounds[market.roundId]) return { ok: false, reason: 'round_already_processed' };

  const secondsToClose = Number(market.secondsToClose);
  const entryMin = Number(config.nvdaRthLockEntryMinSeconds ?? 10);
  const entryMax = Number(config.nvdaRthLockEntryMaxSeconds ?? 55);
  if (!(secondsToClose >= entryMin && secondsToClose <= entryMax)) {
    return { ok: false, reason: 'rth_lock_outside_entry_window' };
  }

  const gridWidth = market.gridWidth || 0.5;
  const metrics = cellMetrics(market.price, gridWidth);
  const minEdgeFraction = Number(config.nvdaRthLockMinCellEdgeFraction ?? 0.28);
  if (metrics.edgeFraction < minEdgeFraction) return { ok: false, reason: 'rth_lock_near_cell_edge' };

  const stabilitySeconds = Number(config.nvdaRthLockStabilitySeconds ?? 60);
  const recent = prices.filter(sample => sample.timestamp >= now - stabilitySeconds * 1000);
  if (recent.length < Number(config.nvdaRthLockMinStabilitySamples ?? 3)) {
    return { ok: false, reason: 'rth_lock_insufficient_history' };
  }
  const spread = Math.max(...recent.map(sample => sample.price))
    - Math.min(...recent.map(sample => sample.price));
  if (spread > Number(config.nvdaRthLockMaxSpread ?? 0.06)) {
    return { ok: false, reason: 'rth_lock_price_unstable' };
  }

  const bankroll = Number(state.availableBalance || config.paperBankroll || config.amount);
  const guard = lockGuardReason({ state, config, bankroll, now });
  if (guard) return { ok: false, reason: guard };

  const openLockPositions = state.positions
    .filter(position => position.status === 'open' && position.strategyProfile === PROFILE).length;
  if (openLockPositions >= Number(config.nvdaRthLockMaxOpenPositions ?? 1)) {
    return { ok: false, reason: 'rth_lock_open_position_exists' };
  }

  const rangeKey = `${market.asset}:${metrics.range.lower}:${metrics.range.upper}`;
  if (Number(state.rangeLosses?.[rangeKey]?.blockedUntil || 0) > now) {
    return { ok: false, reason: 'range_loss_cooldown' };
  }

  const ceiling = Number(config.nvdaRthLockProbabilityCeiling ?? 0.95);
  const { probability, driftPerSecond, terminalSigma } = estimateLockProbability({
    market, metrics, samples: recent, ceiling
  });

  // Drift heading out of the cell within the remaining window disqualifies the lock.
  const forecastMove = Math.abs(driftPerSecond * secondsToClose);
  const driftBuffer = Number(config.nvdaRthLockDriftBuffer ?? 0.7);
  if (forecastMove > metrics.edgeDistance * driftBuffer) {
    return { ok: false, reason: 'rth_lock_drift_leaves_cell' };
  }
  const minProbability = Number(config.nvdaRthLockMinProbability ?? 0.88);
  if (probability < minProbability) return { ok: false, reason: 'rth_lock_probability_too_low' };
  if (recent.some(sample => sample.price < metrics.range.lower || sample.price >= metrics.range.upper)) {
    return { ok: false, reason: 'rth_lock_path_left_cell' };
  }

  const sameRangeExposure = state.positions
    .filter(position => position.status === 'open' && position.asset === market.asset
      && position.range?.lower === metrics.range.lower && position.range?.upper === metrics.range.upper)
    .reduce((sum, position) => sum + Number(position.amount || 0), 0);

  const stats = profileState(state);
  const probeAmount = Math.max(
    Number(config.minTradeAmount ?? 9.99),
    Number(config.nvdaRthLockProbeAmount ?? config.minTradeAmount ?? 9.99)
  );
  const decisive = probability >= Number(config.nvdaRthLockProbeMinProbability ?? 0.85);

  const tradeCap = Number(config.nvdaRthLockMaxTradeAmount ?? 50);
  const dailyStakeLimit = minimumPositive(
    Number(config.nvdaRthLockMaxDailyStake || 0),
    bankroll * Number(config.nvdaRthLockMaxDailyStakeFraction || 0)
  );
  const rangeLimit = minimumPositive(
    bankroll * Number(config.nvdaRthLockMaxSameRangeExposureFraction || 0)
  );
  const riskCapacity = Math.max(0, Math.min(
    bankroll,
    tradeCap > 0 ? tradeCap : Infinity,
    dailyStakeLimit - Number(stats.dailyStake || 0),
    rangeLimit - sameRangeExposure
  ));
  if (riskCapacity + 1e-9 < probeAmount) return { ok: false, reason: 'rth_lock_no_risk_capacity' };

  let amount = decisive ? riskCapacity : Math.min(probeAmount, riskCapacity);
  let multiplier = quoteMultiplier(market, amount);
  if (decisive) {
    const kellyScale = Number(config.nvdaRthLockKellyScale ?? 0.15)
      * (state.recoveryMode ? Number(config.recoveryKellyMultiplier ?? 0.4) : 1);
    const maxFraction = Number(config.nvdaRthLockMaxBankrollFraction ?? 0.05);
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
    return { ok: false, reason: 'rth_lock_below_minimum' };
  }

  const minMultiplier = Number(config.nvdaRthLockMinMultiplier ?? 1.02);
  const maxMultiplier = Number(config.nvdaRthLockMaxMultiplier ?? 1.6);
  if (!Number.isFinite(multiplier) || multiplier < minMultiplier) {
    return { ok: false, reason: 'rth_lock_multiplier_too_low' };
  }
  // A rich quote this close to settlement means the cell is not actually safe.
  if (multiplier > maxMultiplier) return { ok: false, reason: 'rth_lock_multiplier_too_high' };

  const expectedEdge = probability * multiplier - 1;
  if (expectedEdge < Number(config.nvdaRthLockMinExpectedEdge ?? 0.02)) {
    return { ok: false, reason: 'rth_lock_expected_edge_too_low' };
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
      kellyScale: Number(Number(config.nvdaRthLockKellyScale ?? 0.15).toFixed(6)),
      sizingTier: decisive ? 'decisive' : 'probe',
      recoveryMode: Boolean(state.recoveryMode),
      sessionPhase: phase,
      signalType: 'nvda_rth_lock',
      strategyProfile: PROFILE,
      targetPrice: Number(market.price.toFixed(6)),
      regime: 'rth_lock',
      cellEdgeFraction: Number(metrics.edgeFraction.toFixed(6)),
      secondsToClose: Number(secondsToClose.toFixed(3)),
      terminalSigma: Number(terminalSigma.toFixed(6)),
      expiresAt: market.closeTimestamp
    }
  };
}

export const NVDA_RTH_LOCK_PROFILE = PROFILE;
