const value = (candle, ...keys) => {
  for (const key of keys) {
    const parsed = Number(candle?.[key]);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
};

const ema = (values, period) => {
  const alpha = 2 / (period + 1);
  return values.reduce((average, item, index) => index ? item * alpha + average * (1 - alpha) : item, 0);
};

/** Conservative priors ranked by structural quality (not raw historical fit). */
export const NVDA_OPEN_SIGNAL_PRIORS = {
  opening_range_breakout: 0.74,
  opening_range_breakdown: 0.74,
  vwap_pullback: 0.68,
  trend_continuation: 0.62,
  low_volume_mean_reversion: 0.55
};

export function summarizeNvdaCandles(candles) {
  const normalized = candles.map(candle => ({
    timestamp: value(candle, 'closeTime', 'timestamp', 'time'),
    open: value(candle, 'openPrice', 'open'),
    high: value(candle, 'highPrice', 'high'),
    low: value(candle, 'lowPrice', 'low'),
    close: value(candle, 'closePrice', 'close'),
    volume: value(candle, 'volume', 'baseVolume', 'quoteVolume')
  })).filter(candle => candle.timestamp > 0 && candle.close > 0).sort((a, b) => a.timestamp - b.timestamp);
  if (!normalized.length) return null;
  const latest = normalized.at(-1);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const partsFor = timestamp => Object.fromEntries(formatter.formatToParts(new Date(timestamp))
    .filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  const latestParts = partsFor(latest.timestamp);
  const sessionDay = `${latestParts.year}-${latestParts.month}-${latestParts.day}`;
  const session = normalized.filter(candle => {
    const parts = partsFor(candle.timestamp);
    const day = `${parts.year}-${parts.month}-${parts.day}`;
    const minutes = Number(parts.hour) * 60 + Number(parts.minute);
    return day === sessionDay && minutes >= 9 * 60 + 30 && minutes < 16 * 60;
  });
  const active = session.length ? session : normalized.slice(-78);
  const typicalVolume = active.reduce((sum, candle) => sum + candle.volume, 0);
  const vwapNumerator = active.reduce((sum, candle) => sum
    + ((candle.high + candle.low + candle.close) / 3) * candle.volume, 0);
  const vwap = typicalVolume > 0 ? vwapNumerator / typicalVolume : latest.close;
  const ranges = active.map(candle => Math.max(candle.high - candle.low,
    Math.abs(candle.high - candle.close), Math.abs(candle.low - candle.close)));
  const atr = ranges.slice(-14).reduce((sum, item) => sum + item, 0) / Math.max(1, ranges.slice(-14).length);
  const opening = active.slice(0, Math.min(6, active.length));
  const recentVolumes = active.slice(-20, -1).map(candle => candle.volume).filter(Boolean);
  const averageVolume = recentVolumes.reduce((sum, item) => sum + item, 0) / Math.max(1, recentVolumes.length);
  const closes = active.map(candle => candle.close);
  return {
    price: latest.close,
    timestamp: latest.timestamp,
    vwap,
    atr: Math.max(atr, 0.01),
    emaFast: ema(closes.slice(-20), 5),
    emaSlow: ema(closes.slice(-30), 15),
    openingHigh: Math.max(...opening.map(candle => candle.high || candle.close)),
    openingLow: Math.min(...opening.map(candle => candle.low || candle.close)),
    volumeRatio: averageVolume > 0 ? latest.volume / averageVolume : 1
  };
}

export function selectNvdaOpenSignal(metrics, gridWidth = 0.5, options = {}) {
  if (!metrics) return null;
  const enableMeanReversion = options.enableMeanReversion === true;
  const { price, vwap, atr, emaFast, emaSlow, openingHigh, openingLow, volumeRatio } = metrics;
  const trend = emaFast - emaSlow;
  const breakoutBuffer = Math.max(0.02, atr * 0.08);
  let type;
  let direction;
  if (price > openingHigh + breakoutBuffer && price > vwap && trend > 0 && volumeRatio >= 1.1) {
    type = 'opening_range_breakout'; direction = 1;
  } else if (price < openingLow - breakoutBuffer && price < vwap && trend < 0 && volumeRatio >= 1.1) {
    type = 'opening_range_breakdown'; direction = -1;
  } else if (Math.abs(price - vwap) <= Math.max(gridWidth * 0.35, atr * 0.3) && Math.abs(trend) > atr * 0.05) {
    type = 'vwap_pullback'; direction = Math.sign(trend);
  } else if (Math.sign(price - vwap) === Math.sign(trend) && Math.abs(trend) > atr * 0.08
    && volumeRatio >= 0.8) {
    type = 'trend_continuation'; direction = Math.sign(trend);
  } else if (enableMeanReversion && Math.abs(price - vwap) > atr && volumeRatio < 0.9) {
    type = 'low_volume_mean_reversion'; direction = Math.sign(vwap - price);
  } else {
    return null;
  }
  const strength = NVDA_OPEN_SIGNAL_PRIORS[type] ?? 0.6;
  const projectedMove = Math.min(gridWidth * 0.45, atr * (type.startsWith('opening_range') ? 0.7 : 0.4));
  const targetPrice = price + direction * projectedMove;
  const confirmations = Number(price > vwap) === Number(direction > 0) ? 1 : 0;
  const confidence = Math.min(0.82, strength + confirmations * 0.03
    + Math.min(0.03, Math.max(0, volumeRatio - 1) * 0.03));
  return { type, direction, targetPrice, confidence, volumeRatio, vwap, atr, prior: strength };
}
