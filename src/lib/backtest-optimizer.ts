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
  profitRangeMin?: number; // Optional minimum profit ($); 0 = any positive profit (> 0)
  profitRangeMax?: number; // Optional maximum profit ($); 0 = unlimited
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
}

export interface OptimizationProgress {
  phase: 'signals' | 'risk' | 'verify';
  label: string;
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
  status: BacktestRunnerState['status'];
  hitSl: boolean;
  hitCapital: boolean;
  fullPackSessionsPassed: number;
  fullPackSlHits: number;
  fullPackNetPnl: number;
  fullPackPeakConsec: number;
  fullPackPeakStake: number;
}

function simulateFastOnSignals(params: {
  digits: Uint8Array;
  signalCodes: Int8Array;
  config: BacktestConfig;
  constraints: OptimizationConstraints;
  ratioByCode: Float64Array;
}): FastEvalOutput {
  const { digits, signalCodes, config, constraints, ratioByCode } = params;
  const totalTicks = digits.length;
  const isAiTrade = config.strategy === 'ai_trade';
  const isDexStrategy =
    config.strategy === 'dex_even_odd' || config.strategy === 'dex_over_under';
  const baseStake = Math.max(0.35, round2(constraints.stake || 0.35));
  const mtgMult = Math.max(1, config.martingaleMultiplier || 2.1);
  const ratioSwitch = Math.max(1, config.ratioConsecutivesToSwitch || 3);
  const ratioStep = Math.max(1, config.ratioStepRecovery || 3);
  const hunterLimit = Math.max(1, config.hunterCountLimit || 3);
  const hookThreshold = Math.max(1, config.lossHookThreshold || 1);
  const shiftThreshold = Math.max(1, config.virtualShiftsThreshold || 2);
  const tpTarget = Math.max(0, constraints.takeProfit || 0);
  const slLimit = Math.max(0, constraints.stopLoss || 0);
  const startupCapital = Math.max(1, constraints.initialBalance || 1000);

  let balance = startupCapital;
  let netPnl = 0;
  let peakPnl = 0;
  let maxDrawdown = 0;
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
  let isVirtualShifted = false;
  let consecutiveRealLosses = 0;
  let consecutiveVirtualLosses = 0;
  let isHuntingInReal = false;
  let ratioRecoveryState: RatioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
  let aiLastSignalCode = -1;
  let autoMtgAccumLoss = 0;

  let openCode = -1;
  let openStake = 0;
  let openRatio = 0.95;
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
    hitCapital = false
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
      status,
      hitSl,
      hitCapital,
      fullPackSessionsPassed: 0,
      fullPackSlHits: hitSl ? 1 : 0,
      fullPackNetPnl: netPnl,
      fullPackPeakConsec: maxConsecutiveLosses,
      fullPackPeakStake: maxStake,
    };
  };

  for (let idx = 0; idx < totalTicks; idx++) {
    const digit = digits[idx];
    let hunterPausedThisTick = false;

    if (openCode !== -1) {
      const won = didEncodedWin(openCode, digit);
      const tradeProfit = won ? round2(openStake * openRatio) : round2(-openStake);

      if (openIsVirtual) {
        if (won) {
          virtualWins += 1;
          if (config.isLossHookEnabled) {
            consecutiveVirtualLosses = 0;
          } else {
            isVirtualShifted = false;
            consecutiveRealLosses = 0;
          }
        } else {
          virtualLosses += 1;
          if (config.isLossHookEnabled) {
            consecutiveVirtualLosses += 1;
            if (consecutiveVirtualLosses >= hookThreshold) {
              isHuntingInReal = true;
            }
          }
        }
      } else {
        if (openStake > maxStake) maxStake = openStake;
        if (openStake > fullPackPeakStake) fullPackPeakStake = openStake;

        if (won) {
          wins += 1;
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
          losses += 1;
          const lossAmt = Math.abs(tradeProfit);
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

          if (!config.isLossHookEnabled && isDexStrategy && config.isVirtualShiftsEnabled) {
            consecutiveRealLosses += 1;
            if (consecutiveRealLosses >= shiftThreshold) {
              isVirtualShifted = true;
              consecutiveRealLosses = 0;
            }
          }
        }

        balance = round2(balance + tradeProfit);
        netPnl = round2(netPnl + tradeProfit);
        if (netPnl > peakPnl) peakPnl = netPnl;
        const dd = round2(peakPnl - netPnl);
        if (dd > maxDrawdown) maxDrawdown = dd;

        if (config.recoveryMode === 'ratio_recovery') {
          ratioRecoveryState = stepRatioRecoveryState(ratioRecoveryState, {
            won,
            stake: openStake,
            profit: tradeProfit,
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
          !won &&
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
          hunterPausedThisTick = true;
          isVirtualShifted = false;
          consecutiveRealLosses = 0;
          isHuntingInReal = false;
          consecutiveVirtualLosses = 0;
        }

        if (!hitMaxMtgReset && config.isHunterEnabled) {
          if (won) {
            isHunterActive = false;
            hunterStrikeCount = 0;
          } else {
            const wasHunterStrike = openIsHunter;
            isHunterActive = true;
            lastHunterCode = openCode;
            if (wasHunterStrike) {
              hunterStrikeCount += 1;
              if (config.isHunterCountEnabled && hunterStrikeCount >= hunterLimit) {
                hunterPausedThisTick = true;
                isHunterActive = false;
                hunterStrikeCount = 0;
              }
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
          isHuntingInReal = false;
          consecutiveVirtualLosses = 0;
          ratioRecoveryState = { ...DEFAULT_RATIO_RECOVERY_STATE };
        }
      }
      openCode = -1;
    }

    const nextCursor = idx + 1;
    if (!hunterPausedThisTick && nextCursor < totalTicks) {
      const useVirtualHook = config.isLossHookEnabled && !isHuntingInReal;
      const useVirtualShift =
        !config.isLossHookEnabled &&
        isDexStrategy &&
        config.isVirtualShiftsEnabled &&
        isVirtualShifted;
      const nextTradeIsVirtual = useVirtualHook || useVirtualShift;
      const hunterKickstarted = config.isHunterEnabled && isHunterActive && !nextTradeIsVirtual;

      let chosenCode = -1;
      const rawCode = signalCodes[idx];
      if (isAiTrade) {
        if (hunterKickstarted) {
          aiLastSignalCode = rawCode;
          chosenCode = lastHunterCode !== -1 ? lastHunterCode : rawCode;
        } else if (rawCode === -1) {
          aiLastSignalCode = -1;
        } else if (aiLastSignalCode !== rawCode) {
          aiLastSignalCode = rawCode;
          chosenCode = rawCode;
        }
      } else {
        chosenCode = hunterKickstarted ? (lastHunterCode !== -1 ? lastHunterCode : rawCode) : rawCode;
      }

      if (chosenCode !== -1) {
        const ratio = ratioByCode[chosenCode] || 0.95;
        let nextStake = baseStake;

        if (!nextTradeIsVirtual) {
          if (config.recoveryMode === 'ratio_recovery') {
            nextStake = getRatioRecoveryNextStake(ratioRecoveryState, baseStake, ratio);
          } else if (martingaleLevel > 0) {
            if (config.recoveryMode === 'auto_martingale') {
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
          if (nextStake > balance) {
            maxStake = Math.max(maxStake, nextStake);
            capturePrimary('stopped_sl', true, true);
            return primaryOut!;
          }
        }

        lastHunterCode = chosenCode;
        openCode = chosenCode;
        openStake = nextStake;
        openRatio = ratio;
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
  };
}

interface SignalPreset {
  label: string;
  patch: Partial<BacktestConfig>;
  signalCodes: Int8Array;
}

interface RiskProfile {
  mode: BacktestRecoveryMode;
  label: string;
  patch: Partial<BacktestConfig>;
}

function buildCoreRiskProfiles(
  strategy: BacktestStrategyId,
  constraints: OptimizationConstraints
): RiskProfile[] {
  const isDex = strategy === 'dex_even_odd' || strategy === 'dex_over_under';
  const isMatch = strategy === 'digit_match';
  const hunterLimit = Math.min(3, Math.max(1, constraints.maxMartingaleAllowed));
  const stdMults = isMatch ? [1.15, 1.3] : [1.8, 2.1];

  const profiles: RiskProfile[] = [];

  // 1. Standard Martingale sweep
  for (const m of stdMults) {
    profiles.push(
      {
        mode: 'standard',
        label: `Std ${m}x · Direct`,
        patch: {
          recoveryMode: 'standard',
          martingaleMultiplier: m,
          isHunterEnabled: false,
          isLossHookEnabled: false,
          isVirtualShiftsEnabled: false,
        },
      },
      {
        mode: 'standard',
        label: `Std ${m}x · Virt Hook(2)`,
        patch: {
          recoveryMode: 'standard',
          martingaleMultiplier: m,
          isHunterEnabled: false,
          isLossHookEnabled: true,
          lossHookThreshold: 2,
          isVirtualShiftsEnabled: false,
        },
      },
      {
        mode: 'standard',
        label: `Std ${m}x · Hunter(${hunterLimit})`,
        patch: {
          recoveryMode: 'standard',
          martingaleMultiplier: m,
          isHunterEnabled: true,
          isHunterCountEnabled: true,
          hunterCountLimit: hunterLimit,
          isLossHookEnabled: false,
          isVirtualShiftsEnabled: false,
        },
      }
    );
  }

  // 2. Auto Martingale sweep
  profiles.push(
    {
      mode: 'auto_martingale',
      label: 'Auto MTG · Direct',
      patch: {
        recoveryMode: 'auto_martingale',
        isHunterEnabled: false,
        isLossHookEnabled: false,
        isVirtualShiftsEnabled: false,
      },
    },
    {
      mode: 'auto_martingale',
      label: 'Auto MTG · Virt Hook(1)',
      patch: {
        recoveryMode: 'auto_martingale',
        isHunterEnabled: false,
        isLossHookEnabled: true,
        lossHookThreshold: 1,
        isVirtualShiftsEnabled: false,
      },
    },
    {
      mode: 'auto_martingale',
      label: 'Auto MTG · Virt Hook(2)',
      patch: {
        recoveryMode: 'auto_martingale',
        isHunterEnabled: false,
        isLossHookEnabled: true,
        lossHookThreshold: 2,
        isVirtualShiftsEnabled: false,
      },
    },
    {
      mode: 'auto_martingale',
      label: 'Auto MTG · Virt Hook(3)',
      patch: {
        recoveryMode: 'auto_martingale',
        isHunterEnabled: false,
        isLossHookEnabled: true,
        lossHookThreshold: 3,
        isVirtualShiftsEnabled: false,
      },
    },
    {
      mode: 'auto_martingale',
      label: `Auto MTG · Hunter(${hunterLimit})`,
      patch: {
        recoveryMode: 'auto_martingale',
        isHunterEnabled: true,
        isHunterCountEnabled: true,
        hunterCountLimit: hunterLimit,
        isLossHookEnabled: false,
        isVirtualShiftsEnabled: false,
      },
    }
  );

  // 3. Ratio Recovery sweep
  for (const [countSw, stepRec] of [
    [2, 3],
    [3, 3],
    [4, 3],
    [3, 4],
  ] as const) {
    profiles.push(
      {
        mode: 'ratio_recovery',
        label: `Ratio ${countSw}/${stepRec} · Direct`,
        patch: {
          recoveryMode: 'ratio_recovery',
          ratioConsecutivesToSwitch: countSw,
          ratioStepRecovery: stepRec,
          isHunterEnabled: false,
          isLossHookEnabled: false,
          isVirtualShiftsEnabled: false,
        },
      },
      {
        mode: 'ratio_recovery',
        label: `Ratio ${countSw}/${stepRec} · Virt Hook(2)`,
        patch: {
          recoveryMode: 'ratio_recovery',
          ratioConsecutivesToSwitch: countSw,
          ratioStepRecovery: stepRec,
          isHunterEnabled: false,
          isLossHookEnabled: true,
          lossHookThreshold: 2,
          isVirtualShiftsEnabled: false,
        },
      }
    );
  }

  if (isDex) {
    profiles.push(
      {
        mode: 'standard',
        label: `Std ${stdMults[0]}x · Virt Shift(2)`,
        patch: {
          recoveryMode: 'standard',
          martingaleMultiplier: stdMults[0],
          isHunterEnabled: false,
          isLossHookEnabled: false,
          isVirtualShiftsEnabled: true,
          virtualShiftsThreshold: 2,
        },
      },
      {
        mode: 'auto_martingale',
        label: 'Auto MTG · Virt Shift(2)',
        patch: {
          recoveryMode: 'auto_martingale',
          isHunterEnabled: false,
          isLossHookEnabled: false,
          isVirtualShiftsEnabled: true,
          virtualShiftsThreshold: 2,
        },
      },
      {
        mode: 'ratio_recovery',
        label: 'Ratio 3/3 · Virt Shift(2)',
        patch: {
          recoveryMode: 'ratio_recovery',
          ratioConsecutivesToSwitch: 3,
          ratioStepRecovery: 3,
          isHunterEnabled: false,
          isLossHookEnabled: false,
          isVirtualShiftsEnabled: true,
          virtualShiftsThreshold: 2,
        },
      }
    );
  }

  return profiles;
}

function buildFineRiskProfilesForMode(
  mode: BacktestRecoveryMode,
  strategy: BacktestStrategyId,
  constraints: OptimizationConstraints
): RiskProfile[] {
  const isDex = strategy === 'dex_even_odd' || strategy === 'dex_over_under';
  const isMatch = strategy === 'digit_match';

  const modeVariants: Array<{ label: string; patch: Partial<BacktestConfig> }> =
    mode === 'auto_martingale'
      ? [{ label: 'Auto MTG', patch: { recoveryMode: 'auto_martingale' } }]
      : mode === 'standard'
      ? (isMatch ? [1.1, 1.15, 1.25, 1.4] : [1.5, 1.8, 2.0, 2.1, 2.3]).map((m) => ({
          label: `Std ${m}x`,
          patch: { recoveryMode: 'standard', martingaleMultiplier: m },
        }))
      : [
          [2, 2],
          [2, 3],
          [3, 2],
          [3, 3],
          [3, 4],
          [4, 3],
          [4, 4],
          [5, 3],
        ].map(([sw, st]) => ({
          label: `Ratio ${sw}/${st}`,
          patch: {
            recoveryMode: 'ratio_recovery',
            ratioConsecutivesToSwitch: sw,
            ratioStepRecovery: st,
          },
        }));

  const protections: Array<{ label: string; patch: Partial<BacktestConfig> }> = [
    { label: 'Direct', patch: { isLossHookEnabled: false, isVirtualShiftsEnabled: false } },
    ...[1, 2, 3, 4].map((h) => ({
      label: `Virt Hook(${h})`,
      patch: { isLossHookEnabled: true, lossHookThreshold: h, isVirtualShiftsEnabled: false },
    })),
    ...(isDex
      ? [1, 2, 3].map((s) => ({
          label: `Virt Shift(${s})`,
          patch: {
            isLossHookEnabled: false,
            isVirtualShiftsEnabled: true,
            virtualShiftsThreshold: s,
          },
        }))
      : []),
  ];

  const hunterCap = Math.max(1, constraints.maxMartingaleAllowed);
  const hunters: Array<{ label: string; patch: Partial<BacktestConfig> }> = [
    { label: 'No Hunter', patch: { isHunterEnabled: false } },
    ...[2, 3, 4]
      .filter((lim) => lim <= Math.max(2, hunterCap))
      .map((lim) => ({
        label: `Hunter(${lim})`,
        patch: { isHunterEnabled: true, isHunterCountEnabled: true, hunterCountLimit: lim },
      })),
  ];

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
    parts.push(`Match Digit ${cfg.matchDigit}`);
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

  const makeEmptyModeSummaries = (): RecoveryModeBestSummary[] =>
    (['standard', 'auto_martingale', 'ratio_recovery'] as const).map((m) => ({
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

  // Precompute digits once
  const digits = new Uint8Array(totalTicks);
  for (let i = 0; i < totalTicks; i++) {
    const d = getDigit(pack.quotes[i], pack.symbol);
    digits[i] = d >= 0 && d <= 9 ? d : 0;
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

  if (strategy === 'ai_trade') {
    const aiMode: OptimizerAiMode = constraints.aiScannerMode ?? baseConfig.aiScannerMode ?? 'over_under';
    const overB = Math.max(0, Math.min(8, constraints.aiOverBarrier ?? baseConfig.barrier ?? 4));
    const underB = Math.max(1, Math.min(9, constraints.aiUnderBarrier ?? baseConfig.underBarrier ?? 5));
    const winMin = Math.max(3, Math.min(150, Math.floor(constraints.aiWindowMin ?? 5)));
    const winMax = Math.max(winMin, Math.min(winMin + 60, Math.floor(constraints.aiWindowMax ?? 30)));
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
    const windows = [150, 300, 500, 750, 1000, 1500, 2000];
    const lenPairs: Array<[number, number]> = [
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
        : [1, 2, 3, 4, 5];
    const windows = [250, 500, 1000];
    const lenPairs: Array<[number, number]> = [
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
    for (let streak = 2; streak <= 8; streak++) {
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
    for (let d = 0; d <= 9; d++) {
      signalPresets.push({
        label: `Digit Match ${d}`,
        patch: { matchDigit: d },
        signalCodes: buildDigitMatchSignalArray(digits, totalTicks, d),
      });
    }
  }

  const coreRisks = buildCoreRiskProfiles(strategy, constraints);
  const modes: BacktestRecoveryMode[] = ['standard', 'auto_martingale', 'ratio_recovery'];
  const fineByMode: Record<BacktestRecoveryMode, RiskProfile[]> = {
    standard: buildFineRiskProfilesForMode('standard', strategy, constraints),
    auto_martingale: buildFineRiskProfilesForMode('auto_martingale', strategy, constraints),
    ratio_recovery: buildFineRiskProfilesForMode('ratio_recovery', strategy, constraints),
  };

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

  const estimatedTotalTests =
    resetVariants.length *
    (signalPresets.length * coreRisks.length +
      3 * (fineByMode.standard.length + fineByMode.auto_martingale.length + fineByMode.ratio_recovery.length));

  let lastYieldAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let bestNetSeen: number | null = null;

  // Stage 1: Sweep ALL signal presets (+1 steps, NO truncation) x Core Risk Profiles x Reset Mode across all 3 Recovery Modes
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
          signalCodes: preset.signalCodes,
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
          validByMode[cfg.recoveryMode].push({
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
        if (now - lastYieldAt >= 36) {
          lastYieldAt = now;
          onProgress?.({
            phase: 'signals',
            label: `Stage 1/3 · ${recoveryModeLabel(cfg.recoveryMode)} · ${preset.label}${rv.badge}`,
            testedCount: stats.tested,
            totalCount: Math.max(stats.tested + 1, estimatedTotalTests),
            percent: Math.min(50, Math.max(5, Math.round((stats.tested / Math.max(1, estimatedTotalTests)) * 85))),
            passedCount: stats.passed,
            bestNetPnl: bestNetSeen,
          });
          await yieldToUi();
        }
      }
    }
  }

  // Stage 2: Deep Fine-Tuning separately for EACH recovery mode across Virtual Hook, Virtual Shifts, Hunter Protocol & Reset Mode
  for (const mode of modes) {
    const topPresets = Array.from(stage1PresetBestByMode[mode].values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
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
            signalCodes: preset.signalCodes,
            config: cfg,
            constraints,
            ratioByCode,
          });

          const verdict = classifyAndRecord(cfg, out);
          if (verdict.passedPrimary) {
            validByMode[mode].push({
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
          if (now - lastYieldAt >= 36) {
            lastYieldAt = now;
            onProgress?.({
              phase: 'risk',
              label: `Stage 2/3 · Tuning ${recoveryModeLabel(mode)} · ${preset.label}${rv.badge}`,
              testedCount: stats.tested,
              totalCount: Math.max(stats.tested + 1, estimatedTotalTests),
              percent: Math.min(82, Math.max(50, Math.round((stats.tested / Math.max(1, estimatedTotalTests)) * 82))),
              passedCount: stats.passed,
              bestNetPnl: bestNetSeen,
            });
            await yieldToUi();
          }
        }
      }
    }
  }

  // Pick diverse top candidates: guarantee best distinct results from EACH recovery mode, then fill up to 12 overall
  const sortEntries = (arr: CandidateEntry[]) =>
    arr.slice().sort((a, b) => {
      if (a.passedStrict !== b.passedStrict) return a.passedStrict ? -1 : 1;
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

  // Up to 3 distinct winners per recovery mode first
  for (const mode of modes) {
    const sorted = sortEntries(validByMode[mode]);
    let picked = 0;
    for (const entry of sorted) {
      if (tryPick(entry, picked === 0)) {
        picked++;
        if (picked >= 3) break;
      }
    }
  }

  // Fill up to 12 total with highest-scoring distinct remaining configs across all modes
  const allValidSorted = sortEntries([
    ...validByMode.standard,
    ...validByMode.auto_martingale,
    ...validByMode.ratio_recovery,
  ]);
  for (const entry of allValidSorted) {
    if (chosenToVerify.length >= 12) break;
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
        (limitMode !== 'consecutive' ||
          constraints.maxMartingaleAllowed <= 0 ||
          entry.out.fullPackPeakConsec <= constraints.maxMartingaleAllowed) &&
        (limitMode !== 'stake' ||
          constraints.maxStakeAllowed <= 0 ||
          entry.out.fullPackPeakStake <= constraints.maxStakeAllowed));

    // Compute exact drawdown and peak martingale level directly from verified trades ledger
    let exactRunningPnl = 0;
    let exactPeakPnl = 0;
    let exactMaxDrawdown = 0;
    let exactPeakMtgLevel = 0;
    let exactLossStreak = 0;
    for (let tIdx = st.trades.length - 1; tIdx >= 0; tIdx--) {
      const tr = st.trades[tIdx];
      if (!tr || tr.isVirtual || tr.status === 'open') continue;
      if (tr.martingaleLevel > exactPeakMtgLevel) exactPeakMtgLevel = tr.martingaleLevel;
      if (tr.status === 'lost') {
        exactLossStreak += 1;
        if (exactLossStreak > exactPeakMtgLevel) exactPeakMtgLevel = exactLossStreak;
      } else if (tr.status === 'won') {
        exactLossStreak = 0;
      }
      exactRunningPnl = round2(exactRunningPnl + tr.profit);
      if (exactRunningPnl > exactPeakPnl) exactPeakPnl = exactRunningPnl;
      const dd = round2(exactPeakPnl - exactRunningPnl);
      if (dd > exactMaxDrawdown) exactMaxDrawdown = dd;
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
