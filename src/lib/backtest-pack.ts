import type { BacktestPackMeta, BacktestTickPack, DiscoveredPattern } from './deriv-types';
import { getDigit } from './simulation-engine';

export interface DerivVolatilityLimitInfo {
  symbol: string;
  marketLabel: string;
  isOneSecond: boolean;
  intervalSeconds: number;
  ticksPerDay: number;
  maxTicksPerRequest: number;
  batchesPerDay: number;
  derivRetentionDays: number;
  recommendedMaxDays: number;
  maxDays: number;
}

export function getDerivVolatilityLimits(symbol: string, displayName?: string): DerivVolatilityLimitInfo {
  const upper = String(symbol || 'R_10').toUpperCase();
  const isOneSecond = upper.startsWith('1HZ') || Boolean(displayName && /\(1s\)/i.test(displayName));
  const isStep = upper.startsWith('STPRNG') || Boolean(displayName && /step index/i.test(displayName));
  const isJump = upper.startsWith('JD') || Boolean(displayName && /\bjump\b/i.test(displayName));
  const isBullBear = upper === 'RDBULL' || upper === 'RDBEAR' || Boolean(displayName && /\b(bull|bear) market\b/i.test(displayName));
  const intervalSeconds = isOneSecond ? 1 : 2;
  const ticksPerDay = isOneSecond ? 86400 : 43200;
  const maxTicksPerRequest = 5000;
  const batchesPerDay = Math.ceil(ticksPerDay / maxTicksPerRequest);
  const derivRetentionDays = 60;
  const recommendedMaxDays = isOneSecond ? 14 : 30;
  const marketLabel = isOneSecond
    ? '1-Second Volatility'
    : isStep
      ? 'Step Index'
      : isJump
        ? 'Jump Index'
        : isBullBear
          ? 'Daily Reset (Bull/Bear)'
          : 'Standard 2-Second Volatility';

  return {
    symbol: upper,
    marketLabel,
    isOneSecond,
    intervalSeconds,
    ticksPerDay,
    maxTicksPerRequest,
    batchesPerDay,
    derivRetentionDays,
    recommendedMaxDays,
    maxDays: derivRetentionDays,
  };
}

function decodePatternKey(key: number, len: number, mode: 'even_odd' | 'over_under'): string {
  const high = mode === 'even_odd' ? 'E' : 'H';
  const low = mode === 'even_odd' ? 'O' : 'L';
  let seq = '';
  for (let b = len - 1; b >= 0; b--) {
    seq += (key & (1 << b)) !== 0 ? high : low;
  }
  return seq;
}

export function scanPatternsFromDigits(params: {
  digits: Uint8Array;
  symBits: Uint8Array;
  startIdx: number;
  endIdx: number; // exclusive
  mode: 'even_odd' | 'over_under';
  barrier: number;
  minLen: number;
  maxLen: number;
}): DiscoveredPattern[] {
  const { digits, symBits, startIdx, endIdx, mode, barrier, minLen, maxLen } = params;
  const winLen = endIdx - startIdx;
  if (winLen <= 0) return [];

  const safeBarrier = Math.max(0, Math.min(8, barrier));
  const underBarrier = 9 - safeBarrier;
  const safeMinLen = Math.max(2, Math.min(7, minLen));
  const safeMaxLen = Math.max(safeMinLen, Math.min(8, maxLen));

  const results: DiscoveredPattern[] = [];
  const isEvenOdd = mode === 'even_odd';

  // Reusable max-size typed buffers (maxLen <= 8 => 256 slots)
  const maxSlots = 1 << safeMaxLen;
  const posArr = new Int32Array(maxSlots);
  const negArr = new Int32Array(maxSlots);
  const totalArr = new Int32Array(maxSlots);
  const seenArr = new Uint8Array(maxSlots);
  const seenOrder: number[] = [];

  for (let len = safeMinLen; len <= safeMaxLen; len++) {
    const limit = winLen - len - 3;
    if (limit <= 0) continue;

    const slots = 1 << len;
    const mask = slots - 1;
    posArr.fill(0, 0, slots);
    negArr.fill(0, 0, slots);
    totalArr.fill(0, 0, slots);
    seenArr.fill(0, 0, slots);
    seenOrder.length = 0;

    let key = 0;
    for (let k = 0; k < len - 1; k++) {
      key = (key << 1) | symBits[startIdx + k];
    }

    for (let i = 0; i < limit; i++) {
      key = ((key << 1) | symBits[startIdx + i + len - 1]) & mask;
      if (seenArr[key] === 0) {
        seenArr[key] = 1;
        seenOrder.push(key);
      }

      const nextBase = startIdx + i + len;
      if (isEvenOdd) {
        const p = symBits[nextBase] + symBits[nextBase + 1] + symBits[nextBase + 2];
        posArr[key] += p;
        negArr[key] += 3 - p;
      } else {
        const d1 = digits[nextBase];
        const d2 = digits[nextBase + 1];
        const d3 = digits[nextBase + 2];
        let p = 0;
        let n = 0;
        if (d1 > safeBarrier) p++;
        if (d1 < underBarrier) n++;
        if (d2 > safeBarrier) p++;
        if (d2 < underBarrier) n++;
        if (d3 > safeBarrier) p++;
        if (d3 < underBarrier) n++;
        posArr[key] += p;
        negArr[key] += n;
      }
      totalArr[key] += 3;
    }

    for (let idx = 0; idx < seenOrder.length; idx++) {
      const k = seenOrder[idx];
      const total = totalArr[k];
      if (total < 6) continue;

      const posProb = (posArr[k] / total) * 100;
      const negProb = (negArr[k] / total) * 100;

      const bestOutcome = isEvenOdd
        ? posProb >= negProb
          ? 'EVEN'
          : 'ODD'
        : posProb >= negProb
        ? `OVER ${safeBarrier}`
        : `UNDER ${underBarrier}`;

      results.push({
        sequence: decodePatternKey(k, len, mode),
        occurrences: total / 3,
        evenProb: isEvenOdd ? posProb : 0,
        oddProb: isEvenOdd ? negProb : 0,
        overProb: isEvenOdd ? 0 : posProb,
        underProb: isEvenOdd ? 0 : negProb,
        bestOutcome,
        confidence: posProb >= negProb ? posProb : negProb,
      });
    }
  }

  return results.sort((a, b) => b.confidence - a.confidence).slice(0, 50);
}

export function scanPatternsFromPrices(params: {
  prices: number[];
  symbol: string;
  mode: 'even_odd' | 'over_under';
  barrier: number;
  minLen: number;
  maxLen: number;
}): DiscoveredPattern[] {
  const { prices, symbol, mode, barrier, minLen, maxLen } = params;
  if (!prices || prices.length === 0) return [];

  const safeBarrier = Math.max(0, Math.min(8, barrier));
  const len = prices.length;
  const digits = new Uint8Array(len);
  const symBits = new Uint8Array(len);

  if (mode === 'even_odd') {
    for (let i = 0; i < len; i++) {
      const d = getDigit(prices[i], symbol);
      digits[i] = d;
      symBits[i] = d % 2 === 0 ? 1 : 0;
    }
  } else {
    for (let i = 0; i < len; i++) {
      const d = getDigit(prices[i], symbol);
      digits[i] = d;
      symBits[i] = d > safeBarrier ? 1 : 0;
    }
  }

  return scanPatternsFromDigits({
    digits,
    symBits,
    startIdx: 0,
    endIdx: len,
    mode,
    barrier: safeBarrier,
    minLen,
    maxLen,
  });
}

export interface BacktestPackAnalysis {
  totalTicks: number;
  digitCounts: number[];
  digitPercentages: number[];
  evenPct: number;
  oddPct: number;
  overPct: number;
  underPct: number;
  discoveredPatterns: DiscoveredPattern[];
  simulation: {
    patternSequence: string;
    outcomeLabel: string;
    signalsFound: number;
    wins: number;
    losses: number;
    winRate: number;
    maxConsecutiveLosses: number;
    netPnl: number;
  } | null;
}

export function analyzeBacktestTickPack(params: {
  pack: BacktestTickPack;
  mode: 'even_odd' | 'over_under';
  barrier: number;
  minLen: number;
  maxLen: number;
  stake: number;
  payoutRatioResolver: (contractType: 'even' | 'odd' | 'over' | 'under', barrier?: number) => number;
}): BacktestPackAnalysis {
  const { pack, mode, barrier, minLen, maxLen, stake, payoutRatioResolver } = params;
  const safeBarrier = Math.max(0, Math.min(8, barrier));
  const underBarrier = 9 - safeBarrier;

  const digitCounts = Array(10).fill(0);
  const digits: number[] = new Array(pack.quotes.length);
  let evenCount = 0;
  let overCount = 0;
  let underCount = 0;

  for (let i = 0; i < pack.quotes.length; i++) {
    const d = getDigit(pack.quotes[i], pack.symbol);
    digits[i] = d;
    if (d >= 0 && d <= 9) {
      digitCounts[d]++;
      if (d % 2 === 0) evenCount++;
      if (d > safeBarrier) overCount++;
      if (d < underBarrier) underCount++;
    }
  }

  const totalTicks = pack.quotes.length;
  const digitPercentages = digitCounts.map((count) =>
    totalTicks > 0 ? (count / totalTicks) * 100 : 0
  );
  const evenPct = totalTicks > 0 ? (evenCount / totalTicks) * 100 : 0;
  const oddPct = totalTicks > 0 ? 100 - evenPct : 0;
  const overPct = totalTicks > 0 ? (overCount / totalTicks) * 100 : 0;
  const underPct = totalTicks > 0 ? (underCount / totalTicks) * 100 : 0;

  const discoveredPatterns = scanPatternsFromPrices({
    prices: pack.quotes,
    symbol: pack.symbol,
    mode,
    barrier: safeBarrier,
    minLen,
    maxLen,
  });

  let simulation: BacktestPackAnalysis['simulation'] = null;
  const top = discoveredPatterns[0];
  if (top && totalTicks > top.sequence.length + 1) {
    const seqLen = top.sequence.length;
    const symbols = digits.map((d) =>
      mode === 'even_odd' ? (d % 2 === 0 ? 'E' : 'O') : d > safeBarrier ? 'H' : 'L'
    );

    const outcome = top.bestOutcome;
    let contractType: 'even' | 'odd' | 'over' | 'under' = 'even';
    let tradeBarrier: number | undefined;
    if (outcome === 'ODD') contractType = 'odd';
    else if (outcome.startsWith('OVER')) {
      contractType = 'over';
      tradeBarrier = safeBarrier;
    } else if (outcome.startsWith('UNDER')) {
      contractType = 'under';
      tradeBarrier = underBarrier;
    }

    const ratio = Math.max(0.05, payoutRatioResolver(contractType, tradeBarrier));
    const safeStake = Math.max(0.35, Number.isFinite(stake) ? stake : 0.35);

    let signalsFound = 0;
    let wins = 0;
    let losses = 0;
    let streak = 0;
    let maxConsecutiveLosses = 0;
    let netPnl = 0;

    // Simulate non-overlapping 1-tick trades when top sequence triggers
    let i = seqLen;
    while (i < totalTicks) {
      const windowSeq = symbols.slice(i - seqLen, i).join('');
      if (windowSeq === top.sequence) {
        const entryDigit = digits[i];
        let won = false;
        if (contractType === 'even') won = entryDigit % 2 === 0;
        else if (contractType === 'odd') won = entryDigit % 2 !== 0;
        else if (contractType === 'over') won = entryDigit > (tradeBarrier ?? safeBarrier);
        else won = entryDigit < (tradeBarrier ?? underBarrier);

        signalsFound++;
        if (won) {
          wins++;
          streak = 0;
          netPnl += safeStake * ratio;
        } else {
          losses++;
          streak++;
          if (streak > maxConsecutiveLosses) maxConsecutiveLosses = streak;
          netPnl -= safeStake;
        }
        i += 2; // step past traded tick before next pattern evaluation
      } else {
        i += 1;
      }
    }

    simulation = {
      patternSequence: top.sequence,
      outcomeLabel: top.bestOutcome,
      signalsFound,
      wins,
      losses,
      winRate: signalsFound > 0 ? (wins / signalsFound) * 100 : 0,
      maxConsecutiveLosses,
      netPnl: Math.round((netPnl + Number.EPSILON) * 100) / 100,
    };
  }

  return {
    totalTicks,
    digitCounts,
    digitPercentages,
    evenPct,
    oddPct,
    overPct,
    underPct,
    discoveredPatterns,
    simulation,
  };
}

// IndexedDB storage for dedicated multi-day historical tick packs (avoids 5MB localStorage limits)
const DB_NAME = 'alchemist_backtest_packs';
const STORE_NAME = 'packs';
const ACTIVE_PACK_KEY = 'active_tick_pack';
const PACK_INDEX_KEY = 'saved_pack_index';

function symbolPackKey(symbol: string): string {
  return `pack::${String(symbol || '').toUpperCase()}`;
}

export function extractBacktestPackMeta(pack: BacktestTickPack): BacktestPackMeta {
  return {
    symbol: pack.symbol,
    marketName: pack.marketName,
    daysRequested: pack.daysRequested,
    intervalSeconds: pack.intervalSeconds,
    ticksPerDay: pack.ticksPerDay,
    tickCount: pack.tickCount,
    startEpoch: pack.startEpoch,
    endEpoch: pack.endEpoch,
    syncedAt: pack.syncedAt,
    mode: pack.mode,
    requestedCount: pack.requestedCount,
    requestedDate: pack.requestedDate,
  };
}

function openPackDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readIndexInTx(store: IDBObjectStore): Promise<BacktestPackMeta[]> {
  return new Promise((resolve) => {
    try {
      const req = store.get(PACK_INDEX_KEY);
      req.onsuccess = () => {
        const val = req.result;
        resolve(Array.isArray(val) ? val : []);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function saveSymbolBacktestPackToStore(pack: BacktestTickPack): Promise<void> {
  const db = await openPackDb();
  if (!db) return;
  const meta = extractBacktestPackMeta(pack);
  const symUpper = pack.symbol.toUpperCase();
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(pack, symbolPackKey(symUpper));
      const idxReq = store.get(PACK_INDEX_KEY);
      idxReq.onsuccess = () => {
        const prev = Array.isArray(idxReq.result) ? (idxReq.result as BacktestPackMeta[]) : [];
        const next = [meta, ...prev.filter((m) => m.symbol.toUpperCase() !== symUpper)];
        store.put(next, PACK_INDEX_KEY);
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function saveBacktestPackToStore(pack: BacktestTickPack): Promise<void> {
  const db = await openPackDb();
  if (!db) return;
  const meta = extractBacktestPackMeta(pack);
  const symUpper = pack.symbol.toUpperCase();
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(pack, ACTIVE_PACK_KEY);
      store.put(pack, symbolPackKey(symUpper));
      const idxReq = store.get(PACK_INDEX_KEY);
      idxReq.onsuccess = () => {
        const prev = Array.isArray(idxReq.result) ? (idxReq.result as BacktestPackMeta[]) : [];
        const next = [meta, ...prev.filter((m) => m.symbol.toUpperCase() !== symUpper)];
        store.put(next, PACK_INDEX_KEY);
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function loadBacktestPackFromStore(): Promise<BacktestTickPack | null> {
  const db = await openPackDb();
  if (!db) return null;
  return new Promise<BacktestTickPack | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(ACTIVE_PACK_KEY);
      req.onsuccess = () => {
        db.close();
        const result = req.result as BacktestTickPack | undefined;
        if (result && Array.isArray(result.quotes) && result.quotes.length > 0) {
          resolve(result);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function loadSymbolBacktestPackFromStore(symbol: string): Promise<BacktestTickPack | null> {
  const db = await openPackDb();
  if (!db || !symbol) return null;
  return new Promise<BacktestTickPack | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(symbolPackKey(symbol));
      req.onsuccess = () => {
        db.close();
        const result = req.result as BacktestTickPack | undefined;
        if (result && Array.isArray(result.quotes) && result.quotes.length > 0) {
          resolve(result);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function listSavedBacktestPackMetas(): Promise<BacktestPackMeta[]> {
  const db = await openPackDb();
  if (!db) return [];
  return new Promise<BacktestPackMeta[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      readIndexInTx(store).then((metas) => {
        db.close();
        resolve(metas);
      });
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function deleteSymbolBacktestPackFromStore(symbol: string): Promise<void> {
  const db = await openPackDb();
  if (!db || !symbol) return;
  const symUpper = symbol.toUpperCase();
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(symbolPackKey(symUpper));
      const idxReq = store.get(PACK_INDEX_KEY);
      idxReq.onsuccess = () => {
        const prev = Array.isArray(idxReq.result) ? (idxReq.result as BacktestPackMeta[]) : [];
        const next = prev.filter((m) => m.symbol.toUpperCase() !== symUpper);
        store.put(next, PACK_INDEX_KEY);
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function clearAllSymbolBacktestPacksFromStore(): Promise<void> {
  const db = await openPackDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function clearBacktestPackFromStore(): Promise<void> {
  const db = await openPackDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(ACTIVE_PACK_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
