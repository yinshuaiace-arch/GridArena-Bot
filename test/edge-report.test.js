import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSettledPositions, settlementEdgeSnapshot } from '../src/edge-report.js';

test('summarizes settled positions by multiplier bucket and strategy', () => {
  const report = summarizeSettledPositions([
    {
      asset: 'btc', status: 'won', amount: 10, pnl: 8, quotedMultiplier: 1.8,
      expectedEdge: 0.2, strategyProfile: 'btc_vol_contraction_v2', settledAt: '2026-07-20T10:00:00Z'
    },
    {
      asset: 'btc', status: 'lost', amount: 10, pnl: -10, quotedMultiplier: 1.3,
      expectedEdge: 0.05, strategyProfile: 'btc_vol_contraction_v2', settledAt: '2026-07-20T11:00:00Z'
    },
    {
      asset: 'nvda', status: 'won', amount: 20, pnl: 10, quotedMultiplier: 1.5,
      expectedEdge: 0.15, strategyProfile: 'cell_survival', settledAt: '2026-07-19T11:00:00Z'
    }
  ], { day: '2026-07-20' });
  assert.equal(report.n, 2);
  assert.equal(report.wins, 1);
  assert.equal(report.byMultiplier['1.80-2.20'].n, 1);
  assert.equal(report.byMultiplier['1.25-1.50'].n, 1);
  assert.equal(report.byStrategy['btc:btc_vol_contraction_v2'].n, 2);
});

test('builds settlement edge snapshot fields', () => {
  const snap = settlementEdgeSnapshot({
    id: '1', asset: 'btc', amount: 10, quotedMultiplier: 1.8, requiredMultiplier: 1.8,
    survivalProbability: 0.7, expectedEdge: 0.26, status: 'won', pnl: 8,
    strategyProfile: 'btc_vol_contraction_v2'
  });
  assert.equal(snap.realizedEdge, 0.8);
  assert.equal(snap.quotedMultiplier, 1.8);
});
