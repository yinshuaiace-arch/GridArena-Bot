/**
 * Edge quality reporting: multiplier buckets × win rate by asset/strategy.
 */

const multBucket = multiplier => {
  const value = Number(multiplier);
  if (!Number.isFinite(value) || value <= 1) return 'invalid';
  if (value < 1.25) return '1.00-1.25';
  if (value < 1.5) return '1.25-1.50';
  if (value < 1.8) return '1.50-1.80';
  if (value < 2.2) return '1.80-2.20';
  return '2.20+';
};

const emptyBucket = () => ({ n: 0, wins: 0, losses: 0, stake: 0, pnl: 0, sumMult: 0, sumEdge: 0 });

export function summarizeSettledPositions(positions, { day = null } = {}) {
  const settled = (positions || []).filter(position => {
    const status = String(position.status || '').toLowerCase();
    if (!['won', 'lost'].includes(status)) return false;
    if (!day) return true;
    const stamp = position.settledAt || position.openedAt;
    if (!stamp) return false;
    return new Date(stamp).toISOString().slice(0, 10) === day;
  });

  const byMult = {};
  const byStrategy = {};
  let stake = 0;
  let pnl = 0;
  let wins = 0;

  for (const position of settled) {
    const amount = Number(position.amount || 0);
    const realized = Number(position.pnl ?? (Number(position.payout || 0) - amount));
    const won = String(position.status).toLowerCase() === 'won' || realized >= 0;
    const mult = Number(position.quotedMultiplier || 0);
    const edge = Number(position.expectedEdge || 0);
    const strategy = position.strategyProfile || position.signalType || 'unknown';
    const asset = position.asset || 'unknown';
    const bucketKey = multBucket(mult);
    const strategyKey = `${asset}:${strategy}`;

    byMult[bucketKey] ||= emptyBucket();
    byStrategy[strategyKey] ||= emptyBucket();
    for (const bucket of [byMult[bucketKey], byStrategy[strategyKey]]) {
      bucket.n += 1;
      bucket.stake += amount;
      bucket.pnl += realized;
      bucket.sumMult += mult;
      bucket.sumEdge += edge;
      if (won) bucket.wins += 1;
      else bucket.losses += 1;
    }
    stake += amount;
    pnl += realized;
    if (won) wins += 1;
  }

  const finalize = bucket => ({
    n: bucket.n,
    wins: bucket.wins,
    losses: bucket.losses,
    wr: bucket.n ? Number(((100 * bucket.wins) / bucket.n).toFixed(1)) : 0,
    stake: Number(bucket.stake.toFixed(2)),
    pnl: Number(bucket.pnl.toFixed(2)),
    avgMult: bucket.n ? Number((bucket.sumMult / bucket.n).toFixed(3)) : 0,
    avgEdge: bucket.n ? Number((bucket.sumEdge / bucket.n).toFixed(3)) : 0,
    roi: bucket.stake ? Number(((100 * bucket.pnl) / bucket.stake).toFixed(1)) : 0
  });

  return {
    day,
    n: settled.length,
    wins,
    wr: settled.length ? Number(((100 * wins) / settled.length).toFixed(1)) : 0,
    stake: Number(stake.toFixed(2)),
    pnl: Number(pnl.toFixed(2)),
    roi: stake ? Number(((100 * pnl) / stake).toFixed(1)) : 0,
    byMultiplier: Object.fromEntries(Object.entries(byMult).map(([key, value]) => [key, finalize(value)])),
    byStrategy: Object.fromEntries(Object.entries(byStrategy).map(([key, value]) => [key, finalize(value)]))
  };
}

export function settlementEdgeSnapshot(position) {
  return {
    id: position.id,
    asset: position.asset,
    strategyProfile: position.strategyProfile || position.signalType || null,
    amount: position.amount,
    quotedMultiplier: position.quotedMultiplier,
    requiredMultiplier: position.requiredMultiplier,
    survivalProbability: position.survivalProbability,
    expectedEdge: position.expectedEdge,
    status: position.status,
    pnl: position.pnl,
    realizedEdge: Number(position.amount) > 0
      ? Number((Number(position.pnl) / Number(position.amount)).toFixed(4))
      : null
  };
}
