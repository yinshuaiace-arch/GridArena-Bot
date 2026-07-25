export function priceRange(price, width = 0.5) {
  const lower = Math.floor((price + Number.EPSILON) / width) * width;
  return { lower: Number(lower.toFixed(8)), upper: Number((lower + width).toFixed(8)) };
}

export function cellMetrics(price, width) {
  const range = priceRange(price, width);
  const edgeDistance = Math.min(price - range.lower, range.upper - price);
  const edgeFraction = Math.max(0, Math.min(0.5, edgeDistance / width));
  const centerScore = Math.max(0, Math.min(1, edgeFraction / 0.5));
  return { range, edgeDistance, edgeFraction, centerScore };
}

const normalCdf = value => {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * x);
  const erf = sign * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t
    - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
  return 0.5 * (1 + erf);
};

export function minimumPositive(...values) {
  const enabled = values.filter(value => Number.isFinite(value) && value > 0);
  return enabled.length ? Math.min(...enabled) : Infinity;
}

export function classifyRegime(prices, market, config) {
  const samples = [...prices].sort((a, b) => a.timestamp - b.timestamp);
  const changes = samples.slice(1).map((sample, index) => sample.price - samples[index].price);
  const duration = Math.max(1, (samples.at(-1).timestamp - samples[0].timestamp) / 1000);
  const averageStepSeconds = duration / Math.max(1, changes.length);
  const meanChange = changes.reduce((sum, value) => sum + value, 0) / Math.max(1, changes.length);
  const variance = changes.reduce((sum, value) => sum + (value - meanChange) ** 2, 0)
    / Math.max(1, changes.length - 1);
  const spread = Math.max(...samples.map(sample => sample.price)) - Math.min(...samples.map(sample => sample.price));
  const path = changes.reduce((sum, value) => sum + Math.abs(value), 0);
  const netMove = samples.at(-1).price - samples[0].price;
  const trendEfficiency = path > 0 ? Math.abs(netMove) / path : 0;
  const driftPerSecond = netMove / duration;
  const sigmaPerSecond = Math.sqrt(Math.max(0, variance) / averageStepSeconds);
  const gridWidth = market.gridWidth || 0.5;
  const forecastMoveFraction = Math.abs(driftPerSecond * market.secondsToClose) / gridWidth;
  const volatilityRatio = config.maxPriceChange > 0 ? spread / config.maxPriceChange : 0;
  const volatile = volatilityRatio > config.maxRegimeVolatilityRatio;
  const trending = trendEfficiency > config.maxTrendEfficiency
    && forecastMoveFraction > config.maxForecastMoveFraction;
  return {
    type: volatile ? 'volatile' : trending ? 'trending' : spread < config.maxPriceChange * 0.35 ? 'quiet' : 'range',
    spread, volatilityRatio, trendEfficiency, driftPerSecond, sigmaPerSecond, forecastMoveFraction
  };
}

export function estimateCellProbability({ market, metrics, regime, config }) {
  const horizon = Math.max(1, market.secondsToClose);
  const width = market.gridWidth || 0.5;
  const forecastPrice = market.price + regime.driftPerSecond * horizon * 0.5;
  const terminalSigma = Math.max(regime.sigmaPerSecond * Math.sqrt(horizon), width * 0.02);
  const raw = normalCdf((metrics.range.upper - forecastPrice) / terminalSigma)
    - normalCdf((metrics.range.lower - forecastPrice) / terminalSigma);
  return Math.max(0.01, Math.min(config.probabilityCeiling, raw));
}

export function quoteMultiplier(market, amount) {
  if (!market.quote || !Number.isFinite(amount) || amount <= 0) return market.multiplier;
  const feeAdjusted = amount * 0.999;
  const newWeight = feeAdjusted * market.quote.curve;
  const payout = market.quote.cellWeight + newWeight > 0
    ? (market.quote.columnAmount + feeAdjusted) * newWeight / (market.quote.cellWeight + newWeight)
    : 0;
  return payout / amount;
}

export function fullKellyFraction(probability, multiplier) {
  if (multiplier <= 1) return 0;
  return Math.max(0, (probability * multiplier - 1) / (multiplier - 1));
}
