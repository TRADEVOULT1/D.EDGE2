import { StrategyType, Tick } from './deriv-types';
import { getDigit, getMarketPrecision } from './simulation-engine';

export const MAGIC_BOX_MIN_ACCURACY = 60;

export interface MagicSignalResult {
  type: 'even' | 'odd' | 'over' | 'under';
  text: string;
  confidence: number;
  predictedWinRate: number;
  barrier?: number;
  reasons: string[];
}

export interface MagicCandidateMetrics {
  type: 'even' | 'odd' | 'over' | 'under';
  projAgree: boolean;
  baselinePct: number;
  windowRate: number;
  microRate: number;
  markov1Rate: number;
  markov2Rate: number;
  oppStreak: number;
  compositeProb: number;
  confidence: number;
}

export interface MagicBoxAnalysis {
  currentPrice: number;
  prevPrice: number;
  diff: number;
  avgDiff: number;
  emaVelocity: number;
  sampleCount: number;
  plusPrice: number;
  minusPrice: number;
  plusDigit: number;
  minusDigit: number;
  precision: number;
  isReady: boolean;
  minConfidenceRequired: number;
  signal: MagicSignalResult | null;
  bestCandidate: MagicCandidateMetrics | null;
  verifiedWinRate: number | null;
  verifiedWins: number;
  verifiedTotal: number;
}

function evaluateSliceAtEnd(
  chronologicalTicksNewestLast: Tick[],
  digits: number[],
  symbol: string,
  strategyType: StrategyType,
  sampleSize: number,
  overB: number,
  underB: number,
  minAccuracyRequired: number = MAGIC_BOX_MIN_ACCURACY
): {
  plusPrice: number;
  minusPrice: number;
  plusDigit: number;
  minusDigit: number;
  avgDiff: number;
  emaVelocity: number;
  diff: number;
  precision: number;
  signal: MagicSignalResult | null;
  bestCandidate: MagicCandidateMetrics | null;
} {
  const precision = getMarketPrecision(symbol);
  const scale = Math.pow(10, precision);
  const toInt = (p: number) => Math.round(p * scale);

  const len = chronologicalTicksNewestLast.length;
  const currentPrice = chronologicalTicksNewestLast[len - 1].quote;
  const prevPrice = chronologicalTicksNewestLast[len - 2].quote;
  const currentInt = toInt(currentPrice);
  const prevInt = toInt(prevPrice);
  const diff = (currentInt - prevInt) / scale;

  const windowStart = Math.max(0, len - sampleSize);
  const windowTicks = chronologicalTicksNewestLast.slice(windowStart);

  let totalAbsInt = 0;
  let deltaCount = 0;
  let emaAbsInt = 0;
  const alpha = 0.25;
  const signedIntDeltas: number[] = [];

  for (let i = 1; i < windowTicks.length; i++) {
    const dInt = toInt(windowTicks[i].quote) - toInt(windowTicks[i - 1].quote);
    const absInt = Math.abs(dInt);
    signedIntDeltas.push(dInt);
    totalAbsInt += absInt;
    deltaCount += 1;
    emaAbsInt = deltaCount === 1 ? absInt : alpha * absInt + (1 - alpha) * emaAbsInt;
  }

  const avgAbsInt = deltaCount > 0 ? totalAbsInt / deltaCount : 1;
  const avgDiff = avgAbsInt / scale;
  const emaVelocity = (emaAbsInt > 0 ? emaAbsInt : avgAbsInt) / scale;

  const recentSlice = signedIntDeltas.slice(-12);
  const avgSignedRecent =
    recentSlice.length > 0
      ? recentSlice.reduce((acc, v) => acc + v, 0) / recentSlice.length
      : 0;
  const baseEma = emaAbsInt > 0 ? emaAbsInt : avgAbsInt || 1;
  const momentumRatio = Math.max(-1, Math.min(1, avgSignedRecent / baseEma));

  const bullMultiplier =
    1 + 0.35 * Math.max(0, momentumRatio) - 0.15 * Math.max(0, -momentumRatio);
  const bearMultiplier =
    1 + 0.35 * Math.max(0, -momentumRatio) - 0.15 * Math.max(0, momentumRatio);

  const upStepInt = Math.max(1, Math.round(baseEma * bullMultiplier));
  const downStepInt = Math.max(1, Math.round(baseEma * bearMultiplier));

  const plusPriceInt = currentInt + upStepInt;
  const minusPriceInt = currentInt - downStepInt;
  const plusPrice = plusPriceInt / scale;
  const minusPrice = minusPriceInt / scale;
  const plusDigit = Math.abs(plusPriceInt) % 10;
  const minusDigit = Math.abs(minusPriceInt) % 10;

  const isReady = len >= 15;

  const windowDigits = digits.slice(windowStart);
  const microDigits = digits.slice(Math.max(0, digits.length - 12));
  const currentDigit = digits[digits.length - 1];

  const types: ('even' | 'odd' | 'over' | 'under')[] =
    strategyType === 'over_under' ? ['over', 'under'] : ['even', 'odd'];

  const matchesDir = (d: number, dir: 'even' | 'odd' | 'over' | 'under'): boolean => {
    if (dir === 'even') return d % 2 === 0;
    if (dir === 'odd') return d % 2 !== 0;
    if (dir === 'over') return d > overB;
    return d < underB;
  };

  const getBaselinePct = (dir: 'even' | 'odd' | 'over' | 'under'): number => {
    if (dir === 'even' || dir === 'odd') return 50;
    if (dir === 'over') return Math.max(10, (9 - overB) * 10);
    return Math.max(10, underB * 10);
  };

  const evaluateCandidate = (dir: 'even' | 'odd' | 'over' | 'under'): MagicCandidateMetrics => {
    const baselinePct = getBaselinePct(dir);
    const projAgree =
      dir === 'even'
        ? plusDigit % 2 === 0 && minusDigit % 2 === 0
        : dir === 'odd'
          ? plusDigit % 2 !== 0 && minusDigit % 2 !== 0
          : dir === 'over'
            ? plusDigit > overB && minusDigit > overB
            : plusDigit < underB && minusDigit < underB;

    const windowWins = windowDigits.reduce((acc, d) => acc + (matchesDir(d, dir) ? 1 : 0), 0);
    const windowRate = windowDigits.length > 0 ? (windowWins / windowDigits.length) * 100 : baselinePct;

    const microWins = microDigits.reduce((acc, d) => acc + (matchesDir(d, dir) ? 1 : 0), 0);
    const microRate = microDigits.length > 0 ? (microWins / microDigits.length) * 100 : baselinePct;

    // 1-step conditional Markov transition from exact current last digit
    let m1Total = 0;
    let m1Wins = 0;
    for (let i = 0; i < digits.length - 1; i++) {
      if (digits[i] === currentDigit) {
        m1Total += 1;
        if (matchesDir(digits[i + 1], dir)) m1Wins += 1;
      }
    }
    const prior = baselinePct / 100;
    const markov1Rate = ((m1Wins + 2 * prior) / (m1Total + 2)) * 100;

    // 2-step state transition (previous outcome pair -> next outcome)
    const stateCode = (d: number) => (matchesDir(d, dir) ? 1 : 0);
    const prevState = digits.length >= 2 ? stateCode(digits[digits.length - 2]) : 0;
    const currState = stateCode(currentDigit);
    let m2Total = 0;
    let m2Wins = 0;
    for (let i = 1; i < digits.length - 1; i++) {
      if (stateCode(digits[i - 1]) === prevState && stateCode(digits[i]) === currState) {
        m2Total += 1;
        if (matchesDir(digits[i + 1], dir)) m2Wins += 1;
      }
    }
    const markov2Rate = ((m2Wins + 3 * prior) / (m2Total + 3)) * 100;

    let oppStreak = 0;
    for (let i = digits.length - 1; i >= 0; i--) {
      if (!matchesDir(digits[i], dir)) oppStreak += 1;
      else break;
    }

    const streakBonus = oppStreak >= 2 ? Math.min(8, (oppStreak - 1) * 2.5) : 0;
    const compositeProb = Math.min(
      98,
      0.35 * markov1Rate + 0.25 * markov2Rate + 0.25 * microRate + 0.15 * windowRate + streakBonus
    );

    const alignmentBonus =
      (projAgree ? 10 : -15) +
      (microRate >= baselinePct ? 3 : 0) +
      (markov1Rate >= baselinePct + 2 ? 4 : 0) +
      (oppStreak >= 2 ? 2 : 0);

    const confidence = Math.max(
      0,
      Math.min(99, Math.round(compositeProb + alignmentBonus))
    );

    return {
      type: dir,
      projAgree,
      baselinePct,
      windowRate,
      microRate,
      markov1Rate,
      markov2Rate,
      oppStreak,
      compositeProb,
      confidence,
    };
  };

  const candA = evaluateCandidate(types[0]);
  const candB = evaluateCandidate(types[1]);

  // Evaluate whichever direction has dual-projection alignment on its own live edge;
  // if both align (e.g., overlapping barriers), pick the higher confidence / edge setup.
  const alignedCandidates = [candA, candB].filter((c) => c.projAgree);
  const scoreForRank = (c: MagicCandidateMetrics) =>
    (c.projAgree ? 1000 : 0) + c.confidence + (c.compositeProb - c.baselinePct);

  const bestCandidate =
    alignedCandidates.length === 1
      ? alignedCandidates[0]
      : scoreForRank(candA) >= scoreForRank(candB)
        ? candA
        : candB;

  let signal: MagicSignalResult | null = null;
  if (isReady && bestCandidate.projAgree) {
    const oppCandidate = bestCandidate.type === candA.type ? candB : candA;
    const scaledMinEdge = 1.5 * ((100 - bestCandidate.baselinePct) / 50);
    const hasLiveEdge =
      bestCandidate.compositeProb >= Math.max(51.5, bestCandidate.baselinePct + scaledMinEdge) ||
      bestCandidate.microRate >= bestCandidate.baselinePct + 6 ||
      bestCandidate.markov1Rate >= bestCandidate.baselinePct + 5 ||
      bestCandidate.oppStreak >= 2;

    const notContradictedByAlignedOpp =
      !oppCandidate.projAgree || bestCandidate.confidence >= oppCandidate.confidence;

    if (
      bestCandidate.confidence >= minAccuracyRequired &&
      hasLiveEdge &&
      notContradictedByAlignedOpp
    ) {
      const reasons: string[] = ['Dual Projection Aligned'];
      if (bestCandidate.markov1Rate >= bestCandidate.baselinePct + 3) {
        reasons.push(`Markov ${bestCandidate.markov1Rate.toFixed(0)}%`);
      }
      if (bestCandidate.microRate >= bestCandidate.baselinePct + 3) {
        reasons.push(`Pulse ${bestCandidate.microRate.toFixed(0)}%`);
      }
      if (bestCandidate.oppStreak >= 2) {
        reasons.push(`${bestCandidate.oppStreak}x Reversion`);
      }

      const barrier =
        bestCandidate.type === 'over'
          ? overB
          : bestCandidate.type === 'under'
            ? underB
            : undefined;

      const text =
        bestCandidate.type === 'even'
          ? 'TRADE EVEN'
          : bestCandidate.type === 'odd'
            ? 'TRADE ODD'
            : bestCandidate.type === 'over'
              ? `TRADE OVER ${overB}`
              : `TRADE UNDER ${underB}`;

      signal = {
        type: bestCandidate.type,
        text,
        confidence: bestCandidate.confidence,
        predictedWinRate: Math.round(bestCandidate.compositeProb),
        barrier,
        reasons,
      };
    }
  }

  return {
    plusPrice,
    minusPrice,
    plusDigit,
    minusDigit,
    avgDiff,
    emaVelocity,
    diff,
    precision,
    signal,
    bestCandidate,
  };
}

export function analyzeMagicBox(params: {
  ticks: Tick[];
  symbol: string;
  strategyType: StrategyType;
  tickSample?: string | number;
  overBarrier?: string | number;
  underBarrier?: string | number;
  minAccuracy?: string | number;
  includeBacktest?: boolean;
}): MagicBoxAnalysis | null {
  const {
    ticks,
    symbol,
    strategyType,
    tickSample = 100,
    overBarrier = 4,
    underBarrier = 5,
    minAccuracy = MAGIC_BOX_MIN_ACCURACY,
    includeBacktest = true,
  } = params;

  const validTicks = (ticks || []).filter(
    (t) => t && Number.isFinite(t.quote)
  );
  if (validTicks.length < 2) return null;

  const parsedSample = parseInt(String(tickSample || '100'), 10);
  const sampleSize = Math.max(
    15,
    Math.min(validTicks.length, Number.isFinite(parsedSample) ? parsedSample : 100)
  );

  const parsedOver = parseInt(String(overBarrier ?? '4'), 10);
  const overB = Number.isFinite(parsedOver) ? Math.max(0, Math.min(8, parsedOver)) : 4;

  const parsedUnder = parseInt(String(underBarrier ?? '5'), 10);
  const underB = Number.isFinite(parsedUnder) ? Math.max(1, Math.min(9, parsedUnder)) : 5;

  const workingTicks = validTicks.slice(0, Math.min(validTicks.length, Math.max(sampleSize, 250)));
  const chronologicalTicks = [...workingTicks].reverse();
  const digits = chronologicalTicks.map((t) => getDigit(t.quote, symbol));

  const parsedMinAcc = parseFloat(String(minAccuracy ?? MAGIC_BOX_MIN_ACCURACY));
  const resolvedMinAccuracy = Number.isFinite(parsedMinAcc)
    ? Math.max(0, Math.min(99, parsedMinAcc))
    : MAGIC_BOX_MIN_ACCURACY;

  const currentEval = evaluateSliceAtEnd(
    chronologicalTicks,
    digits,
    symbol,
    strategyType,
    sampleSize,
    overB,
    underB,
    resolvedMinAccuracy
  );

  let verifiedWins = 0;
  let verifiedTotal = 0;
  const totalChron = chronologicalTicks.length;
  const backtestLookback = 80;
  const startIdx = Math.max(20, totalChron - backtestLookback);

  if (includeBacktest && totalChron >= 25) {
    for (let endIdx = startIdx; endIdx < totalChron - 1; endIdx++) {
      const subTicks = chronologicalTicks.slice(0, endIdx + 1);
      const subDigits = digits.slice(0, endIdx + 1);
      const pastEval = evaluateSliceAtEnd(
        subTicks,
        subDigits,
        symbol,
        strategyType,
        Math.min(sampleSize, subTicks.length),
        overB,
        underB,
        resolvedMinAccuracy
      );
      if (!pastEval.signal) continue;

      const nextDigit = digits[endIdx + 1];
      if (Number.isNaN(nextDigit)) continue;

      verifiedTotal += 1;
      const sigType = pastEval.signal.type;
      const won =
        sigType === 'even'
          ? nextDigit % 2 === 0
          : sigType === 'odd'
            ? nextDigit % 2 !== 0
            : sigType === 'over'
              ? nextDigit > overB
              : nextDigit < underB;
      if (won) verifiedWins += 1;
    }
  }

  const verifiedWinRate =
    verifiedTotal > 0 ? Math.round((verifiedWins / verifiedTotal) * 1000) / 10 : null;

  return {
    currentPrice: chronologicalTicks[totalChron - 1].quote,
    prevPrice: chronologicalTicks[totalChron - 2].quote,
    diff: currentEval.diff,
    avgDiff: currentEval.avgDiff,
    emaVelocity: currentEval.emaVelocity,
    sampleCount: Math.min(sampleSize, validTicks.length),
    plusPrice: currentEval.plusPrice,
    minusPrice: currentEval.minusPrice,
    plusDigit: currentEval.plusDigit,
    minusDigit: currentEval.minusDigit,
    precision: currentEval.precision,
    isReady: validTicks.length >= 15,
    minConfidenceRequired: resolvedMinAccuracy,
    signal: currentEval.signal,
    bestCandidate: currentEval.bestCandidate,
    verifiedWinRate,
    verifiedWins,
    verifiedTotal,
  };
}
