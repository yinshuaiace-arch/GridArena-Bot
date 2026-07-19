const roundDown = (value, decimals = 3) => {
  const scale = 10 ** decimals;
  return Math.floor((value + Number.EPSILON) * scale) / scale;
};

export function candidateTradeAmounts({ amount, minTradeAmount, candidateAmountSteps = 1 }) {
  if (!Number.isFinite(amount) || amount <= 0) return [];
  const minimum = Math.min(amount, Math.max(0, minTradeAmount || 0));
  if (candidateAmountSteps === 1 || amount - minimum < 0.001) return [roundDown(amount)];
  const values = Array.from({ length: candidateAmountSteps }, (_, index) => (
    minimum + (amount - minimum) * index / (candidateAmountSteps - 1)
  ));
  values.push(amount);
  return [...new Set(values.map(value => roundDown(value)).filter(value => value > 0))];
}

export function dynamicRiskConfig(config, { availableBalance, bankroll }) {
  if (!Number.isFinite(availableBalance) || availableBalance < 0) {
    throw new Error('Available balance must be a non-negative number');
  }
  if (!Number.isFinite(bankroll) || bankroll < 0) {
    throw new Error('Bankroll must be a non-negative number');
  }

  let amount = config.amount;
  let effectiveMinTradeAmount = config.minTradeAmount;
  if (config.maxTradeBalanceFraction > 0) {
    const spendable = availableBalance * (1 - config.balanceReserveFraction);
    effectiveMinTradeAmount = roundDown(bankroll * config.minTradeBalanceFraction);
    const target = bankroll * config.maxTradeBalanceFraction;
    const capped = config.maxTradeAmount > 0 ? Math.min(target, config.maxTradeAmount) : target;
    amount = spendable >= effectiveMinTradeAmount && effectiveMinTradeAmount > 0
      ? roundDown(Math.min(capped, spendable))
      : 0;
  } else if (config.tradeBalanceFraction > 0) {
    const spendable = availableBalance * (1 - config.balanceReserveFraction);
    const target = availableBalance * config.tradeBalanceFraction;
    const capped = config.maxTradeAmount > 0 ? Math.min(target, config.maxTradeAmount) : target;
    const floored = Math.max(capped, config.minTradeAmount);
    amount = spendable >= config.minTradeAmount ? roundDown(Math.min(floored, spendable)) : 0;
  }

  const runtime = {
    ...config,
    amount,
    effectiveMinTradeAmount,
    maxDailyLoss: config.maxDailyLossFraction > 0
      ? roundDown(bankroll * config.maxDailyLossFraction, 6)
      : config.maxDailyLoss,
    maxSameRangeExposure: config.maxSameRangeExposureFraction > 0
      ? Math.max(effectiveMinTradeAmount, roundDown(bankroll * config.maxSameRangeExposureFraction, 6))
      : config.maxSameRangeExposure
  };
  runtime.candidateAmounts = candidateTradeAmounts({
    ...runtime,
    minTradeAmount: effectiveMinTradeAmount
  });
  return runtime;
}
