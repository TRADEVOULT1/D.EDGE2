import type { MarketSymbol } from './deriv-types';

export type MarketCategoryKey =
  | 'vol_2s'
  | 'vol_1s'
  | 'step'
  | 'jump';

export const MARKET_CATEGORY_LABELS: Record<MarketCategoryKey, string> = {
  vol_2s: 'Volatility Indices (2s)',
  vol_1s: 'Volatility Indices (1s)',
  step: 'Step Indices',
  jump: 'Jump Indices',
};

export const MARKET_CATEGORY_ORDER: MarketCategoryKey[] = [
  'vol_2s',
  'vol_1s',
  'step',
  'jump',
];

/**
 * Complete fallback list of Deriv synthetic options markets (used before WebSocket
 * active_symbols arrives or when offline). Once connected, live active_symbols from
 * Deriv WebSocket automatically merges in any newly added volatility/step/jump/options markets.
 */
export const FALLBACK_DERIV_MARKETS: MarketSymbol[] = [
  // Standard Volatility Indices (2-second ticks)
  { symbol: 'R_10', display_name: 'Volatility 10 Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.001 },
  { symbol: 'R_25', display_name: 'Volatility 25 Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.001 },
  { symbol: 'R_50', display_name: 'Volatility 50 Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.0001 },
  { symbol: 'R_75', display_name: 'Volatility 75 Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.0001 },
  { symbol: 'R_100', display_name: 'Volatility 100 Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.01 },

  // 1-Second Volatility Indices (including newer Volatility 1s variants)
  { symbol: '1HZ10V', display_name: 'Volatility 10 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.01 },
  { symbol: '1HZ15V', display_name: 'Volatility 15 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.001 },
  { symbol: '1HZ25V', display_name: 'Volatility 25 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.01 },
  { symbol: '1HZ30V', display_name: 'Volatility 30 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.001 },
  { symbol: '1HZ50V', display_name: 'Volatility 50 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.01 },
  { symbol: '1HZ75V', display_name: 'Volatility 75 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.01 },
  { symbol: '1HZ90V', display_name: 'Volatility 90 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.001 },
  { symbol: '1HZ100V', display_name: 'Volatility 100 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.01 },
  { symbol: '1HZ150V', display_name: 'Volatility 150 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.01 },
  { symbol: '1HZ200V', display_name: 'Volatility 200 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.01 },
  { symbol: '1HZ250V', display_name: 'Volatility 250 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.01 },
  { symbol: '1HZ300V', display_name: 'Volatility 300 (1s) Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Continuous Indices', pip: 0.01 },

  // Step Indices
  { symbol: 'stpRNG', display_name: 'Step Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Step Indices', pip: 0.01 },
  { symbol: 'stpRNG2', display_name: 'Step Index 200', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Step Indices', pip: 0.01 },
  { symbol: 'stpRNG3', display_name: 'Step Index 300', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Step Indices', pip: 0.01 },
  { symbol: 'stpRNG4', display_name: 'Step Index 400', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Step Indices', pip: 0.01 },
  { symbol: 'stpRNG5', display_name: 'Step Index 500', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Step Indices', pip: 0.01 },

  // Jump Indices
  { symbol: 'JD10', display_name: 'Jump 10 Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Jump Indices', pip: 0.01 },
  { symbol: 'JD25', display_name: 'Jump 25 Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Jump Indices', pip: 0.01 },
  { symbol: 'JD50', display_name: 'Jump 50 Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Jump Indices', pip: 0.01 },
  { symbol: 'JD75', display_name: 'Jump 75 Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Jump Indices', pip: 0.01 },
  { symbol: 'JD100', display_name: 'Jump 100 Index', market: 'synthetic_index', market_display_name: 'Derived', submarket_display_name: 'Jump Indices', pip: 0.01 },
];

export function getMarketCategory(market: Pick<MarketSymbol, 'symbol' | 'display_name' | 'submarket_display_name'>): MarketCategoryKey | null {
  const sym = String(market.symbol || '').toUpperCase();
  const name = String(market.display_name || '').toLowerCase();
  const sub = String(market.submarket_display_name || '').toLowerCase();

  // Exclude Bull/Bear, currency baskets, crash/boom, range break, and non-matching indices
  if (
    sym === 'RDBULL' ||
    sym === 'RDBEAR' ||
    sym.startsWith('WLD') ||
    sym.startsWith('CRASH') ||
    sym.startsWith('BOOM') ||
    sym.startsWith('RB') ||
    name.includes('bull market') ||
    name.includes('bear market') ||
    name.includes('basket') ||
    sub.includes('daily reset') ||
    sub.includes('basket')
  ) {
    return null;
  }

  if (sym.startsWith('1HZ') || (name.includes('volatility') && name.includes('(1s)'))) return 'vol_1s';
  if (sym.startsWith('R_') || (name.includes('volatility') && !name.includes('(1s)'))) return 'vol_2s';
  if (sym.startsWith('STPRNG') || name.includes('step index') || sub.includes('step')) return 'step';
  if (sym.startsWith('JD') || name.includes('jump ') || sub.includes('jump')) return 'jump';
  return null;
}

function extractNumericOrder(symbol: string, displayName?: string): number {
  const nameMatch = String(displayName || '').match(/(\d+(?:\.\d+)?)/);
  if (nameMatch) return parseFloat(nameMatch[1]);
  const symMatch = String(symbol || '').match(/(\d+(?:\.\d+)?)/);
  if (symMatch) return parseFloat(symMatch[1]);
  return 0;
}

export function sortDerivedMarkets(list: MarketSymbol[]): MarketSymbol[] {
  const categoryRank = new Map<MarketCategoryKey, number>(
    MARKET_CATEGORY_ORDER.map((k, i) => [k, i])
  );
  return [...list].sort((a, b) => {
    const catAKey = getMarketCategory(a);
    const catBKey = getMarketCategory(b);
    const catA = catAKey ? (categoryRank.get(catAKey) ?? 99) : 99;
    const catB = catBKey ? (categoryRank.get(catBKey) ?? 99) : 99;
    if (catA !== catB) return catA - catB;

    const numA = extractNumericOrder(a.symbol, a.display_name);
    const numB = extractNumericOrder(b.symbol, b.display_name);
    if (numA !== numB) return numA - numB;

    return (a.display_name || a.symbol).localeCompare(b.display_name || b.symbol);
  });
}

export function groupDerivedMarkets(list: MarketSymbol[]): Array<{
  key: MarketCategoryKey;
  label: string;
  markets: MarketSymbol[];
}> {
  const buckets = new Map<MarketCategoryKey, MarketSymbol[]>();
  for (const m of sortDerivedMarkets(list)) {
    const key = getMarketCategory(m);
    if (!key) continue;
    const arr = buckets.get(key) || [];
    arr.push(m);
    buckets.set(key, arr);
  }
  return MARKET_CATEGORY_ORDER
    .map((key) => ({
      key,
      label: MARKET_CATEGORY_LABELS[key],
      markets: buckets.get(key) || [],
    }))
    .filter((g) => g.markets.length > 0);
}

/**
 * Normalizes and filters Deriv WebSocket active_symbols to keep ALL options-tradable
 * Derived/Synthetic markets: standard Volatility, 1s Volatility (including newer variants),
 * Step Indices, Jump Indices, and excludes Bull/Bear, baskets, and all other derived options.
 */
export function filterOptionsSyntheticMarkets(rawSymbols: any[]): MarketSymbol[] {
  if (!Array.isArray(rawSymbols) || rawSymbols.length === 0) {
    return FALLBACK_DERIV_MARKETS;
  }

  const bySymbol = new Map<string, MarketSymbol>();

  for (const s of rawSymbols) {
    if (!s) continue;
    const symbol = String(s.symbol ?? s.underlying_symbol ?? '').trim();
    if (!symbol) continue;

    const displayName = String(s.display_name ?? s.underlying_symbol_name ?? symbol).trim();
    const marketDisplay = String(s.market_display_name ?? '').trim();
    const submarketDisplay = String(s.submarket_display_name ?? '').trim();
    const pipRaw = Number(s.pip ?? s.pip_size);
    const pip = Number.isFinite(pipRaw) && pipRaw > 0 ? pipRaw : undefined;

    const candidateCategory = getMarketCategory({
      symbol,
      display_name: displayName,
      submarket_display_name: submarketDisplay,
    });
    if (!candidateCategory) continue;

    bySymbol.set(symbol, {
      symbol,
      display_name: displayName,
      market: s.market || 'synthetic_index',
      market_display_name: marketDisplay || 'Derived',
      submarket_display_name: submarketDisplay || 'Synthetic Indices',
      ...(pip !== undefined ? { pip } : {}),
    });
  }

  if (bySymbol.size === 0) {
    return FALLBACK_DERIV_MARKETS;
  }

  return sortDerivedMarkets(Array.from(bySymbol.values()));
}
