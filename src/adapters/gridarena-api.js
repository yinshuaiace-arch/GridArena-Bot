export class GridArenaApi {
  constructor(config) { this.config = config; }

  async currentMarket() {
    // The endpoint is intentionally explicit: discovery must verify it before live mode.
    const url = `${this.config.apiBase}/api/arena/${this.config.asset}/market`;
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`Market API ${response.status}: ${url}`);
    return response.json();
  }

  async settlements(address) {
    const url = `${this.config.apiBase}/api/positions?address=${encodeURIComponent(address)}&status=settled`;
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`Positions API ${response.status}: ${url}`);
    return response.json();
  }
}
