export function recordOpened(state, order, result) {
  state.processedRounds[order.roundId] = result.txHash || `paper:${order.roundId}`;
  state.dailyStake = Number((state.dailyStake + order.amount).toFixed(6));
  state.positions.push({ ...order, ...result, status: 'open', openedAt: Date.now() });
}

export function recordSettlement(state, positionId, payout) {
  const position = state.positions.find(item => item.id === positionId || item.txHash === positionId);
  if (!position || position.status !== 'open') return false;
  position.payout = payout;
  position.pnl = Number((payout - position.amount).toFixed(6));
  position.status = position.pnl >= 0 ? 'won' : 'lost';
  position.settledAt = Date.now();
  state.dailyPnl = Number((state.dailyPnl + position.pnl).toFixed(6));
  state.consecutiveLosses = position.pnl < 0 ? state.consecutiveLosses + 1 : 0;
  return true;
}
