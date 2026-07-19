export function recordOpened(state, order, result) {
  state.processedRounds[order.roundId] = result.txHash || `paper:${order.roundId}`;
  state.dailyStake = Number((state.dailyStake + order.amount).toFixed(6));
  state.positions.push({ ...order, ...result, status: 'open', openedAt: Date.now() });
}

export function recordSettlement(state, positionId, payout, settlementStatus = '') {
  const position = state.positions.find(item => item.id === positionId || item.txHash === positionId);
  if (!position || position.status !== 'open') return false;
  position.payout = payout;
  position.pnl = Number((payout - position.amount).toFixed(6));
  position.settlementStatus = settlementStatus || (payout > 0 ? 'won' : 'lost');
  position.hit = position.settlementStatus === 'won';
  position.status = position.pnl >= 0 ? 'won' : 'lost';
  position.settledAt = Date.now();
  state.dailyPnl = Number((state.dailyPnl + position.pnl).toFixed(6));
  state.consecutiveLosses = position.pnl < 0 ? state.consecutiveLosses + 1 : 0;
  if (position.pnl >= 0) state.lossStreakBlockedUntil = 0;
  return true;
}

export function updateLossStreakCircuit(state, config, now = Date.now()) {
  const blockedUntil = Number(state.lossStreakBlockedUntil || 0);
  if (blockedUntil > now) return { blocked: true, changed: false, resumesAt: blockedUntil };

  if (blockedUntil > 0) {
    state.lossStreakBlockedUntil = 0;
    state.consecutiveLosses = 0;
    return { blocked: false, changed: true, resumed: true };
  }

  if (state.consecutiveLosses >= config.maxConsecutiveLosses) {
    const resumesAt = now + config.lossStreakCooldownSeconds * 1000;
    state.lossStreakBlockedUntil = resumesAt;
    return { blocked: true, changed: true, resumesAt };
  }

  return { blocked: false, changed: false };
}
