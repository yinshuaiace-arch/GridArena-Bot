export function recordOpened(state, order, result) {
  state.processedRounds[order.roundId] = result.txHash || `paper:${order.roundId}`;
  state.dailyStake = Number((state.dailyStake + order.amount).toFixed(6));
  state.positions.push({ ...order, ...result, status: 'open', openedAt: Date.now() });
}

const rangeKey = position => `${position.asset}:${position.range?.lower}:${position.range?.upper}`;

export function recordSettlement(state, positionId, payout, config = {}, now = Date.now()) {
  const position = state.positions.find(item => item.id === positionId || item.txHash === positionId);
  if (!position || position.status !== 'open') return false;
  position.payout = payout;
  position.pnl = Number((payout - position.amount).toFixed(6));
  position.status = position.pnl >= 0 ? 'won' : 'lost';
  position.settledAt = Date.now();
  state.dailyPnl = Number((state.dailyPnl + position.pnl).toFixed(6));
  state.consecutiveLosses = position.pnl < 0 ? state.consecutiveLosses + 1 : 0;
  state.rangeLosses ||= {};
  const key = rangeKey(position);
  if (position.pnl >= 0) {
    state.lossStreakBlockedUntil = 0;
    state.recoveryMode = false;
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
