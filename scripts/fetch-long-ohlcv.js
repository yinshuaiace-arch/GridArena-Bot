#!/usr/bin/env node
/**
 * Fetch long-horizon OHLCV proxies for strategy backtests.
 *
 * GridArena public OHLCV only retains ~3–4 days. This script pulls:
 * - BTC 5m × ~3y from Coinbase Exchange
 * - NVDA 5m × ~60d and NVDA 1h × ~2y from Yahoo Finance
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'data', 'backtest');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const cellOf = (price, step) => {
  const lower = Math.floor((price + Number.EPSILON) / step) * step;
  return { lower: Number(lower.toFixed(8)), upper: Number((lower + step).toFixed(8)) };
};

const writeDataset = (file, payload) => {
  fs.mkdirSync(OUT, { recursive: true });
  const target = path.join(OUT, file);
  fs.writeFileSync(target, JSON.stringify(payload));
  console.log(`wrote ${target} candles=${payload.candles.length}`);
};

async function fetchCoinbaseBtc5m(years = 3) {
  const endMs = Date.now();
  const startMs = endMs - Math.floor(years * 365.25 * 24 * 3600 * 1000);
  const granularity = 300;
  const maxCandles = 300;
  const windowMs = maxCandles * granularity * 1000;
  const byTs = new Map();
  let cursorEnd = endMs;
  let pages = 0;

  while (cursorEnd > startMs) {
    const cursorStart = Math.max(startMs, cursorEnd - windowMs);
    const url = new URL('https://api.exchange.coinbase.com/products/BTC-USD/candles');
    url.searchParams.set('granularity', String(granularity));
    url.searchParams.set('start', new Date(cursorStart).toISOString());
    url.searchParams.set('end', new Date(cursorEnd).toISOString());

    let body;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const response = await fetch(url, { headers: { 'User-Agent': 'gridarena-backtest/1.0' } });
        body = await response.json();
        if (!response.ok) throw new Error(JSON.stringify(body));
        if (!Array.isArray(body)) throw new Error(JSON.stringify(body));
        break;
      } catch (error) {
        if (attempt === 4) throw error;
        await sleep(500 * (attempt + 1));
      }
    }

    for (const row of body) {
      const [ts, low, high, open, close, volume] = row;
      const openTime = new Date(ts * 1000).toISOString();
      const price = Number(close);
      byTs.set(ts, {
        timebucket: openTime,
        openTime,
        closeTime: new Date((ts + granularity) * 1000).toISOString(),
        openPrice: Number(open),
        highPrice: Number(high),
        lowPrice: Number(low),
        closePrice: price,
        volume: Number(volume),
        cell: cellOf(price, 100)
      });
    }

    pages += 1;
    if (pages % 25 === 0) {
      console.log(`coinbase pages=${pages} unique=${byTs.size} cursor=${new Date(cursorStart).toISOString()}`);
    }
    cursorEnd = cursorStart - 1000;
    await sleep(120);
  }

  const candles = [...byTs.values()].sort((a, b) => a.openTime.localeCompare(b.openTime));
  return {
    source: 'coinbase:BTC-USD',
    timeframe: '5m',
    gridStep: 100,
    fetchedAt: new Date().toISOString(),
    windowStart: candles[0]?.openTime,
    windowEnd: candles.at(-1)?.openTime,
    candles
  };
}

async function fetchYahoo(symbol, interval, range, gridStep) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`
    + `?interval=${interval}&range=${range}&includePrePost=true`;
  const response = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const body = await response.json();
  const result = body?.chart?.result?.[0];
  if (!result?.timestamp?.length) {
    throw new Error(`Yahoo empty for ${symbol} ${interval} ${range}: ${body?.chart?.error?.description || response.status}`);
  }
  const quote = result.indicators.quote[0];
  const candles = [];
  for (let index = 0; index < result.timestamp.length; index += 1) {
    const close = Number(quote.close[index]);
    if (!Number.isFinite(close)) continue;
    const openTime = new Date(result.timestamp[index] * 1000).toISOString();
    candles.push({
      timebucket: openTime,
      openTime,
      closeTime: openTime,
      openPrice: Number(quote.open[index]),
      highPrice: Number(quote.high[index]),
      lowPrice: Number(quote.low[index]),
      closePrice: close,
      volume: Number(quote.volume[index] || 0),
      cell: cellOf(close, gridStep)
    });
  }
  return {
    source: `yahoo:${symbol}`,
    timeframe: interval,
    gridStep,
    fetchedAt: new Date().toISOString(),
    windowStart: candles[0]?.openTime,
    windowEnd: candles.at(-1)?.openTime,
    candles
  };
}

const years = Number(process.env.BACKTEST_YEARS || 3);
console.log(`fetching long OHLCV proxies (BTC ${years}y 5m + NVDA yahoo max)...`);
const btc = await fetchCoinbaseBtc5m(years);
writeDataset(`btc-5m-${years}y.json`, btc);

const nvda5m = await fetchYahoo('NVDA', '5m', '60d', 0.5);
writeDataset('nvda-5m-60d.json', nvda5m);

const nvda1h = await fetchYahoo('NVDA', '1h', '730d', 0.5);
writeDataset('nvda-1h-2y.json', nvda1h);

fs.writeFileSync(path.join(OUT, 'long-fetch-manifest.json'), JSON.stringify({
  fetchedAt: new Date().toISOString(),
  note: 'GridArena OHLCV depth is only ~3–4 days; long backtests use market proxies.',
  files: {
    btc: { file: `btc-5m-${years}y.json`, n: btc.candles.length, from: btc.windowStart, to: btc.windowEnd },
    nvda5m: { file: 'nvda-5m-60d.json', n: nvda5m.candles.length, from: nvda5m.windowStart, to: nvda5m.windowEnd },
    nvda1h: { file: 'nvda-1h-2y.json', n: nvda1h.candles.length, from: nvda1h.windowStart, to: nvda1h.windowEnd }
  }
}, null, 2));
console.log('done');
