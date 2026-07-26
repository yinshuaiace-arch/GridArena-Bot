import { NVDA_RTH_LOCK_PROFILE } from './strategies/nvda-rth-lock.js';
import { BTC_SETTLEMENT_LOCK_PROFILE } from './strategies/btc-settlement-lock.js';

/** Profiles whose PnL/streak never feed the shared closed-session circuits. */
export const ISOLATED_STRATEGY_PROFILES = new Set([
  NVDA_RTH_LOCK_PROFILE,
  BTC_SETTLEMENT_LOCK_PROFILE
]);

export const isIsolatedProfile = profile => ISOLATED_STRATEGY_PROFILES.has(String(profile || ''));

/** Per-profile budgets so an isolated profile cannot cool down the others. */
export function profileStats(state, profile) {
  state.profiles ||= {};
  state.profiles[profile] ||= {
    dailyStake: 0,
    dailyPnl: 0,
    consecutiveLosses: 0,
    blockedUntil: 0,
    dailyLossBlockedUntil: 0,
    dailyLossTriggeredDay: ''
  };
  return state.profiles[profile];
}

export function recordOpened(state, order, result) {
  state.processedRounds[order.roundId] = result.txHash || `paper:${order.roundId}`;
  if (isIsolatedProfile(order.strategyProfile)) {
    const stats = profileStats(state, order.strategyProfile);
    stats.dailyStake = Number((stats.dailyStake + order.amount).toFixed(6));
  } else {
    state.dailyStake = Number((state.dailyStake + order.amount).toFixed(6));
    if (order.strategyProfile) {
      const stats = profileStats(state, order.strategyProfile);
      stats.dailyStake = Number((stats.dailyStake + order.amount).toFixed(6));
    }
  }
  state.positions.push({ ...order, ...result, status: 'open', openedAt: Date.now() });
}

/** Settlement deadline from local order fields or remote API timebucket. */
export function positionSettlementMs(position) {
  const raw = position?.expiresAt ?? position?.timebucket ?? position?.closeTimestamp;
  if (raw == null || raw === '') return null;
  const ms = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Open positions that never settle (platform bugs) must not block new entries forever.
 * "Stale" = still open after settlement time + grace window.
 */
export function isStaleOpenPosition(position, now = Date.now(), staleSeconds = 900) {
  if (String(position?.status || '').toLowerCase() !== 'open') return false;
  const settleAt = positionSettlementMs(position);
  if (settleAt == null) return false;
  const graceMs = Math.max(0, Number(staleSeconds) || 0) * 1000;
  return now > settleAt + graceMs;
}

export function countActiveOpenPositions(positions, {
  now = Date.now(),
  staleSeconds = 900
} = {}) {
  return (positions || []).filter(position => {
    if (String(position?.status || '').toLowerCase() !== 'open') return false;
    return !isStaleOpenPosition(position, now, staleSeconds);
  }).length;
}

/** Max of filtered remote count and non-stale local opens. */
export function effectiveOpenPositionCount(state, config, now = Date.now()) {
  const staleSeconds = Number(config?.staleOpenPositionSeconds ?? 900);
  const local = countActiveOpenPositions(state?.positions || [], { now, staleSeconds });
  return Math.max(Number(state?.remoteOpenPositions || 0), local);
}

const rangeKey = position => `${position.asset}:${position.range?.lower}:${position.range?.upper}`;

export function recordSettlement(state, positionId, payout, config = {}, now = Date.now()) {
  const position = state.positions.find(item => item.id === positionId || item.txHash === positionId);
  if (!position || position.status !== 'open') return false;
  position.payout = payout;
  position.pnl = Number((payout - position.amount).toFixed(6));
  position.status = position.pnl >= 0 ? 'won' : 'lost';
  position.settledAt = Date.now();

  const isolated = isIsolatedProfile(position.strategyProfile);
  if (isolated) {
    const stats = profileStats(state, position.strategyProfile);
    stats.dailyPnl = Number((stats.dailyPnl + position.pnl).toFixed(6));
    stats.consecutiveLosses = position.pnl < 0 ? stats.consecutiveLosses + 1 : 0;
    if (position.strategyProfile === NVDA_RTH_LOCK_PROFILE) {
      if (stats.consecutiveLosses >= Number(config.nvdaRthLockMaxConsecutiveLosses || 2)) {
        stats.blockedUntil = now + Number(config.nvdaRthLockLossCooldownSeconds || 1800) * 1000;
        stats.consecutiveLosses = 0;
      }
      const dailyLossLimit = [
        Number(config.nvdaRthLockMaxDailyLoss || 0),
        Number(state.availableBalance || config.paperBankroll || 0)
          * Number(config.nvdaRthLockMaxDailyLossFraction || 0)
      ].filter(value => Number.isFinite(value) && value > 0);
      if (
        dailyLossLimit.length
        && stats.dailyPnl <= -Math.min(...dailyLossLimit)
        && stats.dailyLossTriggeredDay !== state.day
      ) {
        stats.dailyLossBlockedUntil = now + Number(config.nvdaRthLockLossCooldownSeconds || 1800) * 1000;
        stats.dailyLossTriggeredDay = state.day;
      }
    }
    if (position.strategyProfile === BTC_SETTLEMENT_LOCK_PROFILE) {
      if (stats.consecutiveLosses >= Number(config.btcSettlementLockMaxConsecutiveLosses || 2)) {
        stats.blockedUntil = now + Number(config.btcSettlementLockLossCooldownSeconds || 1800) * 1000;
        stats.consecutiveLosses = 0;
      }
      const dailyLossLimit = [
        Number(config.btcSettlementLockMaxDailyLoss || 0),
        Number(state.availableBalance || config.paperBankroll || 0)
          * Number(config.btcSettlementLockMaxDailyLossFraction || 0)
      ].filter(value => Number.isFinite(value) && value > 0);
      if (
        dailyLossLimit.length
        && stats.dailyPnl <= -Math.min(...dailyLossLimit)
        && stats.dailyLossTriggeredDay !== state.day
      ) {
        stats.dailyLossBlockedUntil = now
          + Number(config.btcSettlementLockLossCooldownSeconds || 1800) * 1000;
        stats.dailyLossTriggeredDay = state.day;
      }
    }
  } else {
    state.dailyPnl = Number((state.dailyPnl + position.pnl).toFixed(6));
    state.consecutiveLosses = position.pnl < 0 ? state.consecutiveLosses + 1 : 0;
    if (position.strategyProfile) {
      const stats = profileStats(state, position.strategyProfile);
      stats.dailyPnl = Number((stats.dailyPnl + position.pnl).toFixed(6));
      stats.consecutiveLosses = position.pnl < 0 ? stats.consecutiveLosses + 1 : 0;
    }
  }

  state.rangeLosses ||= {};
  const key = rangeKey(position);
  if (position.pnl >= 0) {
    if (!isolated) {
      state.lossStreakBlockedUntil = 0;
      state.recoveryMode = false;
    }
    delete state.rangeLosses[key];
  } else {
    const rangeRisk = state.rangeLosses[key] || { consecutiveLosses: 0, blockedUntil: 0 };
    rangeRisk.consecutiveLosses += 1;
    if (rangeRisk.consecutiveLosses >= Number(config.rangeMaxConsecutiveLosses || 2)) {
      rangeRisk.blockedUntil = now + Number(config.rangeLossCooldownSeconds || 7200) * 1000;
    }
    state.rangeLosses[key] = rangeRisk;
  }
  return true;
}

export function walletDailyPnl(positions, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  let datedSettlements = 0;
  const pnl = positions.reduce((sum, position) => {
    const status = String(position.status || '').toLowerCase();
    if (!['won', 'lost', 'refunded'].includes(status)) return sum;
    const openedAt = position.createdAt || position.created_at || position.openedAt || position.opened_at;
    if (!openedAt || Number.isNaN(new Date(openedAt).getTime())) return sum;
    if (new Date(openedAt).toISOString().slice(0, 10) !== day) return sum;
    datedSettlements += 1;
    const amount = Number(position.amount || 0);
    const payout = status === 'refunded' ? amount : Number(position.payout || 0);
    return sum + payout - amount;
  }, 0);
  return datedSettlements ? Number(pnl.toFixed(6)) : null;
}

/** Closed-session / shared circuit PnL — strips isolated profiles out of wallet totals. */
export function sharedDailyPnl(state, walletPnl = null) {
  const isolatedPnl = [...ISOLATED_STRATEGY_PROFILES].reduce((sum, profile) => (
    sum + Number(state.profiles?.[profile]?.dailyPnl || 0)
  ), 0);
  if (walletPnl == null || !Number.isFinite(walletPnl)) {
    return Number(state.dailyPnl || 0);
  }
  return Number((walletPnl - isolatedPnl).toFixed(6));
}

export function updateDailyLossCircuit(state, dailyPnl, bankroll, config, now = Date.now()) {
  const blockedUntil = Number(state.dailyLossBlockedUntil || 0);
  if (blockedUntil > now) return { blocked: true, changed: false, resumesAt: blockedUntil };
  if (blockedUntil > 0) {
    state.dailyLossBlockedUntil = 0;
    return { blocked: false, changed: true, resumed: true };
  }
  if (state.dailyLossTriggeredDay === state.day) return { blocked: false, changed: false };

  const limits = [
    Number(config.maxDailyLoss || 0),
    Number(bankroll || 0) * Number(config.maxDailyLossFraction || 0)
  ].filter(value => Number.isFinite(value) && value > 0);
  if (!limits.length || dailyPnl > -Math.min(...limits)) return { blocked: false, changed: false };

  const resumesAt = now + config.dailyLossCooldownSeconds * 1000;
  state.dailyLossBlockedUntil = resumesAt;
  state.dailyLossTriggeredDay = state.day;
  return { blocked: true, changed: true, resumesAt };
}

export function updateLossStreakCircuit(state, config, now = Date.now()) {
  const blockedUntil = Number(state.lossStreakBlockedUntil || 0);
  if (blockedUntil > now) return { blocked: true, changed: false, resumesAt: blockedUntil };

  if (blockedUntil > 0) {
    state.lossStreakBlockedUntil = 0;
    state.consecutiveLosses = 0;
    state.recoveryMode = true;
    return { blocked: false, changed: true, resumed: true };
  }

  if (state.consecutiveLosses >= config.maxConsecutiveLosses) {
    const resumesAt = now + config.lossStreakCooldownSeconds * 1000;
    state.lossStreakBlockedUntil = resumesAt;
    return { blocked: true, changed: true, resumesAt };
  }

  return { blocked: false, changed: false };
}

/** Shared closed-session gates — ignored by isolated RTH lock profile. */
export function sharedCircuitBlockReason(state, now = Date.now()) {
  if (Number(state.dailyLossBlockedUntil || 0) > now) return 'daily_loss_cooldown';
  if (Number(state.lossStreakBlockedUntil || 0) > now) return 'loss_streak_cooldown';
  return null;
}
