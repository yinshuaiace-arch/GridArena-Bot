import test from 'node:test';
import assert from 'node:assert/strict';
import { GridArenaClient } from '../src/adapters/gridarena-client.js';

test('maps route assets to GridArena API symbols', () => {
  const client = new GridArenaClient({ apiBase: 'https://example.test' });
  assert.equal(client.assetSymbol('nvda'), 'nvdabusdt');
  assert.equal(client.assetSymbol('BTC'), 'btcusd');
  assert.throws(() => client.assetSymbol('aapl'), /Unsupported/);
});

test('treats an empty claim-all response as a normal no-op', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    success: false,
    exception: 'No claimable positions found for asset NVDABUSDT.'
  }), { status: 400, headers: { 'content-type': 'application/json' } }));

  const client = new GridArenaClient({ apiBase: 'https://example.test' });
  assert.deepEqual(await client.prepareClaimAll('0x1234', 'nvda'), { claimable_ids: [] });
});

test('does not hide other claim-all failures', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    success: false,
    exception: 'Service unavailable'
  }), { status: 503, headers: { 'content-type': 'application/json' } }));

  const client = new GridArenaClient({ apiBase: 'https://example.test' });
  await assert.rejects(client.prepareClaimAll('0x1234', 'nvda'), /Service unavailable/);
});
