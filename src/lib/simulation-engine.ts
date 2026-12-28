
/**
 * @fileOverview Dedicated engine for D.EDGE Profit Calculation.
 * Handles trade settlement with zero deductions, matching exact broker payouts.
 */

import { TradeHistoryItem } from './deriv-types';

// Use higher precision for internal math to prevent rounding of coefficients
export const INTERNAL_PRECISION = 8;
export const ROUNDING_PRECISION = 3; 

export interface SimulationResult {
  won: boolean;
  profit: number;
  newBalance: number;
  exitDigit: number;
}

/**
 * CALIBRATED DERIV YIELDS (NET PROFIT FOR $1 STAKE)
 * Used only as fallback before Deriv proposal or first-trade settlement is captured.
 */
export const TARGET_NET_YIELDS: Record<string, number> = {
  // Over Protocol Yields
  'over_0': 0.091,
  'over_1': 0.195,
  'over_2': 0.355,
  'over_3': 0.557,
  'over_4': 0.90,
  'over_5': 1.38,
  'over_6': 2.17,
  'over_7': 3.65,
  'over_8': 7.90,
  'over_9': 0.00,

  // Under Protocol Yields
  'under_9': 0.091,
  'under_8': 0.195,
  'under_7': 0.355,
  'under_6': 0.557,
  'under_5': 0.90,
  'under_4': 1.38,
  'under_3': 2.17,
  'under_2': 3.65,
  'under_1': 7.90,
  'under_0': 0.00,

  // Digit Even/Odd & Match/Diff
  'even_odd': 0.90,
  'match_any': 7.90,
  'diff_any': 0.091
};

export function calcPayoutRatioFromSettlement(
  stake: number,
  profit?: number,
  totalPayout?: number
): number | null {
  const safeStake = Number(stake);
  if (!Number.isFinite(safeStake) || safeStake <= 0) return null;

  let netProfit = Number(profit);
  if (!Number.isFinite(netProfit) || netProfit <= 0) {
    const safePayout = Number(totalPayout);
    if (Number.isFinite(safePayout) && safePayout > safeStake) {
      netProfit = safePayout - safeStake;
    } else {
      return null;
    }
  }

  const ratio = Math.round((netProfit / safeStake) * 10000) / 10000;
  return Number.isFinite(ratio) && ratio > 0.01 ? ratio : null;
}

export function formatContractLabel(type: string, barrier?: number | string): string {
  const clean = String(type || '').toUpperCase().replace(/^DIGIT/, '');
  if (clean === 'EVEN' || clean === 'ODD') return clean;
  if (barrier !== undefined && barrier !== '') {
    const bVal = parseInt(String(barrier), 10);
    if (!Number.isNaN(bVal)) return `${clean} ${bVal}`;
  }
  return clean || 'CONTRACT';
}

const liveMarketPrecisions: Record<string, number> = {};

/**
 * Registers authoritative decimal precisions derived from Deriv WebSocket active_symbols pip values.
 */
export function registerMarketPrecisions(
  markets: Array<{ symbol?: string; pip?: number }>
): void {
  if (!Array.isArray(markets)) return;
  for (const m of markets) {
    if (!m?.symbol || !Number.isFinite(m.pip) || (m.pip as number) <= 0) continue;
    const pip = m.pip as number;
    const decimals = pip >= 1 ? 0 : Math.min(8, Math.max(0, Math.round(-Math.log10(pip))));
    liveMarketPrecisions[m.symbol.toUpperCase()] = decimals;
  }
}

export function getMarketPrecision(symbol: string): number {
  const s = (symbol || '').toUpperCase();
  if (s in liveMarketPrecisions) return liveMarketPrecisions[s];

  // Newer 1s Volatility indices (15, 30, 90) quote to 3 decimal places
  if (s === '1HZ15V' || s === '1HZ30V' || s === '1HZ90V') return 3;
  // Standard 1s Volatility indices quote to 2 decimal places
  if (s.startsWith('1HZ')) return 2;
  // Daily Reset Bull & Bear markets quote to 4 decimal places
  if (s === 'RDBULL' || s === 'RDBEAR') return 4;
  // Jump indices quote to 2 decimal places
  if (s.startsWith('JD')) return 2;
  // Step indices quote to 2 decimal places
  if (s.startsWith('STPRNG')) return 2;
  // Standard Volatility indices (2s)
  if (s === 'R_100' || s.includes('100')) return 2;
  if (s.includes('75') || s.includes('50')) return 4;
  if (s.includes('10') || s.includes('25')) return 3;
  return 2;
}

export function getDigit(quote: number, symbol: string): number {
  if (!Number.isFinite(quote)) return NaN;
  const precision = getMarketPrecision(symbol);
  const str = quote.toFixed(precision);
  return parseInt(str.charAt(str.length - 1), 10);
}

export function calculateSimulationProfit(
  stake: number,
  type: string,
  dynamicPayout?: number,
  barrier?: number,
  payoutRatioOverride?: number
): number {
  const normalizedType = type.toLowerCase();
  const isEvenOdd = normalizedType.includes('even') || normalizedType.includes('odd');
  const isMatch = normalizedType.includes('match');
  const isDiff = normalizedType.includes('diff');

  let netProfit: number;

  if (payoutRatioOverride !== undefined && Number.isFinite(payoutRatioOverride) && payoutRatioOverride > 0.01) {
    netProfit = stake * payoutRatioOverride;
  } else if (dynamicPayout !== undefined && Number.isFinite(dynamicPayout) && dynamicPayout > stake) {
    netProfit = dynamicPayout - stake;
  } else if (isEvenOdd) {
    netProfit = stake * (TARGET_NET_YIELDS['even_odd'] ?? 0.90);
  } else if (isMatch) {
    netProfit = stake * (TARGET_NET_YIELDS['match_any'] ?? 7.90);
  } else if (isDiff) {
    netProfit = stake * (TARGET_NET_YIELDS['diff_any'] ?? 0.091);
  } else if (normalizedType.includes('over') || normalizedType.includes('under')) {
    const cleanType = normalizedType.includes('over') ? 'over' : 'under';
    const bValue = barrier !== undefined ? Math.floor(barrier) : 4;
    const key = `${cleanType}_${bValue}`;
    const baseYield = TARGET_NET_YIELDS[key] !== undefined ? TARGET_NET_YIELDS[key] : 0.90;
    netProfit = stake * baseYield;
  } else {
    netProfit = stake * 0.90;
  }

  return Math.round((netProfit + Number.EPSILON) * 100) / 100;
}

export function settleSimulatedTrade(
  trade: TradeHistoryItem,
  exitQuote: number,
  currentBalance: number,
  symbol: string,
  payoutRatioOverride?: number,
  stakeAlreadyDeducted = true
): SimulationResult {
  let won = false;
  const contract = trade.contract_type;
  const barrier = trade.barrier !== undefined ? Number(trade.barrier) : 0;
  const lastDigit = getDigit(exitQuote, symbol);

  if (contract === 'DIGITEVEN') won = lastDigit % 2 === 0;
  else if (contract === 'DIGITODD') won = lastDigit % 2 !== 0;
  else if (contract === 'DIGITOVER') won = lastDigit > barrier;
  else if (contract === 'DIGITUNDER') won = lastDigit < barrier;
  else if (contract === 'DIGITMATCH') won = lastDigit === barrier;
  else if (contract === 'DIGITDIFF') won = lastDigit !== barrier;

  const profit = won
    ? calculateSimulationProfit(trade.stake, trade.type, trade.dynamic_payout, trade.barrier, payoutRatioOverride)
    : -Math.round((trade.stake + Number.EPSILON) * 100) / 100;

  const roundedProfit = Math.round((profit + Number.EPSILON) * 100) / 100;
  const newBalance = stakeAlreadyDeducted
    ? (won ? currentBalance + trade.stake + roundedProfit : currentBalance)
    : currentBalance + roundedProfit;

  return {
    won,
    profit: roundedProfit,
    newBalance: Math.round((newBalance + Number.EPSILON) * 100) / 100,
    exitDigit: lastDigit
  };
}
