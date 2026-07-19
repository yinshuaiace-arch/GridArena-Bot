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

export function calculatePayoutQuote({ amount, curve, cellWeight, columnAmount }) {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Quote amount must be positive');
  const feeAdjusted = amount * 0.999;
  const newWeight = feeAdjusted * curve;
  const payout = cellWeight + newWeight > 0
    ? (columnAmount + feeAdjusted) * newWeight / (cellWeight + newWeight)
    : 0;
  return { payout, multiplier: payout / amount };
}

export function candidateRowIndexes(currentRowIndex, radius) {
  return Array.from({ length: radius * 2 + 1 }, (_, index) => (
    currentRowIndex + index - radius
  )).filter(rowIndex => rowIndex >= 0);
}

const dateKey = date => date.toISOString().slice(0, 10);
const observedFixedHoliday = (year, month, day) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() - 1);
  if (date.getUTCDay() === 0) date.setUTCDate(date.getUTCDate() + 1);
  return dateKey(date);
};
const nthWeekday = (year, month, weekday, nth) => {
  const date = new Date(Date.UTC(year, month - 1, 1));
  date.setUTCDate(1 + (7 + weekday - date.getUTCDay()) % 7 + (nth - 1) * 7);
  return dateKey(date);
};
const lastWeekday = (year, month, weekday) => {
  const date = new Date(Date.UTC(year, month, 0));
  date.setUTCDate(date.getUTCDate() - (7 + date.getUTCDay() - weekday) % 7);
  return dateKey(date);
};
const easterSunday = year => {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = (h + l - 7 * m + 114) % 31 + 1;
  return new Date(Date.UTC(year, month - 1, day));
};
const nyseHolidayKeys = year => {
  const goodFriday = easterSunday(year);
  goodFriday.setUTCDate(goodFriday.getUTCDate() - 2);
  return new Set([
    observedFixedHoliday(year, 1, 1),
    nthWeekday(year, 1, 1, 3),
    nthWeekday(year, 2, 1, 3),
    dateKey(goodFriday),
    lastWeekday(year, 5, 1),
    observedFixedHoliday(year, 6, 19),
    observedFixedHoliday(year, 7, 4),
    nthWeekday(year, 9, 1, 1),
    nthWeekday(year, 11, 4, 4),
    observedFixedHoliday(year, 12, 25),
    observedFixedHoliday(year + 1, 1, 1)
  ]);
};

export function isUsEquityRegularSession(date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  if (!['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(parts.weekday)) return false;
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;
  if (nyseHolidayKeys(Number(parts.year)).has(localDate)) return false;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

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
    return { column, sessionStart };
  }

  gridSnapshots(closeSecondsList, rowIndexes) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.config.gridWs);
      const timeout = setTimeout(() => { ws.close(); reject(new Error('Grid snapshot timed out')); }, 8000);
      const done = value => { clearTimeout(timeout); ws.close(); resolve(value); };
      ws.on('open', () => ws.send(JSON.stringify({
        event: 'viewport_update', asset: this.asset.api,
        viewport: {
          minX: Math.min(...closeSecondsList.map(Number)),
          maxX: Math.max(...closeSecondsList.map(Number)),
          minY: Math.max(0, Math.min(...rowIndexes)),
          maxY: Math.max(...rowIndexes)
        }
      })));
      ws.on('message', raw => {
        const message = JSON.parse(String(raw));
        if (message.event !== 'snapshot') return;
        const rows = Array.isArray(message.snapshot) ? message.snapshot : [];
        done(Object.fromEntries(closeSecondsList.flatMap(closeSeconds => rowIndexes.map(rowIndex => {
          const target = rows.find(row => Number(row.x) === Number(closeSeconds) && Number(row.y) === rowIndex);
          const any = rows.find(row => Number(row.x) === Number(closeSeconds));
          return [`${closeSeconds}:${rowIndex}`, {
            cellWeight: Number(target?.box_totals?.weight || 0),
            columnAmount: Number((target || any)?.col_totals?.amount || 0)
          }];
        }))));
      });
      ws.on('error', reject);
    });
  }

  async currentMarkets(amounts = [this.config.amount]) {
    const quoteAmounts = (Array.isArray(amounts) ? amounts : [amounts])
      .map(Number).filter(amount => Number.isFinite(amount) && amount > 0);
    if (!quoteAmounts.length) return [];
    const [{ price, timestamp }, timing] = await Promise.all([this.latestPrice(), this.contractTiming()]);
    const currentRowIndex = Math.floor(price / this.asset.step);
    const radius = this.config.adjacentRowRadius || 0;
    const rowIndexes = candidateRowIndexes(currentRowIndex, radius);
    const columns = Array.from({ length: this.config.lookaheadRounds + 1 }, (_, offset) => timing.column + BigInt(offset));
    const closeSecondsList = columns.map(column => timing.sessionStart + (column + 1n) * 300n);
    const [snapshots, quoteResults] = await Promise.all([
      this.gridSnapshots(closeSecondsList, rowIndexes),
      Promise.all(columns.map(column => this.publicClient.call({
        to: this.config.arenaContract,
        data: `${ARENA_SELECTORS.curveMultiplier}${uintArg(column)}`
      })))
    ]);
    const now = Date.now();
    return columns.flatMap((column, index) => {
      const closeSeconds = closeSecondsList[index];
      const curve = Number(asBigInt(quoteResults[index])) / 1e18;
      const closeTimestamp = Number(closeSeconds) * 1000;
      return rowIndexes.flatMap(rowIndex => quoteAmounts.map(amount => {
        const snapshot = snapshots[`${closeSeconds}:${rowIndex}`];
        const quote = calculatePayoutQuote({
          amount, curve, cellWeight: snapshot.cellWeight, columnAmount: snapshot.columnAmount
        });
        return {
        asset: this.config.asset,
        roundId: `${this.config.asset}:${column}`,
        timebucket: new Date(closeTimestamp).toISOString(),
        rowIndex,
        currentRowIndex,
        rowOffset: rowIndex - currentRowIndex,
        range: {
          lower: Number((rowIndex * this.asset.step).toFixed(8)),
          upper: Number(((rowIndex + 1) * this.asset.step).toFixed(8))
        },
        price,
        multiplier: quote.multiplier,
        quotedPayout: quote.payout,
        quotedAmount: amount,
        secondsToClose: Math.max(0, (closeTimestamp - now) / 1000),
        timestamp: Math.min(now, timestamp || now),
        closeTimestamp,
        gridWidth: this.asset.step,
        marketClosed: this.config.asset === 'nvda' ? !isUsEquityRegularSession(new Date(now)) : false
        };
      }));
    });
  }

  async currentMarket(amount = this.config.amount) {
    return (await this.currentMarkets([amount]))[0];
  }
}
