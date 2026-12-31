import type { BacktestTickPack } from './deriv-types';
import { getDigit } from './simulation-engine';
import {
  DEFAULT_RATIO_RECOVERY_STATE,
  type RatioRecoveryState,
  calcRecoveryStake,
  getRatioRecoveryNextStake,
  stepRatioRecoveryState,
} from './ratio-recovery';
import {
  type BacktestConfig,
  type BacktestRecoveryMode,
  type BacktestRunnerState,
  type BacktestStrategyId,
  runFullBacktestAnalysisAsync,
} from './backtest-engine';

export type OptimizerAiMode = 'over_under' | 'even_odd' | 'both';
export type OptimizerResetMode = 'both' | 'reset' | 'off';
export type OptimizerScanDepth = 'balanced' | 'exhaustive';

export interface OptimizationConstraints {
  strategy: BacktestStrategyId;
  initialBalance: number; // Startup capital ($)
  stake: number; // Base stake ($)
  takeProfit: number; // Optional TP ($); 0 = run full tick pack for true Final PnL
  stopLoss: number; // Hard stop loss ($); any hit is discarded
  maxMartingaleAllowed: number; // Max consecutive losses allowed when maxLimitMode is 'consecutive'
  maxStakeAllowed: number; // Max stake ($) allowed when maxLimitMode is 'stake' (or optional cap when > 0)
  maxLimitMode?: 'consecutive' | 'stake'; // Active Maximum selector: consecutive losses vs max stake ($)
  resetMode?: OptimizerResetMode; // Test both No Reset & Reset at limit, Reset only, or No Reset only
  scanDepth?: OptimizerScanDepth; // 'balanced' (all presets + top 16 deep sweep) or 'exhaustive' (every single permutation)
  stdMultMin?: number; // Starting Standard Martingale multiplier (step +0.1)
  stdMultMax?: number; // Ending Standard Martingale multiplier (step +0.1)
  profitRangeMin?: number; // Optional minimum profit ($); 0 = any positive profit (> 0)
  profitRangeMax?: number; // Optional maximum profit ($); 0 = unlimited
  maxDailyDrawdown?: number; // Optional max intraday drawdown ($ per local calendar day); 0 = disabled
  // Optional AI Trade controls
  aiScannerMode?: OptimizerAiMode;
  aiOverBarrier?: number;
  aiUnderBarrier?: number;
  aiWindowMin?: number;
  aiWindowMax?: number;
  aiMissingMin?: number;
  aiMissingMax?: number;
  // Optional Dex Over/Under barrier override (undefined = auto-sweep barriers 1..5)
  dexOverBarrier?: number;
  // Optional Digit Match Missing Digit Scanner controls
  matchDigitsMin?: number;
  matchDigitsMax?: number;
  matchSampleMin?: number;
  matchSampleMax?: number;
}

export interface OptimizationProgress {
  phase: 'signals' | 'risk' | 'verify';
  label: string;
  currentCombo?: string;
  testedCount: number;
  totalCount: number;
  percent: number;
  passedCount: number;
  bestNetPnl: number | null;
}

export interface OptimizationRejectionStats {
  tested: number;
  passed: number;
  passedWithReset: number;
  passedWithoutReset: number;
  discardedNoTrades: number;
  discardedMaxMartingale: number;
  discardedStopLoss: number;
  discardedMaxStake: number;
  discardedNegativePnl: number;
  discardedProfitRange: number;
  discardedMaxDailyDrawdown: number;
  discardedFullPackSl: number;
}

export interface RecoveryModeBestSummary {
  mode: BacktestRecoveryMode;
  label: string;
  tested: number;
  passed: number;
  bestNetPnl: number | null;
  bestSummary: string | null;
}

export interface OptimizedCandidateResult {
  rank: number;
  recoveryMode: BacktestRecoveryMode;
  isModeBest: boolean;
  config: BacktestConfig;
  summary: string;
  // Exact verified metrics across the tick pack (100% identical to running Analyze All with this config)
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
  usedMaxMtgReset: boolean;
  peakMartingaleLevel: number;
  maxDrawdown: number;
  maxDailyDrawdown: number;
  status: BacktestRunnerState['status'];
  // Multi-session fields retained when optional TP > 0
  fullPackSessionsPassed: number;
  fullPackSlHits: number;
  fullPackNetPnl: number;
  fullPackPeakConsec: number;
  fullPackPeakStake: number;
  verifiedFullPackSafe: boolean;
  score: number;
  verifiedState?: BacktestRunnerState;
}

export interface OptimizationSummary {
  cancelled: boolean;
  strategy: BacktestStrategyId;
  durationMs: number;
  stats: OptimizationRejectionStats;
  modeSummaries: RecoveryModeBestSummary[];
  results: OptimizedCandidateResult[];
}

// Signal encoding helpers (-1 = no signal)
// 0 = even, 1 = odd
// 10..18 = over (barrier = code - 10)
// 21..29 = under (barrier = code - 20)
// 30..39 = match (digit = code - 30)
function didEncodedWin(code: number, exitDigit: number): boolean {
  if (code === 0) return exitDigit % 2 === 0;
  if (code === 1) return exitDigit % 2 !== 0;
  if (code >= 10 && code <= 18) return exitDigit > code - 10;
  if (code >= 21 && code <= 29) return exitDigit < code - 20;
  if (code >= 30 && code <= 39) return exitDigit === code - 30;
  return false;
}

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function toLocalDayKey(epochSec: number): number {
  const d = new Date(epochSec * 1000);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

function recoveryModeLabel(mode: BacktestRecoveryMode): string {
  if (mode === 'auto_martingale') return 'Auto Martingale';
  if (mode === 'ratio_recovery') return 'Ratio Recovery';
  return 'Standard Martingale';
}

function buildDexSignalArray(params: {
  digits: Uint8Array;
  totalTicks: number;
  mode: 'even_odd' | 'over_under';
  barrier: number;
  windowLen: number;
  minLen: number;
  maxLen: number;
}): Int8Array {
  const { digits, totalTicks, mode, barrier, windowLen, minLen, maxLen } = params;
  const out = new Int8Array(totalTicks);
  out.fill(-1);

  const safeBarrier = Math.max(0, Math.min(8, barrier));
  const underBarrier = 9 - safeBarrier;
  const safeMinLen = Math.max(2, Math.min(7, minLen));
  const safeMaxLen = Math.max(safeMinLen, Math.min(8, maxLen));
  const isEvenOdd = mode === 'even_odd';

  const symBits = new Uint8Array(totalTicks);
  for (let i = 0; i < totalTicks; i++) {
    symBits[i] = isEvenOdd ? (digits[i] % 2 === 0 ? 1 : 0) : digits[i] > safeBarrier ? 1 : 0;
  }

  const lenCount = safeMaxLen - safeMinLen + 1;
  const posTables: Int32Array[] = [];
  const negTables: Int32Array[] = [];
  const totTables: Int32Array[] = [];
  const firstPosTables: Int32Array[] = [];
  const keyAtPosTables: Int16Array[] = [];
  for (let lIdx = 0; lIdx < lenCount; lIdx++) {
    const len = safeMinLen + lIdx;
    const slots = 1 << len;
    posTables.push(new Int32Array(slots));
    negTables.push(new Int32Array(slots));
    totTables.push(new Int32Array(slots));
    const fp = new Int32Array(slots);
    fp.fill(-1);
    firstPosTables.push(fp);
    const kp = new Int16Array(totalTicks);
    kp.fill(-1);
    keyAtPosTables.push(kp);
  }

  const extractKey = (start: number, len: number): number => {
    let k = 0;
    for (let j = 0; j < len; j++) {
      k = (k << 1) | symBits[start + j];
    }
    return k;
  };

  for (let idx = 0; idx < totalTicks; idx++) {
    const endIdx = idx + 1;

    for (let lIdx = 0; lIdx < lenCount; lIdx++) {
      const len = safeMinLen + lIdx;
      const posArr = posTables[lIdx];
      const negArr = negTables[lIdx];
      const totArr = totTables[lIdx];
      const firstPosArr = firstPosTables[lIdx];
      const keyAtPos = keyAtPosTables[lIdx];

      const pIn = endIdx - len - 4;
      if (pIn >= 0) {
        const kIn = extractKey(pIn, len);
        keyAtPos[pIn] = kIn;
        const nextBase = pIn + len;
        if (isEvenOdd) {
          const p = symBits[nextBase] + symBits[nextBase + 1] + symBits[nextBase + 2];
          posArr[kIn] += p;
          negArr[kIn] += 3 - p;
        } else {
          let p = 0;
          let n = 0;
          const d1 = digits[nextBase];
          const d2 = digits[nextBase + 1];
          const d3 = digits[nextBase + 2];
          if (d1 > safeBarrier) p++;
          if (d1 < underBarrier) n++;
          if (d2 > safeBarrier) p++;
          if (d2 < underBarrier) n++;
          if (d3 > safeBarrier) p++;
          if (d3 < underBarrier) n++;
          posArr[kIn] += p;
          negArr[kIn] += n;
        }
        if (totArr[kIn] === 0) {
          firstPosArr[kIn] = pIn;
        }
        totArr[kIn] += 3;
      }

      const pOut = endIdx - windowLen - 1;
      if (pOut >= 0 && pOut <= endIdx - len - 5) {
        const kOut = extractKey(pOut, len);
        const nextBase = pOut + len;
        if (isEvenOdd) {
          const p = symBits[nextBase] + symBits[nextBase + 1] + symBits[nextBase + 2];
          posArr[kOut] -= p;
          negArr[kOut] -= 3 - p;
        } else {
          let p = 0;
          let n = 0;
          const d1 = digits[nextBase];
          const d2 = digits[nextBase + 1];
          const d3 = digits[nextBase + 2];
          if (d1 > safeBarrier) p++;
          if (d1 < underBarrier) n++;
          if (d2 > safeBarrier) p++;
          if (d2 < underBarrier) n++;
          if (d3 > safeBarrier) p++;
          if (d3 < underBarrier) n++;
          posArr[kOut] -= p;
          negArr[kOut] -= n;
        }
        totArr[kOut] -= 3;
        if (totArr[kOut] <= 0) {
          firstPosArr[kOut] = -1;
        } else if (firstPosArr[kOut] === pOut) {
          const maxSearchPos = endIdx - len - 4;
          let nextFirst = -1;
          for (let scanPos = pOut + 1; scanPos <= maxSearchPos; scanPos++) {
            if (keyAtPos[scanPos] === kOut) {
              nextFirst = scanPos;
              break;
            }
          }
          firstPosArr[kOut] = nextFirst;
        }
      }
    }

    let bestConf = -1;
    let bestLen = 0;
    let bestKey = 0;
    let bestFirstPos = totalTicks;
    let bestIsPos = true;

    for (let lIdx = 0; lIdx < lenCount; lIdx++) {
      const len = safeMinLen + lIdx;
      if (endIdx < len + 4) continue;
      const totArr = totTables[lIdx];
      const posArr = posTables[lIdx];
      const negArr = negTables[lIdx];
      const firstPosArr = firstPosTables[lIdx];
      const slots = totArr.length;
      for (let k = 0; k < slots; k++) {
        const tot = totArr[k];
        if (tot < 6) continue;
        const posProb = (posArr[k] / tot) * 100;
        const negProb = (negArr[k] / tot) * 100;
        const isPos = posProb >= negProb;
        const conf = isPos ? posProb : negProb;
        const fPos = firstPosArr[k];
        if (
          conf > bestConf ||
          (conf === bestConf &&
            (len < bestLen || (len === bestLen && fPos < bestFirstPos)))
        ) {
          bestConf = conf;
          bestLen = len;
          bestKey = k;
          bestFirstPos = fPos;
          bestIsPos = isPos;
        }
      }
    }

    if (bestConf >= 0 && idx + 1 >= bestLen) {
      const tailKey = extractKey(idx - bestLen + 1, bestLen);
      if (tailKey === bestKey) {
        out[idx] = isEvenOdd
          ? bestIsPos
            ? 0
            : 1
          : bestIsPos
          ? 10 + safeBarrier
          : 20 + underBarrier;
      }
    }
  }

  return out;
}

function buildAiSignalArray(params: {
  digits: Uint8Array;
  totalTicks: number;
  aiScannerMode: 'over_under' | 'even_odd';
  aiTickSample: number;
  aiMissingDigitsCount: number;
  barrier: number;
  underBarrier: number;
}): Int8Array {
  const {
    digits,
    totalTicks,
    aiScannerMode,
    aiTickSample,
    aiMissingDigitsCount,
    barrier,
    underBarrier,
  } = params;
  const out = new Int8Array(totalTicks);
  out.fill(-1);

  const windowSize = Math.max(1, aiTickSample);
  const targetMissing = Math.max(1, Math.min(9, aiMissingDigitsCount));
  const safeBarrier = Math.max(0, Math.min(8, barrier));
  const safeUnder = Math.max(1, Math.min(9, underBarrier));
  const counts = new Int32Array(10);

  for (let idx = 0; idx < totalTicks; idx++) {
    counts[digits[idx]] += 1;
    if (idx >= windowSize) {
      counts[digits[idx - windowSize]] -= 1;
    }
    if (idx + 1 < windowSize) continue;

    let overMissing = 0;
    let underMissing = 0;
    if (aiScannerMode === 'even_odd') {
      for (let d = 0; d <= 8; d += 2) {
        if (counts[d] === 0) overMissing++;
      }
      for (let d = 1; d <= 9; d += 2) {
        if (counts[d] === 0) underMissing++;
      }
      if (overMissing >= targetMissing || underMissing >= targetMissing) {
        out[idx] = overMissing >= underMissing ? 0 : 1;
      }
    } else {
      for (let d = safeBarrier + 1; d <= 9; d++) {
        if (counts[d] === 0) overMissing++;
      }
      for (let d = 0; d < safeUnder; d++) {
        if (counts[d] === 0) underMissing++;
      }
      if (overMissing >= targetMissing || underMissing >= targetMissing) {
        out[idx] = overMissing >= underMissing ? 10 + safeBarrier : 20 + safeUnder;
      }
    }
  }

  return out;
}

function buildContinuitySignalArray(
  digits: Uint8Array,
  totalTicks: number,
  streakTarget: number
): Int8Array {
  const out = new Int8Array(totalTicks);
  out.fill(-1);
  const streakLen = Math.max(2, Math.min(10, streakTarget));
  let curParity = -1;
  let curLen = 0;
  for (let idx = 0; idx < totalTicks; idx++) {
    const p = digits[idx] % 2 === 0 ? 0 : 1;
    if (p === curParity) {
      curLen++;
    } else {
      curParity = p;
      curLen = 1;
    }
    if (curLen >= streakLen) {
      out[idx] = curParity === 0 ? 1 : 0;
    }
  }
  return out;
}

function buildDominanceSignalArray(
  digits: Uint8Array,
  totalTicks: number,
  barrier: number,
  underBarrier: number
): Int8Array {
  const out = new Int8Array(totalTicks);
  out.fill(-1);
  const windowSize = 50;
  const safeBarrier = Math.max(0, Math.min(8, barrier));
  const safeUnder = Math.max(1, Math.min(9, underBarrier));
  const counts = new Int32Array(10);

  for (let idx = 0; idx < totalTicks; idx++) {
    counts[digits[idx]] += 1;
    if (idx >= windowSize) {
      counts[digits[idx - windowSize]] -= 1;
    }
    if (idx + 1 < windowSize) continue;

    let overCount = 0;
    let underCount = 0;
    for (let d = safeBarrier + 1; d <= 9; d++) overCount += counts[d];
    for (let d = 0; d < safeUnder; d++) underCount += counts[d];
    const total = overCount + underCount;
    if (total === 0) continue;
    const diffPct = (Math.abs(overCount - underCount) / total) * 100;
    if (diffPct >= 14) {
      out[idx] = overCount >= underCount ? 10 + safeBarrier : 20 + safeUnder;
    }
  }
  return out;
}

function buildDigitMatchSignalArray(
  digits: Uint8Array,
  totalTicks: number,
  matchDigit: number
): Int8Array {
  const out = new Int8Array(totalTicks);
  out.fill(-1);
  const target = Math.max(0, Math.min(9, matchDigit));
  for (let idx = 0; idx < totalTicks; idx++) {
    if (digits[idx] === target) {
      out[idx] = 30 + target;
    }
  }
  return out;
}

function buildDigitMatchScannerMasks(
  digits: Uint8Array,
  totalTicks: number,
  tickSample: number,
  digitsToAnalyze: number
): { readyMasks: Uint16Array; fallbackMasks: Uint16Array } {
  const readyMasks = new Uint16Array(totalTicks);
  const fallbackMasks = new Uint16Array(totalTicks);
  const sampleSize = Math.max(1, Math.min(5000, Math.floor(tickSample) || 30));
  const analyzeCount = Math.max(1, Math.min(5, Math.floor(digitsToAnalyze) || 1));
  const counts = new Int32Array(10);

  for (let idx = 0; idx < totalTicks; idx++) {
    counts[digits[idx]] += 1;
    if (idx >= sampleSize) {
      counts[digits[idx - sampleSize]] -= 1;
    }
    if (idx + 1 < sampleSize) continue;

    let mask = 0;
    let totalMissing = 0;
    let picked = 0;
    for (let d = 0; d <= 9; d++) {
      if (counts[d] === 0) {
        totalMissing += 1;
        if (picked < analyzeCount) {
          mask |= 1 << d;
          picked += 1;
        }
      }
    }
    if (totalMissing > 0) {
      fallbackMasks[idx] = mask;
      if (totalMissing >= analyzeCount) {
        readyMasks[idx] = mask;
      }
    }
  }

  return { readyMasks, fallbackMasks };
}

interface FastEvalOutput {
  netPnl: number;
  finalBalance: number;
  wins: number;
  losses: number;
  virtualWins: number;
  virtualLosses: number;
  maxStake: number;
  maxConsecutiveLosses: number;
  maxConsecutiveLossAmount: number;
  resetCount: number;
  peakMartingaleLevel: number;
  maxDrawdown: number;
  maxDailyDrawdown: number;
  status: BacktestRunnerState['status'];
  hitSl: boolean;
  hitCapital: boolean;
  hitDailyDrawdown: boolean;
  fullPackSessionsPassed: number;
  fullPackSlHits: number;
  fullPackNetPnl: number;
  fullPackPeakConsec: number;
  fullPackPeakStake: number;
  fullPackMaxDailyDrawdown: number;
}

function simulateFastOnSignals(params: {
  digits: Uint8Array;
  dayKeys: Int32Array;
  signalCodes: Int8Array;
  matchReadyMasks?: Uint16Array;
  matchFallbackMasks?: Uint16Array;
  config: BacktestConfig;
  constraints: OptimizationConstraints;
  ratioByCode: Float64Array;
}): FastEvalOutput {
  const {
    digits,
    dayKeys,
    signalCodes,
    matchReadyMasks,
    matchFallbackMasks,
    config,
    constraints,
    ratioByCode,
  } = params;
  const totalTicks = digits.length;
  const isAiTrade = config.strategy === 'ai_trade';
  const isDigitMatch = config.strategy === 'digit_match';
  const isMatchScanner = isDigitMatch && matchReadyMasks !== undefined;
  const effectiveRecoveryMode: BacktestRecoveryMode = isDigitMatch ? 'standard' : config.recoveryMode;
  const baseStake = Math.max(0.35, round2(constraints.stake || 0.35));
  const mtgMult = Math.max(1, config.martingaleMultiplier || 2.1);
  const ratioSwitch = Math.max(1, config.ratioConsecutivesToSwitch || 3);
  const ratioStep = Math.max(1, config.ratioStepRecovery || 3);
  const hunterLimit = Math.max(0, Math.floor(config.hunterCountLimit ?? 0));
  const hookThreshold = Math.max(1, config.lossHookThreshold || 1);
  const shiftThreshold = Math.max(1, config.virtualShiftsThreshold || 2);
  const tpTarget = Math.max(0, constraints.takeProfit || 0);
  const slLimit = Math.max(0, constraints.stopLoss || 0);
  const dailyDdLimit = Math.max(0, Number(constraints.maxDailyDrawdown) || 0);
  const startupCapital = Math.max(1, constraints.initialBalance || 1000);

  let balance = startupCapital;
  let netPnl = 0;
  let peakPnl = 0;
  let maxDrawdown = 0;
  let curDayKey = -1;
  let dayPnl = 0;
  let dayPeakPnl = 0;
  let maxDailyDrawdown = 0;
  let fullPackMaxDailyDrawdown = 0;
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
  let peakMartingaleLevel = 0;
  let martingaleLevel = 0;
  let isHunterActive = false;
  let hunterStrikeCount = 0;
  let lastHunterCode = -1;
  let lastHunterMask = 0;
  let isVirtualShifted = false;
  let consecutiveRealLosses = 0;
  let consecutiveVirtualLosses = 0;
  let isHuntingInReal = false;
  let ratioRecoveryState: RatioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
  let aiLastSignalCode = -1;
  let autoMtgAccumLoss = 0;

  let openCode = -1;
  let openMask = 0;
  let openStake = 0;
  let openRatio = 0.95;
  let openDayKey = 0;
  let openIsVirtual = false;
  let openIsHunter = false;

  let primarySnapshotCaptured = false;
  let primaryOut: FastEvalOutput | null = null;

  let fullPackSessionsPassed = 0;
  let fullPackSlHits = 0;
  let fullPackNetPnl = 0;
  let fullPackPeakConsec = 0;
  let fullPackPeakStake = 0;

  const capturePrimary = (
    status: BacktestRunnerState['status'],
    hitSl: boolean,
    hitCapital = false,
    hitDailyDrawdown = false
  ) => {
    if (primarySnapshotCaptured) return;
    primarySnapshotCaptured = true;
    primaryOut = {
      netPnl,
      finalBalance: balance,
      wins,
      losses,
      virtualWins,
      virtualLosses,
      maxStake,
      maxConsecutiveLosses,
      maxConsecutiveLossAmount,
      resetCount,
      peakMartingaleLevel,
      maxDrawdown,
      maxDailyDrawdown,
      status,
      hitSl,
      hitCapital,
      hitDailyDrawdown,
      fullPackSessionsPassed: 0,
      fullPackSlHits: hitSl ? 1 : 0,
      fullPackNetPnl: netPnl,
      fullPackPeakConsec: maxConsecutiveLosses,
      fullPackPeakStake: maxStake,
      fullPackMaxDailyDrawdown: maxDailyDrawdown,
    };
  };

  for (let idx = 0; idx < totalTicks; idx++) {
    const digit = digits[idx];
    let hunterPausedThisTick = false;

    const hasPending = isMatchScanner ? openMask !== 0 : openCode !== -1;
    if (hasPending) {
      let anyWon = false;
      let batchProfit = 0;
      let batchWins = 0;
      let batchLosses = 0;

      if (isMatchScanner) {
        for (let b = 0; b <= 9; b++) {
          if ((openMask & (1 << b)) === 0) continue;
          const wonB = digit === b;
          const pB = wonB ? round2(openStake * ratioByCode[30 + b]) : round2(-openStake);
          if (wonB) {
            anyWon = true;
            batchWins += 1;
          } else {
            batchLosses += 1;
          }
          batchProfit = round2(batchProfit + pB);
        }
      } else {
        const wonSingle = didEncodedWin(openCode, digit);
        anyWon = wonSingle;
        batchWins = wonSingle ? 1 : 0;
        batchLosses = wonSingle ? 0 : 1;
        batchProfit = wonSingle ? round2(openStake * openRatio) : round2(-openStake);
      }

      if (openIsVirtual) {
        virtualWins += batchWins;
        virtualLosses += batchLosses;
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
            lastHunterCode = -1;
            lastHunterMask = 0;
          } else {
            if (!isHunterActive) {
              isHunterActive = true;
              if (isMatchScanner) {
                lastHunterMask = openMask;
              } else {
                lastHunterCode = openCode;
              }
            }
            hunterStrikeCount += 1;
            if (config.isHunterCountEnabled && hunterLimit > 0 && hunterStrikeCount >= hunterLimit) {
              hunterPausedThisTick = true;
              isHunterActive = false;
              hunterStrikeCount = 0;
              lastHunterCode = -1;
              lastHunterMask = 0;
            }
          }
        }
      } else {
        if (openStake > maxStake) maxStake = openStake;
        if (openStake > fullPackPeakStake) fullPackPeakStake = openStake;

        wins += batchWins;
        losses += batchLosses;

        if (anyWon) {
          currentLossStreak = 0;
          currentStreakLossAmount = 0;
          martingaleLevel = 0;
          autoMtgAccumLoss = 0;
          consecutiveRealLosses = 0;
          if (config.isLossHookEnabled) {
            isHuntingInReal = false;
            consecutiveVirtualLosses = 0;
          }
        } else {
          const lossAmt = Math.abs(batchProfit);
          currentLossStreak += 1;
          autoMtgAccumLoss += lossAmt;
          currentStreakLossAmount = round2(currentStreakLossAmount + lossAmt);

          if (currentLossStreak > maxConsecutiveLosses) {
            maxConsecutiveLosses = currentLossStreak;
            maxConsecutiveLossAmount = currentStreakLossAmount;
          } else if (currentLossStreak === maxConsecutiveLosses) {
            maxConsecutiveLossAmount = Math.max(maxConsecutiveLossAmount, currentStreakLossAmount);
          }
          if (currentLossStreak > fullPackPeakConsec) {
            fullPackPeakConsec = currentLossStreak;
          }

          martingaleLevel += 1;
          if (martingaleLevel > peakMartingaleLevel) {
            peakMartingaleLevel = martingaleLevel;
          }

          const enforceConsecLimit = (constraints.maxLimitMode ?? 'consecutive') === 'consecutive';
          if (
            !primarySnapshotCaptured &&
            enforceConsecLimit &&
            constraints.maxMartingaleAllowed > 0 &&
            maxConsecutiveLosses > constraints.maxMartingaleAllowed
          ) {
            capturePrimary('running', false);
            return primaryOut!;
          }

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
        if (netPnl > peakPnl) peakPnl = netPnl;
        const dd = round2(peakPnl - netPnl);
        if (dd > maxDrawdown) maxDrawdown = dd;

        // Track intraday (local calendar day) peak-to-trough drawdown across the trade's entry day
        if (openDayKey !== curDayKey) {
          curDayKey = openDayKey;
          dayPnl = 0;
          dayPeakPnl = 0;
        }
        dayPnl = round2(dayPnl + batchProfit);
        if (dayPnl > dayPeakPnl) dayPeakPnl = dayPnl;
        const dayDd = round2(dayPeakPnl - dayPnl);
        if (dayDd > maxDailyDrawdown) maxDailyDrawdown = dayDd;
        if (dayDd > fullPackMaxDailyDrawdown) fullPackMaxDailyDrawdown = dayDd;
        if (dailyDdLimit > 0 && dayDd >= dailyDdLimit) {
          if (!primarySnapshotCaptured) {
            capturePrimary('running', false, false, true);
            return primaryOut!;
          }
          fullPackSlHits += 1;
          fullPackNetPnl = round2(fullPackNetPnl + netPnl);
          break;
        }

        if (effectiveRecoveryMode === 'ratio_recovery') {
          ratioRecoveryState = stepRatioRecoveryState(ratioRecoveryState, {
            won: anyWon,
            stake: openStake,
            profit: batchProfit,
            consecutivesToSwitch: ratioSwitch,
            stepRecovery: ratioStep,
          });
          if (ratioRecoveryState.mode === 0 && ratioRecoveryState.defaultStageLoss === 0) {
            martingaleLevel = 0;
          }
        }

        // Fresh-cycle reset or stop when Max Consecutive limit is reached
        const activeMaxMode = config.maxLimitMode ?? 'consecutive';
        let hitMaxMtgReset = false;
        if (
          activeMaxMode === 'consecutive' &&
          !anyWon &&
          config.maxMartingale > 0 &&
          martingaleLevel >= config.maxMartingale
        ) {
          if (config.maxMartingaleAction === 'stop') {
            if (!primarySnapshotCaptured) {
              capturePrimary('stopped_max_mtg', false);
              return primaryOut!;
            }
            fullPackSlHits += 1;
            fullPackNetPnl = round2(fullPackNetPnl + netPnl);
            break;
          }
          hitMaxMtgReset = true;
          resetCount += 1;
          martingaleLevel = 0;
          autoMtgAccumLoss = 0;
          currentLossStreak = 0;
          currentStreakLossAmount = 0;
          ratioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
          isHunterActive = false;
          hunterStrikeCount = 0;
          lastHunterCode = -1;
          lastHunterMask = 0;
          hunterPausedThisTick = true;
          isVirtualShifted = false;
          consecutiveRealLosses = 0;
          isHuntingInReal = false;
          consecutiveVirtualLosses = 0;
        }

        if (!hitMaxMtgReset && config.isHunterEnabled) {
          if (anyWon) {
            isHunterActive = false;
            hunterStrikeCount = 0;
            lastHunterCode = -1;
            lastHunterMask = 0;
          } else {
            if (!isHunterActive) {
              isHunterActive = true;
              if (isMatchScanner) {
                lastHunterMask = openMask;
              } else {
                lastHunterCode = openCode;
              }
            }
            hunterStrikeCount += 1;
            if (config.isHunterCountEnabled && hunterLimit > 0 && hunterStrikeCount >= hunterLimit) {
              hunterPausedThisTick = true;
              isHunterActive = false;
              hunterStrikeCount = 0;
              lastHunterCode = -1;
              lastHunterMask = 0;
            }
          }
        }

        if (balance <= 0) {
          if (!primarySnapshotCaptured) {
            capturePrimary('stopped_sl', true, true);
            return primaryOut!;
          }
          fullPackSlHits += 1;
          fullPackNetPnl = round2(fullPackNetPnl + netPnl);
          break;
        }

        if (tpTarget > 0 && netPnl >= tpTarget) {
          fullPackSessionsPassed += 1;
          fullPackNetPnl = round2(fullPackNetPnl + netPnl);
          capturePrimary('stopped_tp', false);
          // Reset session metrics to stress-test remaining ticks in the pack
          balance = startupCapital;
          netPnl = 0;
          peakPnl = 0;
          martingaleLevel = 0;
          autoMtgAccumLoss = 0;
          currentLossStreak = 0;
          currentStreakLossAmount = 0;
          consecutiveRealLosses = 0;
          isVirtualShifted = false;
          isHunterActive = false;
          hunterStrikeCount = 0;
          lastHunterCode = -1;
          lastHunterMask = 0;
          isHuntingInReal = false;
          consecutiveVirtualLosses = 0;
          ratioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
        } else if (slLimit > 0 && netPnl <= -slLimit) {
          fullPackSlHits += 1;
          fullPackNetPnl = round2(fullPackNetPnl + netPnl);
          if (!primarySnapshotCaptured) {
            capturePrimary('stopped_sl', true);
            return primaryOut!;
          }
          balance = startupCapital;
          netPnl = 0;
          peakPnl = 0;
          martingaleLevel = 0;
          autoMtgAccumLoss = 0;
          currentLossStreak = 0;
          currentStreakLossAmount = 0;
          consecutiveRealLosses = 0;
          isVirtualShifted = false;
          isHunterActive = false;
          hunterStrikeCount = 0;
          lastHunterCode = -1;
          lastHunterMask = 0;
          isHuntingInReal = false;
          consecutiveVirtualLosses = 0;
          ratioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
        }
      }
      openCode = -1;
      openMask = 0;
    }

    const nextCursor = idx + 1;
    if (!hunterPausedThisTick && nextCursor < totalTicks) {
      const useVirtualHook = config.isLossHookEnabled && !isHuntingInReal;
      const useVirtualShift =
        !config.isLossHookEnabled &&
        config.isVirtualShiftsEnabled &&
        isVirtualShifted;
      const nextTradeIsVirtual = useVirtualHook || useVirtualShift;
      const hunterKickstarted =
        config.isHunterEnabled && isHunterActive && (!nextTradeIsVirtual || useVirtualHook);

      let chosenCode = -1;
      let chosenMask = 0;
      let targetCount = 1;

      if (isMatchScanner) {
        if (hunterKickstarted) {
          chosenMask = lastHunterMask;
        } else {
          chosenMask = matchReadyMasks[idx];
        }
        if (chosenMask !== 0) {
          targetCount = 0;
          for (let b = 0; b <= 9; b++) {
            if ((chosenMask & (1 << b)) !== 0) {
              if (chosenCode === -1) chosenCode = 30 + b;
              targetCount += 1;
            }
          }
        }
      } else {
        const rawCode = signalCodes[idx];
        if (isAiTrade) {
          if (hunterKickstarted) {
            aiLastSignalCode = rawCode;
            chosenCode = lastHunterCode;
          } else if (rawCode === -1) {
            aiLastSignalCode = -1;
          } else if (aiLastSignalCode !== rawCode) {
            aiLastSignalCode = rawCode;
            chosenCode = rawCode;
          }
        } else {
          chosenCode = hunterKickstarted ? lastHunterCode : rawCode;
        }
      }

      if (isMatchScanner ? chosenMask !== 0 : chosenCode !== -1) {
        const ratio = ratioByCode[chosenCode] || 0.95;
        let nextStake = baseStake;

        if (!nextTradeIsVirtual) {
          if (effectiveRecoveryMode === 'ratio_recovery') {
            nextStake = getRatioRecoveryNextStake(ratioRecoveryState, baseStake, ratio);
          } else if (martingaleLevel > 0) {
            if (effectiveRecoveryMode === 'auto_martingale') {
              // Exact parity with getAutoMartingaleNextStake / calcRecoveryStake in backtest-engine.ts
              nextStake = autoMtgAccumLoss > 0.005 ? calcRecoveryStake(autoMtgAccumLoss, ratio) : baseStake;
            } else {
              nextStake = round2(baseStake * Math.pow(mtgMult, martingaleLevel));
            }
          }
        }

        let tradeIsHunter = hunterKickstarted;
        const stakeLimit = Number(config.maxStakeLimit) || 0;
        if (
          !nextTradeIsVirtual &&
          (config.maxLimitMode ?? 'consecutive') === 'stake' &&
          stakeLimit > 0 &&
          nextStake > stakeLimit &&
          nextStake > baseStake
        ) {
          if (config.maxMartingaleAction === 'stop') {
            if (!primarySnapshotCaptured) {
              capturePrimary('stopped_max_mtg', false);
              return primaryOut!;
            }
            fullPackSlHits += 1;
            fullPackNetPnl = round2(fullPackNetPnl + netPnl);
            break;
          }
          resetCount += 1;
          martingaleLevel = 0;
          autoMtgAccumLoss = 0;
          currentLossStreak = 0;
          currentStreakLossAmount = 0;
          ratioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
          isHunterActive = false;
          hunterStrikeCount = 0;
          lastHunterCode = -1;
          lastHunterMask = 0;
          isVirtualShifted = false;
          consecutiveRealLosses = 0;
          isHuntingInReal = false;
          consecutiveVirtualLosses = 0;
          nextStake = baseStake;
          tradeIsHunter = false;
        }

        const enforceStakeLimit = (constraints.maxLimitMode ?? 'consecutive') === 'stake';
        if (!primarySnapshotCaptured && !nextTradeIsVirtual) {
          if (
            enforceStakeLimit &&
            constraints.maxStakeAllowed > 0 &&
            nextStake > constraints.maxStakeAllowed
          ) {
            maxStake = Math.max(maxStake, nextStake);
            capturePrimary('running', false);
            return primaryOut!;
          }
          if (nextStake * targetCount > balance) {
            maxStake = Math.max(maxStake, nextStake);
            capturePrimary('stopped_sl', true, true);
            return primaryOut!;
          }
        }

        if (isMatchScanner) {
          if ((!nextTradeIsVirtual || useVirtualHook) && !isHunterActive) {
            lastHunterMask = chosenMask;
          }
          openMask = chosenMask;
        } else {
          if ((!nextTradeIsVirtual || useVirtualHook) && !isHunterActive) {
            lastHunterCode = chosenCode;
          }
          openCode = chosenCode;
        }
        openStake = nextStake;
        openRatio = ratio;
        openDayKey = dayKeys[idx];
        openIsVirtual = nextTradeIsVirtual;
        openIsHunter = tradeIsHunter;
      }
    } else if (hunterPausedThisTick && isAiTrade) {
      aiLastSignalCode = signalCodes[idx];
    }
  }

  if (!primarySnapshotCaptured) {
    fullPackNetPnl = round2(fullPackNetPnl + netPnl);
    capturePrimary('completed', false);
  } else {
    fullPackNetPnl = round2(fullPackNetPnl + netPnl);
  }

  const finalPrimary = primaryOut!;
  return {
    ...finalPrimary,
    fullPackSessionsPassed,
    fullPackSlHits,
    fullPackNetPnl,
    fullPackPeakConsec,
    fullPackPeakStake,
    fullPackMaxDailyDrawdown,
  };
}

interface SignalPreset {
  label: string;
  patch: Partial<BacktestConfig>;
  signalCodes: Int8Array;
  matchReadyMasks?: Uint16Array;
  matchFallbackMasks?: Uint16Array;
}

interface RiskProfile {
  mode: BacktestRecoveryMode;
  label: string;
  patch: Partial<BacktestConfig>;
}

function buildMultiplierRange(
  strategy: BacktestStrategyId,
  constraints: OptimizationConstraints,
  defaultMin: number,
  defaultMax: number
): number[] {
  const minRaw = Number(constraints.stdMultMin);
  const maxRaw = Number(constraints.stdMultMax);
  const min = Number.isFinite(minRaw) && minRaw >= 1 ? Math.round(minRaw * 10) / 10 : defaultMin;
  const maxCandidate = Number.isFinite(maxRaw) && maxRaw >= 1 ? Math.round(maxRaw * 10) / 10 : defaultMax;
  const max = Math.max(min, Math.min(5.0, maxCandidate));
  const out: number[] = [];
  for (let m10 = Math.round(min * 10); m10 <= Math.round(max * 10); m10++) {
    out.push(m10 / 10);
  }
  // Ensure we don't drop the strategy's natural starting point if list is empty
  if (out.length === 0) out.push(strategy === 'digit_match' ? 1.2 : 1.8);
  return out;
}

function buildProtectionAxes(depth: OptimizerScanDepth): Array<{ label: string; patch: Partial<BacktestConfig> }> {
  const maxHook = depth === 'exhaustive' ? 4 : 3;
  const maxShift = depth === 'exhaustive' ? 4 : 3;
  const out: Array<{ label: string; patch: Partial<BacktestConfig> }> = [
    { label: 'Direct', patch: { isLossHookEnabled: false, isVirtualShiftsEnabled: false } },
  ];
  for (let h = 1; h <= maxHook; h++) {
    out.push({
      label: `Virt Hook(${h})`,
      patch: { isLossHookEnabled: true, lossHookThreshold: h, isVirtualShiftsEnabled: false },
    });
  }
  for (let s = 1; s <= maxShift; s++) {
    out.push({
      label: `Virt Shift(${s})`,
      patch: {
        isLossHookEnabled: false,
        isVirtualShiftsEnabled: true,
        virtualShiftsThreshold: s,
      },
    });
  }
  return out;
}

function buildHunterAxes(
  isMatch: boolean,
  constraints: OptimizationConstraints,
  depth: OptimizerScanDepth
): Array<{ label: string; patch: Partial<BacktestConfig> }> {
  const hunterCap = Math.min(
    depth === 'exhaustive' ? 4 : 5,
    Math.max(2, constraints.maxMartingaleAllowed || 3)
  );
  const out: Array<{ label: string; patch: Partial<BacktestConfig> }> = [];
  if (!isMatch) {
    out.push({ label: 'No Hunter', patch: { isHunterEnabled: false } });
  }
  for (let lim = 1; lim <= hunterCap; lim++) {
    out.push({
      label: `Hunter(${lim})`,
      patch: { isHunterEnabled: true, isHunterCountEnabled: true, hunterCountLimit: lim },
    });
  }
  out.push({
    label: 'Hunter(On)',
    patch: { isHunterEnabled: true, isHunterCountEnabled: false },
  });
  return out;
}

function buildCoreRiskProfiles(
  strategy: BacktestStrategyId,
  constraints: OptimizationConstraints
): RiskProfile[] {
  const isMatch = strategy === 'digit_match';
  const hunterLimit = Math.min(3, Math.max(1, constraints.maxMartingaleAllowed || 3));
  const mults = buildMultiplierRange(
    strategy,
    constraints,
    isMatch ? 1.0 : 1.5,
    isMatch ? 2.4 : 2.5
  );

  // Pick a broad representative slice for Stage 1 (always includes min, max, 1.8, 1.9, 2.0, 2.1 when in range)
  const coreMultSet = new Set<number>();
  if (mults.length <= 7) {
    mults.forEach((m) => coreMultSet.add(m));
  } else {
    const step = Math.max(1, Math.floor((mults.length - 1) / 5));
    for (let i = 0; i < mults.length; i += step) coreMultSet.add(mults[i]);
    coreMultSet.add(mults[mults.length - 1]);
    for (const anchor of isMatch ? [1.1, 1.2, 1.5, 1.8, 2.0] : [1.8, 1.9, 2.0, 2.1]) {
      if (anchor >= mults[0] && anchor <= mults[mults.length - 1]) coreMultSet.add(anchor);
    }
  }
  const coreMults = Array.from(coreMultSet).sort((a, b) => a - b);

  const coreProtections: Array<{ label: string; patch: Partial<BacktestConfig> }> = [
    { label: 'Direct', patch: { isLossHookEnabled: false, isVirtualShiftsEnabled: false } },
    { label: 'Virt Hook(1)', patch: { isLossHookEnabled: true, lossHookThreshold: 1, isVirtualShiftsEnabled: false } },
    { label: 'Virt Hook(2)', patch: { isLossHookEnabled: true, lossHookThreshold: 2, isVirtualShiftsEnabled: false } },
    { label: 'Virt Hook(3)', patch: { isLossHookEnabled: true, lossHookThreshold: 3, isVirtualShiftsEnabled: false } },
    { label: 'Virt Shift(1)', patch: { isLossHookEnabled: false, isVirtualShiftsEnabled: true, virtualShiftsThreshold: 1 } },
    { label: 'Virt Shift(2)', patch: { isLossHookEnabled: false, isVirtualShiftsEnabled: true, virtualShiftsThreshold: 2 } },
    { label: 'Virt Shift(3)', patch: { isLossHookEnabled: false, isVirtualShiftsEnabled: true, virtualShiftsThreshold: 3 } },
  ];

  const coreHunters: Array<{ label: string; patch: Partial<BacktestConfig> }> = isMatch
    ? [
        { label: 'Hunter(On)', patch: { isHunterEnabled: true, isHunterCountEnabled: false } },
        { label: `Hunter(${hunterLimit})`, patch: { isHunterEnabled: true, isHunterCountEnabled: true, hunterCountLimit: hunterLimit } },
      ]
    : [
        { label: 'No Hunter', patch: { isHunterEnabled: false } },
        { label: `Hunter(${hunterLimit})`, patch: { isHunterEnabled: true, isHunterCountEnabled: true, hunterCountLimit: hunterLimit } },
      ];

  const profiles: RiskProfile[] = [];

  // Digit Match uses Standard Martingale (multiplier sweep) + Hunter Protocol ONLY
  if (isMatch) {
    for (const m of coreMults) {
      for (const p of coreProtections) {
        for (const h of coreHunters) {
          profiles.push({
            mode: 'standard',
            label: `Std ${m.toFixed(1)}x · ${p.label} · ${h.label}`,
            patch: {
              recoveryMode: 'standard',
              martingaleMultiplier: m,
              ...p.patch,
              ...h.patch,
            },
          });
        }
      }
    }
    return profiles;
  }

  // 1. Standard Martingale core sweep (multipliers x protections x hunter)
  for (const m of coreMults) {
    for (const p of coreProtections) {
      for (const h of coreHunters) {
        profiles.push({
          mode: 'standard',
          label: `Std ${m.toFixed(1)}x · ${p.label}${h.patch.isHunterEnabled ? ` · ${h.label}` : ''}`,
          patch: {
            recoveryMode: 'standard',
            martingaleMultiplier: m,
            ...p.patch,
            ...h.patch,
          },
        });
      }
    }
  }

  // 2. Auto Martingale core sweep (all protections x hunter)
  for (const p of coreProtections) {
    for (const h of coreHunters) {
      profiles.push({
        mode: 'auto_martingale',
        label: `Auto MTG · ${p.label}${h.patch.isHunterEnabled ? ` · ${h.label}` : ''}`,
        patch: {
          recoveryMode: 'auto_martingale',
          ...p.patch,
          ...h.patch,
        },
      });
    }
  }

  // 3. Ratio Recovery core sweep (balanced switch/step pairs x protections x hunter)
  const coreRatios: Array<[number, number]> = [
    [2, 2],
    [2, 3],
    [3, 2],
    [3, 3],
    [3, 4],
    [4, 3],
  ];
  for (const [countSw, stepRec] of coreRatios) {
    for (const p of coreProtections) {
      for (const h of coreHunters) {
        profiles.push({
          mode: 'ratio_recovery',
          label: `Ratio ${countSw}/${stepRec} · ${p.label}${h.patch.isHunterEnabled ? ` · ${h.label}` : ''}`,
          patch: {
            recoveryMode: 'ratio_recovery',
            ratioConsecutivesToSwitch: countSw,
            ratioStepRecovery: stepRec,
            ...p.patch,
            ...h.patch,
          },
        });
      }
    }
  }

  return profiles;
}

function buildFineRiskProfilesForMode(
  mode: BacktestRecoveryMode,
  strategy: BacktestStrategyId,
  constraints: OptimizationConstraints,
  depth: OptimizerScanDepth = 'balanced'
): RiskProfile[] {
  const isMatch = strategy === 'digit_match';

  // Digit Match uses Standard Martingale + Hunter Protocol only
  if (isMatch && mode !== 'standard') {
    return [];
  }

  const mults = buildMultiplierRange(
    strategy,
    constraints,
    isMatch ? 1.0 : 1.5,
    isMatch ? 2.4 : 2.5
  );

  const protections = buildProtectionAxes(depth);
  const hunters = buildHunterAxes(isMatch, constraints, depth);

  const modeVariants: Array<{ label: string; patch: Partial<BacktestConfig> }> =
    mode === 'auto_martingale'
      ? [{ label: 'Auto MTG', patch: { recoveryMode: 'auto_martingale' } }]
      : mode === 'standard'
      ? mults.map((m) => ({
          label: `Std ${m.toFixed(1)}x`,
          patch: { recoveryMode: 'standard', martingaleMultiplier: m },
        }))
      : (() => {
          const out: Array<{ label: string; patch: Partial<BacktestConfig> }> = [];
          const maxSw = depth === 'exhaustive' ? 4 : 5;
          const maxSt = depth === 'exhaustive' ? 4 : 5;
          for (let sw = 1; sw <= maxSw; sw++) {
            for (let st = 1; st <= maxSt; st++) {
              out.push({
                label: `Ratio ${sw}/${st}`,
                patch: {
                  recoveryMode: 'ratio_recovery',
                  ratioConsecutivesToSwitch: sw,
                  ratioStepRecovery: st,
                },
              });
            }
          }
          return out;
        })();

  const out: RiskProfile[] = [];
  for (const r of modeVariants) {
    for (const p of protections) {
      for (const h of hunters) {
        out.push({
          mode,
          label: `${r.label} · ${p.label}${h.patch.isHunterEnabled ? ` · ${h.label}` : ''}`,
          patch: { ...r.patch, ...p.patch, ...h.patch },
        });
      }
    }
  }
  return out;
}

function buildExhaustiveRiskProfiles(
  strategy: BacktestStrategyId,
  constraints: OptimizationConstraints,
  modes: BacktestRecoveryMode[]
): RiskProfile[] {
  const out: RiskProfile[] = [];
  for (const mode of modes) {
    out.push(...buildFineRiskProfilesForMode(mode, strategy, constraints, 'exhaustive'));
  }
  return out;
}

function scoreCandidate(evalOut: FastEvalOutput, constraints: OptimizationConstraints): number {
  const totalTrades = evalOut.wins + evalOut.losses;
  const winRate = totalTrades > 0 ? (evalOut.wins / totalTrades) * 100 : 0;

  const slPenalty = evalOut.fullPackSlHits * 10000;
  const returnsScore =
    constraints.takeProfit > 0
      ? evalOut.fullPackSessionsPassed * 25 + Math.max(0, evalOut.fullPackNetPnl) * 2 + evalOut.netPnl
      : evalOut.netPnl * 4;
  const drawdownPenalty = evalOut.maxDrawdown * 1.4;
  const streakPenalty = evalOut.maxConsecutiveLosses * 12;
  const stakePenalty = evalOut.maxStake * 0.6;
  const winRateBonus = winRate * 0.4;

  return returnsScore + winRateBonus - slPenalty - drawdownPenalty - streakPenalty - stakePenalty;
}

function formatConfigSummary(cfg: BacktestConfig): string {
  const parts: string[] = [];
  if (cfg.strategy === 'ai_trade') {
    parts.push(
      cfg.aiScannerMode === 'even_odd'
        ? `Even/Odd · Win ${cfg.aiTickSample} · Miss ${cfg.aiMissingDigitsCount}`
        : `O${cfg.barrier}/U${cfg.underBarrier} · Win ${cfg.aiTickSample} · Miss ${cfg.aiMissingDigitsCount}`
    );
  } else if (cfg.strategy === 'dex_even_odd') {
    parts.push(`Win ${cfg.dexTickCount} · Len ${cfg.dexPatternMinLen}-${cfg.dexPatternMaxLen}`);
  } else if (cfg.strategy === 'dex_over_under') {
    parts.push(
      `Barrier O${cfg.barrier}/U${9 - cfg.barrier} · Win ${cfg.dexTickCount} · Len ${cfg.dexPatternMinLen}-${cfg.dexPatternMaxLen}`
    );
  } else if (cfg.strategy === 'continuity') {
    parts.push(`Streak ${cfg.streakTarget}`);
  } else if (cfg.strategy === 'over_under_dominance') {
    parts.push(`Dom O${cfg.barrier}/U${cfg.underBarrier}`);
  } else if (cfg.strategy === 'digit_match') {
    if ((cfg.matchStrategy ?? 'scanner') === 'scanner') {
      parts.push(
        `Scanner · Digits ${cfg.matchDigitsToAnalyze ?? 1} · Sample ${cfg.matchTickSample ?? 30}`
      );
    } else {
      parts.push(`Match Digit ${cfg.matchDigit}`);
    }
  }

  parts.push(
    cfg.recoveryMode === 'auto_martingale'
      ? 'Auto MTG'
      : cfg.recoveryMode === 'ratio_recovery'
      ? `Ratio ${cfg.ratioConsecutivesToSwitch}/${cfg.ratioStepRecovery}`
      : `Std ${cfg.martingaleMultiplier}x`
  );

  if (cfg.isLossHookEnabled) parts.push(`Virt Hook(${cfg.lossHookThreshold})`);
  else if (cfg.isVirtualShiftsEnabled) parts.push(`Virt Shift(${cfg.virtualShiftsThreshold})`);

  if (cfg.isHunterEnabled) {
    parts.push(cfg.isHunterCountEnabled ? `Hunter(${cfg.hunterCountLimit})` : 'Hunter');
  }

  if ((cfg.maxLimitMode ?? 'consecutive') === 'stake') {
    if ((cfg.maxStakeLimit ?? 0) > 0 && cfg.maxMartingaleAction === 'reset') {
      parts.push(`Reset@$${(cfg.maxStakeLimit ?? 0).toFixed(2)}`);
    }
  } else if (cfg.maxMartingale > 0 && cfg.maxMartingaleAction === 'reset') {
    parts.push(`Reset@${cfg.maxMartingale}`);
  }

  return parts.join(' · ');
}

function outcomeSignature(st: {
  netPnl: number;
  wins: number;
  losses: number;
  maxStake: number;
  maxConsecutiveLosses: number;
  resetCount?: number;
}): string {
  return `${st.netPnl.toFixed(2)}|${st.wins}|${st.losses}|${st.maxStake.toFixed(2)}|${st.maxConsecutiveLosses}|${st.resetCount ?? 0}`;
}

/**
 * Exhaustive multi-mode strategy optimizer for Backtest mode.
 * Steps +1 through strategy parameter ranges (Analysis Window, Missing Digit target, etc.),
 * tests ALL 3 Recovery Modes (Standard Martingale, Auto Martingale, Ratio Recovery)
 * alongside Virtual Hook, Virtual Shifts, and Hunter Protocol, discards any run that hits
 * Stop Loss, exceeds Max Consecutive Losses, exceeds Max Stake, or exceeds Startup Capital,
 * and returns distinct exact-verified results ranked with the best per Recovery Mode highlighted.
 */
export async function optimizeBacktestStrategyAsync(params: {
  pack: BacktestTickPack;
  baseConfig: BacktestConfig;
  constraints: OptimizationConstraints;
  payoutRatioResolver: (contractType: string, barrier?: number) => number;
  onProgress?: (progress: OptimizationProgress) => void;
  shouldCancel?: () => boolean;
}): Promise<OptimizationSummary> {
  const { pack, baseConfig, constraints, payoutRatioResolver, onProgress, shouldCancel } = params;
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const totalTicks = pack.tickCount;

  const stats: OptimizationRejectionStats = {
    tested: 0,
    passed: 0,
    passedWithReset: 0,
    passedWithoutReset: 0,
    discardedNoTrades: 0,
    discardedMaxMartingale: 0,
    discardedStopLoss: 0,
    discardedMaxStake: 0,
    discardedNegativePnl: 0,
    discardedProfitRange: 0,
    discardedMaxDailyDrawdown: 0,
    discardedFullPackSl: 0,
  };

  const limitMode: 'consecutive' | 'stake' = constraints.maxLimitMode ?? 'consecutive';
  const resetMode: OptimizerResetMode = constraints.resetMode ?? 'both';
  const resetVariants: Array<{
    maxLimitMode: 'consecutive' | 'stake';
    maxMartingale: number;
    maxStakeLimit: number;
    maxMartingaleAction: 'reset';
    badge: string;
  }> =
    limitMode === 'stake'
      ? resetMode === 'reset'
        ? [
            {
              maxLimitMode: 'stake',
              maxMartingale: 0,
              maxStakeLimit: constraints.maxStakeAllowed,
              maxMartingaleAction: 'reset',
              badge: constraints.maxStakeAllowed > 0 ? ` · Reset@$${constraints.maxStakeAllowed}` : '',
            },
          ]
        : resetMode === 'off'
        ? [
            {
              maxLimitMode: 'stake',
              maxMartingale: 0,
              maxStakeLimit: 0,
              maxMartingaleAction: 'reset',
              badge: '',
            },
          ]
        : [
            {
              maxLimitMode: 'stake',
              maxMartingale: 0,
              maxStakeLimit: 0,
              maxMartingaleAction: 'reset',
              badge: '',
            },
            ...(constraints.maxStakeAllowed > 0
              ? [
                  {
                    maxLimitMode: 'stake' as const,
                    maxMartingale: 0,
                    maxStakeLimit: constraints.maxStakeAllowed,
                    maxMartingaleAction: 'reset' as const,
                    badge: ` · Reset@$${constraints.maxStakeAllowed}`,
                  },
                ]
              : []),
          ]
      : resetMode === 'reset'
      ? [
          {
            maxLimitMode: 'consecutive',
            maxMartingale: constraints.maxMartingaleAllowed,
            maxStakeLimit: 0,
            maxMartingaleAction: 'reset',
            badge: constraints.maxMartingaleAllowed > 0 ? ` · Reset@${constraints.maxMartingaleAllowed}` : '',
          },
        ]
      : resetMode === 'off'
      ? [
          {
            maxLimitMode: 'consecutive',
            maxMartingale: 0,
            maxStakeLimit: 0,
            maxMartingaleAction: 'reset',
            badge: '',
          },
        ]
      : [
          {
            maxLimitMode: 'consecutive',
            maxMartingale: 0,
            maxStakeLimit: 0,
            maxMartingaleAction: 'reset',
            badge: '',
          },
          {
            maxLimitMode: 'consecutive',
            maxMartingale: constraints.maxMartingaleAllowed,
            maxStakeLimit: 0,
            maxMartingaleAction: 'reset',
            badge: constraints.maxMartingaleAllowed > 0 ? ` · Reset@${constraints.maxMartingaleAllowed}` : '',
          },
        ];

  const profitMin = Math.max(0, Number(constraints.profitRangeMin) || 0);
  const profitMax = Math.max(0, Number(constraints.profitRangeMax) || 0);
  const hasProfitRange = profitMin > 0 || profitMax > 0;
  const isWithinProfitRange = (pnl: number): boolean => {
    if (profitMin > 0 && pnl < profitMin) return false;
    if (profitMax > 0 && pnl > profitMax) return false;
    return true;
  };

  const modeStats: Record<BacktestRecoveryMode, { tested: number; passed: number }> = {
    standard: { tested: 0, passed: 0 },
    auto_martingale: { tested: 0, passed: 0 },
    ratio_recovery: { tested: 0, passed: 0 },
  };

  const activeModes: BacktestRecoveryMode[] =
    constraints.strategy === 'digit_match'
      ? ['standard']
      : ['standard', 'auto_martingale', 'ratio_recovery'];

  const makeEmptyModeSummaries = (): RecoveryModeBestSummary[] =>
    activeModes.map((m) => ({
      mode: m,
      label: recoveryModeLabel(m),
      tested: modeStats[m].tested,
      passed: modeStats[m].passed,
      bestNetPnl: null,
      bestSummary: null,
    }));

  if (totalTicks < 20) {
    return {
      cancelled: false,
      strategy: constraints.strategy,
      durationMs: 0,
      stats,
      modeSummaries: makeEmptyModeSummaries(),
      results: [],
    };
  }

  const dailyDdLimit = Math.max(0, Number(constraints.maxDailyDrawdown) || 0);

  // Precompute digits and local calendar day keys once (matching computeDailyProfitBreakdown)
  const digits = new Uint8Array(totalTicks);
  const dayKeys = new Int32Array(totalTicks);
  for (let i = 0; i < totalTicks; i++) {
    const d = getDigit(pack.quotes[i], pack.symbol);
    digits[i] = d >= 0 && d <= 9 ? d : 0;
    dayKeys[i] = toLocalDayKey(pack.epochs[i]);
  }

  // Precompute payout ratio lookup table indexed by encoded signal
  const ratioByCode = new Float64Array(40);
  ratioByCode[0] = payoutRatioResolver('even');
  ratioByCode[1] = payoutRatioResolver('odd');
  for (let b = 0; b <= 8; b++) ratioByCode[10 + b] = payoutRatioResolver('over', b);
  for (let b = 1; b <= 9; b++) ratioByCode[20 + b] = payoutRatioResolver('under', b);
  for (let d = 0; d <= 9; d++) ratioByCode[30 + d] = payoutRatioResolver('match', d);

  const yieldToUi = async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };

  const signalPresets: SignalPreset[] = [];
  const strategy = constraints.strategy;

  onProgress?.({
    phase: 'signals',
    label: 'Scanning full parameter range (+1 steps)...',
    testedCount: 0,
    totalCount: 1,
    percent: 2,
    passedCount: 0,
    bestNetPnl: null,
  });
  await yieldToUi();
  if (shouldCancel?.()) {
    return {
      cancelled: true,
      strategy,
      durationMs: 0,
      stats,
      modeSummaries: makeEmptyModeSummaries(),
      results: [],
    };
  }

  const scanDepth: OptimizerScanDepth = constraints.scanDepth ?? 'balanced';

  if (strategy === 'ai_trade') {
    const aiMode: OptimizerAiMode = constraints.aiScannerMode ?? baseConfig.aiScannerMode ?? 'over_under';
    const overB = Math.max(0, Math.min(8, constraints.aiOverBarrier ?? baseConfig.barrier ?? 4));
    const underB = Math.max(1, Math.min(9, constraints.aiUnderBarrier ?? baseConfig.underBarrier ?? 5));
    const winMin = Math.max(3, Math.min(150, Math.floor(constraints.aiWindowMin ?? 5)));
    const winMax = Math.max(winMin, Math.min(winMin + 80, Math.floor(constraints.aiWindowMax ?? 30)));
    const missMin = Math.max(1, Math.min(8, Math.floor(constraints.aiMissingMin ?? 1)));
    const missMaxRequested = Math.max(missMin, Math.min(9, Math.floor(constraints.aiMissingMax ?? 5)));

    const modesToScan: Array<'over_under' | 'even_odd'> =
      aiMode === 'both' ? ['over_under', 'even_odd'] : [aiMode];

    for (const scanMode of modesToScan) {
      const maxValidMiss =
        scanMode === 'even_odd'
          ? Math.min(5, missMaxRequested)
          : Math.min(Math.max(9 - overB, underB), missMaxRequested);
      const safeMissMax = Math.max(missMin, maxValidMiss);

      for (let win = winMin; win <= winMax; win++) {
        for (let miss = missMin; miss <= safeMissMax; miss++) {
          const signalCodes = buildAiSignalArray({
            digits,
            totalTicks,
            aiScannerMode: scanMode,
            aiTickSample: win,
            aiMissingDigitsCount: miss,
            barrier: overB,
            underBarrier: underB,
          });
          signalPresets.push({
            label:
              scanMode === 'even_odd'
                ? `AI E/O W${win} M${miss}`
                : `AI O${overB}/U${underB} W${win} M${miss}`,
            patch: {
              aiScannerMode: scanMode,
              barrier: overB,
              underBarrier: underB,
              aiTickSample: win,
              aiMissingDigitsCount: miss,
            },
            signalCodes,
          });
        }
      }
    }
  } else if (strategy === 'dex_even_odd') {
    const windows =
      scanDepth === 'exhaustive'
        ? [100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000]
        : [150, 300, 500, 750, 1000, 1500, 2000];
    const lenPairs: Array<[number, number]> =
      scanDepth === 'exhaustive'
        ? [
            [2, 3],
            [2, 4],
            [2, 5],
            [3, 4],
            [3, 5],
            [3, 6],
            [4, 5],
            [4, 6],
          ]
        : [
            [2, 3],
            [2, 4],
            [3, 4],
            [3, 5],
            [4, 6],
          ];
    for (const win of windows) {
      for (const [minLen, maxLen] of lenPairs) {
        signalPresets.push({
          label: `Dex E/O W${win} L${minLen}-${maxLen}`,
          patch: {
            dexTickCount: win,
            dexPatternMinLen: minLen,
            dexPatternMaxLen: maxLen,
          },
          signalCodes: buildDexSignalArray({
            digits,
            totalTicks,
            mode: 'even_odd',
            barrier: baseConfig.barrier,
            windowLen: win,
            minLen,
            maxLen,
          }),
        });
        await yieldToUi();
        if (shouldCancel?.()) {
          return {
            cancelled: true,
            strategy,
            durationMs: 0,
            stats,
            modeSummaries: makeEmptyModeSummaries(),
            results: [],
          };
        }
      }
    }
  } else if (strategy === 'dex_over_under') {
    const barriers =
      constraints.dexOverBarrier !== undefined
        ? [Math.max(0, Math.min(8, constraints.dexOverBarrier))]
        : scanDepth === 'exhaustive'
        ? [0, 1, 2, 3, 4, 5, 6]
        : [1, 2, 3, 4, 5];
    const windows =
      scanDepth === 'exhaustive'
        ? [150, 250, 400, 500, 750, 1000]
        : [250, 500, 1000];
    const lenPairs: Array<[number, number]> =
      scanDepth === 'exhaustive'
        ? [
            [2, 3],
            [2, 4],
            [2, 5],
            [3, 4],
            [3, 5],
            [4, 6],
          ]
        : [
            [2, 3],
            [2, 4],
            [3, 5],
          ];
    for (const b of barriers) {
      for (const win of windows) {
        for (const [minLen, maxLen] of lenPairs) {
          signalPresets.push({
            label: `Dex O${b}/U${9 - b} W${win} L${minLen}-${maxLen}`,
            patch: {
              barrier: b,
              underBarrier: 9 - b,
              dexTickCount: win,
              dexPatternMinLen: minLen,
              dexPatternMaxLen: maxLen,
            },
            signalCodes: buildDexSignalArray({
              digits,
              totalTicks,
              mode: 'over_under',
              barrier: b,
              windowLen: win,
              minLen,
              maxLen,
            }),
          });
          await yieldToUi();
          if (shouldCancel?.()) {
            return {
              cancelled: true,
              strategy,
              durationMs: 0,
              stats,
              modeSummaries: makeEmptyModeSummaries(),
              results: [],
            };
          }
        }
      }
    }
  } else if (strategy === 'continuity') {
    for (let streak = 2; streak <= 10; streak++) {
      signalPresets.push({
        label: `Continuity Streak ${streak}`,
        patch: { streakTarget: streak },
        signalCodes: buildContinuitySignalArray(digits, totalTicks, streak),
      });
    }
  } else if (strategy === 'over_under_dominance') {
    const barriers: Array<[number, number]> = [
      [0, 9],
      [1, 8],
      [2, 7],
      [3, 6],
      [4, 5],
      [5, 4],
      [6, 3],
    ];
    for (const [overB, underB] of barriers) {
      signalPresets.push({
        label: `Dominance O${overB}/U${underB}`,
        patch: { barrier: overB, underBarrier: underB },
        signalCodes: buildDominanceSignalArray(digits, totalTicks, overB, underB),
      });
    }
  } else if (strategy === 'digit_match') {
    const dMin = Math.max(1, Math.min(5, Math.floor(constraints.matchDigitsMin ?? 1)));
    const dMax = Math.max(dMin, Math.min(5, Math.floor(constraints.matchDigitsMax ?? 3)));
    const sMin = Math.max(5, Math.min(500, Math.floor(constraints.matchSampleMin ?? 15)));
    const sMax = Math.max(sMin, Math.min(500, Math.floor(constraints.matchSampleMax ?? 60)));
    const span = sMax - sMin;
    const step = scanDepth === 'exhaustive' || span <= 40 ? 1 : Math.ceil(span / 35);
    const sampleSizes: number[] = [];
    for (let s = sMin; s <= sMax; s += step) sampleSizes.push(s);
    if (sampleSizes[sampleSizes.length - 1] !== sMax) sampleSizes.push(sMax);

    const emptySignals = new Int8Array(totalTicks);
    emptySignals.fill(-1);

    for (let dCount = dMin; dCount <= dMax; dCount++) {
      for (const sSize of sampleSizes) {
        const { readyMasks, fallbackMasks } = buildDigitMatchScannerMasks(
          digits,
          totalTicks,
          sSize,
          dCount
        );
        signalPresets.push({
          label: `Match Scanner D${dCount} S${sSize}`,
          patch: {
            matchStrategy: 'scanner',
            matchDigitsToAnalyze: dCount,
            matchTickSample: sSize,
          },
          signalCodes: emptySignals,
          matchReadyMasks: readyMasks,
          matchFallbackMasks: fallbackMasks,
        });
      }
      await yieldToUi();
      if (shouldCancel?.()) {
        return {
          cancelled: true,
          strategy,
          durationMs: 0,
          stats,
          modeSummaries: makeEmptyModeSummaries(),
          results: [],
        };
      }
    }
  }

  const modes: BacktestRecoveryMode[] = activeModes;
  const isExhaustive = scanDepth === 'exhaustive';
  const coreRisks = isExhaustive ? [] : buildCoreRiskProfiles(strategy, constraints);
  const fineByMode: Record<BacktestRecoveryMode, RiskProfile[]> = {
    standard: isExhaustive ? [] : buildFineRiskProfilesForMode('standard', strategy, constraints, 'balanced'),
    auto_martingale: isExhaustive
      ? []
      : buildFineRiskProfilesForMode('auto_martingale', strategy, constraints, 'balanced'),
    ratio_recovery: isExhaustive
      ? []
      : buildFineRiskProfilesForMode('ratio_recovery', strategy, constraints, 'balanced'),
  };
  const exhaustiveRisks = isExhaustive
    ? buildExhaustiveRiskProfiles(strategy, constraints, modes)
    : [];

  const seenKeys = new Set<string>();
  const configKey = (c: BacktestConfig): string =>
    [
      c.strategy,
      c.recoveryMode,
      c.martingaleMultiplier,
      c.isHunterEnabled,
      c.isHunterCountEnabled,
      c.hunterCountLimit,
      c.isLossHookEnabled,
      c.lossHookThreshold,
      c.isVirtualShiftsEnabled,
      c.virtualShiftsThreshold,
      c.barrier,
      c.underBarrier,
      c.matchDigit,
      c.matchStrategy ?? 'scanner',
      c.matchDigitsToAnalyze ?? 1,
      c.matchTickSample ?? 30,
      c.dexTickCount,
      c.dexPatternMinLen,
      c.dexPatternMaxLen,
      c.streakTarget,
      c.aiScannerMode,
      c.aiTickSample,
      c.aiMissingDigitsCount,
      c.ratioConsecutivesToSwitch,
      c.ratioStepRecovery,
      c.maxLimitMode ?? 'consecutive',
      c.maxMartingale,
      c.maxStakeLimit ?? 0,
      c.maxMartingaleAction,
    ].join('|');

  interface CandidateEntry {
    preset: SignalPreset;
    cfg: BacktestConfig;
    out: FastEvalOutput;
    passedStrict: boolean;
    score: number;
  }

  const validByMode: Record<BacktestRecoveryMode, CandidateEntry[]> = {
    standard: [],
    auto_martingale: [],
    ratio_recovery: [],
  };
  const stage1PresetBestByMode: Record<
    BacktestRecoveryMode,
    Map<string, { preset: SignalPreset; score: number }>
  > = {
    standard: new Map(),
    auto_martingale: new Map(),
    ratio_recovery: new Map(),
  };

  const classifyAndRecord = (
    cfg: BacktestConfig,
    out: FastEvalOutput
  ): { passedPrimary: boolean; passedFullPack: boolean; score: number } => {
    stats.tested += 1;
    modeStats[cfg.recoveryMode].tested += 1;

    if (out.wins + out.losses === 0) {
      stats.discardedNoTrades += 1;
      return { passedPrimary: false, passedFullPack: false, score: -Infinity };
    }
    if (out.hitSl || out.hitCapital) {
      stats.discardedStopLoss += 1;
      return { passedPrimary: false, passedFullPack: false, score: -Infinity };
    }
    if (
      dailyDdLimit > 0 &&
      (out.hitDailyDrawdown || out.maxDailyDrawdown >= dailyDdLimit)
    ) {
      stats.discardedMaxDailyDrawdown += 1;
      return { passedPrimary: false, passedFullPack: false, score: -Infinity };
    }
    if (
      limitMode === 'consecutive' &&
      constraints.maxMartingaleAllowed > 0 &&
      out.maxConsecutiveLosses > constraints.maxMartingaleAllowed
    ) {
      stats.discardedMaxMartingale += 1;
      return { passedPrimary: false, passedFullPack: false, score: -Infinity };
    }
    if (
      limitMode === 'stake' &&
      constraints.maxStakeAllowed > 0 &&
      out.maxStake > constraints.maxStakeAllowed
    ) {
      stats.discardedMaxStake += 1;
      return { passedPrimary: false, passedFullPack: false, score: -Infinity };
    }
    const pnlToCheck = constraints.takeProfit > 0 ? out.fullPackNetPnl : out.netPnl;
    if (pnlToCheck <= 0) {
      stats.discardedNegativePnl += 1;
      return { passedPrimary: false, passedFullPack: false, score: -Infinity };
    }
    if (hasProfitRange && !isWithinProfitRange(pnlToCheck)) {
      stats.discardedProfitRange += 1;
      return { passedPrimary: false, passedFullPack: false, score: -Infinity };
    }

    const fullPackBreach =
      constraints.takeProfit > 0 &&
      (out.fullPackSlHits > 0 ||
        (dailyDdLimit > 0 && out.fullPackMaxDailyDrawdown >= dailyDdLimit) ||
        (limitMode === 'consecutive' &&
          constraints.maxMartingaleAllowed > 0 &&
          out.fullPackPeakConsec > constraints.maxMartingaleAllowed) ||
        (limitMode === 'stake' &&
          constraints.maxStakeAllowed > 0 &&
          out.fullPackPeakStake > constraints.maxStakeAllowed));

    if (fullPackBreach) {
      stats.discardedFullPackSl += 1;
    }

    stats.passed += 1;
    if (out.resetCount > 0) stats.passedWithReset += 1;
    else stats.passedWithoutReset += 1;
    modeStats[cfg.recoveryMode].passed += 1;
    const score = scoreCandidate(out, constraints);
    return { passedPrimary: true, passedFullPack: !fullPackBreach, score };
  };

  const TOP_POOL_PER_MODE = 120;
  const promotePresetCount = 16;

  const pushToPool = (mode: BacktestRecoveryMode, entry: CandidateEntry) => {
    const pool = validByMode[mode];
    pool.push(entry);
    if (pool.length > TOP_POOL_PER_MODE * 2) {
      pool.sort((a, b) => {
        if (a.passedStrict !== b.passedStrict) return a.passedStrict ? -1 : 1;
        return b.score - a.score;
      });
      pool.length = TOP_POOL_PER_MODE;
    }
  };

  const estimatedFineTotal = modes.reduce((acc, m) => acc + fineByMode[m].length, 0);
  const promotedPerMode = Math.min(signalPresets.length, promotePresetCount);
  const exactTotalPermutations = isExhaustive
    ? signalPresets.length * exhaustiveRisks.length * resetVariants.length
    : resetVariants.length * (signalPresets.length * coreRisks.length + promotedPerMode * estimatedFineTotal);

  let lastYieldAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let bestNetSeen: number | null = null;

  if (isExhaustive) {
    // Exhaustive one-at-a-time permutation sweep: ZERO skipping, ZERO truncation.
    // Walks every signal preset (+1 step) x every recovery/multiplier (+0.1)/ratio (+1/+1) x every virtual x every hunter x reset mode.
    for (const preset of signalPresets) {
      for (const risk of exhaustiveRisks) {
        for (const rv of resetVariants) {
          if (shouldCancel?.()) {
            return {
              cancelled: true,
              strategy,
              durationMs: 0,
              stats,
              modeSummaries: makeEmptyModeSummaries(),
              results: [],
            };
          }

          const cfg: BacktestConfig = {
            ...baseConfig,
            strategy,
            initialBalance: constraints.initialBalance,
            stake: constraints.stake,
            takeProfit: constraints.takeProfit,
            stopLoss: constraints.stopLoss,
            maxLimitMode: rv.maxLimitMode,
            maxMartingale: rv.maxMartingale,
            maxStakeLimit: rv.maxStakeLimit,
            maxMartingaleAction: rv.maxMartingaleAction,
            ...preset.patch,
            ...risk.patch,
          };
          const k = configKey(cfg);
          if (seenKeys.has(k)) continue;
          seenKeys.add(k);

          const out = simulateFastOnSignals({
            digits,
            dayKeys,
            signalCodes: preset.signalCodes,
            matchReadyMasks: preset.matchReadyMasks,
            matchFallbackMasks: preset.matchFallbackMasks,
            config: cfg,
            constraints,
            ratioByCode,
          });

          const verdict = classifyAndRecord(cfg, out);
          if (verdict.passedPrimary) {
            pushToPool(cfg.recoveryMode, {
              preset,
              cfg,
              out,
              passedStrict: verdict.passedFullPack,
              score: verdict.score,
            });
            const shownPnl = constraints.takeProfit > 0 ? out.fullPackNetPnl : out.netPnl;
            if (verdict.passedFullPack && (bestNetSeen === null || shownPnl > bestNetSeen)) {
              bestNetSeen = shownPnl;
            }
          }

          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (now - lastYieldAt >= 40) {
            lastYieldAt = now;
            const pct = Math.min(82, Math.max(3, Math.round((stats.tested / Math.max(1, exactTotalPermutations)) * 82)));
            onProgress?.({
              phase: 'risk',
              label: `Exhaustive Permutation · ${recoveryModeLabel(cfg.recoveryMode)}`,
              currentCombo: `${preset.label} · ${risk.label}${rv.badge}`,
              testedCount: stats.tested,
              totalCount: Math.max(stats.tested + 1, exactTotalPermutations),
              percent: pct,
              passedCount: stats.passed,
              bestNetPnl: bestNetSeen,
            });
            await yieldToUi();
          }
        }
      }
    }
  } else {
    // Stage 1: Sweep ALL signal presets (+1 steps, NO truncation) x broad multi-mode Core Risk Grid x Reset Mode
    for (const preset of signalPresets) {
      for (const risk of coreRisks) {
        for (const rv of resetVariants) {
          if (shouldCancel?.()) {
            return {
              cancelled: true,
              strategy,
              durationMs: 0,
              stats,
              modeSummaries: makeEmptyModeSummaries(),
              results: [],
            };
          }

          const cfg: BacktestConfig = {
            ...baseConfig,
            strategy,
            initialBalance: constraints.initialBalance,
            stake: constraints.stake,
            takeProfit: constraints.takeProfit,
            stopLoss: constraints.stopLoss,
            maxLimitMode: rv.maxLimitMode,
            maxMartingale: rv.maxMartingale,
            maxStakeLimit: rv.maxStakeLimit,
            maxMartingaleAction: rv.maxMartingaleAction,
            ...preset.patch,
            ...risk.patch,
          };
          const k = configKey(cfg);
          if (seenKeys.has(k)) continue;
          seenKeys.add(k);

          const out = simulateFastOnSignals({
            digits,
            dayKeys,
            signalCodes: preset.signalCodes,
            matchReadyMasks: preset.matchReadyMasks,
            matchFallbackMasks: preset.matchFallbackMasks,
            config: cfg,
            constraints,
            ratioByCode,
          });

          const verdict = classifyAndRecord(cfg, out);
          const roughScore = verdict.passedPrimary
            ? verdict.score
            : out.wins + out.losses > 0 && !out.hitSl && !out.hitCapital
            ? out.netPnl - Math.max(0, out.maxConsecutiveLosses - constraints.maxMartingaleAllowed) * 30
            : -1e9;

          const bestMap = stage1PresetBestByMode[cfg.recoveryMode];
          const existing = bestMap.get(preset.label);
          if (!existing || roughScore > existing.score) {
            bestMap.set(preset.label, { preset, score: roughScore });
          }

          if (verdict.passedPrimary) {
            pushToPool(cfg.recoveryMode, {
              preset,
              cfg,
              out,
              passedStrict: verdict.passedFullPack,
              score: verdict.score,
            });
            const shownPnl = constraints.takeProfit > 0 ? out.fullPackNetPnl : out.netPnl;
            if (verdict.passedFullPack && (bestNetSeen === null || shownPnl > bestNetSeen)) {
              bestNetSeen = shownPnl;
            }
          }

          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (now - lastYieldAt >= 40) {
            lastYieldAt = now;
            onProgress?.({
              phase: 'signals',
              label: `Stage 1/3 · ${recoveryModeLabel(cfg.recoveryMode)}`,
              currentCombo: `${preset.label} · ${risk.label}${rv.badge}`,
              testedCount: stats.tested,
              totalCount: Math.max(stats.tested + 1, exactTotalPermutations),
              percent: Math.min(48, Math.max(5, Math.round((stats.tested / Math.max(1, exactTotalPermutations)) * 82))),
              passedCount: stats.passed,
              bestNetPnl: bestNetSeen,
            });
            await yieldToUi();
          }
        }
      }
    }

    // Stage 2: Deep +0.1 / +1 Incremental Tuning on top 16 presets per mode across ALL Virtual Hook, Virtual Shift, Hunter & Reset combos
    for (const mode of modes) {
      const topPresets = Array.from(stage1PresetBestByMode[mode].values())
        .sort((a, b) => b.score - a.score)
        .slice(0, promotePresetCount)
        .map((x) => x.preset);

      const fineRisks = fineByMode[mode];
      for (const preset of topPresets) {
        for (const risk of fineRisks) {
          for (const rv of resetVariants) {
            if (shouldCancel?.()) {
              return {
                cancelled: true,
                strategy,
                durationMs: 0,
                stats,
                modeSummaries: makeEmptyModeSummaries(),
                results: [],
              };
            }

            const cfg: BacktestConfig = {
              ...baseConfig,
              strategy,
              initialBalance: constraints.initialBalance,
              stake: constraints.stake,
              takeProfit: constraints.takeProfit,
              stopLoss: constraints.stopLoss,
              maxLimitMode: rv.maxLimitMode,
              maxMartingale: rv.maxMartingale,
              maxStakeLimit: rv.maxStakeLimit,
              maxMartingaleAction: rv.maxMartingaleAction,
              ...preset.patch,
              ...risk.patch,
            };
            const k = configKey(cfg);
            if (seenKeys.has(k)) continue;
            seenKeys.add(k);

            const out = simulateFastOnSignals({
              digits,
              dayKeys,
              signalCodes: preset.signalCodes,
              matchReadyMasks: preset.matchReadyMasks,
              matchFallbackMasks: preset.matchFallbackMasks,
              config: cfg,
              constraints,
              ratioByCode,
            });

            const verdict = classifyAndRecord(cfg, out);
            if (verdict.passedPrimary) {
              pushToPool(mode, {
                preset,
                cfg,
                out,
                passedStrict: verdict.passedFullPack,
                score: verdict.score,
              });
              const shownPnl = constraints.takeProfit > 0 ? out.fullPackNetPnl : out.netPnl;
              if (verdict.passedFullPack && (bestNetSeen === null || shownPnl > bestNetSeen)) {
                bestNetSeen = shownPnl;
              }
            }

            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (now - lastYieldAt >= 40) {
              lastYieldAt = now;
              onProgress?.({
                phase: 'risk',
                label: `Stage 2/3 · Deep +0.1/+1 Sweep (${recoveryModeLabel(mode)})`,
                currentCombo: `${preset.label} · ${risk.label}${rv.badge}`,
                testedCount: stats.tested,
                totalCount: Math.max(stats.tested + 1, exactTotalPermutations),
                percent: Math.min(82, Math.max(48, Math.round((stats.tested / Math.max(1, exactTotalPermutations)) * 82))),
                passedCount: stats.passed,
                bestNetPnl: bestNetSeen,
              });
              await yieldToUi();
            }
          }
        }
      }
    }
  }

  // Pick diverse top candidates: guarantee up to 6 distinct winners per recovery mode, then fill up to 24 overall
  const sortEntries = (arr: CandidateEntry[]) =>
    arr.slice().sort((a, b) => {
      if (a.passedStrict !== b.passedStrict) return a.passedStrict ? -1 : 1;
      if (Math.abs(b.out.netPnl - a.out.netPnl) > 0.01) return b.out.netPnl - a.out.netPnl;
      return b.score - a.score;
    });

  const chosenToVerify: Array<{ entry: CandidateEntry; isModeBest: boolean }> = [];
  const seenFingerprints = new Set<string>();
  const seenOutcomes = new Set<string>();

  const tryPick = (entry: CandidateEntry, isModeBest: boolean): boolean => {
    const fp = formatConfigSummary(entry.cfg);
    const outSig = outcomeSignature(entry.out);
    if (seenFingerprints.has(fp) || seenOutcomes.has(outSig)) return false;
    seenFingerprints.add(fp);
    seenOutcomes.add(outSig);
    chosenToVerify.push({ entry, isModeBest });
    return true;
  };

  // Up to 6 distinct winners per recovery mode first
  for (const mode of modes) {
    const sorted = sortEntries(validByMode[mode]);
    let picked = 0;
    for (const entry of sorted) {
      if (tryPick(entry, picked === 0)) {
        picked++;
        if (picked >= 6) break;
      }
    }
  }

  // Fill up to 24 total with highest-profit / highest-scoring distinct remaining configs across all modes
  const allValidSorted = sortEntries([
    ...validByMode.standard,
    ...validByMode.auto_martingale,
    ...validByMode.ratio_recovery,
  ]);
  for (const entry of allValidSorted) {
    if (chosenToVerify.length >= 24) break;
    tryPick(entry, false);
  }

  // Stage 3: Exact verification via `runFullBacktestAnalysisAsync` for 100% trade-by-trade parity
  const verifiedResults: OptimizedCandidateResult[] = [];
  const finalSeenOutcomes = new Set<string>();

  for (let i = 0; i < chosenToVerify.length; i++) {
    if (shouldCancel?.()) {
      return {
        cancelled: true,
        strategy,
        durationMs: 0,
        stats,
        modeSummaries: makeEmptyModeSummaries(),
        results: [],
      };
    }

    const { entry } = chosenToVerify[i];
    onProgress?.({
      phase: 'verify',
      label: `Stage 3/3 · Verifying #${i + 1}/${chosenToVerify.length} (${formatConfigSummary(entry.cfg)})`,
      testedCount: stats.tested,
      totalCount: stats.tested,
      percent: 84 + Math.round(((i + 1) / Math.max(1, chosenToVerify.length)) * 15),
      passedCount: verifiedResults.length,
      bestNetPnl: bestNetSeen,
    });

    const exact = await runFullBacktestAnalysisAsync({
      pack,
      config: entry.cfg,
      payoutRatioResolver,
      shouldCancel,
    });
    if (exact.cancelled) {
      return {
        cancelled: true,
        strategy,
        durationMs: 0,
        stats,
        modeSummaries: makeEmptyModeSummaries(),
        results: [],
      };
    }

    const st = exact.state;
    const exactBreachedSl = st.status === 'stopped_sl' || st.balance <= 0;
    const exactBreachedMtg =
      limitMode === 'consecutive' &&
      constraints.maxMartingaleAllowed > 0 &&
      st.maxConsecutiveLosses > constraints.maxMartingaleAllowed;
    const exactBreachedStake =
      limitMode === 'stake' &&
      constraints.maxStakeAllowed > 0 &&
      st.maxStake > constraints.maxStakeAllowed;
    const exactPnlToCheck = constraints.takeProfit > 0 ? entry.out.fullPackNetPnl : st.netPnl;
    const exactBreachedProfitRange = hasProfitRange && !isWithinProfitRange(exactPnlToCheck);

    if (
      exactBreachedSl ||
      exactBreachedMtg ||
      exactBreachedStake ||
      exactPnlToCheck <= 0 ||
      exactBreachedProfitRange ||
      st.wins + st.losses === 0
    ) {
      continue;
    }

    const verifiedOutSig = outcomeSignature(st);
    if (finalSeenOutcomes.has(verifiedOutSig)) continue;
    finalSeenOutcomes.add(verifiedOutSig);

    const totalT = st.wins + st.losses;
    const winRate = totalT > 0 ? (st.wins / totalT) * 100 : 0;
    const fullSafe =
      constraints.takeProfit === 0 ||
      (entry.out.fullPackSlHits === 0 &&
        (dailyDdLimit <= 0 || entry.out.fullPackMaxDailyDrawdown < dailyDdLimit) &&
        (limitMode !== 'consecutive' ||
          constraints.maxMartingaleAllowed <= 0 ||
          entry.out.fullPackPeakConsec <= constraints.maxMartingaleAllowed) &&
        (limitMode !== 'stake' ||
          constraints.maxStakeAllowed <= 0 ||
          entry.out.fullPackPeakStake <= constraints.maxStakeAllowed));

    // Compute exact overall & intraday daily drawdown and peak martingale level directly from verified trades ledger,
    // grouping simultaneous contracts that share the same tickIndex into a single round
    let exactRunningPnl = 0;
    let exactPeakPnl = 0;
    let exactMaxDrawdown = 0;
    let exactCurDayKey = -1;
    let exactDayPnl = 0;
    let exactDayPeakPnl = 0;
    let exactMaxDailyDrawdown = 0;
    let exactPeakMtgLevel = 0;
    let exactLossStreak = 0;
    let tIdx = st.trades.length - 1;
    while (tIdx >= 0) {
      const first = st.trades[tIdx];
      if (!first || first.isVirtual || first.status === 'open') {
        tIdx -= 1;
        continue;
      }
      const batchTick = first.tickIndex;
      const batchDayKey = toLocalDayKey(first.epoch);
      let batchAnyWon = false;
      let batchPnl = 0;
      let batchMtg = first.martingaleLevel;
      while (tIdx >= 0) {
        const tr = st.trades[tIdx];
        if (!tr || tr.isVirtual || tr.status === 'open' || tr.tickIndex !== batchTick) break;
        if (tr.martingaleLevel > batchMtg) batchMtg = tr.martingaleLevel;
        if (tr.status === 'won') batchAnyWon = true;
        batchPnl = round2(batchPnl + tr.profit);
        tIdx -= 1;
      }
      if (batchMtg > exactPeakMtgLevel) exactPeakMtgLevel = batchMtg;
      if (!batchAnyWon) {
        exactLossStreak += 1;
        if (exactLossStreak > exactPeakMtgLevel) exactPeakMtgLevel = exactLossStreak;
      } else {
        exactLossStreak = 0;
      }
      exactRunningPnl = round2(exactRunningPnl + batchPnl);
      if (exactRunningPnl > exactPeakPnl) exactPeakPnl = exactRunningPnl;
      const dd = round2(exactPeakPnl - exactRunningPnl);
      if (dd > exactMaxDrawdown) exactMaxDrawdown = dd;

      if (batchDayKey !== exactCurDayKey) {
        exactCurDayKey = batchDayKey;
        exactDayPnl = 0;
        exactDayPeakPnl = 0;
      }
      exactDayPnl = round2(exactDayPnl + batchPnl);
      if (exactDayPnl > exactDayPeakPnl) exactDayPeakPnl = exactDayPnl;
      const dayDd = round2(exactDayPeakPnl - exactDayPnl);
      if (dayDd > exactMaxDailyDrawdown) exactMaxDailyDrawdown = dayDd;
    }

    if (dailyDdLimit > 0 && exactMaxDailyDrawdown >= dailyDdLimit) {
      continue;
    }

    verifiedResults.push({
      rank: verifiedResults.length + 1,
      recoveryMode: entry.cfg.recoveryMode,
      isModeBest: false,
      config: entry.cfg,
      summary: formatConfigSummary(entry.cfg),
      netPnl: st.netPnl,
      finalBalance: st.balance,
      wins: st.wins,
      losses: st.losses,
      virtualWins: st.virtualWins,
      virtualLosses: st.virtualLosses,
      winRate,
      maxStake: st.maxStake,
      maxConsecutiveLosses: st.maxConsecutiveLosses,
      maxConsecutiveLossAmount: st.maxConsecutiveLossAmount,
      resetCount: st.resetCount || 0,
      usedMaxMtgReset:
        entry.cfg.maxMartingaleAction === 'reset' &&
        ((entry.cfg.maxLimitMode ?? 'consecutive') === 'stake'
          ? (entry.cfg.maxStakeLimit ?? 0) > 0
          : entry.cfg.maxMartingale > 0),
      peakMartingaleLevel: Math.max(exactPeakMtgLevel, st.maxConsecutiveLosses),
      maxDrawdown: exactMaxDrawdown,
      maxDailyDrawdown: exactMaxDailyDrawdown,
      status: st.status,
      fullPackSessionsPassed: entry.out.fullPackSessionsPassed,
      fullPackSlHits: entry.out.fullPackSlHits,
      fullPackNetPnl: constraints.takeProfit > 0 ? entry.out.fullPackNetPnl : st.netPnl,
      fullPackPeakConsec: Math.max(st.maxConsecutiveLosses, entry.out.fullPackPeakConsec),
      fullPackPeakStake: Math.max(st.maxStake, entry.out.fullPackPeakStake),
      verifiedFullPackSafe: fullSafe,
      score: entry.score,
      verifiedState: st,
    });
  }

  // Rank by full-pack safety first, then highest Final Net PnL (and lowest risk score on ties)
  verifiedResults.sort((a, b) => {
    if (a.verifiedFullPackSafe !== b.verifiedFullPackSafe) {
      return a.verifiedFullPackSafe ? -1 : 1;
    }
    if (Math.abs(b.netPnl - a.netPnl) > 0.01) {
      return b.netPnl - a.netPnl;
    }
    return b.score - a.score;
  });

  const bestSeenMode = new Set<BacktestRecoveryMode>();
  verifiedResults.forEach((r, idx) => {
    r.rank = idx + 1;
    if (!bestSeenMode.has(r.recoveryMode)) {
      bestSeenMode.add(r.recoveryMode);
      r.isModeBest = true;
    }
  });

  const modeSummaries: RecoveryModeBestSummary[] = modes.map((m) => {
    const best = verifiedResults.find((r) => r.recoveryMode === m) ?? null;
    return {
      mode: m,
      label: recoveryModeLabel(m),
      tested: modeStats[m].tested,
      passed: modeStats[m].passed,
      bestNetPnl: best ? best.netPnl : null,
      bestSummary: best ? best.summary : null,
    };
  });

  const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    cancelled: false,
    strategy,
    durationMs: Math.round(endedAt - startedAt),
    stats,
    modeSummaries,
    results: verifiedResults,
  };
}

// ============================================================================
// Multi-Market Optimization (Individual per-market + Unified Cross-Market)
// ============================================================================

export type OptimizerScopeMode = 'single' | 'multi_individual' | 'multi_unified';

export interface MultiMarketIndividualEntry {
  symbol: string;
  marketName: string;
  tickCount: number;
  startEpoch: number;
  endEpoch: number;
  summary: OptimizationSummary;
}

export interface MultiMarketIndividualOptimizationSummary {
  cancelled: boolean;
  strategy: BacktestStrategyId;
  durationMs: number;
  totalMarkets: number;
  marketsWithWinners: number;
  entries: MultiMarketIndividualEntry[];
}

export interface UnifiedPerMarketResult {
  symbol: string;
  marketName: string;
  tickCount: number;
  startEpoch: number;
  endEpoch: number;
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
  maxDailyDrawdown: number;
  status: BacktestRunnerState['status'];
  profitable: boolean;
  passedAllRules: boolean;
  verifiedState: BacktestRunnerState;
}

export interface UnifiedCrossMarketCandidate {
  rank: number;
  recoveryMode: BacktestRecoveryMode;
  isModeBest: boolean;
  config: BacktestConfig;
  summary: string;
  totalMarkets: number;
  profitableMarketsCount: number;
  safeMarketsCount: number;
  allMarketsProfitable: boolean;
  allMarketsSafe: boolean;
  combinedNetPnl: number;
  minMarketNetPnl: number;
  maxMarketNetPnl: number;
  totalWins: number;
  totalLosses: number;
  avgWinRate: number;
  worstMaxStake: number;
  worstConsecutiveLosses: number;
  worstDrawdown: number;
  worstDailyDrawdown: number;
  totalResets: number;
  score: number;
  perMarket: UnifiedPerMarketResult[];
}

export interface UnifiedCrossMarketOptimizationSummary {
  cancelled: boolean;
  strategy: BacktestStrategyId;
  durationMs: number;
  totalMarkets: number;
  marketNames: Array<{ symbol: string; marketName: string; tickCount: number }>;
  combosTested: number;
  universalRawPassed: number;
  universalVerifiedCount: number;
  partialMatchesCount: number;
  modeSummaries: Array<{
    mode: BacktestRecoveryMode;
    label: string;
    tested: number;
    universalPassed: number;
    bestCombinedPnl: number | null;
    bestMinMarketPnl: number | null;
    bestAllProfitable: boolean;
  }>;
  results: UnifiedCrossMarketCandidate[];
}

export interface MultiMarketOptimizationProgress {
  mode: 'multi_individual' | 'multi_unified';
  phase: 'signals' | 'risk' | 'verify';
  label: string;
  currentMarket?: string;
  currentCombo?: string;
  marketIndex: number;
  totalMarkets: number;
  testedCount: number;
  totalCount: number;
  percent: number;
  passedCount: number;
  bestMetricLabel?: string;
}

function buildResetVariantsForOptimizer(constraints: OptimizationConstraints): Array<{
  maxLimitMode: 'consecutive' | 'stake';
  maxMartingale: number;
  maxStakeLimit: number;
  maxMartingaleAction: 'reset';
  badge: string;
}> {
  const limitMode: 'consecutive' | 'stake' = constraints.maxLimitMode ?? 'consecutive';
  const resetMode: OptimizerResetMode = constraints.resetMode ?? 'both';
  if (limitMode === 'stake') {
    if (resetMode === 'reset') {
      return [
        {
          maxLimitMode: 'stake',
          maxMartingale: 0,
          maxStakeLimit: constraints.maxStakeAllowed,
          maxMartingaleAction: 'reset',
          badge: constraints.maxStakeAllowed > 0 ? ` · Reset@$${constraints.maxStakeAllowed}` : '',
        },
      ];
    }
    if (resetMode === 'off') {
      return [
        {
          maxLimitMode: 'stake',
          maxMartingale: 0,
          maxStakeLimit: 0,
          maxMartingaleAction: 'reset',
          badge: '',
        },
      ];
    }
    return [
      {
        maxLimitMode: 'stake',
        maxMartingale: 0,
        maxStakeLimit: 0,
        maxMartingaleAction: 'reset',
        badge: '',
      },
      ...(constraints.maxStakeAllowed > 0
        ? [
            {
              maxLimitMode: 'stake' as const,
              maxMartingale: 0,
              maxStakeLimit: constraints.maxStakeAllowed,
              maxMartingaleAction: 'reset' as const,
              badge: ` · Reset@$${constraints.maxStakeAllowed}`,
            },
          ]
        : []),
    ];
  }
  if (resetMode === 'reset') {
    return [
      {
        maxLimitMode: 'consecutive',
        maxMartingale: constraints.maxMartingaleAllowed,
        maxStakeLimit: 0,
        maxMartingaleAction: 'reset',
        badge: constraints.maxMartingaleAllowed > 0 ? ` · Reset@${constraints.maxMartingaleAllowed}` : '',
      },
    ];
  }
  if (resetMode === 'off') {
    return [
      {
        maxLimitMode: 'consecutive',
        maxMartingale: 0,
        maxStakeLimit: 0,
        maxMartingaleAction: 'reset',
        badge: '',
      },
    ];
  }
  return [
    {
      maxLimitMode: 'consecutive',
      maxMartingale: 0,
      maxStakeLimit: 0,
      maxMartingaleAction: 'reset',
      badge: '',
    },
    {
      maxLimitMode: 'consecutive',
      maxMartingale: constraints.maxMartingaleAllowed,
      maxStakeLimit: 0,
      maxMartingaleAction: 'reset',
      badge: constraints.maxMartingaleAllowed > 0 ? ` · Reset@${constraints.maxMartingaleAllowed}` : '',
    },
  ];
}

function computeExactLedgerDrawdown(st: BacktestRunnerState): {
  maxDrawdown: number;
  maxDailyDrawdown: number;
} {
  let exactRunningPnl = 0;
  let exactPeakPnl = 0;
  let exactMaxDrawdown = 0;
  let exactCurDayKey = -1;
  let exactDayPnl = 0;
  let exactDayPeakPnl = 0;
  let exactMaxDailyDrawdown = 0;
  let tIdx = st.trades.length - 1;
  while (tIdx >= 0) {
    const first = st.trades[tIdx];
    if (!first || first.isVirtual || first.status === 'open') {
      tIdx -= 1;
      continue;
    }
    const batchTick = first.tickIndex;
    const batchDayKey = toLocalDayKey(first.epoch);
    let batchPnl = 0;
    while (tIdx >= 0) {
      const tr = st.trades[tIdx];
      if (!tr || tr.isVirtual || tr.status === 'open' || tr.tickIndex !== batchTick) break;
      batchPnl = round2(batchPnl + tr.profit);
      tIdx -= 1;
    }
    exactRunningPnl = round2(exactRunningPnl + batchPnl);
    if (exactRunningPnl > exactPeakPnl) exactPeakPnl = exactRunningPnl;
    const dd = round2(exactPeakPnl - exactRunningPnl);
    if (dd > exactMaxDrawdown) exactMaxDrawdown = dd;

    if (batchDayKey !== exactCurDayKey) {
      exactCurDayKey = batchDayKey;
      exactDayPnl = 0;
      exactDayPeakPnl = 0;
    }
    exactDayPnl = round2(exactDayPnl + batchPnl);
    if (exactDayPnl > exactDayPeakPnl) exactDayPeakPnl = exactDayPnl;
    const dayDd = round2(exactDayPeakPnl - exactDayPnl);
    if (dayDd > exactMaxDailyDrawdown) exactMaxDailyDrawdown = dayDd;
  }
  return { maxDrawdown: exactMaxDrawdown, maxDailyDrawdown: exactMaxDailyDrawdown };
}

/**
 * Optimize every selected saved market individually and return each market's best settings.
 */
export async function optimizeMultipleMarketsIndividuallyAsync(params: {
  packs: BacktestTickPack[];
  baseConfig: BacktestConfig;
  constraints: OptimizationConstraints;
  makePayoutRatioResolver: (symbol: string) => (contractType: string, barrier?: number) => number;
  onProgress?: (progress: MultiMarketOptimizationProgress) => void;
  shouldCancel?: () => boolean;
}): Promise<MultiMarketIndividualOptimizationSummary> {
  const { packs, baseConfig, constraints, makePayoutRatioResolver, onProgress, shouldCancel } = params;
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const entries: MultiMarketIndividualEntry[] = [];
  const totalMarkets = packs.length;

  for (let i = 0; i < totalMarkets; i++) {
    if (shouldCancel?.()) {
      return {
        cancelled: true,
        strategy: constraints.strategy,
        durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
        totalMarkets,
        marketsWithWinners: entries.filter((e) => e.summary.results.length > 0).length,
        entries,
      };
    }

    const pack = packs[i];
    const summary = await optimizeBacktestStrategyAsync({
      pack,
      baseConfig,
      constraints,
      payoutRatioResolver: makePayoutRatioResolver(pack.symbol),
      shouldCancel,
      onProgress: (p) => {
        const overallPct = Math.min(
          99,
          Math.max(1, Math.round(((i + p.percent / 100) / Math.max(1, totalMarkets)) * 100))
        );
        onProgress?.({
          mode: 'multi_individual',
          phase: p.phase,
          label: `Market ${i + 1}/${totalMarkets} (${pack.marketName || pack.symbol}) · ${p.label}`,
          currentMarket: pack.symbol,
          currentCombo: p.currentCombo,
          marketIndex: i,
          totalMarkets,
          testedCount: p.testedCount,
          totalCount: p.totalCount,
          percent: overallPct,
          passedCount: p.passedCount,
          bestMetricLabel: p.bestNetPnl !== null ? `Best +$${p.bestNetPnl.toFixed(2)}` : undefined,
        });
      },
    });

    if (summary.cancelled) {
      return {
        cancelled: true,
        strategy: constraints.strategy,
        durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
        totalMarkets,
        marketsWithWinners: entries.filter((e) => e.summary.results.length > 0).length,
        entries,
      };
    }

    entries.push({
      symbol: pack.symbol,
      marketName: pack.marketName || pack.symbol,
      tickCount: pack.tickCount,
      startEpoch: pack.startEpoch,
      endEpoch: pack.endEpoch,
      summary,
    });
  }

  return {
    cancelled: false,
    strategy: constraints.strategy,
    durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
    totalMarkets,
    marketsWithWinners: entries.filter((e) => e.summary.results.length > 0).length,
    entries,
  };
}

interface UnifiedMarketContext {
  pack: BacktestTickPack;
  digits: Uint8Array;
  dayKeys: Int32Array;
  ratioByCode: Float64Array;
  resolver: (contractType: string, barrier?: number) => number;
}

interface UnifiedSignalSpec {
  key: string;
  label: string;
  patch: Partial<BacktestConfig>;
  buildSignals: (ctx: UnifiedMarketContext) => {
    signalCodes: Int8Array;
    matchReadyMasks?: Uint16Array;
    matchFallbackMasks?: Uint16Array;
  };
}

/**
 * Jointly optimize ONE single strategy configuration across ALL selected markets simultaneously,
 * prioritizing configurations that pass all risk rules AND are strictly profitable on EVERY market.
 */
export async function optimizeUnifiedCrossMarketAsync(params: {
  packs: BacktestTickPack[];
  baseConfig: BacktestConfig;
  constraints: OptimizationConstraints;
  makePayoutRatioResolver: (symbol: string) => (contractType: string, barrier?: number) => number;
  onProgress?: (progress: MultiMarketOptimizationProgress) => void;
  shouldCancel?: () => boolean;
}): Promise<UnifiedCrossMarketOptimizationSummary> {
  const { packs, baseConfig, constraints, makePayoutRatioResolver, onProgress, shouldCancel } = params;
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const strategy = constraints.strategy;
  const scanDepth: OptimizerScanDepth = constraints.scanDepth ?? 'balanced';
  const limitMode: 'consecutive' | 'stake' = constraints.maxLimitMode ?? 'consecutive';
  const dailyDdLimit = Math.max(0, Number(constraints.maxDailyDrawdown) || 0);
  const profitMin = Math.max(0, Number(constraints.profitRangeMin) || 0);
  const profitMax = Math.max(0, Number(constraints.profitRangeMax) || 0);
  const hasProfitRange = profitMin > 0 || profitMax > 0;
  const isWithinProfitRange = (pnl: number): boolean => {
    if (profitMin > 0 && pnl < profitMin) return false;
    if (profitMax > 0 && pnl > profitMax) return false;
    return true;
  };

  const activeModes: BacktestRecoveryMode[] =
    strategy === 'digit_match' ? ['standard'] : ['standard', 'auto_martingale', 'ratio_recovery'];

  const modeStats: Record<BacktestRecoveryMode, { tested: number; universalPassed: number }> = {
    standard: { tested: 0, universalPassed: 0 },
    auto_martingale: { tested: 0, universalPassed: 0 },
    ratio_recovery: { tested: 0, universalPassed: 0 },
  };

  const marketNames = packs.map((p) => ({
    symbol: p.symbol,
    marketName: p.marketName || p.symbol,
    tickCount: p.tickCount,
  }));

  const makeEmptyModeSummaries = () =>
    activeModes.map((m) => ({
      mode: m,
      label: recoveryModeLabel(m),
      tested: modeStats[m].tested,
      universalPassed: modeStats[m].universalPassed,
      bestCombinedPnl: null,
      bestMinMarketPnl: null,
      bestAllProfitable: false,
    }));

  const validPacks = packs.filter((p) => p.tickCount >= 20);
  if (validPacks.length === 0) {
    return {
      cancelled: false,
      strategy,
      durationMs: 0,
      totalMarkets: 0,
      marketNames,
      combosTested: 0,
      universalRawPassed: 0,
      universalVerifiedCount: 0,
      partialMatchesCount: 0,
      modeSummaries: makeEmptyModeSummaries(),
      results: [],
    };
  }

  const yieldToUi = async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };

  onProgress?.({
    mode: 'multi_unified',
    phase: 'signals',
    label: `Preparing ${validPacks.length} markets for cross-market optimization...`,
    marketIndex: 0,
    totalMarkets: validPacks.length,
    testedCount: 0,
    totalCount: 1,
    percent: 2,
    passedCount: 0,
  });
  await yieldToUi();

  // Precompute digits, day keys, and payout ratios once per market
  const contexts: UnifiedMarketContext[] = validPacks.map((pack) => {
    const len = pack.tickCount;
    const digits = new Uint8Array(len);
    const dayKeys = new Int32Array(len);
    for (let i = 0; i < len; i++) {
      const d = getDigit(pack.quotes[i], pack.symbol);
      digits[i] = d >= 0 && d <= 9 ? d : 0;
      dayKeys[i] = toLocalDayKey(pack.epochs[i]);
    }
    const resolver = makePayoutRatioResolver(pack.symbol);
    const ratioByCode = new Float64Array(40);
    ratioByCode[0] = resolver('even');
    ratioByCode[1] = resolver('odd');
    for (let b = 0; b <= 8; b++) ratioByCode[10 + b] = resolver('over', b);
    for (let b = 1; b <= 9; b++) ratioByCode[20 + b] = resolver('under', b);
    for (let d = 0; d <= 9; d++) ratioByCode[30 + d] = resolver('match', d);
    return { pack, digits, dayKeys, ratioByCode, resolver };
  });

  // Build identical signal preset specifications across all markets
  const signalSpecs: UnifiedSignalSpec[] = [];
  if (strategy === 'ai_trade') {
    const aiMode: OptimizerAiMode = constraints.aiScannerMode ?? baseConfig.aiScannerMode ?? 'over_under';
    const overB = Math.max(0, Math.min(8, constraints.aiOverBarrier ?? baseConfig.barrier ?? 4));
    const underB = Math.max(1, Math.min(9, constraints.aiUnderBarrier ?? baseConfig.underBarrier ?? 5));
    const winMin = Math.max(3, Math.min(150, Math.floor(constraints.aiWindowMin ?? 5)));
    const winMax = Math.max(winMin, Math.min(winMin + 80, Math.floor(constraints.aiWindowMax ?? 30)));
    const missMin = Math.max(1, Math.min(8, Math.floor(constraints.aiMissingMin ?? 1)));
    const missMaxRequested = Math.max(missMin, Math.min(9, Math.floor(constraints.aiMissingMax ?? 5)));
    const modesToScan: Array<'over_under' | 'even_odd'> =
      aiMode === 'both' ? ['over_under', 'even_odd'] : [aiMode];

    for (const scanMode of modesToScan) {
      const maxValidMiss =
        scanMode === 'even_odd'
          ? Math.min(5, missMaxRequested)
          : Math.min(Math.max(9 - overB, underB), missMaxRequested);
      const safeMissMax = Math.max(missMin, maxValidMiss);
      for (let win = winMin; win <= winMax; win++) {
        for (let miss = missMin; miss <= safeMissMax; miss++) {
          signalSpecs.push({
            key: `ai-${scanMode}-${overB}-${underB}-${win}-${miss}`,
            label:
              scanMode === 'even_odd'
                ? `AI E/O W${win} M${miss}`
                : `AI O${overB}/U${underB} W${win} M${miss}`,
            patch: {
              aiScannerMode: scanMode,
              barrier: overB,
              underBarrier: underB,
              aiTickSample: win,
              aiMissingDigitsCount: miss,
            },
            buildSignals: (ctx) => ({
              signalCodes: buildAiSignalArray({
                digits: ctx.digits,
                totalTicks: ctx.pack.tickCount,
                aiScannerMode: scanMode,
                aiTickSample: win,
                aiMissingDigitsCount: miss,
                barrier: overB,
                underBarrier: underB,
              }),
            }),
          });
        }
      }
    }
  } else if (strategy === 'dex_even_odd') {
    const windows =
      scanDepth === 'exhaustive'
        ? [100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000]
        : [150, 300, 500, 750, 1000, 1500];
    const lenPairs: Array<[number, number]> =
      scanDepth === 'exhaustive'
        ? [[2, 3], [2, 4], [2, 5], [3, 4], [3, 5], [3, 6], [4, 5], [4, 6]]
        : [[2, 3], [2, 4], [3, 4], [3, 5]];
    for (const win of windows) {
      for (const [minLen, maxLen] of lenPairs) {
        signalSpecs.push({
          key: `dex-eo-${win}-${minLen}-${maxLen}`,
          label: `Dex E/O W${win} L${minLen}-${maxLen}`,
          patch: { dexTickCount: win, dexPatternMinLen: minLen, dexPatternMaxLen: maxLen },
          buildSignals: (ctx) => ({
            signalCodes: buildDexSignalArray({
              digits: ctx.digits,
              totalTicks: ctx.pack.tickCount,
              mode: 'even_odd',
              barrier: baseConfig.barrier,
              windowLen: win,
              minLen,
              maxLen,
            }),
          }),
        });
      }
    }
  } else if (strategy === 'dex_over_under') {
    const barriers =
      constraints.dexOverBarrier !== undefined
        ? [Math.max(0, Math.min(8, constraints.dexOverBarrier))]
        : scanDepth === 'exhaustive'
        ? [0, 1, 2, 3, 4, 5, 6]
        : [1, 2, 3, 4, 5];
    const windows =
      scanDepth === 'exhaustive' ? [150, 250, 400, 500, 750, 1000] : [250, 500, 1000];
    const lenPairs: Array<[number, number]> =
      scanDepth === 'exhaustive'
        ? [[2, 3], [2, 4], [2, 5], [3, 4], [3, 5], [4, 6]]
        : [[2, 3], [2, 4], [3, 5]];
    for (const b of barriers) {
      for (const win of windows) {
        for (const [minLen, maxLen] of lenPairs) {
          signalSpecs.push({
            key: `dex-ou-${b}-${win}-${minLen}-${maxLen}`,
            label: `Dex O${b}/U${9 - b} W${win} L${minLen}-${maxLen}`,
            patch: {
              barrier: b,
              underBarrier: 9 - b,
              dexTickCount: win,
              dexPatternMinLen: minLen,
              dexPatternMaxLen: maxLen,
            },
            buildSignals: (ctx) => ({
              signalCodes: buildDexSignalArray({
                digits: ctx.digits,
                totalTicks: ctx.pack.tickCount,
                mode: 'over_under',
                barrier: b,
                windowLen: win,
                minLen,
                maxLen,
              }),
            }),
          });
        }
      }
    }
  } else if (strategy === 'continuity') {
    for (let streak = 2; streak <= 10; streak++) {
      signalSpecs.push({
        key: `cont-${streak}`,
        label: `Continuity Streak ${streak}`,
        patch: { streakTarget: streak },
        buildSignals: (ctx) => ({
          signalCodes: buildContinuitySignalArray(ctx.digits, ctx.pack.tickCount, streak),
        }),
      });
    }
  } else if (strategy === 'over_under_dominance') {
    const barriers: Array<[number, number]> = [
      [0, 9], [1, 8], [2, 7], [3, 6], [4, 5], [5, 4], [6, 3],
    ];
    for (const [overB, underB] of barriers) {
      signalSpecs.push({
        key: `dom-${overB}-${underB}`,
        label: `Dominance O${overB}/U${underB}`,
        patch: { barrier: overB, underBarrier: underB },
        buildSignals: (ctx) => ({
          signalCodes: buildDominanceSignalArray(ctx.digits, ctx.pack.tickCount, overB, underB),
        }),
      });
    }
  } else if (strategy === 'digit_match') {
    const dMin = Math.max(1, Math.min(5, Math.floor(constraints.matchDigitsMin ?? 1)));
    const dMax = Math.max(dMin, Math.min(5, Math.floor(constraints.matchDigitsMax ?? 3)));
    const sMin = Math.max(5, Math.min(500, Math.floor(constraints.matchSampleMin ?? 15)));
    const sMax = Math.max(sMin, Math.min(500, Math.floor(constraints.matchSampleMax ?? 60)));
    const span = sMax - sMin;
    const step = scanDepth === 'exhaustive' || span <= 40 ? 1 : Math.ceil(span / 35);
    const sampleSizes: number[] = [];
    for (let s = sMin; s <= sMax; s += step) sampleSizes.push(s);
    if (sampleSizes[sampleSizes.length - 1] !== sMax) sampleSizes.push(sMax);

    for (let dCount = dMin; dCount <= dMax; dCount++) {
      for (const sSize of sampleSizes) {
        signalSpecs.push({
          key: `match-${dCount}-${sSize}`,
          label: `Match Scanner D${dCount} S${sSize}`,
          patch: {
            matchStrategy: 'scanner',
            matchDigitsToAnalyze: dCount,
            matchTickSample: sSize,
          },
          buildSignals: (ctx) => {
            const emptySignals = new Int8Array(ctx.pack.tickCount);
            emptySignals.fill(-1);
            const { readyMasks, fallbackMasks } = buildDigitMatchScannerMasks(
              ctx.digits,
              ctx.pack.tickCount,
              sSize,
              dCount
            );
            return { signalCodes: emptySignals, matchReadyMasks: readyMasks, matchFallbackMasks: fallbackMasks };
          },
        });
      }
    }
  }

  const resetVariants = buildResetVariantsForOptimizer(constraints);
  const isExhaustive = scanDepth === 'exhaustive';
  const coreRisks = isExhaustive ? [] : buildCoreRiskProfiles(strategy, constraints);
  const fineByMode: Record<BacktestRecoveryMode, RiskProfile[]> = {
    standard: isExhaustive ? [] : buildFineRiskProfilesForMode('standard', strategy, constraints, 'balanced'),
    auto_martingale: isExhaustive
      ? []
      : buildFineRiskProfilesForMode('auto_martingale', strategy, constraints, 'balanced'),
    ratio_recovery: isExhaustive
      ? []
      : buildFineRiskProfilesForMode('ratio_recovery', strategy, constraints, 'balanced'),
  };
  const exhaustiveRisks = isExhaustive
    ? buildExhaustiveRiskProfiles(strategy, constraints, activeModes)
    : [];

  const seenKeys = new Set<string>();
  const configKey = (c: BacktestConfig): string =>
    [
      c.strategy, c.recoveryMode, c.martingaleMultiplier,
      c.isHunterEnabled, c.isHunterCountEnabled, c.hunterCountLimit,
      c.isLossHookEnabled, c.lossHookThreshold,
      c.isVirtualShiftsEnabled, c.virtualShiftsThreshold,
      c.barrier, c.underBarrier, c.matchDigit,
      c.matchStrategy ?? 'scanner', c.matchDigitsToAnalyze ?? 1, c.matchTickSample ?? 30,
      c.dexTickCount, c.dexPatternMinLen, c.dexPatternMaxLen, c.streakTarget,
      c.aiScannerMode, c.aiTickSample, c.aiMissingDigitsCount,
      c.ratioConsecutivesToSwitch, c.ratioStepRecovery,
      c.maxLimitMode ?? 'consecutive', c.maxMartingale, c.maxStakeLimit ?? 0, c.maxMartingaleAction,
    ].join('|');

  interface CrossCandidate {
    spec: UnifiedSignalSpec;
    cfg: BacktestConfig;
    allSafe: boolean;
    allProfitable: boolean;
    safeCount: number;
    profitableCount: number;
    combinedPnl: number;
    minMarketPnl: number;
    worstDrawdown: number;
    worstConsec: number;
    score: number;
  }

  const universalByMode: Record<BacktestRecoveryMode, CrossCandidate[]> = {
    standard: [],
    auto_martingale: [],
    ratio_recovery: [],
  };
  const partialByMode: Record<BacktestRecoveryMode, CrossCandidate[]> = {
    standard: [],
    auto_martingale: [],
    ratio_recovery: [],
  };
  const stage1SpecBestByMode: Record<BacktestRecoveryMode, Map<string, { spec: UnifiedSignalSpec; score: number }>> = {
    standard: new Map(),
    auto_martingale: new Map(),
    ratio_recovery: new Map(),
  };

  let combosTested = 0;
  let universalRawPassed = 0;
  let bestUniversalCombined: number | null = null;

  const evaluateAcrossAllMarkets = (
    spec: UnifiedSignalSpec,
    signalsByMarket: Array<{ signalCodes: Int8Array; matchReadyMasks?: Uint16Array; matchFallbackMasks?: Uint16Array }>,
    cfg: BacktestConfig
  ): CrossCandidate => {
    combosTested++;
    modeStats[cfg.recoveryMode].tested++;

    let safeCount = 0;
    let profitableCount = 0;
    let combinedPnl = 0;
    let minMarketPnl = Infinity;
    let worstDrawdown = 0;
    let worstConsec = 0;
    let totalWins = 0;
    let totalLosses = 0;

    for (let m = 0; m < contexts.length; m++) {
      const ctx = contexts[m];
      const sig = signalsByMarket[m];
      const out = simulateFastOnSignals({
        digits: ctx.digits,
        dayKeys: ctx.dayKeys,
        signalCodes: sig.signalCodes,
        matchReadyMasks: sig.matchReadyMasks,
        matchFallbackMasks: sig.matchFallbackMasks,
        config: cfg,
        constraints,
        ratioByCode: ctx.ratioByCode,
      });

      const pnl = constraints.takeProfit > 0 ? out.fullPackNetPnl : out.netPnl;
      const hasTrades = out.wins + out.losses > 0;
      const breachedSl = out.hitSl || out.hitCapital || (constraints.takeProfit > 0 && out.fullPackSlHits > 0);
      const breachedDailyDd =
        dailyDdLimit > 0 &&
        (out.hitDailyDrawdown ||
          out.maxDailyDrawdown >= dailyDdLimit ||
          (constraints.takeProfit > 0 && out.fullPackMaxDailyDrawdown >= dailyDdLimit));
      const peakConsec = constraints.takeProfit > 0 ? Math.max(out.maxConsecutiveLosses, out.fullPackPeakConsec) : out.maxConsecutiveLosses;
      const peakStake = constraints.takeProfit > 0 ? Math.max(out.maxStake, out.fullPackPeakStake) : out.maxStake;
      const breachedConsec =
        limitMode === 'consecutive' && constraints.maxMartingaleAllowed > 0 && peakConsec > constraints.maxMartingaleAllowed;
      const breachedStake =
        limitMode === 'stake' && constraints.maxStakeAllowed > 0 && peakStake > constraints.maxStakeAllowed;
      const breachedProfitRange = hasProfitRange && !isWithinProfitRange(pnl);

      const isProfitable = hasTrades && pnl > 0;
      const isSafe = hasTrades && !breachedSl && !breachedDailyDd && !breachedConsec && !breachedStake && !breachedProfitRange && isProfitable;

      if (isProfitable) profitableCount++;
      if (isSafe) safeCount++;

      combinedPnl = round2(combinedPnl + pnl);
      if (pnl < minMarketPnl) minMarketPnl = pnl;
      if (out.maxDrawdown > worstDrawdown) worstDrawdown = out.maxDrawdown;
      if (peakConsec > worstConsec) worstConsec = peakConsec;
      totalWins += out.wins;
      totalLosses += out.losses;
    }

    if (!Number.isFinite(minMarketPnl)) minMarketPnl = 0;
    const allSafe = safeCount === contexts.length;
    const allProfitable = profitableCount === contexts.length;
    const avgWinRate = totalWins + totalLosses > 0 ? (totalWins / (totalWins + totalLosses)) * 100 : 0;

    // Heavily reward universal safety & profitability across ALL markets, then balanced worst-market & combined PnL
    const score =
      (allSafe ? 1_000_000 : 0) +
      safeCount * 10_000 +
      profitableCount * 2_000 +
      combinedPnl * 3 +
      minMarketPnl * 5 +
      avgWinRate * 0.5 -
      worstDrawdown * 1.2 -
      worstConsec * 10;

    if (allSafe) {
      universalRawPassed++;
      modeStats[cfg.recoveryMode].universalPassed++;
      if (bestUniversalCombined === null || combinedPnl > bestUniversalCombined) {
        bestUniversalCombined = combinedPnl;
      }
    }

    return {
      spec,
      cfg,
      allSafe,
      allProfitable,
      safeCount,
      profitableCount,
      combinedPnl,
      minMarketPnl,
      worstDrawdown,
      worstConsec,
      score,
    };
  };

  const POOL_LIMIT = 80;
  const pushCrossCandidate = (entry: CrossCandidate) => {
    const targetPool = entry.allSafe
      ? universalByMode[entry.cfg.recoveryMode]
      : partialByMode[entry.cfg.recoveryMode];
    if (!entry.allSafe && entry.profitableCount === 0) return;
    targetPool.push(entry);
    if (targetPool.length > POOL_LIMIT * 2) {
      targetPool.sort((a, b) => b.score - a.score);
      targetPool.length = POOL_LIMIT;
    }
  };

  const promoteSpecCount = 10;
  const estFineTotal = activeModes.reduce((acc, m) => acc + fineByMode[m].length, 0);
  const estTotalCombos = isExhaustive
    ? signalSpecs.length * exhaustiveRisks.length * resetVariants.length
    : resetVariants.length * (signalSpecs.length * coreRisks.length + Math.min(signalSpecs.length, promoteSpecCount) * estFineTotal);

  let lastYieldAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const runSpecBatch = async (
    spec: UnifiedSignalSpec,
    risks: RiskProfile[],
    phase: 'signals' | 'risk',
    phaseLabel: string,
    pctCap: number,
    pctFloor: number,
    recordStage1: boolean
  ): Promise<boolean> => {
    const signalsByMarket = contexts.map((ctx) => spec.buildSignals(ctx));
    for (const risk of risks) {
      for (const rv of resetVariants) {
        if (shouldCancel?.()) return true;

        const cfg: BacktestConfig = {
          ...baseConfig,
          strategy,
          initialBalance: constraints.initialBalance,
          stake: constraints.stake,
          takeProfit: constraints.takeProfit,
          stopLoss: constraints.stopLoss,
          maxLimitMode: rv.maxLimitMode,
          maxMartingale: rv.maxMartingale,
          maxStakeLimit: rv.maxStakeLimit,
          maxMartingaleAction: rv.maxMartingaleAction,
          ...spec.patch,
          ...risk.patch,
        };
        const k = configKey(cfg);
        if (seenKeys.has(k)) continue;
        seenKeys.add(k);

        const entry = evaluateAcrossAllMarkets(spec, signalsByMarket, cfg);
        pushCrossCandidate(entry);

        if (recordStage1) {
          const map = stage1SpecBestByMode[cfg.recoveryMode];
          const prev = map.get(spec.key);
          if (!prev || entry.score > prev.score) {
            map.set(spec.key, { spec, score: entry.score });
          }
        }

        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now - lastYieldAt >= 45) {
          lastYieldAt = now;
          const pct = Math.min(pctCap, Math.max(pctFloor, Math.round((combosTested / Math.max(1, estTotalCombos)) * 82)));
          onProgress?.({
            mode: 'multi_unified',
            phase,
            label: `${phaseLabel} · ${contexts.length} markets`,
            currentCombo: `${spec.label} · ${risk.label}${rv.badge}`,
            marketIndex: 0,
            totalMarkets: contexts.length,
            testedCount: combosTested,
            totalCount: Math.max(combosTested + 1, estTotalCombos),
            percent: pct,
            passedCount: universalRawPassed,
            bestMetricLabel:
              bestUniversalCombined !== null
                ? `Universal Best +$${bestUniversalCombined.toFixed(2)}`
                : undefined,
          });
          await yieldToUi();
        }
      }
    }
    return false;
  };

  if (isExhaustive) {
    for (const spec of signalSpecs) {
      const cancelled = await runSpecBatch(
        spec,
        exhaustiveRisks,
        'risk',
        'Exhaustive Cross-Market Sweep',
        82,
        4,
        false
      );
      if (cancelled) {
        return {
          cancelled: true,
          strategy,
          durationMs: 0,
          totalMarkets: contexts.length,
          marketNames,
          combosTested,
          universalRawPassed,
          universalVerifiedCount: 0,
          partialMatchesCount: 0,
          modeSummaries: makeEmptyModeSummaries(),
          results: [],
        };
      }
    }
  } else {
    // Stage 1: Core risk sweep across ALL signal preset definitions on ALL markets
    for (const spec of signalSpecs) {
      const cancelled = await runSpecBatch(
        spec,
        coreRisks,
        'signals',
        'Stage 1/3 · Cross-Market Core Scan',
        48,
        4,
        true
      );
      if (cancelled) {
        return {
          cancelled: true,
          strategy,
          durationMs: 0,
          totalMarkets: contexts.length,
          marketNames,
          combosTested,
          universalRawPassed,
          universalVerifiedCount: 0,
          partialMatchesCount: 0,
          modeSummaries: makeEmptyModeSummaries(),
          results: [],
        };
      }
    }

    // Stage 2: Deep +0.1 / +1 tuning on top promoted signal specs per recovery mode across ALL markets
    for (const mode of activeModes) {
      const topSpecs = Array.from(stage1SpecBestByMode[mode].values())
        .sort((a, b) => b.score - a.score)
        .slice(0, promoteSpecCount)
        .map((x) => x.spec);
      const fineRisks = fineByMode[mode];
      for (const spec of topSpecs) {
        const cancelled = await runSpecBatch(
          spec,
          fineRisks,
          'risk',
          `Stage 2/3 · Deep Tuning (${recoveryModeLabel(mode)})`,
          82,
          48,
          false
        );
        if (cancelled) {
          return {
            cancelled: true,
            strategy,
            durationMs: 0,
            totalMarkets: contexts.length,
            marketNames,
            combosTested,
            universalRawPassed,
            universalVerifiedCount: 0,
            partialMatchesCount: 0,
            modeSummaries: makeEmptyModeSummaries(),
            results: [],
          };
        }
      }
    }
  }

  // Pick top distinct cross-market candidates to verify exactly on EVERY market
  const chosenToVerify: CrossCandidate[] = [];
  const seenSummaries = new Set<string>();
  const tryPickCross = (entry: CrossCandidate) => {
    const fp = formatConfigSummary(entry.cfg);
    if (seenSummaries.has(fp)) return false;
    seenSummaries.add(fp);
    chosenToVerify.push(entry);
    return true;
  };

  // Prioritize strict universal winners first (up to 4 per recovery mode)
  for (const mode of activeModes) {
    const sorted = universalByMode[mode].slice().sort((a, b) => b.score - a.score);
    let picked = 0;
    for (const entry of sorted) {
      if (tryPickCross(entry)) {
        picked++;
        if (picked >= 4) break;
      }
    }
  }
  const allUniversalSorted = activeModes
    .flatMap((m) => universalByMode[m])
    .sort((a, b) => b.score - a.score);
  for (const entry of allUniversalSorted) {
    if (chosenToVerify.length >= 12) break;
    tryPickCross(entry);
  }

  // If fewer than 6 universal winners found, also verify top partial matches clearly marked as partial
  if (chosenToVerify.length < 6) {
    const allPartialSorted = activeModes
      .flatMap((m) => partialByMode[m])
      .sort((a, b) => b.score - a.score);
    for (const entry of allPartialSorted) {
      if (chosenToVerify.length >= 10) break;
      tryPickCross(entry);
    }
  }

  // Stage 3: Exact trade-by-trade verification across EVERY market
  const verifiedCandidates: UnifiedCrossMarketCandidate[] = [];
  for (let i = 0; i < chosenToVerify.length; i++) {
    if (shouldCancel?.()) {
      return {
        cancelled: true,
        strategy,
        durationMs: 0,
        totalMarkets: contexts.length,
        marketNames,
        combosTested,
        universalRawPassed,
        universalVerifiedCount: verifiedCandidates.filter((c) => c.allMarketsSafe && c.allMarketsProfitable).length,
        partialMatchesCount: verifiedCandidates.filter((c) => !(c.allMarketsSafe && c.allMarketsProfitable)).length,
        modeSummaries: makeEmptyModeSummaries(),
        results: [],
      };
    }

    const cand = chosenToVerify[i];
    onProgress?.({
      mode: 'multi_unified',
      phase: 'verify',
      label: `Stage 3/3 · Verifying setting #${i + 1}/${chosenToVerify.length} across ${contexts.length} markets`,
      currentCombo: formatConfigSummary(cand.cfg),
      marketIndex: 0,
      totalMarkets: contexts.length,
      testedCount: combosTested,
      totalCount: combosTested,
      percent: 84 + Math.round(((i + 1) / Math.max(1, chosenToVerify.length)) * 15),
      passedCount: verifiedCandidates.filter((c) => c.allMarketsSafe && c.allMarketsProfitable).length,
      bestMetricLabel:
        bestUniversalCombined !== null ? `Universal Best +$${bestUniversalCombined.toFixed(2)}` : undefined,
    });

    const perMarket: UnifiedPerMarketResult[] = [];
    let cancelledMidVerify = false;

    for (const ctx of contexts) {
      const exact = await runFullBacktestAnalysisAsync({
        pack: ctx.pack,
        config: cand.cfg,
        payoutRatioResolver: ctx.resolver,
        shouldCancel,
      });
      if (exact.cancelled) {
        cancelledMidVerify = true;
        break;
      }

      const st = exact.state;
      const { maxDrawdown, maxDailyDrawdown } = computeExactLedgerDrawdown(st);
      const totalT = st.wins + st.losses;
      const winRate = totalT > 0 ? (st.wins / totalT) * 100 : 0;
      const profitable = totalT > 0 && st.netPnl > 0;
      const breachedSl = st.status === 'stopped_sl' || st.balance <= 0;
      const breachedConsec =
        limitMode === 'consecutive' &&
        constraints.maxMartingaleAllowed > 0 &&
        st.maxConsecutiveLosses > constraints.maxMartingaleAllowed;
      const breachedStake =
        limitMode === 'stake' &&
        constraints.maxStakeAllowed > 0 &&
        st.maxStake > constraints.maxStakeAllowed;
      const breachedDailyDd = dailyDdLimit > 0 && maxDailyDrawdown >= dailyDdLimit;
      const breachedRange = hasProfitRange && !isWithinProfitRange(st.netPnl);
      const passedAllRules =
        profitable && !breachedSl && !breachedConsec && !breachedStake && !breachedDailyDd && !breachedRange;

      perMarket.push({
        symbol: ctx.pack.symbol,
        marketName: ctx.pack.marketName || ctx.pack.symbol,
        tickCount: ctx.pack.tickCount,
        startEpoch: ctx.pack.startEpoch,
        endEpoch: ctx.pack.endEpoch,
        netPnl: st.netPnl,
        finalBalance: st.balance,
        wins: st.wins,
        losses: st.losses,
        virtualWins: st.virtualWins,
        virtualLosses: st.virtualLosses,
        winRate,
        maxStake: st.maxStake,
        maxConsecutiveLosses: st.maxConsecutiveLosses,
        maxConsecutiveLossAmount: st.maxConsecutiveLossAmount,
        resetCount: st.resetCount || 0,
        maxDrawdown,
        maxDailyDrawdown,
        status: st.status,
        profitable,
        passedAllRules,
        verifiedState: st,
      });
    }

    if (cancelledMidVerify) {
      return {
        cancelled: true,
        strategy,
        durationMs: 0,
        totalMarkets: contexts.length,
        marketNames,
        combosTested,
        universalRawPassed,
        universalVerifiedCount: verifiedCandidates.filter((c) => c.allMarketsSafe && c.allMarketsProfitable).length,
        partialMatchesCount: verifiedCandidates.filter((c) => !(c.allMarketsSafe && c.allMarketsProfitable)).length,
        modeSummaries: makeEmptyModeSummaries(),
        results: [],
      };
    }

    const profitableMarketsCount = perMarket.filter((m) => m.profitable).length;
    const safeMarketsCount = perMarket.filter((m) => m.passedAllRules).length;
    const allMarketsProfitable = profitableMarketsCount === contexts.length;
    const allMarketsSafe = safeMarketsCount === contexts.length;
    const combinedNetPnl = round2(perMarket.reduce((acc, m) => acc + m.netPnl, 0));
    const minMarketNetPnl = perMarket.reduce((acc, m) => Math.min(acc, m.netPnl), Infinity);
    const maxMarketNetPnl = perMarket.reduce((acc, m) => Math.max(acc, m.netPnl), -Infinity);
    const totalWins = perMarket.reduce((acc, m) => acc + m.wins, 0);
    const totalLosses = perMarket.reduce((acc, m) => acc + m.losses, 0);
    const avgWinRate = totalWins + totalLosses > 0 ? (totalWins / (totalWins + totalLosses)) * 100 : 0;
    const worstMaxStake = perMarket.reduce((acc, m) => Math.max(acc, m.maxStake), 0);
    const worstConsecutiveLosses = perMarket.reduce((acc, m) => Math.max(acc, m.maxConsecutiveLosses), 0);
    const worstDrawdown = perMarket.reduce((acc, m) => Math.max(acc, m.maxDrawdown), 0);
    const worstDailyDrawdown = perMarket.reduce((acc, m) => Math.max(acc, m.maxDailyDrawdown), 0);
    const totalResets = perMarket.reduce((acc, m) => acc + m.resetCount, 0);

    const exactScore =
      (allMarketsSafe && allMarketsProfitable ? 1_000_000 : 0) +
      safeMarketsCount * 10_000 +
      profitableMarketsCount * 2_000 +
      combinedNetPnl * 3 +
      (Number.isFinite(minMarketNetPnl) ? minMarketNetPnl : 0) * 5 -
      worstDrawdown * 1.2 -
      worstConsecutiveLosses * 10;

    verifiedCandidates.push({
      rank: 0,
      recoveryMode: cand.cfg.recoveryMode,
      isModeBest: false,
      config: cand.cfg,
      summary: formatConfigSummary(cand.cfg),
      totalMarkets: contexts.length,
      profitableMarketsCount,
      safeMarketsCount,
      allMarketsProfitable,
      allMarketsSafe,
      combinedNetPnl,
      minMarketNetPnl: Number.isFinite(minMarketNetPnl) ? minMarketNetPnl : 0,
      maxMarketNetPnl: Number.isFinite(maxMarketNetPnl) ? maxMarketNetPnl : 0,
      totalWins,
      totalLosses,
      avgWinRate,
      worstMaxStake,
      worstConsecutiveLosses,
      worstDrawdown,
      worstDailyDrawdown,
      totalResets,
      score: exactScore,
      perMarket,
    });
  }

  verifiedCandidates.sort((a, b) => {
    const aFull = a.allMarketsSafe && a.allMarketsProfitable;
    const bFull = b.allMarketsSafe && b.allMarketsProfitable;
    if (aFull !== bFull) return aFull ? -1 : 1;
    if (a.allMarketsProfitable !== b.allMarketsProfitable) return a.allMarketsProfitable ? -1 : 1;
    if (b.safeMarketsCount !== a.safeMarketsCount) return b.safeMarketsCount - a.safeMarketsCount;
    if (b.profitableMarketsCount !== a.profitableMarketsCount) return b.profitableMarketsCount - a.profitableMarketsCount;
    return b.score - a.score;
  });

  const modeBestSeen = new Set<BacktestRecoveryMode>();
  verifiedCandidates.forEach((c, idx) => {
    c.rank = idx + 1;
    if (!modeBestSeen.has(c.recoveryMode)) {
      modeBestSeen.add(c.recoveryMode);
      c.isModeBest = true;
    }
  });

  const universalVerifiedCount = verifiedCandidates.filter(
    (c) => c.allMarketsSafe && c.allMarketsProfitable
  ).length;
  const partialMatchesCount = verifiedCandidates.length - universalVerifiedCount;

  const modeSummaries = activeModes.map((m) => {
    const best = verifiedCandidates.find((c) => c.recoveryMode === m) ?? null;
    return {
      mode: m,
      label: recoveryModeLabel(m),
      tested: modeStats[m].tested,
      universalPassed: modeStats[m].universalPassed,
      bestCombinedPnl: best ? best.combinedNetPnl : null,
      bestMinMarketPnl: best ? best.minMarketNetPnl : null,
      bestAllProfitable: best ? best.allMarketsProfitable : false,
    };
  });

  const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    cancelled: false,
    strategy,
    durationMs: Math.round(endedAt - startedAt),
    totalMarkets: contexts.length,
    marketNames,
    combosTested,
    universalRawPassed,
    universalVerifiedCount,
    partialMatchesCount,
    modeSummaries,
    results: verifiedCandidates,
  };
}

