import { evaluateBtcVolContractionV2 } from './btc-vol-contraction.js';
import {
  evaluateBtcSettlementLock, inBtcSettlementLockWindow
} from './btc-settlement-lock.js';
import { evaluateNvdaRthLock } from './nvda-rth-lock.js';
import { evaluateNvdaClosed } from './nvda-closed.js';
import { sharedCircuitBlockReason } from '../risk.js';

export {
  priceRange,
  cellMetrics,
  classifyRegime,
  estimateCellProbability,
  quoteMultiplier,
  fullKellyFraction
} from './shared.js';

export function evaluateSignal({ market, prices, state, config }) {
  if (config.tradingEnabled === false) return { ok: false, reason: 'trading_disabled' };
  if (!market?.roundId || !Number.isFinite(market.price)) return { ok: false, reason: 'invalid_market' };
  if (config.requireMarketClosed && market.marketClosed !== true) return { ok: false, reason: 'market_open' };
  if (state.processedRounds[market.roundId]) return { ok: false, reason: 'round_already_processed' };
  const asset = String(market.asset || '').toLowerCase();
  const isBitcoin = asset === 'btc' || asset === 'bitcoin';
  const isNvda = asset === 'nvda' || asset === 'nvidia';
  const inRegularSession = Boolean(market.sessionPhase) && market.sessionPhase !== 'closed';
  // Isolated RTH lock bypasses shared wallet circuits entirely.
  if (isNvda && inRegularSession && config.nvdaRthLockEnabled === true) {
    return evaluateNvdaRthLock({ market, prices, state, config });
  }
  // BTC settlement-lock secondary: only in its late window; never touches vol-contraction.
  if (isBitcoin && inBtcSettlementLockWindow(market, config)) {
    if (config.btcSettlementLockEnabled === true) {
      return evaluateBtcSettlementLock({ market, prices, state, config });
    }
    if (config.btcSettlementLockDryRun === true) {
      const shadow = evaluateBtcSettlementLock({ market, prices, state, config });
      return {
        ok: false,
        reason: shadow.ok ? 'btc_lock_dry_run_would_enter' : `btc_lock_dry_run:${shadow.reason}`,
        shadow
      };
    }
  }
  const sharedBlock = sharedCircuitBlockReason(state, Number(market.timestamp || Date.now()));
  if (sharedBlock) return { ok: false, reason: sharedBlock };
  if (isBitcoin && (config.btcStrategy || 'vol_contraction_v2') === 'vol_contraction_v2') {
    return evaluateBtcVolContractionV2({ market, prices, state, config });
  }
  const isNvdaSession = isNvda && config.nvdaSessionStrategy
    && market.sessionPhase && market.sessionPhase !== 'closed';
  // Regular hours without the isolated RTH lock stay idle (legacy open-session removed).
  if (isNvdaSession) {
    return { ok: false, reason: 'nvda_rth_lock_disabled' };
  }
  return evaluateNvdaClosed({ market, prices, state, config });
}
