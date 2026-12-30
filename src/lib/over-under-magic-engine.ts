import { getDigit } from './simulation-engine';

export interface OverUnderMagicTick {
  quote: number;
  epoch: number;
  id?: string | number;
}

export interface OverUnderMagicInput {
  ticks: OverUnderMagicTick[]; // newest-first (index 0 = latest tick)
  symbol: string;
  overBarrierRaw?: string;
  underBarrierRaw?: string;
  isRecoveryBarrierEnabled?: boolean;
  overRecoveryBarrierRaw?: string;
  underRecoveryBarrierRaw?: string;
  isRecovery?: boolean;
  tradeOver?: boolean;
  tradeUnder?: boolean;
  dominanceDiffThresholdRaw?: string;
  consecutiveCountRaw?: string;
  entryDigitsRaw?: string;
  maxSampleSize?: number;
}

export interface OverUnderMagicSignal {
  type: 'over' | 'under';
  barrier: number;
  baseBarrier: number;
  symbol: string;
  overPct: number;
  underPct: number;
  diffPct: number;
  latestDigit: number;
  usedRecoveryBarrier: boolean;
}

function clampBarrier(raw: string | undefined, fallback: number, min: number, max: number): number {
  const firstPart = String(raw ?? '').split(',')[0].trim();
  const parsed = parseInt(firstPart, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function parseEntryDigitsMask(raw?: string): Set<number> {
  const result = new Set<number>();
  const text = String(raw ?? '').trim();
  if (!text) return result;
  for (const ch of text) {
    if (ch >= '0' && ch <= '9') {
      result.add(parseInt(ch, 10));
    }
  }
  return result;
}

export function evaluateOverUnderMagicSignal(
  input: OverUnderMagicInput
): OverUnderMagicSignal | null {
  const {
    ticks,
    symbol,
    overBarrierRaw,
    underBarrierRaw,
    isRecoveryBarrierEnabled = false,
    overRecoveryBarrierRaw,
    underRecoveryBarrierRaw,
    isRecovery = false,
    tradeOver = true,
    tradeUnder = true,
    dominanceDiffThresholdRaw,
    consecutiveCountRaw,
    entryDigitsRaw,
    maxSampleSize = 10000,
  } = input;

  if (!ticks || ticks.length === 0) return null;
  if (!tradeOver && !tradeUnder) return null;

  const baseOverBarrier = clampBarrier(overBarrierRaw, 4, 0, 8);
  const baseUnderBarrier = clampBarrier(underBarrierRaw, 5, 1, 9);

  const latestDigit = getDigit(ticks[0].quote, symbol);
  if (Number.isNaN(latestDigit)) return null;

  const parsedConsec = parseInt(String(consecutiveCountRaw ?? '1'), 10);

  // 1. Neural Trigger Mask (Entry Digits) + Classic Trigger (Consecutive Count)
  // When Entry Digits are provided (e.g. "1,2,3") and Consecutive Count is N (e.g. 2 or 3),
  // wait until the last N consecutive ticks are ALL in the listed digits (in any order).
  const entryMask = parseEntryDigitsMask(entryDigitsRaw);
  const maskReqConsec =
    entryMask.size > 0
      ? Number.isFinite(parsedConsec) && parsedConsec >= 1
        ? parsedConsec
        : 1
      : 0;
  if (entryMask.size > 0) {
    if (ticks.length < maskReqConsec) return null;
    for (let i = 0; i < maskReqConsec; i++) {
      const d = getDigit(ticks[i].quote, symbol);
      if (Number.isNaN(d) || !entryMask.has(d)) {
        return null;
      }
    }
  }

  // 2. Compute Over/Under dominance over live tick stream (matches OverUnderBar)
  const sample = ticks.slice(0, maxSampleSize);
  let overCount = 0;
  let underCount = 0;
  for (let i = 0; i < sample.length; i++) {
    const d = getDigit(sample[i].quote, symbol);
    if (Number.isNaN(d)) continue;
    if (d > baseOverBarrier) overCount++;
    if (d < baseUnderBarrier) underCount++;
  }
  const overPct = (overCount / sample.length) * 100;
  const underPct = (underCount / sample.length) * 100;
  const diffPct = Math.abs(overPct - underPct);

  // 3. Dominance Alpha Filter
  const parsedDiff = parseFloat(String(dominanceDiffThresholdRaw ?? '0'));
  const minDiff = Number.isFinite(parsedDiff) && parsedDiff > 0 ? parsedDiff : 0;
  if (minDiff > 0 && diffPct < minDiff) {
    return null;
  }

  // 4. Directional Execution (Hedge Selector)
  let chosenType: 'over' | 'under';
  if (tradeOver && !tradeUnder) {
    chosenType = 'over';
  } else if (!tradeOver && tradeUnder) {
    chosenType = 'under';
  } else {
    chosenType = overPct >= underPct ? 'over' : 'under';
  }

  // 5. Classic Trigger (Consecutive Count) when Neural Trigger Mask is blank
  // Default '1' (or '0' / blank) fires immediately; values >= 2 require N consecutive digits on the chosen side.
  if (entryMask.size === 0) {
    const reqConsec = Number.isFinite(parsedConsec) && parsedConsec >= 2 ? parsedConsec : 0;
    if (reqConsec >= 2) {
      if (ticks.length < reqConsec) return null;
      for (let i = 0; i < reqConsec; i++) {
        const d = getDigit(ticks[i].quote, symbol);
        if (Number.isNaN(d)) return null;
        if (chosenType === 'over' && !(d > baseOverBarrier)) return null;
        if (chosenType === 'under' && !(d < baseUnderBarrier)) return null;
      }
    }
  }

  // 6. Recovery Barrier Protocol (Dual Recovery)
  const useRecoveryBarrier = Boolean(isRecoveryBarrierEnabled && isRecovery);
  const baseBarrier = chosenType === 'over' ? baseOverBarrier : baseUnderBarrier;
  const activeBarrier = useRecoveryBarrier
    ? chosenType === 'over'
      ? clampBarrier(overRecoveryBarrierRaw, baseOverBarrier, 0, 8)
      : clampBarrier(underRecoveryBarrierRaw, baseUnderBarrier, 1, 9)
    : baseBarrier;

  return {
    type: chosenType,
    barrier: activeBarrier,
    baseBarrier,
    symbol,
    overPct,
    underPct,
    diffPct,
    latestDigit,
    usedRecoveryBarrier: useRecoveryBarrier,
  };
}
