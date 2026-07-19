export class GridArenaClient {
  constructor(config) { this.base = config.apiBase.replace(/\/$/, ''); }

  async request(path, options = {}) {
    const response = await fetch(`${this.base}${path}`, {
      ...options,
      headers: { accept: 'application/json', 'content-type': 'application/json', ...options.headers }
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.success) {
      throw new Error(payload?.exception || payload?.message || `GridArena API ${response.status}: ${path}`);
    }
    return payload.result;
  }

  prepareOpen(order) {
    return this.request('/api/v1/position/prepare', {
      method: 'POST',
      body: JSON.stringify({
        positions: [{ timebucket: order.timebucket, rowIndex: order.rowIndex, amount: order.amount }],
        asset: this.assetSymbol(order.asset)
      })
    });
  }

  positions(address, status = '') {
    const params = new URLSearchParams({ limit: '500' });
    if (status) params.set('status', status);
    return this.request(`/api/v1/position/${address}?${params}`).then(result => {
      if (Array.isArray(result)) return result;
      if (Array.isArray(result?.items)) return result.items;
      if (Array.isArray(result?.data)) return result.data;
      return [];
    });
  }

  async prepareClaimAll(address, asset) {
    try {
      return await this.request('/api/v1/position/prepare-claim-all', {
        method: 'POST',
        body: JSON.stringify({ user_address: address, asset: this.assetSymbol(asset) })
      });
    } catch (error) {
      if (/no claimable positions found/i.test(error.message)) {
        return { claimable_ids: [] };
      }
      throw error;
    }
  }

  assetSymbol(asset) {
    const symbols = { nvda: 'nvdabusdt', btc: 'btcusd' };
    const key = String(asset).toLowerCase();
    if (!symbols[key]) throw new Error(`Unsupported GridArena asset: ${asset}`);
    return symbols[key];
  }
}
