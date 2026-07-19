import test from 'node:test';
import assert from 'node:assert/strict';
import { isUsEquityRegularSession } from '../src/adapters/live-market.js';

test('detects US equity regular session in New York time', () => {
  assert.equal(isUsEquityRegularSession(new Date('2026-07-20T14:00:00Z')), true);
  assert.equal(isUsEquityRegularSession(new Date('2026-07-20T21:00:00Z')), false);
  assert.equal(isUsEquityRegularSession(new Date('2026-07-19T14:00:00Z')), false);
  assert.equal(isUsEquityRegularSession(new Date('2026-07-03T14:00:00Z')), false);
  assert.equal(isUsEquityRegularSession(new Date('2026-12-25T15:00:00Z')), false);
});
