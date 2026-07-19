import WebSocket from 'ws';
import { createPublicClient, http, pad, toHex } from 'viem';

const ARENA_SELECTORS = {
  currentColumn: '0x1e2d6601',
  sessionStart: '0xa7f0b3de',
  curveMultiplier: '0x474b13aa'
};

const ASSETS = {
  nvda: { api: 'nvdabusdt', grid: 'NVDABUSDT', step: 0.5 },
  btc: { api: 'btcusd', grid: 'BTCUSD', step: 100 }
};

const uintArg = value => pad(toHex(value), { size: 32 }).slice(2);
const asBigInt = result => BigInt(result.data || '0x0');

export class LiveMarket {
  constructor(config) {
    this.config = config;
    this.asset = ASSETS[config.asset];
    if (!this.asset) throw new Error(`Unsupported asset: ${config.asset}`);
    this.publicClient = createPublicClient({ transport: http(config.rpcUrl) });
  }

  async latestPrice() {
    const params = new URLSearchParams({ timeframe: '5m', limit: '2', asset: this.asset.api });
    const response = await fetch(`${this.config.apiBase}/api/v1/ohlcv/chart?${params}`);
    const payload = await response.json();
    if (!response.ok || !payload.success || !payload.result?.candles?.length) throw new Error('OHLCV price unavailable');
    const candle = payload.result.candles[payload.result.candles.length - 1];
    return { price: Number(candle.closePrice), timestamp: Number(candle.closeTime) };
  }

  async contractTiming() {
    const [columnResult, startResult] = await Promise.all([
      this.publicClient.call({ to: this.config.arenaContract, data: ARENA_SELECTORS.currentColumn }),
      this.publicClient.call({ to: this.config.arenaContract, data: ARENA_SELECTORS.sessionStart })
    ]);
    const column = asBigInt(columnResult);
    const sessionStart = asBigInt(startResult);
    const closeSeconds = sessionStart + (column + 1n) * 300n;
    const quoteResult = await this.publicClient.call({
      to: this.config.arenaContract,
      data: `${ARENA_SELECTORS.curveMultiplier}${uintArg(column)}`
    });
    return { column, closeSeconds, curve: Number(asBigInt(quoteResult)) / 1e18 };
  }

  gridSnapshot(closeSeconds, rowIndex) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.config.gridWs);
      const timeout = setTimeout(() => { ws.close(); reject(new Error('Grid snapshot timed out')); }, 8000);
      const done = value => { clearTimeout(timeout); ws.close(); resolve(value); };
      ws.on('open', () => ws.send(JSON.stringify({
        event: 'viewport_update', asset: this.asset.api,
        viewport: { minX: Number(closeSeconds), maxX: Number(closeSeconds), minY: Math.max(0, rowIndex - 4), maxY: rowIndex + 4 }
      })));
      ws.on('message', raw => {
        const message = JSON.parse(String(raw));
        if (message.event !== 'snapshot') return;
        const rows = Array.isArray(message.snapshot) ? message.snapshot : [];
        const target = rows.find(row => Number(row.x) === Number(closeSeconds) && Number(row.y) === rowIndex);
        const any = rows.find(row => Number(row.x) === Number(closeSeconds));
        done({
          cellWeight: Number(target?.box_totals?.weight || 0),
          columnAmount: Number((target || any)?.col_totals?.amount || 0)
        });
      });
      ws.on('error', reject);
    });
  }

  async currentMarket() {
    const [{ price, timestamp }, timing] = await Promise.all([this.latestPrice(), this.contractTiming()]);
    const rowIndex = Math.floor(price / this.asset.step);
    const snapshot = await this.gridSnapshot(timing.closeSeconds, rowIndex);
    const feeAdjusted = this.config.amount * 0.999;
    const newWeight = feeAdjusted * timing.curve;
    const payout = snapshot.cellWeight + newWeight > 0
      ? (snapshot.columnAmount + feeAdjusted) * newWeight / (snapshot.cellWeight + newWeight)
      : 0;
    const closeTimestamp = Number(timing.closeSeconds) * 1000;
    const now = Date.now();
    return {
      asset: this.config.asset,
      roundId: `${this.config.asset}:${timing.column}`,
      timebucket: new Date(closeTimestamp).toISOString(),
      rowIndex,
      price,
      multiplier: payout / this.config.amount,
      secondsToClose: Math.max(0, (closeTimestamp - now) / 1000),
      timestamp: Math.min(now, timestamp || now),
      closeTimestamp,
      gridWidth: this.asset.step
    };
  }
}
