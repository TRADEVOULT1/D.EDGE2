import type { BacktestTickPack } from './deriv-types';
import {
  BACKTEST_STRATEGIES,
  type BacktestConfig,
  type BacktestRunnerState,
  type BacktestStatus,
  type BacktestTradeRecord,
  createInitialBacktestState,
  stepBacktestRunner,
} from './backtest-engine';

export type MultiMarketSlotStatus =
  | 'idle'
  | 'warming'
  | 'running'
  | 'paused'
  | 'stopped_tp'
  | 'stopped_sl'
  | 'stopped_max_mtg'
  | 'stopped_hunter'
  | 'error';

export interface MultiMarketSlotConfig {
  id: string;
  symbol: string;
  marketName: string;
  config: BacktestConfig;
  sourceLabel?: string;
  addedAt: number;
  /** Persistent user intent: true while the market is started/playing across refreshes */
  autoPlay?: boolean;
}

export interface MultiMarketSlotSnapshot {
  id: string;
  symbol: string;
  marketName: string;
  config: BacktestConfig;
  sourceLabel?: string;
  status: MultiMarketSlotStatus;
  statusMessage?: string | null;
  warmupTicks: number;
  lastQuote: number | null;
  lastDigit: number | null;
  recentDigits: number[];
  lastEpoch: number | null;
  lastTickAt: number | null;
  netPnl: number;
  wins: number;
  losses: number;
  virtualWins: number;
  virtualLosses: number;
  maxStake: number;
  currentLossStreak: number;
  maxConsecutiveLosses: number;
  maxConsecutiveLossAmount: number;
  resetCount: number;
  martingaleLevel: number;
  currentStakeEstimate: number;
  isHunterActive: boolean;
  isVirtualMode: boolean;
  hasOpenTrade: boolean;
  inFlight: boolean;
  lastTradeResult?: { type: string; profit: number; won: boolean; isVirtual: boolean; timestamp: number } | null;
}

export interface MultiMarketCombinedTrade {
  id: string;
  slotId: string;
  symbol: string;
  marketName: string;
  type: 'even' | 'odd' | 'over' | 'under' | 'match';
  barrier?: number;
  stake: number;
  entryDigit: number;
  exitDigit?: number;
  entryEpoch: number;
  exitEpoch?: number;
  timestamp: number;
  status: 'open' | 'won' | 'lost';
  profit: number;
  martingaleLevel: number;
  isVirtual: boolean;
  isHunter: boolean;
  contractId?: string | number;
  payoutRatioUsed: number;
  source: 'live' | 'backtest';
}

export interface MarketBreakdownRow {
  symbol: string;
  marketName: string;
  wins: number;
  losses: number;
  winRate: number;
  netPnl: number;
  maxStake: number;
  maxConsecutiveLosses: number;
  maxConsecutiveLossAmount: number;
  openCount: number;
}

export interface PortfolioStatsSummary {
  wins: number;
  losses: number;
  winRate: number;
  netPnl: number;
  maxStake: number;
  maxConsecutiveLosses: number;
  maxConsecutiveLossAmount: number;
  openCount: number;
  totalRealTrades: number;
  perMarket: MarketBreakdownRow[];
}

export interface MultiMarketBacktestPerMarketResult {
  slotId: string;
  symbol: string;
  marketName: string;
  sourceLabel?: string;
  config: BacktestConfig;
  tickCount: number;
  startEpoch: number;
  endEpoch: number;
  status: BacktestStatus;
  stopReason: string | null;
  netPnl: number;
  finalBalance: number;
  wins: number;
  losses: number;
  virtualWins: number;
  virtualLosses: number;
  winRate: number;
  maxStake: number;
  maxConsecutiveLosses: number;
  maxConsecutiveLossAmount: number;
  resetCount: number;
  maxDrawdown: number;
  verifiedState: BacktestRunnerState;
}

export interface MultiMarketBacktestProgress {
  processedTicks: number;
  totalTicks: number;
  percent: number;
  tradesFound: number;
  combinedPnl: number;
}

export interface MultiMarketBacktestSummary {
  cancelled: boolean;
  durationMs: number;
  totalMarkets: number;
  profitableMarketsCount: number;
  totalTicks: number;
  startEpoch: number;
  endEpoch: number;
  combinedInitialBalance: number;
  combinedNetPnl: number;
  combinedWins: number;
  combinedLosses: number;
  combinedWinRate: number;
  combinedMaxStake: number;
  combinedMaxDrawdown: number;
  combinedMaxConsecutiveLosses: number;
  combinedMaxConsecutiveLossAmount: number;
  totalTrades: number;
  perMarket: MultiMarketBacktestPerMarketResult[];
  combinedTrades: MultiMarketCombinedTrade[];
  equityCurve: Array<{ epoch: number; combinedPnl: number }>;
  sharedAccountStatus: 'survived' | 'stopped_tp' | 'stopped_sl' | 'blown';
  sharedInitialBalance: number;
  sharedFinalBalance: number;
  sharedLowestBalance: number;
  sharedTakeProfit: number;
  sharedStopLoss: number;
  sharedStopEpoch: number | null;
  sharedStopSymbol: string | null;
  sharedStopReason: string | null;
}

const SLOTS_STORAGE_KEY = 'dedge_multi_market_slots_v1';
const RUNTIME_STORAGE_KEY = 'dedge_multi_market_runtime_v1';
const AUTOPLAY_STORAGE_KEY = 'dedge_multi_market_autoplay_v1';
const TRADES_STORAGE_KEY = 'dedge_multi_market_trades_v1';
const DESK_OPEN_STORAGE_KEY = 'dedge_multi_market_desk_open_v1';

export interface PersistedMultiMarketSlotRuntime {
  slotId: string;
  status: MultiMarketSlotStatus;
  statusMessage: string | null;
  cumWins: number;
  cumLosses: number;
  cumNetPnl: number;
  lastTradeResult: { type: string; profit: number; won: boolean; isVirtual: boolean; timestamp: number } | null;
  state: {
    balance: number;
    netPnl: number;
    wins: number;
    losses: number;
    virtualWins: number;
    virtualLosses: number;
    maxStake: number;
    currentLossStreak: number;
    currentStreakLossAmount: number;
    maxConsecutiveLosses: number;
    maxConsecutiveLossAmount: number;
    resetCount: number;
    martingaleLevel: number;
    isHunterActive: boolean;
    hunterStrikeCount: number;
    lastHunterTrade: { type: 'even' | 'odd' | 'over' | 'under' | 'match'; barrier?: number } | null;
    lastHunterMatchTargets?: number[];
    isVirtualShifted: boolean;
    consecutiveRealLosses: number;
    consecutiveVirtualLosses: number;
    isHuntingInReal: boolean;
    ratioRecoveryState: BacktestRunnerState['ratioRecoveryState'];
    stopReason: string | null;
  };
}

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function createSlotId(symbol: string): string {
  return `slot-${symbol}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function formatMultiMarketStrategySummary(cfg: BacktestConfig): string {
  const strat = BACKTEST_STRATEGIES.find((s) => s.id === cfg.strategy)?.label ?? cfg.strategy;
  const parts: string[] = [];

  if (cfg.strategy === 'dex_even_odd') {
    parts.push(`Dex E/O (W${cfg.dexTickCount}, P${cfg.dexPatternMinLen}-${cfg.dexPatternMaxLen})`);
  } else if (cfg.strategy === 'dex_over_under') {
    parts.push(`Dex O/U B${cfg.barrier} (W${cfg.dexTickCount})`);
  } else if (cfg.strategy === 'continuity') {
    parts.push(`Continuity S${cfg.streakTarget}`);
  } else if (cfg.strategy === 'ai_trade') {
    parts.push(
      `AI ${cfg.aiScannerMode === 'even_odd' ? 'E/O' : 'O/U'} (W${cfg.aiTickSample}, M${cfg.aiMissingDigitsCount})`
    );
  } else if (cfg.strategy === 'over_under_dominance') {
    parts.push(`O/U Magic B${cfg.barrier}/${cfg.underBarrier} S${cfg.streakTarget}`);
  } else if (cfg.strategy === 'digit_match') {
    parts.push(`Match ${cfg.matchStrategy === 'input' ? `D${cfg.matchDigit}` : `Scan ${cfg.matchDigitsToAnalyze ?? 1}`}`);
  } else {
    parts.push(strat);
  }

  parts.push(`$${round2(cfg.stake || 0.35).toFixed(2)}`);

  if (cfg.strategy !== 'digit_match') {
    if (cfg.recoveryMode === 'auto_martingale') {
      parts.push('Auto MTG');
    } else if (cfg.recoveryMode === 'ratio_recovery') {
      parts.push(`Ratio ${cfg.ratioConsecutivesToSwitch}/${cfg.ratioStepRecovery}`);
    } else {
      parts.push(`Std ${cfg.martingaleMultiplier}x`);
    }
  }

  if (cfg.isLossHookEnabled) parts.push(`Hook ${cfg.lossHookThreshold}`);
  else if (cfg.isVirtualShiftsEnabled) parts.push(`Shift ${cfg.virtualShiftsThreshold}`);
  if (cfg.isHunterEnabled) parts.push(cfg.isHunterCountEnabled ? `Hunt ${cfg.hunterCountLimit}` : 'Hunt');

  if (cfg.takeProfit > 0) parts.push(`TP $${cfg.takeProfit}`);
  if (cfg.stopLoss > 0) parts.push(`SL $${cfg.stopLoss}`);

  return parts.join(' · ');
}

export function loadSavedMultiMarketSlots(): MultiMarketSlotConfig[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SLOTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (s): s is MultiMarketSlotConfig =>
        s &&
        typeof s === 'object' &&
        typeof s.id === 'string' &&
        typeof s.symbol === 'string' &&
        s.config &&
        typeof s.config === 'object'
    );
  } catch {
    return [];
  }
}

export function saveMultiMarketSlots(slots: MultiMarketSlotConfig[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SLOTS_STORAGE_KEY, JSON.stringify(slots));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSavedMultiMarketRuntimeMap(): Record<string, PersistedMultiMarketSlotRuntime> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(RUNTIME_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, PersistedMultiMarketSlotRuntime>;
  } catch {
    return {};
  }
}

export function saveMultiMarketRuntimeMap(
  map: Record<string, PersistedMultiMarketSlotRuntime>
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RUNTIME_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSavedAutoPlayIds(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(AUTOPLAY_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set();
  }
}

export function saveAutoPlayIds(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTOPLAY_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSavedMultiMarketTrades(): MultiMarketCombinedTrade[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(TRADES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t): t is MultiMarketCombinedTrade =>
        t && typeof t === 'object' && typeof t.id === 'string' && typeof t.symbol === 'string'
    );
  } catch {
    return [];
  }
}

export function saveMultiMarketTrades(trades: MultiMarketCombinedTrade[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TRADES_STORAGE_KEY, JSON.stringify(trades));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearSavedMultiMarketTrades(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(TRADES_STORAGE_KEY);
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSavedMultiMarketDeskOpen(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(DESK_OPEN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveMultiMarketDeskOpen(open: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DESK_OPEN_STORAGE_KEY, open ? '1' : '0');
  } catch {
    // Ignore storage quota errors
  }
}

export interface MultiMarketTradeTimer {
  accumulatedMs: number;
  startedAt: number | null;
}

const MULTI_TIMER_STORAGE_KEY = 'dedge_multi_market_timer_v1';

export function loadSavedMultiMarketTimer(): MultiMarketTradeTimer {
  if (typeof window === 'undefined') return { accumulatedMs: 0, startedAt: null };
  try {
    const raw = window.localStorage.getItem(MULTI_TIMER_STORAGE_KEY);
    if (!raw) return { accumulatedMs: 0, startedAt: null };
    const parsed = JSON.parse(raw);
    const accumulatedMs =
      typeof parsed?.accumulatedMs === 'number' && Number.isFinite(parsed.accumulatedMs) && parsed.accumulatedMs >= 0
        ? parsed.accumulatedMs
        : 0;
    const startedAt =
      typeof parsed?.startedAt === 'number' && Number.isFinite(parsed.startedAt) && parsed.startedAt > 0
        ? parsed.startedAt
        : null;
    return { accumulatedMs, startedAt };
  } catch {
    return { accumulatedMs: 0, startedAt: null };
  }
}

export function saveMultiMarketTimer(timer: MultiMarketTradeTimer): void {
  if (typeof window === 'undefined') return;
  try {
    if (timer.accumulatedMs === 0 && timer.startedAt === null) {
      window.localStorage.removeItem(MULTI_TIMER_STORAGE_KEY);
    } else {
      window.localStorage.setItem(MULTI_TIMER_STORAGE_KEY, JSON.stringify(timer));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function clearSavedMultiMarketTimer(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(MULTI_TIMER_STORAGE_KEY);
  } catch {
    // Ignore storage quota errors
  }
}

export function computePortfolioStats(
  trades: ReadonlyArray<MultiMarketCombinedTrade>,
  symbolFilter?: string | null
): PortfolioStatsSummary {
  const realTrades = trades.filter((t) => !t.isVirtual);
  const marketMap = new Map<
    string,
    {
      symbol: string;
      marketName: string;
      wins: number;
      losses: number;
      netPnl: number;
      maxStake: number;
      curLossStreak: number;
      curLossAmt: number;
      maxConsec: number;
      maxConsecAmt: number;
      openCount: number;
    }
  >();

  // Walk chronologically (oldest -> newest) for accurate streak calculation
  const chronological = realTrades.slice().sort((a, b) => {
    const ta = a.exitEpoch ?? a.entryEpoch ?? a.timestamp;
    const tb = b.exitEpoch ?? b.entryEpoch ?? b.timestamp;
    return ta - tb;
  });

  for (const t of chronological) {
    let row = marketMap.get(t.symbol);
    if (!row) {
      row = {
        symbol: t.symbol,
        marketName: t.marketName || t.symbol,
        wins: 0,
        losses: 0,
        netPnl: 0,
        maxStake: 0,
        curLossStreak: 0,
        curLossAmt: 0,
        maxConsec: 0,
        maxConsecAmt: 0,
        openCount: 0,
      };
      marketMap.set(t.symbol, row);
    }

    if (t.status === 'open') {
      row.openCount += 1;
      continue;
    }

    if (t.stake > row.maxStake) row.maxStake = t.stake;
    row.netPnl = round2(row.netPnl + (Number(t.profit) || 0));

    if (t.status === 'won') {
      row.wins += 1;
      row.curLossStreak = 0;
      row.curLossAmt = 0;
    } else if (t.status === 'lost') {
      row.losses += 1;
      const lossVal = Math.abs(Math.min(0, Number(t.profit) || 0)) || Math.abs(t.stake || 0);
      row.curLossStreak += 1;
      row.curLossAmt = round2(row.curLossAmt + lossVal);
      if (row.curLossStreak > row.maxConsec) {
        row.maxConsec = row.curLossStreak;
        row.maxConsecAmt = row.curLossAmt;
      } else if (row.curLossStreak === row.maxConsec) {
        row.maxConsecAmt = Math.max(row.maxConsecAmt, row.curLossAmt);
      }
    }
  }

  const perMarket: MarketBreakdownRow[] = Array.from(marketMap.values())
    .map((r) => {
      const total = r.wins + r.losses;
      return {
        symbol: r.symbol,
        marketName: r.marketName,
        wins: r.wins,
        losses: r.losses,
        winRate: total > 0 ? (r.wins / total) * 100 : 0,
        netPnl: round2(r.netPnl),
        maxStake: round2(r.maxStake),
        maxConsecutiveLosses: r.maxConsec,
        maxConsecutiveLossAmount: round2(r.maxConsecAmt),
        openCount: r.openCount,
      };
    })
    .sort((a, b) => b.netPnl - a.netPnl);

  const filtered =
    symbolFilter && symbolFilter !== 'ALL'
      ? chronological.filter((t) => t.symbol === symbolFilter)
      : chronological;

  let wins = 0;
  let losses = 0;
  let netPnl = 0;
  let maxStake = 0;
  let openCount = 0;
  let curLossStreak = 0;
  let curLossAmt = 0;
  let maxConsecutiveLosses = 0;
  let maxConsecutiveLossAmount = 0;

  for (const t of filtered) {
    if (t.status === 'open') {
      openCount += 1;
      continue;
    }
    if (t.stake > maxStake) maxStake = t.stake;
    netPnl = round2(netPnl + (Number(t.profit) || 0));
    if (t.status === 'won') {
      wins += 1;
      curLossStreak = 0;
      curLossAmt = 0;
    } else if (t.status === 'lost') {
      losses += 1;
      const lossVal = Math.abs(Math.min(0, Number(t.profit) || 0)) || Math.abs(t.stake || 0);
      curLossStreak += 1;
      curLossAmt = round2(curLossAmt + lossVal);
      if (curLossStreak > maxConsecutiveLosses) {
        maxConsecutiveLosses = curLossStreak;
        maxConsecutiveLossAmount = curLossAmt;
      } else if (curLossStreak === maxConsecutiveLosses) {
        maxConsecutiveLossAmount = Math.max(maxConsecutiveLossAmount, curLossAmt);
      }
    }
  }

  const totalSettled = wins + losses;
  return {
    wins,
    losses,
    winRate: totalSettled > 0 ? (wins / totalSettled) * 100 : 0,
    netPnl: round2(netPnl),
    maxStake: round2(maxStake),
    maxConsecutiveLosses,
    maxConsecutiveLossAmount: round2(maxConsecutiveLossAmount),
    openCount,
    totalRealTrades: totalSettled,
    perMarket,
  };
}

function computeDrawdownFromTrades(trades: ReadonlyArray<BacktestTradeRecord>): number {
  let running = 0;
  let peak = 0;
  let maxDd = 0;
  // BacktestRunnerState.trades is stored newest-first
  for (let i = trades.length - 1; i >= 0; i--) {
    const t = trades[i];
    if (t.isVirtual || t.status === 'open') continue;
    running += Number(t.profit) || 0;
    if (running > peak) peak = running;
    const dd = peak - running;
    if (dd > maxDd) maxDd = dd;
  }
  return round2(maxDd);
}

/**
 * Runs multiple independent market slots simultaneously in chronological tick order.
 * Every market uses its own isolated BacktestConfig and BacktestRunnerState with zero cross-slot interference,
 * while recording every trade into a single combined chronological trade history.
 */
export async function runPortfolioBacktestAsync(params: {
  entries: Array<{
    slot: MultiMarketSlotConfig;
    pack: BacktestTickPack;
  }>;
  makePayoutRatioResolver: (symbol: string) => (contractType: string, barrier?: number) => number;
  sharedAccount?: {
    initialBalance: number;
    takeProfit: number;
    stopLoss: number;
  };
  onProgress?: (progress: MultiMarketBacktestProgress) => void;
  shouldCancel?: () => boolean;
}): Promise<MultiMarketBacktestSummary> {
  const { entries, makePayoutRatioResolver, sharedAccount, onProgress, shouldCancel } = params;
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const sharedInitialBalance = round2(
    sharedAccount?.initialBalance && sharedAccount.initialBalance > 0
      ? sharedAccount.initialBalance
      : entries.reduce((s, e) => s + (e.slot.config.initialBalance || 100), 0) || 100
  );
  const sharedTakeProfit = Math.max(0, round2(sharedAccount?.takeProfit || 0));
  const sharedStopLoss = Math.max(0, round2(sharedAccount?.stopLoss || 0));

  if (entries.length === 0) {
    return {
      cancelled: false,
      durationMs: 0,
      totalMarkets: 0,
      profitableMarketsCount: 0,
      totalTicks: 0,
      startEpoch: 0,
      endEpoch: 0,
      combinedInitialBalance: 0,
      combinedNetPnl: 0,
      combinedWins: 0,
      combinedLosses: 0,
      combinedWinRate: 0,
      combinedMaxStake: 0,
      combinedMaxDrawdown: 0,
      combinedMaxConsecutiveLosses: 0,
      combinedMaxConsecutiveLossAmount: 0,
      totalTrades: 0,
      perMarket: [],
      combinedTrades: [],
      equityCurve: [],
      sharedAccountStatus: 'survived',
      sharedInitialBalance,
      sharedFinalBalance: sharedInitialBalance,
      sharedLowestBalance: sharedInitialBalance,
      sharedTakeProfit,
      sharedStopLoss,
      sharedStopEpoch: null,
      sharedStopSymbol: null,
      sharedStopReason: null,
    };
  }

  const runtimes = entries.map(({ slot, pack }) => {
    const initialState = createInitialBacktestState(slot.config.initialBalance || 100);
    return {
      slot,
      pack,
      resolver: makePayoutRatioResolver(slot.symbol),
      state: { ...initialState, status: 'running' as BacktestStatus },
      nextIdx: 0,
      settledCountSeen: 0,
      peakPnl: 0,
      maxDd: 0,
    };
  });

  const totalTicks = runtimes.reduce((sum, r) => sum + r.pack.tickCount, 0);
  const startEpoch = runtimes.reduce(
    (min, r) => (r.pack.tickCount > 0 && r.pack.startEpoch < min ? r.pack.startEpoch : min),
    Number.POSITIVE_INFINITY
  );
  const endEpoch = runtimes.reduce(
    (max, r) => (r.pack.tickCount > 0 && r.pack.endEpoch > max ? r.pack.endEpoch : max),
    0
  );

  const combinedTrades: MultiMarketCombinedTrade[] = [];
  let combinedPnlRunning = 0;
  let combinedPeak = 0;
  let combinedMaxDd = 0;
  let sharedLowestBalance = sharedInitialBalance;
  let sharedAccountStatus: 'survived' | 'stopped_tp' | 'stopped_sl' | 'blown' = 'survived';
  let sharedStopEpoch: number | null = null;
  let sharedStopSymbol: string | null = null;
  let sharedStopReason: string | null = null;
  let processedTicks = 0;
  let lastProgressAt = 0;

  const rawEquityPoints: Array<{ epoch: number; combinedPnl: number }> = [];
  const YIELD_EVERY = 3500;

  // K-way chronological merge across all selected markets
  while (true) {
    if (shouldCancel?.()) {
      return {
        cancelled: true,
        durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
        totalMarkets: runtimes.length,
        profitableMarketsCount: 0,
        totalTicks,
        startEpoch: Number.isFinite(startEpoch) ? startEpoch : 0,
        endEpoch,
        combinedInitialBalance: round2(runtimes.reduce((s, r) => s + (r.slot.config.initialBalance || 100), 0)),
        combinedNetPnl: round2(combinedPnlRunning),
        combinedWins: 0,
        combinedLosses: 0,
        combinedWinRate: 0,
        combinedMaxStake: 0,
        combinedMaxDrawdown: round2(combinedMaxDd),
        combinedMaxConsecutiveLosses: 0,
        combinedMaxConsecutiveLossAmount: 0,
        totalTrades: combinedTrades.length,
        perMarket: [],
        combinedTrades: [],
        equityCurve: [],
        sharedAccountStatus,
        sharedInitialBalance,
        sharedFinalBalance: round2(sharedInitialBalance + combinedPnlRunning),
        sharedLowestBalance: round2(sharedLowestBalance),
        sharedTakeProfit,
        sharedStopLoss,
        sharedStopEpoch,
        sharedStopSymbol,
        sharedStopReason,
      };
    }

    let bestRuntimeIdx = -1;
    let bestEpoch = Number.POSITIVE_INFINITY;
    for (let i = 0; i < runtimes.length; i++) {
      const r = runtimes[i];
      if (r.nextIdx < r.pack.tickCount) {
        const ep = r.pack.epochs[r.nextIdx];
        if (ep < bestEpoch) {
          bestEpoch = ep;
          bestRuntimeIdx = i;
        }
      }
    }

    if (bestRuntimeIdx === -1) break;

    const rt = runtimes[bestRuntimeIdx];
    const prevTradesLen = rt.state.trades.length;
    const prevNet = rt.state.netPnl;
    const isTerminal =
      rt.state.status === 'completed' ||
      rt.state.status === 'stopped_tp' ||
      rt.state.status === 'stopped_sl' ||
      rt.state.status === 'stopped_max_mtg' ||
      rt.state.status === 'stopped_hunter';

    if (!isTerminal) {
      rt.state = stepBacktestRunner(rt.state, rt.pack, rt.slot.config, rt.resolver);
      const newCount = rt.state.trades.length - prevTradesLen;
      if (newCount > 0) {
        // state.trades is newest-first
        for (let k = newCount - 1; k >= 0; k--) {
          const bt = rt.state.trades[k];
          combinedTrades.push({
            id: `${rt.slot.id}-${bt.id}`,
            slotId: rt.slot.id,
            symbol: rt.slot.symbol,
            marketName: rt.slot.marketName || rt.slot.symbol,
            type: bt.type,
            barrier: bt.barrier,
            stake: bt.stake,
            entryDigit: bt.entryDigit,
            exitDigit: bt.exitDigit,
            entryEpoch: bt.epoch,
            exitEpoch: bestEpoch,
            timestamp: bestEpoch * 1000,
            status: bt.status === 'open' ? 'open' : bt.status,
            profit: bt.profit,
            martingaleLevel: bt.martingaleLevel,
            isVirtual: bt.isVirtual,
            isHunter: bt.isHunter,
            payoutRatioUsed: bt.payoutRatioUsed,
            source: 'backtest',
          });
        }
        const deltaNet = rt.state.netPnl - prevNet;
        if (deltaNet !== 0) {
          combinedPnlRunning = round2(combinedPnlRunning + deltaNet);
          const equityNow = round2(sharedInitialBalance + combinedPnlRunning);
          if (equityNow < sharedLowestBalance) sharedLowestBalance = equityNow;
          if (combinedPnlRunning > combinedPeak) combinedPeak = combinedPnlRunning;
          const dd = combinedPeak - combinedPnlRunning;
          if (dd > combinedMaxDd) combinedMaxDd = dd;
          rawEquityPoints.push({ epoch: bestEpoch, combinedPnl: combinedPnlRunning });

          if (sharedAccount) {
            if (sharedStopLoss > 0 && combinedPnlRunning <= -sharedStopLoss) {
              sharedAccountStatus = 'stopped_sl';
              sharedStopEpoch = bestEpoch;
              sharedStopSymbol = rt.slot.marketName || rt.slot.symbol;
              sharedStopReason = `Shared Stop Loss (-$${sharedStopLoss.toFixed(2)}) hit on ${sharedStopSymbol}`;
              break;
            }
            if (equityNow <= 0) {
              sharedAccountStatus = 'blown';
              sharedStopEpoch = bestEpoch;
              sharedStopSymbol = rt.slot.marketName || rt.slot.symbol;
              sharedStopReason = `Account balance ($${sharedInitialBalance.toFixed(2)}) depleted on ${sharedStopSymbol}`;
              break;
            }
            if (sharedTakeProfit > 0 && combinedPnlRunning >= sharedTakeProfit) {
              sharedAccountStatus = 'stopped_tp';
              sharedStopEpoch = bestEpoch;
              sharedStopSymbol = rt.slot.marketName || rt.slot.symbol;
              sharedStopReason = `Shared Take Profit (+$${sharedTakeProfit.toFixed(2)}) hit on ${sharedStopSymbol}`;
              break;
            }
          }
        }
      }
    }

    rt.nextIdx += 1;
    processedTicks += 1;

    if (processedTicks - lastProgressAt >= YIELD_EVERY) {
      lastProgressAt = processedTicks;
      onProgress?.({
        processedTicks,
        totalTicks,
        percent: totalTicks > 0 ? Math.min(99, Math.round((processedTicks / totalTicks) * 100)) : 100,
        tradesFound: combinedTrades.filter((t) => !t.isVirtual).length,
        combinedPnl: combinedPnlRunning,
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  // Sort combinedTrades newest-first for consistent UI stream display
  const combinedTradesNewestFirst = combinedTrades.slice().sort((a, b) => {
    const ta = b.exitEpoch ?? b.entryEpoch;
    const tb = a.exitEpoch ?? a.entryEpoch;
    return ta - tb;
  });

  const combinedStats = computePortfolioStats(combinedTradesNewestFirst, 'ALL');

  const perMarket: MultiMarketBacktestPerMarketResult[] = runtimes.map((rt) => {
    const st = rt.state;
    const total = st.wins + st.losses;
    return {
      slotId: rt.slot.id,
      symbol: rt.slot.symbol,
      marketName: rt.slot.marketName || rt.slot.symbol,
      sourceLabel: rt.slot.sourceLabel,
      config: rt.slot.config,
      tickCount: rt.pack.tickCount,
      startEpoch: rt.pack.startEpoch,
      endEpoch: rt.pack.endEpoch,
      status: st.status,
      stopReason: st.stopReason,
      netPnl: round2(st.netPnl),
      finalBalance: round2(st.balance),
      wins: st.wins,
      losses: st.losses,
      virtualWins: st.virtualWins,
      virtualLosses: st.virtualLosses,
      winRate: total > 0 ? (st.wins / total) * 100 : 0,
      maxStake: round2(st.maxStake),
      maxConsecutiveLosses: st.maxConsecutiveLosses,
      maxConsecutiveLossAmount: round2(st.maxConsecutiveLossAmount),
      resetCount: st.resetCount,
      maxDrawdown: computeDrawdownFromTrades(st.trades),
      verifiedState: st,
    };
  });

  // Downsample equity curve cleanly to max ~120 points
  let equityCurve: Array<{ epoch: number; combinedPnl: number }> = [];
  if (rawEquityPoints.length <= 120) {
    equityCurve = rawEquityPoints;
  } else {
    const step = (rawEquityPoints.length - 1) / 119;
    for (let i = 0; i < 120; i++) {
      const idx = Math.min(rawEquityPoints.length - 1, Math.round(i * step));
      equityCurve.push(rawEquityPoints[idx]);
    }
  }

  onProgress?.({
    processedTicks: totalTicks,
    totalTicks,
    percent: 100,
    tradesFound: combinedStats.totalRealTrades,
    combinedPnl: combinedStats.netPnl,
  });

  return {
    cancelled: false,
    durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
    totalMarkets: perMarket.length,
    profitableMarketsCount: perMarket.filter((m) => m.netPnl > 0).length,
    totalTicks,
    startEpoch: Number.isFinite(startEpoch) ? startEpoch : 0,
    endEpoch,
    combinedInitialBalance: round2(runtimes.reduce((s, r) => s + (r.slot.config.initialBalance || 100), 0)),
    combinedNetPnl: combinedStats.netPnl,
    combinedWins: combinedStats.wins,
    combinedLosses: combinedStats.losses,
    combinedWinRate: combinedStats.winRate,
    combinedMaxStake: combinedStats.maxStake,
    combinedMaxDrawdown: round2(combinedMaxDd),
    combinedMaxConsecutiveLosses: combinedStats.maxConsecutiveLosses,
    combinedMaxConsecutiveLossAmount: combinedStats.maxConsecutiveLossAmount,
    totalTrades: combinedTradesNewestFirst.length,
    perMarket,
    combinedTrades: combinedTradesNewestFirst.slice(0, 2000),
    equityCurve,
    sharedAccountStatus,
    sharedInitialBalance,
    sharedFinalBalance: round2(sharedInitialBalance + combinedStats.netPnl),
    sharedLowestBalance: round2(sharedLowestBalance),
    sharedTakeProfit,
    sharedStopLoss,
    sharedStopEpoch,
    sharedStopSymbol,
    sharedStopReason,
  };
}
