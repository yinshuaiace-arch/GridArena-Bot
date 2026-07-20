import test from 'node:test';
import assert from 'node:assert/strict';
import { isUsEquityRegularSession, usEquitySessionPhase } from '../src/adapters/live-market.js';

test('detects US equity regular session in New York time', () => {
  assert.equal(isUsEquityRegularSession(new Date('2026-07-20T14:00:00Z')), true);
  assert.equal(isUsEquityRegularSession(new Date('2026-07-20T21:00:00Z')), false);
  assert.equal(isUsEquityRegularSession(new Date('2026-07-19T14:00:00Z')), false);
  assert.equal(isUsEquityRegularSession(new Date('2026-07-03T14:00:00Z')), false);
  assert.equal(isUsEquityRegularSession(new Date('2026-12-25T15:00:00Z')), false);
});

test('splits the regular session into opening, early, core and closing phases', () => {
  assert.equal(usEquitySessionPhase(new Date('2026-07-20T13:35:00Z')), 'opening');
  assert.equal(usEquitySessionPhase(new Date('2026-07-20T14:00:00Z')), 'early');
  assert.equal(usEquitySessionPhase(new Date('2026-07-20T15:00:00Z')), 'core');
  assert.equal(usEquitySessionPhase(new Date('2026-07-20T19:45:00Z')), 'closing');
});
