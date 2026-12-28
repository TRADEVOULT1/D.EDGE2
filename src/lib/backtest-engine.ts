import type { BacktestTickPack, DiscoveredPattern } from './deriv-types';
import { scanPatternsFromDigits, scanPatternsFromPrices } from './backtest-pack';
import { getDigit } from './simulation-engine';
import {
  DEFAULT_RATIO_RECOVERY_STATE,
  type RatioRecoveryState,
  calcAutoMartingaleLoss,
  calcRecoveryStake,
  getAutoMartingaleNextStake,
  getRatioRecoveryNextStake,
  stepRatioRecoveryState,
} from './ratio-recovery';

export type BacktestStrategyId =
  | 'dex_even_odd'
  | 'dex_over_under'
  | 'continuity'
  | 'ai_trade'
  | 'over_under_dominance'
  | 'digit_match';

export type BacktestRecoveryMode = 'standard' | 'auto_martingale' | 'ratio_recovery';

export type BacktestStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'completed'
  | 'stopped_tp'
  | 'stopped_sl'
  | 'stopped_max_mtg'
  | 'stopped_hunter';

export interface BacktestConfig {
  strategy: BacktestStrategyId;
  speedLimit: number; // ticks per second (1 - 1000)
  initialBalance: number;
  stake: number;
  takeProfit: number;
  stopLoss: number;
  recoveryMode: BacktestRecoveryMode;
  martingaleMultiplier: number;
  maxMartingale: number;
  maxMartingaleAction: 'reset' | 'stop';
  maxLimitMode?: 'consecutive' | 'stake';
  maxStakeLimit?: number;
  isHunterEnabled: boolean;
  isHunterCountEnabled: boolean;
  hunterCountLimit: number;
  isVirtualShiftsEnabled: boolean;
  virtualShiftsThreshold: number;
  isLossHookEnabled: boolean;
  lossHookThreshold: number;
  barrier: number;
  underBarrier: number;
  matchDigit: number;
  matchStrategy?: 'scanner' | 'input';
  matchDigitsToAnalyze?: number;
  matchTickSample?: number;
  dexTickCount: number;
  dexPatternMinLen: number;
  dexPatternMaxLen: number;
  streakTarget: number;
  aiScannerMode: 'over_under' | 'even_odd';
  aiTickSample: number;
  aiMissingDigitsCount: number;
  ratioConsecutivesToSwitch: number;
  ratioStepRecovery: number;
}

export interface BacktestTradeRecord {
  id: string;
  tickIndex: number;
  epoch: number;
  symbol: string;
  type: 'even' | 'odd' | 'over' | 'under' | 'match';
  barrier?: number;
  entryDigit: number;
  exitDigit?: number;
  stake: number;
  status: 'open' | 'won' | 'lost';
  profit: number;
  martingaleLevel: number;
  isVirtual: boolean;
  isHunter: boolean;
  payoutRatioUsed: number;
}

export interface BacktestLiveTickItem {
  index: number;
  quote: number;
  epoch: number;
  digit: number;
  prevQuote?: number;
}

export interface BacktestRunnerState {
  cursor: number;
  status: BacktestStatus;
  stopReason: string | null;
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
  ratioRecoveryState: RatioRecoveryState;
  openTrade: BacktestTradeRecord | null;
  openTrades?: BacktestTradeRecord[];
  trades: BacktestTradeRecord[];
  discoveredPatterns: DiscoveredPattern[];
  lastPatternScanAtCursor: number;
  recentTicks: BacktestLiveTickItem[];
  digitCounts: number[];
  aiGaps: { over: number[]; under: number[] };
  aiLastSignalKey: string | null;
}

export const BACKTEST_STRATEGIES: Array<{
  id: BacktestStrategyId;
  label: string;
  description: string;
}> = [
  {
    id: 'dex_even_odd',
    label: 'Calculation Dex · Even / Odd',
    description: 'Discovers top E/O sequences from stored ticks and trades live pattern triggers.',
  },
  {
    id: 'dex_over_under',
    label: 'Calculation Dex · Over / Under',
    description: 'Discovers top High/Low digit patterns around your barrier.',
  },
  {
    id: 'continuity',
    label: 'Continuity Streak Reversal',
    description: 'Triggers when consecutive Even/Odd digits reach your streak target.',
  },
  {
    id: 'ai_trade',
    label: 'AI Trade · Gap Scanner',
    description: 'Detects underrepresented Over/Under or high-frequency dominance shifts.',
  },
  {
    id: 'over_under_dominance',
    label: 'Over / Under Dominance',
    description: 'Follows dominant Over vs Under side over the recent 50-tick window.',
  },
  {
    id: 'digit_match',
    label: 'Digit Match Target',
    description: 'Places DIGITMATCH contracts when entry digit conditions align.',
  },
];

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function createInitialBacktestState(initialBalance: number): BacktestRunnerState {
  const safeBalance = Number.isFinite(initialBalance) && initialBalance > 0 ? round2(initialBalance) : 1000;
  return {
    cursor: 0,
    status: 'idle',
    stopReason: null,
    balance: safeBalance,
    netPnl: 0,
    wins: 0,
    losses: 0,
    virtualWins: 0,
    virtualLosses: 0,
    maxStake: 0,
    currentLossStreak: 0,
    currentStreakLossAmount: 0,
    maxConsecutiveLosses: 0,
    maxConsecutiveLossAmount: 0,
    resetCount: 0,
    martingaleLevel: 0,
    isHunterActive: false,
    hunterStrikeCount: 0,
    lastHunterTrade: null,
    lastHunterMatchTargets: [],
    isVirtualShifted: false,
    consecutiveRealLosses: 0,
    consecutiveVirtualLosses: 0,
    isHuntingInReal: false,
    ratioRecoveryState: { ...DEFAULT_RATIO_RECOVERY_STATE },
    openTrade: null,
    openTrades: [],
    trades: [],
    discoveredPatterns: [],
    lastPatternScanAtCursor: -1,
    recentTicks: [],
    digitCounts: Array(10).fill(0),
    aiGaps: { over: [], under: [] },
    aiLastSignalKey: null,
  };
}

function didTradeWin(
  trade: BacktestTradeRecord,
  exitDigit: number,
  config: BacktestConfig
): boolean {
  switch (trade.type) {
    case 'even':
      return exitDigit % 2 === 0;
    case 'odd':
      return exitDigit % 2 !== 0;
    case 'over':
      return exitDigit > (trade.barrier ?? config.barrier);
    case 'under':
      return exitDigit < (trade.barrier ?? config.underBarrier);
    case 'match':
      return exitDigit === (trade.barrier ?? config.matchDigit);
  }
}

function resolveDexPatternSignal(pattern: DiscoveredPattern): {
  type: 'even' | 'odd' | 'over' | 'under';
  barrier?: number;
} {
  const outcome = pattern.bestOutcome;
  if (outcome === 'EVEN') return { type: 'even' };
  if (outcome === 'ODD') return { type: 'odd' };
  if (outcome.startsWith('OVER')) {
    const b = parseInt(outcome.split(' ')[1], 10);
    return { type: 'over', barrier: Number.isNaN(b) ? 4 : b };
  }
  if (outcome.startsWith('UNDER')) {
    const b = parseInt(outcome.split(' ')[1], 10);
    return { type: 'under', barrier: Number.isNaN(b) ? 5 : b };
  }
  return { type: 'even' };
}

export function computeBacktestAiGaps(
  idx: number,
  pack: BacktestTickPack,
  config: BacktestConfig
): { over: number[]; under: number[] } {
  const windowSize = Math.max(1, config.aiTickSample || 20);
  if (idx + 1 < windowSize || idx >= pack.tickCount) {
    return { over: [], under: [] };
  }

  const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 };
  const symbol = pack.symbol;
  for (let j = idx - windowSize + 1; j <= idx; j++) {
    const d = getDigit(pack.quotes[j], symbol);
    if (!Number.isNaN(d) && d >= 0 && d <= 9) {
      counts[d]++;
    }
  }

  if (config.aiScannerMode === 'even_odd') {
    return {
      over: [0, 2, 4, 6, 8].filter((d) => counts[d] === 0),
      under: [1, 3, 5, 7, 9].filter((d) => counts[d] === 0),
    };
  }

  const safeBarrier = Math.max(0, Math.min(8, config.barrier));
  const safeUnder = Math.max(1, Math.min(9, config.underBarrier));
  return {
    over: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => d > safeBarrier && counts[d] === 0),
    under: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => d < safeUnder && counts[d] === 0),
  };
}

export function computeBacktestMatchMissingDigits(
  idx: number,
  pack: BacktestTickPack,
  config: BacktestConfig
): { counts: number[]; missing: number[]; targets: number[]; ready: boolean; sampleSize: number; analyzeCount: number } {
  const sampleSize = Math.max(1, Math.min(5000, config.matchTickSample ?? 30));
  const analyzeCount = Math.max(1, Math.min(5, config.matchDigitsToAnalyze ?? 1));
  const counts = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  if (idx < 0 || idx >= pack.tickCount) {
    return { counts, missing: [], targets: [], ready: false, sampleSize, analyzeCount };
  }
  const start = Math.max(0, idx - sampleSize + 1);
  const symbol = pack.symbol;
  for (let j = start; j <= idx; j++) {
    const d = getDigit(pack.quotes[j], symbol);
    if (!Number.isNaN(d) && d >= 0 && d <= 9) {
      counts[d]++;
    }
  }
  if (idx + 1 < sampleSize) {
    return { counts, missing: [], targets: [], ready: false, sampleSize, analyzeCount };
  }
  const missing: number[] = [];
  for (let d = 0; d <= 9; d++) {
    if (counts[d] === 0) missing.push(d);
  }
  const ready = missing.length >= analyzeCount;
  return {
    counts,
    missing,
    targets: ready ? missing.slice(0, analyzeCount) : [],
    ready,
    sampleSize,
    analyzeCount,
  };
}

function evaluateStrategySignal(
  idx: number,
  pack: BacktestTickPack,
  config: BacktestConfig,
  discoveredPatterns: DiscoveredPattern[],
  aiGaps: { over: number[]; under: number[] }
): { type: 'even' | 'odd' | 'over' | 'under' | 'match'; barrier?: number } | null {
  const symbol = pack.symbol;
  const safeBarrier = Math.max(0, Math.min(8, config.barrier));
  const safeUnder = Math.max(1, Math.min(9, config.underBarrier));
  const streakLen = Math.max(2, Math.min(10, config.streakTarget || 3));

  if (config.strategy === 'dex_even_odd' || config.strategy === 'dex_over_under') {
    const primary = discoveredPatterns[0];
    if (!primary) return null;
    const len = primary.sequence.length;
    if (idx + 1 < len || len <= 0) return null;

    let currentSeq = '';
    for (let j = idx - len + 1; j <= idx; j++) {
      const d = getDigit(pack.quotes[j], symbol);
      if (config.strategy === 'dex_even_odd') {
        currentSeq += d % 2 === 0 ? 'E' : 'O';
      } else {
        currentSeq += d > safeBarrier ? 'H' : 'L';
      }
    }
    if (currentSeq === primary.sequence) {
      return resolveDexPatternSignal(primary);
    }
    return null;
  }

  if (config.strategy === 'continuity') {
    if (idx + 1 < streakLen) return null;
    let allEven = true;
    let allOdd = true;
    for (let j = idx - streakLen + 1; j <= idx; j++) {
      const d = getDigit(pack.quotes[j], symbol);
      if (d % 2 === 0) allOdd = false;
      else allEven = false;
    }
    if (allEven) return { type: 'odd' };
    if (allOdd) return { type: 'even' };
    return null;
  }

  if (config.strategy === 'ai_trade') {
    const overMissing = aiGaps.over.length;
    const underMissing = aiGaps.under.length;
    const targetMissing = Math.max(1, Math.min(9, config.aiMissingDigitsCount || 3));
    if (overMissing < targetMissing && underMissing < targetMissing) return null;
    const tradeStrongerOver = overMissing >= underMissing;
    if (config.aiScannerMode === 'even_odd') {
      return { type: tradeStrongerOver ? 'even' : 'odd' };
    }
    return tradeStrongerOver
      ? { type: 'over', barrier: safeBarrier }
      : { type: 'under', barrier: safeUnder };
  }

  if (config.strategy === 'over_under_dominance') {
    const windowSize = 50;
    if (idx + 1 < windowSize) return null;
    let overCount = 0;
    let underCount = 0;
    for (let j = idx - windowSize + 1; j <= idx; j++) {
      const d = getDigit(pack.quotes[j], symbol);
      if (d > safeBarrier) overCount++;
      if (d < safeUnder) underCount++;
    }
    const total = overCount + underCount;
    if (total === 0) return null;
    const diffPct = (Math.abs(overCount - underCount) / total) * 100;
    if (diffPct < 14) return null;
    return overCount >= underCount
      ? { type: 'over', barrier: safeBarrier }
      : { type: 'under', barrier: safeUnder };
  }

  if (config.strategy === 'digit_match') {
    const latestDigit = getDigit(pack.quotes[idx], symbol);
    const targetDigit = Math.max(0, Math.min(9, config.matchDigit));
    if (latestDigit === targetDigit) {
      return { type: 'match', barrier: targetDigit };
    }
    return null;
  }

  return null;
}

export function stepBacktestRunner(
  prev: BacktestRunnerState,
  pack: BacktestTickPack,
  config: BacktestConfig,
  payoutRatioResolver: (contractType: string, barrier?: number) => number,
  options?: { waitForLiveTicks?: boolean }
): BacktestRunnerState {
  if (
    prev.cursor >= pack.tickCount ||
    prev.status === 'completed' ||
    prev.status === 'stopped_tp' ||
    prev.status === 'stopped_sl' ||
    prev.status === 'stopped_max_mtg' ||
    prev.status === 'stopped_hunter'
  ) {
    return prev;
  }

  const idx = prev.cursor;
  const quote = pack.quotes[idx];
  const epoch = pack.epochs[idx];
  const digit = getDigit(quote, pack.symbol);
  const prevQuote = idx > 0 ? pack.quotes[idx - 1] : undefined;

  const recentTicks: BacktestLiveTickItem[] = [
    { index: idx, quote, epoch, digit, prevQuote },
    ...prev.recentTicks,
  ].slice(0, 12);

  const digitCounts = prev.digitCounts.slice();
  if (digit >= 0 && digit <= 9) {
    digitCounts[digit] = (digitCounts[digit] || 0) + 1;
  }

  let balance = prev.balance;
  let netPnl = prev.netPnl;
  let wins = prev.wins;
  let losses = prev.losses;
  let virtualWins = prev.virtualWins;
  let virtualLosses = prev.virtualLosses;
  let maxStake = prev.maxStake;
  let currentLossStreak = prev.currentLossStreak;
  let currentStreakLossAmount = prev.currentStreakLossAmount;
  let maxConsecutiveLosses = prev.maxConsecutiveLosses;
  let maxConsecutiveLossAmount = prev.maxConsecutiveLossAmount;
  let resetCount = prev.resetCount || 0;
  let martingaleLevel = prev.martingaleLevel;
  let isHunterActive = prev.isHunterActive;
  let hunterStrikeCount = prev.hunterStrikeCount;
  let lastHunterTrade = prev.lastHunterTrade;
  let lastHunterMatchTargets = prev.lastHunterMatchTargets ?? [];
  let isVirtualShifted = prev.isVirtualShifted;
  let consecutiveRealLosses = prev.consecutiveRealLosses;
  let consecutiveVirtualLosses = prev.consecutiveVirtualLosses;
  let isHuntingInReal = prev.isHuntingInReal;
  let ratioRecoveryState = prev.ratioRecoveryState;
  let trades = prev.trades;
  let openTrade: BacktestTradeRecord | null = null;
  let openTrades: BacktestTradeRecord[] = [];
  let nextStatus: BacktestStatus = prev.status;
  let stopReason = prev.stopReason;
  let hunterPausedThisTick = false;
  let aiLastSignalKey = prev.aiLastSignalKey;

  const isDigitMatch = config.strategy === 'digit_match';
  const effectiveRecoveryMode: BacktestRecoveryMode = isDigitMatch ? 'standard' : config.recoveryMode;

  // 1. Settle previous tick's open contract(s) against this tick's digit
  const pendingBatch: BacktestTradeRecord[] =
    prev.openTrades && prev.openTrades.length > 0
      ? prev.openTrades
      : prev.openTrade
      ? [prev.openTrade]
      : [];

  if (pendingBatch.length > 0) {
    let anyWon = false;
    let batchProfit = 0;
    const isBatchVirtual = pendingBatch[0].isVirtual;
    const firstSettling = pendingBatch[0];
    const settledBatch: BacktestTradeRecord[] = [];

    for (let bi = 0; bi < pendingBatch.length; bi++) {
      const settling = pendingBatch[bi];
      const won = didTradeWin(settling, digit, config);
      const tradeProfit = won
        ? round2(settling.stake * settling.payoutRatioUsed)
        : round2(-settling.stake);

      if (won) anyWon = true;
      batchProfit = round2(batchProfit + tradeProfit);

      const settledTrade: BacktestTradeRecord = {
        ...settling,
        status: won ? 'won' : 'lost',
        exitDigit: digit,
        profit: tradeProfit,
      };
      settledBatch.push(settledTrade);

      if (!settling.isVirtual) {
        if (settling.stake > maxStake) {
          maxStake = settling.stake;
        }
        if (won) wins += 1;
        else losses += 1;
      } else {
        if (won) virtualWins += 1;
        else virtualLosses += 1;
      }
    }

    trades = [...settledBatch.slice().reverse(), ...trades.slice(0, Math.max(0, 25000 - settledBatch.length))];

    if (isBatchVirtual) {
      if (anyWon) {
        if (config.isLossHookEnabled) {
          consecutiveVirtualLosses = 0;
        } else {
          isVirtualShifted = false;
          consecutiveRealLosses = 0;
        }
      } else if (config.isLossHookEnabled) {
        consecutiveVirtualLosses += 1;
        const hookThreshold = Math.max(1, config.lossHookThreshold || 1);
        if (consecutiveVirtualLosses >= hookThreshold) {
          isHuntingInReal = true;
        }
      }
      // Keep Hunter active continuously across Virtual Hook (virtual → real) trades
      if (config.isLossHookEnabled && config.isHunterEnabled) {
        if (anyWon) {
          isHunterActive = false;
          hunterStrikeCount = 0;
          lastHunterTrade = null;
          lastHunterMatchTargets = [];
        } else {
          if (!isHunterActive) {
            isHunterActive = true;
            lastHunterTrade = { type: firstSettling.type, barrier: firstSettling.barrier };
            if (firstSettling.type === 'match') {
              const matchTargets = pendingBatch
                .map((t) => t.barrier)
                .filter((b): b is number => typeof b === 'number' && !Number.isNaN(b));
              if (matchTargets.length > 0) {
                lastHunterMatchTargets = matchTargets;
              }
            }
          }
          hunterStrikeCount += 1;
          const hunterLimit = Math.max(0, Math.floor(config.hunterCountLimit ?? 0));
          if (config.isHunterCountEnabled && hunterLimit > 0 && hunterStrikeCount >= hunterLimit) {
            hunterPausedThisTick = true;
            isHunterActive = false;
            hunterStrikeCount = 0;
            lastHunterTrade = null;
            lastHunterMatchTargets = [];
          }
        }
      }
    } else {
      if (anyWon) {
        currentLossStreak = 0;
        currentStreakLossAmount = 0;
        martingaleLevel = 0;
        consecutiveRealLosses = 0;
        if (config.isLossHookEnabled) {
          isHuntingInReal = false;
          consecutiveVirtualLosses = 0;
        }
      } else {
        const lossAmt = Math.abs(batchProfit);
        currentLossStreak += 1;
        currentStreakLossAmount = round2(currentStreakLossAmount + lossAmt);
        if (currentLossStreak > maxConsecutiveLosses) {
          maxConsecutiveLosses = currentLossStreak;
          maxConsecutiveLossAmount = currentStreakLossAmount;
        } else if (currentLossStreak === maxConsecutiveLosses) {
          maxConsecutiveLossAmount = Math.max(maxConsecutiveLossAmount, currentStreakLossAmount);
        }

        martingaleLevel += 1;

        if (!config.isLossHookEnabled && config.isVirtualShiftsEnabled) {
          consecutiveRealLosses += 1;
          const shiftThreshold = Math.max(1, config.virtualShiftsThreshold || 2);
          if (consecutiveRealLosses >= shiftThreshold) {
            isVirtualShifted = true;
            consecutiveRealLosses = 0;
          }
        }
      }

      balance = round2(balance + batchProfit);
      netPnl = round2(netPnl + batchProfit);

      if (effectiveRecoveryMode === 'ratio_recovery') {
        const ratioWon = pendingBatch.length === 1 ? anyWon : batchProfit >= 0;
        const batchStake = round2(pendingBatch.reduce((acc, t) => acc + t.stake, 0));
        ratioRecoveryState = stepRatioRecoveryState(ratioRecoveryState, {
          won: ratioWon,
          stake: batchStake,
          profit: batchProfit,
          consecutivesToSwitch: Math.max(1, config.ratioConsecutivesToSwitch || 3),
          stepRecovery: Math.max(1, config.ratioStepRecovery || 3),
        });
        if (ratioRecoveryState.mode === 0 && ratioRecoveryState.defaultStageLoss === 0) {
          martingaleLevel = 0;
        }
      }

      // Maximum limit check (Consecutive Losses mode — unified across all strategies)
      const activeMaxMode = config.maxLimitMode ?? 'consecutive';
      let hitMaxMtgStop = false;
      let hitMaxMtgReset = false;
      if (
        activeMaxMode === 'consecutive' &&
        !anyWon &&
        config.maxMartingale > 0 &&
        martingaleLevel >= config.maxMartingale
      ) {
        if (config.maxMartingaleAction === 'stop') {
          hitMaxMtgStop = true;
        } else {
          // Fresh-cycle reset: keep all history, PnL, balance, and peak stats intact
          hitMaxMtgReset = true;
          resetCount += 1;
          martingaleLevel = 0;
          currentLossStreak = 0;
          currentStreakLossAmount = 0;
          ratioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
          isHunterActive = false;
          hunterStrikeCount = 0;
          lastHunterTrade = null;
          lastHunterMatchTargets = [];
          hunterPausedThisTick = true;
          isVirtualShifted = false;
          consecutiveRealLosses = 0;
          isHuntingInReal = false;
          consecutiveVirtualLosses = 0;
        }
      }

      // Hunter Protocol check (activates on loss, stays strictly locked on the losing contract,
      // counts the triggering loss as strike #1, and stops on win or when strike limit is reached)
      if (!hitMaxMtgReset && config.isHunterEnabled && !isBatchVirtual) {
        if (anyWon) {
          isHunterActive = false;
          hunterStrikeCount = 0;
          lastHunterTrade = null;
          lastHunterMatchTargets = [];
        } else {
          if (!isHunterActive) {
            isHunterActive = true;
            lastHunterTrade = { type: firstSettling.type, barrier: firstSettling.barrier };
            if (firstSettling.type === 'match') {
              const matchTargets = pendingBatch
                .map((t) => t.barrier)
                .filter((b): b is number => typeof b === 'number' && !Number.isNaN(b));
              if (matchTargets.length > 0) {
                lastHunterMatchTargets = matchTargets;
              }
            }
          }
          hunterStrikeCount += 1;
          const hunterLimit = Math.max(0, Math.floor(config.hunterCountLimit ?? 0));
          if (config.isHunterCountEnabled && hunterLimit > 0 && hunterStrikeCount >= hunterLimit) {
            // Pause Hunter and wait for the next strategy signal instead of stopping the backtest
            hunterPausedThisTick = true;
            isHunterActive = false;
            hunterStrikeCount = 0;
            lastHunterTrade = null;
            lastHunterMatchTargets = [];
          }
        }
      }

      // Terminal TP / SL / Max Mtg stops
      if (config.takeProfit > 0 && netPnl >= config.takeProfit) {
        nextStatus = 'stopped_tp';
        stopReason = `Take Profit target (+$${config.takeProfit.toFixed(2)}) reached at tick ${(idx + 1).toLocaleString()}.`;
      } else if (config.stopLoss > 0 && netPnl <= -config.stopLoss) {
        nextStatus = 'stopped_sl';
        stopReason = `Stop Loss limit (-$${config.stopLoss.toFixed(2)}) triggered at tick ${(idx + 1).toLocaleString()}.`;
      } else if (hitMaxMtgStop) {
        nextStatus = 'stopped_max_mtg';
        stopReason = `Max Consecutive limit (${config.maxMartingale}) reached at tick ${(idx + 1).toLocaleString()}.`;
      }
    }
  }

  const nextCursor = idx + 1;
  const isTerminal =
    nextStatus === 'stopped_tp' ||
    nextStatus === 'stopped_sl' ||
    nextStatus === 'stopped_max_mtg';

  // 2. Scan rolling window strictly using already-replayed ticks on EVERY tick (matches Live exactly)
  let discoveredPatterns = prev.discoveredPatterns;
  let lastPatternScanAtCursor = prev.lastPatternScanAtCursor;

  if (config.strategy === 'dex_even_odd' || config.strategy === 'dex_over_under') {
    const windowLen = Math.max(50, Math.min(5000, config.dexTickCount || 1000));
    const startIdx = Math.max(0, nextCursor - windowLen);
    const windowPrices = pack.quotes.slice(startIdx, nextCursor);
    discoveredPatterns = scanPatternsFromPrices({
      prices: windowPrices,
      symbol: pack.symbol,
      mode: config.strategy === 'dex_even_odd' ? 'even_odd' : 'over_under',
      barrier: Math.max(0, Math.min(8, config.barrier)),
      minLen: Math.max(2, Math.min(7, config.dexPatternMinLen || 2)),
      maxLen: Math.max(2, Math.min(8, config.dexPatternMaxLen || 4)),
    });
    lastPatternScanAtCursor = nextCursor;
  }

  const aiGaps = computeBacktestAiGaps(idx, pack, config);

  // 3. Evaluate strategy & place next 1-tick trade(s) if another tick remains (or live stream is appending)
  const waitForLive = Boolean(options?.waitForLiveTicks);
  if (!isTerminal && !hunterPausedThisTick && (nextCursor < pack.tickCount || waitForLive)) {
    const useVirtualHook = config.isLossHookEnabled && !isHuntingInReal;
    const useVirtualShift =
      !config.isLossHookEnabled &&
      config.isVirtualShiftsEnabled &&
      isVirtualShifted;
    const nextTradeIsVirtual = useVirtualHook || useVirtualShift;
    const hunterKickstarted =
      config.isHunterEnabled && isHunterActive && (!nextTradeIsVirtual || useVirtualHook);
    let signalsToPlace: Array<{ type: 'even' | 'odd' | 'over' | 'under' | 'match'; barrier?: number }> = [];

    if (isDigitMatch && (config.matchStrategy ?? 'scanner') === 'scanner') {
      const scan = computeBacktestMatchMissingDigits(idx, pack, config);
      let matchTargets: number[] = [];
      if (hunterKickstarted) {
        if (lastHunterMatchTargets.length > 0) {
          matchTargets = lastHunterMatchTargets;
        }
      } else if (scan.ready) {
        matchTargets = scan.targets;
      }
      if (matchTargets.length > 0) {
        signalsToPlace = matchTargets.map((b) => ({ type: 'match', barrier: b }));
      }
    } else if (config.strategy === 'ai_trade') {
      const rawSignal = evaluateStrategySignal(idx, pack, config, discoveredPatterns, aiGaps);
      const rawSignalKey = rawSignal ? `${rawSignal.type}:${rawSignal.barrier ?? ''}` : null;

      if (hunterKickstarted) {
        // Keep signal key synced while Hunter strikes so a win or pause waits for a fresh signal
        aiLastSignalKey = rawSignalKey;
        const chosen = lastHunterTrade;
        if (chosen) signalsToPlace = [chosen];
      } else if (!rawSignalKey) {
        aiLastSignalKey = null;
      } else if (aiLastSignalKey !== rawSignalKey) {
        aiLastSignalKey = rawSignalKey;
        if (rawSignal) signalsToPlace = [rawSignal];
      }
    } else {
      const chosen = hunterKickstarted
        ? lastHunterTrade
        : evaluateStrategySignal(idx, pack, config, discoveredPatterns, aiGaps);
      if (chosen) signalsToPlace = [chosen];
    }

    if (signalsToPlace.length > 0) {
      const primarySig = signalsToPlace[0];
      const ratio = payoutRatioResolver(primarySig.type, primarySig.barrier);
      const baseStake = Math.max(0.35, round2(config.stake || 0.35));
      let nextStake = baseStake;

      if (!nextTradeIsVirtual) {
        if (effectiveRecoveryMode === 'ratio_recovery') {
          nextStake = getRatioRecoveryNextStake(ratioRecoveryState, baseStake, ratio);
        } else if (martingaleLevel > 0) {
          if (effectiveRecoveryMode === 'auto_martingale') {
            const realHistoryForLoss = trades.map((t) => ({
              is_virtual_trade: t.isVirtual,
              status: t.status,
              stake: t.stake,
              profit: t.profit,
            }));
            nextStake = getAutoMartingaleNextStake(realHistoryForLoss, martingaleLevel, baseStake, ratio);
          } else {
            const mult = Math.max(1, config.martingaleMultiplier || 2.1);
            nextStake = round2(baseStake * Math.pow(mult, martingaleLevel));
          }
        }
      }

      let tradeIsHunter = hunterKickstarted;
      const stakeLimit = Number(config.maxStakeLimit) || 0;
      let stopForMaxStake = false;
      if (
        !nextTradeIsVirtual &&
        (config.maxLimitMode ?? 'consecutive') === 'stake' &&
        stakeLimit > 0 &&
        nextStake > stakeLimit &&
        nextStake > baseStake
      ) {
        if (config.maxMartingaleAction === 'stop') {
          stopForMaxStake = true;
          nextStatus = 'stopped_max_mtg';
          stopReason = `Maximum Stake limit ($${stakeLimit.toFixed(2)}) would be exceeded by next stake ($${nextStake.toFixed(2)}) at tick ${(idx + 1).toLocaleString()}.`;
        } else {
          // Fresh-cycle reset: keep all history, PnL, balance, and peak stats intact
          resetCount += 1;
          martingaleLevel = 0;
          currentLossStreak = 0;
          currentStreakLossAmount = 0;
          ratioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
          isHunterActive = false;
          hunterStrikeCount = 0;
          lastHunterTrade = null;
          lastHunterMatchTargets = [];
          isVirtualShifted = false;
          consecutiveRealLosses = 0;
          isHuntingInReal = false;
          consecutiveVirtualLosses = 0;
          nextStake = baseStake;
          tradeIsHunter = false;
        }
      }

      if (!stopForMaxStake) {
        if ((!nextTradeIsVirtual || useVirtualHook) && !isHunterActive) {
          lastHunterTrade = { type: primarySig.type, barrier: primarySig.barrier };
          if (primarySig.type === 'match') {
            lastHunterMatchTargets = signalsToPlace
              .map((s) => s.barrier)
              .filter((b): b is number => typeof b === 'number' && !Number.isNaN(b));
          }
        }
        openTrades = signalsToPlace.map((sig, si) => {
          const sigRatio =
            si === 0 ? ratio : payoutRatioResolver(sig.type, sig.barrier);
          return {
            id: signalsToPlace.length > 1 ? `bt-${idx}-${epoch}-${sig.barrier ?? si}` : `bt-${idx}-${epoch}`,
            tickIndex: idx,
            epoch,
            symbol: pack.symbol,
            type: sig.type,
            barrier: sig.barrier,
            entryDigit: digit,
            stake: nextStake,
            status: 'open' as const,
            profit: 0,
            martingaleLevel: nextTradeIsVirtual ? 0 : martingaleLevel,
            isVirtual: nextTradeIsVirtual,
            isHunter: tradeIsHunter,
            payoutRatioUsed: sigRatio,
          };
        });
        openTrade = openTrades[0] || null;
      }
    }
  } else if (!isTerminal && hunterPausedThisTick && config.strategy === 'ai_trade') {
    const pausedRawSignal = evaluateStrategySignal(idx, pack, config, discoveredPatterns, aiGaps);
    aiLastSignalKey = pausedRawSignal ? `${pausedRawSignal.type}:${pausedRawSignal.barrier ?? ''}` : null;
  } else if (!isTerminal && nextCursor >= pack.tickCount && !waitForLive) {
    nextStatus = 'completed';
    stopReason = `Completed full ${pack.tickCount.toLocaleString()}-tick replay.`;
  }

  return {
    cursor: nextCursor,
    status: nextStatus,
    stopReason,
    balance,
    netPnl,
    wins,
    losses,
    virtualWins,
    virtualLosses,
    maxStake,
    currentLossStreak,
    currentStreakLossAmount,
    maxConsecutiveLosses,
    maxConsecutiveLossAmount,
    resetCount,
    martingaleLevel,
    isHunterActive,
    hunterStrikeCount,
    lastHunterTrade,
    lastHunterMatchTargets,
    isVirtualShifted,
    consecutiveRealLosses,
    consecutiveVirtualLosses,
    isHuntingInReal,
    ratioRecoveryState,
    openTrade,
    openTrades,
    trades,
    discoveredPatterns,
    lastPatternScanAtCursor,
    recentTicks,
    digitCounts,
    aiGaps,
    aiLastSignalKey,
  };
}

export function getBacktestAutoMtgAccumLoss(trades: ReadonlyArray<BacktestTradeRecord>, mtgLevel: number): number {
  return calcAutoMartingaleLoss(
    trades.map((t) => ({
      is_virtual_trade: t.isVirtual,
      status: t.status,
      stake: t.stake,
      profit: t.profit,
    })),
    mtgLevel
  );
}

export interface BacktestAnalysisProgress {
  processedTicks: number;
  totalTicks: number;
  percent: number;
  tradesFound: number;
}

function computeGapsFromCounts(
  counts: Int32Array,
  windowReady: boolean,
  config: BacktestConfig
): { over: number[]; under: number[] } {
  if (!windowReady) return { over: [], under: [] };

  if (config.aiScannerMode === 'even_odd') {
    const over: number[] = [];
    const under: number[] = [];
    for (let d = 0; d <= 8; d += 2) {
      if (counts[d] === 0) over.push(d);
    }
    for (let d = 1; d <= 9; d += 2) {
      if (counts[d] === 0) under.push(d);
    }
    return { over, under };
  }

  const safeBarrier = Math.max(0, Math.min(8, config.barrier));
  const safeUnder = Math.max(1, Math.min(9, config.underBarrier));
  const over: number[] = [];
  const under: number[] = [];
  for (let d = safeBarrier + 1; d <= 9; d++) {
    if (counts[d] === 0) over.push(d);
  }
  for (let d = 0; d < safeUnder; d++) {
    if (counts[d] === 0) under.push(d);
  }
  return { over, under };
}

function calcAutoMtgLossFromAscending(
  settledTradesAsc: BacktestTradeRecord[],
  mtgLevel: number
): number {
  if (mtgLevel <= 0) return 0;
  let totalLoss = 0;
  let counted = 0;
  for (let i = settledTradesAsc.length - 1; i >= 0 && counted < mtgLevel; i--) {
    const t = settledTradesAsc[i];
    if (t.isVirtual) continue;
    if (t.status === 'lost') {
      const lossAmt =
        t.profit !== undefined && Number.isFinite(t.profit) && t.profit < 0
          ? Math.abs(t.profit)
          : Math.abs(Number(t.stake) || 0);
      totalLoss += lossAmt;
      counted++;
    } else if (t.status === 'won') {
      break;
    }
  }
  return Math.round((totalLoss + Number.EPSILON) * 10000) / 10000;
}

/**
 * Runs a complete, tick-exact backtest across the entire loaded tick pack using
 * the exact same rules as Live trading (including every-tick pattern scanning
 * for Calculation Dex and O(1) sliding-window gaps for AI Trade).
 * Yields periodically so the UI stays responsive and reports live progress.
 */
export async function runFullBacktestAnalysisAsync(params: {
  pack: BacktestTickPack;
  config: BacktestConfig;
  payoutRatioResolver: (contractType: string, barrier?: number) => number;
  onProgress?: (progress: BacktestAnalysisProgress) => void;
  shouldCancel?: () => boolean;
}): Promise<{ state: BacktestRunnerState; cancelled: boolean }> {
  const { pack, config, payoutRatioResolver, onProgress, shouldCancel } = params;
  const totalTicks = pack.tickCount;
  const initialState = createInitialBacktestState(config.initialBalance);
  if (totalTicks === 0) {
    return { state: initialState, cancelled: false };
  }

  const safeBarrier = Math.max(0, Math.min(8, config.barrier));
  const safeUnder = Math.max(1, Math.min(9, config.underBarrier));
  const streakLen = Math.max(2, Math.min(10, config.streakTarget || 3));
  const isDexStrategy =
    config.strategy === 'dex_even_odd' || config.strategy === 'dex_over_under';
  const dexMode: 'even_odd' | 'over_under' =
    config.strategy === 'dex_even_odd' ? 'even_odd' : 'over_under';
  const dexWindowLen = Math.max(50, Math.min(5000, config.dexTickCount || 1000));
  const dexMinLen = Math.max(2, Math.min(7, config.dexPatternMinLen || 2));
  const dexMaxLen = Math.max(dexMinLen, Math.min(8, config.dexPatternMaxLen || 4));
  const aiWindowSize = Math.max(1, config.aiTickSample || 20);
  const aiTargetMissing = Math.max(1, Math.min(9, config.aiMissingDigitsCount || 3));
  const isDigitMatch = config.strategy === 'digit_match';
  const matchIsScanner = isDigitMatch && (config.matchStrategy ?? 'scanner') === 'scanner';
  const matchWindowSize = Math.max(1, Math.min(5000, config.matchTickSample ?? 30));
  const matchAnalyzeCount = Math.max(1, Math.min(5, config.matchDigitsToAnalyze ?? 1));
  const effectiveRecoveryMode: BacktestRecoveryMode = isDigitMatch ? 'standard' : config.recoveryMode;
  const baseStake = Math.max(0.35, round2(config.stake || 0.35));
  const mtgMult = Math.max(1, config.martingaleMultiplier || 2.1);
  const ratioSwitch = Math.max(1, config.ratioConsecutivesToSwitch || 3);
  const ratioStep = Math.max(1, config.ratioStepRecovery || 3);
  const hunterLimit = Math.max(0, Math.floor(config.hunterCountLimit ?? 0));
  const shiftThreshold = Math.max(1, config.virtualShiftsThreshold || 2);
  const hookThreshold = Math.max(1, config.lossHookThreshold || 1);

  // Precompute digits and symbol bits once (avoids repeated float-to-digit formatting)
  const digits = new Uint8Array(totalTicks);
  const symBits = new Uint8Array(totalTicks);
  const symbol = pack.symbol;
  for (let i = 0; i < totalTicks; i++) {
    const d = getDigit(pack.quotes[i], symbol);
    digits[i] = d >= 0 && d <= 9 ? d : 0;
    symBits[i] =
      dexMode === 'even_odd' ? (digits[i] % 2 === 0 ? 1 : 0) : digits[i] > safeBarrier ? 1 : 0;
  }

  // Cache payout ratios per contract signature
  const ratioCache: Record<string, number> = {};
  const getCachedRatio = (type: string, barrier?: number): number => {
    const key = `${type}:${barrier ?? ''}`;
    if (ratioCache[key] === undefined) {
      ratioCache[key] = payoutRatioResolver(type, barrier);
    }
    return ratioCache[key];
  };

  let balance = initialState.balance;
  let netPnl = 0;
  let wins = 0;
  let losses = 0;
  let virtualWins = 0;
  let virtualLosses = 0;
  let maxStake = 0;
  let currentLossStreak = 0;
  let currentStreakLossAmount = 0;
  let maxConsecutiveLosses = 0;
  let maxConsecutiveLossAmount = 0;
  let resetCount = 0;
  let martingaleLevel = 0;
  let isHunterActive = false;
  let hunterStrikeCount = 0;
  let lastHunterTrade: BacktestRunnerState['lastHunterTrade'] = null;
  let lastHunterMatchTargets: number[] = [];
  let isVirtualShifted = false;
  let consecutiveRealLosses = 0;
  let consecutiveVirtualLosses = 0;
  let isHuntingInReal = false;
  let ratioRecoveryState: RatioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
  let openTrade: BacktestTradeRecord | null = null;
  let openTrades: BacktestTradeRecord[] = [];
  let status: BacktestStatus = 'running';
  let stopReason: string | null = null;
  let aiLastSignalKey: string | null = null;
  let discoveredPatterns: DiscoveredPattern[] = [];
  let lastPatternScanAtCursor = -1;
  let aiGaps: { over: number[]; under: number[] } = { over: [], under: [] };

  const digitCounts = Array(10).fill(0);
  const aiWindowCounts = new Int32Array(10);
  const matchWindowCounts = new Int32Array(10);
  const settledAsc: BacktestTradeRecord[] = [];
  const MAX_STORED_TRADES = 50000;

  const evalSignalAt = (
    idx: number,
    curPatterns: DiscoveredPattern[],
    curAiGaps: { over: number[]; under: number[] }
  ): { type: 'even' | 'odd' | 'over' | 'under' | 'match'; barrier?: number } | null => {
    if (isDexStrategy) {
      const primary = curPatterns[0];
      if (!primary) return null;
      const len = primary.sequence.length;
      if (idx + 1 < len || len <= 0) return null;
      const start = idx - len + 1;
      for (let k = 0; k < len; k++) {
        const expectedHigh = primary.sequence.charCodeAt(k);
        // 'E' = 69, 'H' = 72 -> 1; 'O' = 79, 'L' = 76 -> 0
        const expectedBit = expectedHigh === 69 || expectedHigh === 72 ? 1 : 0;
        if (symBits[start + k] !== expectedBit) return null;
      }
      return resolveDexPatternSignal(primary);
    }

    if (config.strategy === 'continuity') {
      if (idx + 1 < streakLen) return null;
      let allEven = true;
      let allOdd = true;
      for (let j = idx - streakLen + 1; j <= idx; j++) {
        if (digits[j] % 2 === 0) allOdd = false;
        else allEven = false;
      }
      if (allEven) return { type: 'odd' };
      if (allOdd) return { type: 'even' };
      return null;
    }

    if (config.strategy === 'ai_trade') {
      const overMissing = curAiGaps.over.length;
      const underMissing = curAiGaps.under.length;
      if (overMissing < aiTargetMissing && underMissing < aiTargetMissing) return null;
      const tradeStrongerOver = overMissing >= underMissing;
      if (config.aiScannerMode === 'even_odd') {
        return { type: tradeStrongerOver ? 'even' : 'odd' };
      }
      return tradeStrongerOver
        ? { type: 'over', barrier: safeBarrier }
        : { type: 'under', barrier: safeUnder };
    }

    if (config.strategy === 'over_under_dominance') {
      const winSize = 50;
      if (idx + 1 < winSize) return null;
      let overCount = 0;
      let underCount = 0;
      for (let j = idx - winSize + 1; j <= idx; j++) {
        const d = digits[j];
        if (d > safeBarrier) overCount++;
        if (d < safeUnder) underCount++;
      }
      const total = overCount + underCount;
      if (total === 0) return null;
      const diffPct = (Math.abs(overCount - underCount) / total) * 100;
      if (diffPct < 14) return null;
      return overCount >= underCount
        ? { type: 'over', barrier: safeBarrier }
        : { type: 'under', barrier: safeUnder };
    }

    if (config.strategy === 'digit_match' && !matchIsScanner) {
      const targetDigit = Math.max(0, Math.min(9, config.matchDigit));
      if (digits[idx] === targetDigit) {
        return { type: 'match', barrier: targetDigit };
      }
      return null;
    }

    return null;
  };

  // Chunk size balanced for smooth progress UI & high throughput
  const chunkSize = isDexStrategy ? 350 : 2500;
  let lastYieldAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let finalCursor = 0;

  for (let idx = 0; idx < totalTicks; idx++) {
    const epoch = pack.epochs[idx];
    const digit = digits[idx];
    digitCounts[digit] += 1;

    // Update O(1) sliding window counts for AI gaps & Digit Match Missing Scanner
    aiWindowCounts[digit] += 1;
    if (idx >= aiWindowSize) {
      aiWindowCounts[digits[idx - aiWindowSize]] -= 1;
    }
    if (matchIsScanner) {
      matchWindowCounts[digit] += 1;
      if (idx >= matchWindowSize) {
        matchWindowCounts[digits[idx - matchWindowSize]] -= 1;
      }
    }

    let hunterPausedThisTick = false;

    // 1. Settle previous tick's open contract(s) against this tick's digit
    if (openTrades.length > 0) {
      const pendingBatch = openTrades;
      openTrades = [];
      openTrade = null;

      let anyWon = false;
      let batchProfit = 0;
      const isBatchVirtual = pendingBatch[0].isVirtual;
      const firstSettling = pendingBatch[0];

      for (let bi = 0; bi < pendingBatch.length; bi++) {
        const settling = pendingBatch[bi];
        const won = didTradeWin(settling, digit, config);
        const tradeProfit = won
          ? round2(settling.stake * settling.payoutRatioUsed)
          : round2(-settling.stake);

        if (won) anyWon = true;
        batchProfit = round2(batchProfit + tradeProfit);

        const settledTrade: BacktestTradeRecord = {
          ...settling,
          status: won ? 'won' : 'lost',
          exitDigit: digit,
          profit: tradeProfit,
        };
        if (settledAsc.length < MAX_STORED_TRADES) {
          settledAsc.push(settledTrade);
        } else {
          settledAsc.shift();
          settledAsc.push(settledTrade);
        }

        if (!settling.isVirtual) {
          if (settling.stake > maxStake) maxStake = settling.stake;
          if (won) wins += 1;
          else losses += 1;
        } else {
          if (won) virtualWins += 1;
          else virtualLosses += 1;
        }
      }

      if (isBatchVirtual) {
        if (anyWon) {
          if (config.isLossHookEnabled) {
            consecutiveVirtualLosses = 0;
          } else {
            isVirtualShifted = false;
            consecutiveRealLosses = 0;
          }
        } else if (config.isLossHookEnabled) {
          consecutiveVirtualLosses += 1;
          if (consecutiveVirtualLosses >= hookThreshold) {
            isHuntingInReal = true;
          }
        }
        // Keep Hunter active continuously across Virtual Hook (virtual → real) trades
        if (config.isLossHookEnabled && config.isHunterEnabled) {
          if (anyWon) {
            isHunterActive = false;
            hunterStrikeCount = 0;
            lastHunterTrade = null;
            lastHunterMatchTargets = [];
          } else {
            if (!isHunterActive) {
              isHunterActive = true;
              lastHunterTrade = { type: firstSettling.type, barrier: firstSettling.barrier };
              if (firstSettling.type === 'match') {
                const matchTargets = pendingBatch
                  .map((t) => t.barrier)
                  .filter((b): b is number => typeof b === 'number' && !Number.isNaN(b));
                if (matchTargets.length > 0) {
                  lastHunterMatchTargets = matchTargets;
                }
              }
            }
            hunterStrikeCount += 1;
            if (config.isHunterCountEnabled && hunterLimit > 0 && hunterStrikeCount >= hunterLimit) {
              hunterPausedThisTick = true;
              isHunterActive = false;
              hunterStrikeCount = 0;
              lastHunterTrade = null;
              lastHunterMatchTargets = [];
            }
          }
        }
      } else {
        if (anyWon) {
          currentLossStreak = 0;
          currentStreakLossAmount = 0;
          martingaleLevel = 0;
          consecutiveRealLosses = 0;
          if (config.isLossHookEnabled) {
            isHuntingInReal = false;
            consecutiveVirtualLosses = 0;
          }
        } else {
          const lossAmt = Math.abs(batchProfit);
          currentLossStreak += 1;
          currentStreakLossAmount = round2(currentStreakLossAmount + lossAmt);
          if (currentLossStreak > maxConsecutiveLosses) {
            maxConsecutiveLosses = currentLossStreak;
            maxConsecutiveLossAmount = currentStreakLossAmount;
          } else if (currentLossStreak === maxConsecutiveLosses) {
            maxConsecutiveLossAmount = Math.max(maxConsecutiveLossAmount, currentStreakLossAmount);
          }

          martingaleLevel += 1;

          if (!config.isLossHookEnabled && config.isVirtualShiftsEnabled) {
            consecutiveRealLosses += 1;
            if (consecutiveRealLosses >= shiftThreshold) {
              isVirtualShifted = true;
              consecutiveRealLosses = 0;
            }
          }
        }

        balance = round2(balance + batchProfit);
        netPnl = round2(netPnl + batchProfit);

        if (effectiveRecoveryMode === 'ratio_recovery') {
          const ratioWon = pendingBatch.length === 1 ? anyWon : batchProfit >= 0;
          const batchStake = round2(pendingBatch.reduce((acc, t) => acc + t.stake, 0));
          ratioRecoveryState = stepRatioRecoveryState(ratioRecoveryState, {
            won: ratioWon,
            stake: batchStake,
            profit: batchProfit,
            consecutivesToSwitch: ratioSwitch,
            stepRecovery: ratioStep,
          });
          if (ratioRecoveryState.mode === 0 && ratioRecoveryState.defaultStageLoss === 0) {
            martingaleLevel = 0;
          }
        }

        const activeMaxMode = config.maxLimitMode ?? 'consecutive';
        let hitMaxMtgStop = false;
        let hitMaxMtgReset = false;
        if (
          activeMaxMode === 'consecutive' &&
          !anyWon &&
          config.maxMartingale > 0 &&
          martingaleLevel >= config.maxMartingale
        ) {
          if (config.maxMartingaleAction === 'stop') {
            hitMaxMtgStop = true;
          } else {
            // Fresh-cycle reset: preserve all trade history, PnL, balance, and peak stats
            hitMaxMtgReset = true;
            resetCount += 1;
            martingaleLevel = 0;
            currentLossStreak = 0;
            currentStreakLossAmount = 0;
            ratioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
            isHunterActive = false;
            hunterStrikeCount = 0;
            lastHunterTrade = null;
            lastHunterMatchTargets = [];
            hunterPausedThisTick = true;
            isVirtualShifted = false;
            consecutiveRealLosses = 0;
            isHuntingInReal = false;
            consecutiveVirtualLosses = 0;
          }
        }

        if (!hitMaxMtgReset && config.isHunterEnabled && !isBatchVirtual) {
          if (anyWon) {
            isHunterActive = false;
            hunterStrikeCount = 0;
            lastHunterTrade = null;
            lastHunterMatchTargets = [];
          } else {
            if (!isHunterActive) {
              isHunterActive = true;
              lastHunterTrade = { type: firstSettling.type, barrier: firstSettling.barrier };
              if (firstSettling.type === 'match') {
                const matchTargets = pendingBatch
                  .map((t) => t.barrier)
                  .filter((b): b is number => typeof b === 'number' && !Number.isNaN(b));
                if (matchTargets.length > 0) {
                  lastHunterMatchTargets = matchTargets;
                }
              }
            }
            hunterStrikeCount += 1;
            if (config.isHunterCountEnabled && hunterLimit > 0 && hunterStrikeCount >= hunterLimit) {
              hunterPausedThisTick = true;
              isHunterActive = false;
              hunterStrikeCount = 0;
              lastHunterTrade = null;
              lastHunterMatchTargets = [];
            }
          }
        }

        if (config.takeProfit > 0 && netPnl >= config.takeProfit) {
          status = 'stopped_tp';
          stopReason = `Take Profit target (+$${config.takeProfit.toFixed(2)}) reached at tick ${(idx + 1).toLocaleString()}.`;
        } else if (config.stopLoss > 0 && netPnl <= -config.stopLoss) {
          status = 'stopped_sl';
          stopReason = `Stop Loss limit (-$${config.stopLoss.toFixed(2)}) triggered at tick ${(idx + 1).toLocaleString()}.`;
        } else if (hitMaxMtgStop) {
          status = 'stopped_max_mtg';
          stopReason = `Max Consecutive limit (${config.maxMartingale}) reached at tick ${(idx + 1).toLocaleString()}.`;
        }
      }
    }

    const nextCursor = idx + 1;
    finalCursor = nextCursor;
    const isTerminal =
      status === 'stopped_tp' || status === 'stopped_sl' || status === 'stopped_max_mtg';

    // 2. Scan rolling window strictly using already-seen ticks on EVERY tick
    if (isDexStrategy) {
      const startIdx = Math.max(0, nextCursor - dexWindowLen);
      discoveredPatterns = scanPatternsFromDigits({
        digits,
        symBits,
        startIdx,
        endIdx: nextCursor,
        mode: dexMode,
        barrier: safeBarrier,
        minLen: dexMinLen,
        maxLen: dexMaxLen,
      });
      lastPatternScanAtCursor = nextCursor;
    }

    aiGaps = computeGapsFromCounts(aiWindowCounts, nextCursor >= aiWindowSize, config);

    // 3. Evaluate strategy & place next 1-tick trade(s)
    if (!isTerminal && !hunterPausedThisTick && nextCursor < totalTicks) {
      const useVirtualHook = config.isLossHookEnabled && !isHuntingInReal;
      const useVirtualShift =
        !config.isLossHookEnabled &&
        config.isVirtualShiftsEnabled &&
        isVirtualShifted;
      const nextTradeIsVirtual = useVirtualHook || useVirtualShift;
      const hunterKickstarted =
        config.isHunterEnabled && isHunterActive && (!nextTradeIsVirtual || useVirtualHook);
      let signalsToPlace: Array<{ type: 'even' | 'odd' | 'over' | 'under' | 'match'; barrier?: number }> = [];

      if (matchIsScanner) {
        let targets: number[] = [];
        if (hunterKickstarted) {
          if (lastHunterMatchTargets.length > 0) {
            targets = lastHunterMatchTargets;
          }
        } else if (nextCursor >= matchWindowSize) {
          const missing: number[] = [];
          for (let d = 0; d <= 9; d++) {
            if (matchWindowCounts[d] === 0) missing.push(d);
          }
          if (missing.length >= matchAnalyzeCount) {
            targets = missing.slice(0, matchAnalyzeCount);
          }
        }
        if (targets.length > 0) {
          signalsToPlace = targets.map((b) => ({ type: 'match', barrier: b }));
        }
      } else if (config.strategy === 'ai_trade') {
        const rawSignal = evalSignalAt(idx, discoveredPatterns, aiGaps);
        const rawSignalKey = rawSignal ? `${rawSignal.type}:${rawSignal.barrier ?? ''}` : null;

        if (hunterKickstarted) {
          aiLastSignalKey = rawSignalKey;
          const chosen = lastHunterTrade;
          if (chosen) signalsToPlace = [chosen];
        } else if (!rawSignalKey) {
          aiLastSignalKey = null;
        } else if (aiLastSignalKey !== rawSignalKey) {
          aiLastSignalKey = rawSignalKey;
          if (rawSignal) signalsToPlace = [rawSignal];
        }
      } else {
        const chosen = hunterKickstarted
          ? lastHunterTrade
          : evalSignalAt(idx, discoveredPatterns, aiGaps);
        if (chosen) signalsToPlace = [chosen];
      }

      if (signalsToPlace.length > 0) {
        const primarySig = signalsToPlace[0];
        const ratio = getCachedRatio(primarySig.type, primarySig.barrier);
        let nextStake = baseStake;

        if (!nextTradeIsVirtual) {
          if (effectiveRecoveryMode === 'ratio_recovery') {
            nextStake = getRatioRecoveryNextStake(ratioRecoveryState, baseStake, ratio);
          } else if (martingaleLevel > 0) {
            if (effectiveRecoveryMode === 'auto_martingale') {
              const accumLoss = calcAutoMtgLossFromAscending(settledAsc, martingaleLevel);
              nextStake = accumLoss > 0.005 ? calcRecoveryStake(accumLoss, ratio) : baseStake;
            } else {
              nextStake = round2(baseStake * Math.pow(mtgMult, martingaleLevel));
            }
          }
        }

        let tradeIsHunter = hunterKickstarted;
        const stakeLimit = Number(config.maxStakeLimit) || 0;
        let stopForMaxStake = false;
        if (
          !nextTradeIsVirtual &&
          (config.maxLimitMode ?? 'consecutive') === 'stake' &&
          stakeLimit > 0 &&
          nextStake > stakeLimit &&
          nextStake > baseStake
        ) {
          if (config.maxMartingaleAction === 'stop') {
            stopForMaxStake = true;
            status = 'stopped_max_mtg';
            stopReason = `Maximum Stake limit ($${stakeLimit.toFixed(2)}) would be exceeded by next stake ($${nextStake.toFixed(2)}) at tick ${(idx + 1).toLocaleString()}.`;
          } else {
            // Fresh-cycle reset: preserve all trade history, PnL, balance, and peak stats
            resetCount += 1;
            martingaleLevel = 0;
            currentLossStreak = 0;
            currentStreakLossAmount = 0;
            ratioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
            isHunterActive = false;
            hunterStrikeCount = 0;
            lastHunterTrade = null;
            lastHunterMatchTargets = [];
            isVirtualShifted = false;
            consecutiveRealLosses = 0;
            isHuntingInReal = false;
            consecutiveVirtualLosses = 0;
            nextStake = baseStake;
            tradeIsHunter = false;
          }
        }

        if (!stopForMaxStake) {
          if ((!nextTradeIsVirtual || useVirtualHook) && !isHunterActive) {
            lastHunterTrade = { type: primarySig.type, barrier: primarySig.barrier };
            if (primarySig.type === 'match') {
              lastHunterMatchTargets = signalsToPlace
                .map((s) => s.barrier)
                .filter((b): b is number => typeof b === 'number' && !Number.isNaN(b));
            }
          }
          openTrades = signalsToPlace.map((sig, si) => {
            const sigRatio = si === 0 ? ratio : getCachedRatio(sig.type, sig.barrier);
            return {
              id:
                signalsToPlace.length > 1
                  ? `bt-${idx}-${epoch}-${sig.barrier ?? si}`
                  : `bt-${idx}-${epoch}`,
              tickIndex: idx,
              epoch,
              symbol: pack.symbol,
              type: sig.type,
              barrier: sig.barrier,
              entryDigit: digit,
              stake: nextStake,
              status: 'open' as const,
              profit: 0,
              martingaleLevel: nextTradeIsVirtual ? 0 : martingaleLevel,
              isVirtual: nextTradeIsVirtual,
              isHunter: tradeIsHunter,
              payoutRatioUsed: sigRatio,
            };
          });
          openTrade = openTrades[0] || null;
        }
      }
    } else if (!isTerminal && hunterPausedThisTick && config.strategy === 'ai_trade') {
      const pausedRawSignal = evalSignalAt(idx, discoveredPatterns, aiGaps);
      aiLastSignalKey = pausedRawSignal ? `${pausedRawSignal.type}:${pausedRawSignal.barrier ?? ''}` : null;
    } else if (!isTerminal && nextCursor >= totalTicks) {
      status = 'completed';
      stopReason = `Completed full ${totalTicks.toLocaleString()}-tick analysis.`;
    }

    if (
      status === 'stopped_tp' ||
      status === 'stopped_sl' ||
      status === 'stopped_max_mtg'
    ) {
      break;
    }

    if ((idx + 1) % chunkSize === 0 || idx === totalTicks - 1) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - lastYieldAt >= 32 || idx === totalTicks - 1) {
        lastYieldAt = now;
        onProgress?.({
          processedTicks: idx + 1,
          totalTicks,
          percent: Math.min(100, Math.round(((idx + 1) / totalTicks) * 100)),
          tradesFound: wins + losses + virtualWins + virtualLosses,
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (shouldCancel?.()) {
          const recentCancelled: BacktestLiveTickItem[] = [];
          for (let r = idx; r >= Math.max(0, idx - 11); r--) {
            recentCancelled.push({
              index: r,
              quote: pack.quotes[r],
              epoch: pack.epochs[r],
              digit: digits[r],
              prevQuote: r > 0 ? pack.quotes[r - 1] : undefined,
            });
          }
          return {
            cancelled: true,
            state: {
              cursor: finalCursor,
              status: 'paused',
              stopReason: `Analysis paused at tick ${finalCursor.toLocaleString()} of ${totalTicks.toLocaleString()}.`,
              balance,
              netPnl,
              wins,
              losses,
              virtualWins,
              virtualLosses,
              maxStake,
              currentLossStreak,
              currentStreakLossAmount,
              maxConsecutiveLosses,
              maxConsecutiveLossAmount,
              resetCount,
              martingaleLevel,
              isHunterActive,
              hunterStrikeCount,
              lastHunterTrade,
              lastHunterMatchTargets,
              isVirtualShifted,
              consecutiveRealLosses,
              consecutiveVirtualLosses,
              isHuntingInReal,
              ratioRecoveryState,
              openTrade,
              openTrades,
              trades: settledAsc.slice().reverse(),
              discoveredPatterns,
              lastPatternScanAtCursor,
              recentTicks: recentCancelled,
              digitCounts,
              aiGaps,
              aiLastSignalKey,
            },
          };
        }
      }
    }
  }

  const recentTicks: BacktestLiveTickItem[] = [];
  const lastIdx = Math.max(0, finalCursor - 1);
  for (let r = lastIdx; r >= Math.max(0, lastIdx - 11); r--) {
    recentTicks.push({
      index: r,
      quote: pack.quotes[r],
      epoch: pack.epochs[r],
      digit: digits[r],
      prevQuote: r > 0 ? pack.quotes[r - 1] : undefined,
    });
  }

  return {
    cancelled: false,
    state: {
      cursor: finalCursor,
      status: status === 'running' ? 'completed' : status,
      stopReason:
        stopReason || `Completed full ${totalTicks.toLocaleString()}-tick analysis.`,
      balance,
      netPnl,
      wins,
      losses,
      virtualWins,
      virtualLosses,
      maxStake,
      currentLossStreak,
      currentStreakLossAmount,
      maxConsecutiveLosses,
      maxConsecutiveLossAmount,
      resetCount,
      martingaleLevel,
      isHunterActive,
      hunterStrikeCount,
      lastHunterTrade,
      lastHunterMatchTargets,
      isVirtualShifted,
      consecutiveRealLosses,
      consecutiveVirtualLosses,
      isHuntingInReal,
      ratioRecoveryState,
      openTrade,
      openTrades,
      trades: settledAsc.slice().reverse(),
      discoveredPatterns,
      lastPatternScanAtCursor,
      recentTicks,
      digitCounts,
      aiGaps,
      aiLastSignalKey,
    },
  };
}

export interface DailyProfitEntry {
  dateIso: string; // YYYY-MM-DD (local calendar date)
  dateLabel: string; // e.g. "19 December 2026"
  shortDate: string; // e.g. "Dec 19"
  wins: number;
  losses: number;
  realTrades: number;
  virtualTrades: number;
  pnl: number;
  maxStake: number;
  endingBalance: number;
}

const MONTH_NAMES_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const MONTH_NAMES_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function toLocalDateIso(epochSec: number): string {
  const dt = new Date(epochSec * 1000);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatDateIsoLabels(dateIso: string): { dateLabel: string; shortDate: string } {
  const parts = dateIso.split('-');
  const y = Number(parts[0]);
  const mIdx = Math.max(0, Math.min(11, Number(parts[1]) - 1));
  const d = Number(parts[2]);
  return {
    dateLabel: `${d} ${MONTH_NAMES_FULL[mIdx]} ${y}`,
    shortDate: `${MONTH_NAMES_SHORT[mIdx]} ${d}`,
  };
}

/**
 * Computes day-by-day PnL, win/loss counts, max stake, and closing balance for all
 * calendar days in the backtest range (sorted newest date first).
 * Virtual trades are excluded from PnL/W/L so sums match runner.netPnl and runner.balance exactly.
 */
export function computeDailyProfitBreakdown(params: {
  trades: BacktestTradeRecord[];
  initialBalance: number;
  startEpoch?: number;
  endEpoch?: number;
}): DailyProfitEntry[] {
  const { trades, initialBalance, startEpoch, endEpoch } = params;
  const buckets = new Map<
    string,
    {
      wins: number;
      losses: number;
      realTrades: number;
      virtualTrades: number;
      pnl: number;
      maxStake: number;
    }
  >();

  const ensureBucket = (iso: string) => {
    let b = buckets.get(iso);
    if (!b) {
      b = { wins: 0, losses: 0, realTrades: 0, virtualTrades: 0, pnl: 0, maxStake: 0 };
      buckets.set(iso, b);
    }
    return b;
  };

  // Pre-seed every calendar day spanned by the loaded tick pack (e.g., all 7d or 30d)
  if (
    typeof startEpoch === 'number' &&
    typeof endEpoch === 'number' &&
    Number.isFinite(startEpoch) &&
    Number.isFinite(endEpoch) &&
    endEpoch >= startEpoch
  ) {
    const startDt = new Date(startEpoch * 1000);
    const cursor = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate(), 12, 0, 0, 0);
    const endDt = new Date(endEpoch * 1000);
    const endMidday = new Date(endDt.getFullYear(), endDt.getMonth(), endDt.getDate(), 12, 0, 0, 0);
    let safety = 0;
    while (cursor.getTime() <= endMidday.getTime() && safety < 120) {
      const iso = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
      ensureBucket(iso);
      cursor.setDate(cursor.getDate() + 1);
      safety++;
    }
  }

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    if (!t || !Number.isFinite(t.epoch) || t.status === 'open') continue;
    const iso = toLocalDateIso(t.epoch);
    const b = ensureBucket(iso);
    if (t.isVirtual) {
      b.virtualTrades++;
      continue;
    }
    b.realTrades++;
    if (t.status === 'won') b.wins++;
    else if (t.status === 'lost') b.losses++;
    b.pnl += t.profit;
    if (t.stake > b.maxStake) b.maxStake = t.stake;
  }

  // Sort chronologically to compute exact cumulative closing balance per day
  const sortedAsc = Array.from(buckets.keys()).sort();
  let runningBalance = initialBalance;
  const ascEntries: DailyProfitEntry[] = [];

  for (let i = 0; i < sortedAsc.length; i++) {
    const iso = sortedAsc[i];
    const b = buckets.get(iso)!;
    const dayPnl = Number(b.pnl.toFixed(2));
    runningBalance = Number((runningBalance + b.pnl).toFixed(2));
    const { dateLabel, shortDate } = formatDateIsoLabels(iso);
    ascEntries.push({
      dateIso: iso,
      dateLabel,
      shortDate,
      wins: b.wins,
      losses: b.losses,
      realTrades: b.realTrades,
      virtualTrades: b.virtualTrades,
      pnl: Object.is(dayPnl, -0) ? 0 : dayPnl,
      maxStake: Number(b.maxStake.toFixed(2)),
      endingBalance: runningBalance,
    });
  }

  // Return newest date first so today / latest date appears at the top
  return ascEntries.reverse();
}
