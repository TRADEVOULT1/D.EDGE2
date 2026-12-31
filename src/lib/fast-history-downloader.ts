/**
 * High-speed, gap-verified Deriv historical tick downloader.
 *
 * Key optimizations (while preserving 100% verbatim Deriv tick data):
 * 1. Pre-partitions time windows into ~4,800-tick chunks (safely under Deriv's 5,000-tick cap)
 *    with small boundary overlaps so every tick is captured in parallel rather than sequential pagination.
 * 2. Multiplexes/pipelines multiple `req_id` requests per WebSocket over a reusable socket pool
 *    so round-trip latency is hidden and multi-market downloads reuse warm connections.
 * 3. Uses adaptive AIMD concurrency control (smoothly throttles on `RateLimit`, ramps back up on success).
 * 4. Guarantees accuracy via automatic gap backfill: whenever a chunk returns `earliestBatchEpoch > segStart`,
 *    the exact uncovered sub-range `[segStart, earliestBatchEpoch - 1]` is re-queued immediately.
 * 5. Performs chunk-ordered linear merging with strict epoch deduplication and ascending-order validation.
 */

export interface HistoryBatchRequest {
  symbol: string;
  end: number | 'latest';
  count: number;
  start?: number;
}

export interface HistoryChunkData {
  epochs: number[];
  quotes: number[];
  earliestBatchEpoch: number;
  latestBatchEpoch: number;
  rawCount: number;
}

export interface HistorySegment {
  segStart: number;
  segEnd: number;
  minAllowedEp: number;
  maxAllowedEp: number;
  depth?: number;
  stalledHits?: number;
  prevEarliest?: number | null;
  emptyRetries?: number;
}

export interface HistoryTransport {
  readonly maxInFlight: number;
  readonly isAlive: () => boolean;
  send: (payload: HistoryBatchRequest, abortToken: { aborted: boolean }) => Promise<any>;
  close: () => void;
}

export interface PooledSocketOptions {
  endpoints?: string[];
  maxSockets?: number;
  perSocketPipeline?: number;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  abortToken: { aborted: boolean };
  onSocketOpen?: (ws: WebSocket) => void;
  onSocketClose?: (ws: WebSocket) => void;
  fallbackSend?: (payload: HistoryBatchRequest) => Promise<any>;
}

export const DEFAULT_DERIV_HISTORY_ENDPOINTS = [
  'wss://ws.derivws.com/websockets/v3?app_id=74546',
  'wss://ws.binaryws.com/websockets/v3?app_id=74546',
];

const CHUNK_TARGET_TICKS = 4800; // Leaves 200-tick headroom under Deriv's 5,000-tick cap
const BOUNDARY_OVERLAP_SEC = 3; // Deduplicated by exact epoch on merge
const MIN_CHUNK_SPAN_SEC = 60;

/**
 * Parse and clean a raw Deriv `ticks_history` response into ascending, deduplicated epochs/quotes
 * within `[minAllowedEp, maxAllowedEp]` without altering any tick quote value.
 */
export function parseDerivHistoryBatch(
  batchData: any,
  minAllowedEp: number,
  maxAllowedEp: number
): HistoryChunkData {
  const prices: unknown[] = Array.isArray(batchData?.history?.prices) ? batchData.history.prices : [];
  const times: unknown[] = Array.isArray(batchData?.history?.times) ? batchData.history.times : [];
  const len = Math.min(prices.length, times.length);
  if (len === 0) {
    return {
      epochs: [],
      quotes: [],
      earliestBatchEpoch: Infinity,
      latestBatchEpoch: -Infinity,
      rawCount: 0,
    };
  }

  let earliestBatchEpoch = Infinity;
  let latestBatchEpoch = -Infinity;
  const batchEpochs: number[] = [];
  const batchQuotes: number[] = [];
  let lastKeptEp = -1;
  let isSortedAsc = true;

  for (let i = 0; i < len; i++) {
    const rawEp = Number(times[i]);
    const ep = rawEp > 1e12 ? Math.floor(rawEp / 1000) : Math.floor(rawEp);
    const q = Number(prices[i]);
    if (!Number.isFinite(ep) || ep <= 0) continue;
    if (ep < earliestBatchEpoch) earliestBatchEpoch = ep;
    if (ep > latestBatchEpoch) latestBatchEpoch = ep;

    if (Number.isFinite(q) && ep >= minAllowedEp && ep <= maxAllowedEp) {
      if (ep === lastKeptEp) {
        batchQuotes[batchQuotes.length - 1] = q;
      } else {
        if (lastKeptEp !== -1 && ep < lastKeptEp) {
          isSortedAsc = false;
        }
        batchEpochs.push(ep);
        batchQuotes.push(q);
        lastKeptEp = ep;
      }
    }
  }

  if (!isSortedAsc && batchEpochs.length > 1) {
    const order = new Int32Array(batchEpochs.length);
    for (let i = 0; i < batchEpochs.length; i++) order[i] = i;
    order.sort((a, b) => batchEpochs[a] - batchEpochs[b]);

    const sortedE: number[] = [];
    const sortedQ: number[] = [];
    let prevEp = -1;
    for (let k = 0; k < order.length; k++) {
      const idx = order[k];
      const ep = batchEpochs[idx];
      if (ep === prevEp) {
        sortedQ[sortedQ.length - 1] = batchQuotes[idx];
      } else {
        sortedE.push(ep);
        sortedQ.push(batchQuotes[idx]);
        prevEp = ep;
      }
    }
    return {
      epochs: sortedE,
      quotes: sortedQ,
      earliestBatchEpoch,
      latestBatchEpoch,
      rawCount: len,
    };
  }

  return {
    epochs: batchEpochs,
    quotes: batchQuotes,
    earliestBatchEpoch,
    latestBatchEpoch,
    rawCount: len,
  };
}

/**
 * Partition `[rangeStart, rangeEnd]` into contiguous ~4,800-tick segments ordered newest -> oldest.
 * Ordering newest -> oldest lets the scheduler detect archive retention ceilings early.
 */
export function buildTimeWindowSegments(
  rangeStart: number,
  rangeEnd: number,
  intervalSeconds: number,
  pageSize: number = 5000
): HistorySegment[] {
  const start = Math.max(1, Math.floor(rangeStart));
  const end = Math.floor(rangeEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
    return [];
  }

  const safeInterval = Math.max(0.5, Number(intervalSeconds) || 2);
  const safePage = Math.max(250, Math.min(5000, Math.floor(pageSize)));
  // Aim for ~96% of page capacity so nearly every chunk completes in 1 request with headroom.
  const targetTicks = Math.max(200, Math.min(CHUNK_TARGET_TICKS, Math.floor(safePage * 0.96)));
  const chunkSpanSec = Math.max(MIN_CHUNK_SPAN_SEC, Math.floor(targetTicks * safeInterval));

  const segments: HistorySegment[] = [];
  let segEnd = end;
  while (segEnd >= start) {
    const segStart = Math.max(start, segEnd - chunkSpanSec + 1);
    segments.push({
      segStart,
      segEnd,
      minAllowedEp: start,
      maxAllowedEp: end,
      depth: 0,
      stalledHits: 0,
      prevEarliest: null,
      emptyRetries: 0,
    });
    segEnd = segStart - 1;
  }
  return segments;
}

/**
 * Fast, exact-epoch deduplicating merge of arbitrarily ordered ascending chunks.
 * Uses a chunk-order sort (typically 1–100 items) followed by a single linear scan,
 * falling back to typed index sorting only when chunks overlap out of order.
 */
export function mergeHistoryChunksFast(
  chunks: Array<{ epochs: number[]; quotes: number[] }>,
  minEp: number = -Infinity,
  maxEp: number = Infinity
): { epochs: number[]; quotes: number[] } {
  const nonEmpty = chunks.filter((c) => c.epochs.length > 0);
  if (nonEmpty.length === 0) return { epochs: [], quotes: [] };

  // Sort chunks by their first epoch ascending (tiny array, negligible cost)
  nonEmpty.sort((a, b) => a.epochs[0] - b.epochs[0]);

  const outEpochs: number[] = [];
  const outQuotes: number[] = [];
  let lastEp = -1;
  let needsFullSort = false;

  for (let c = 0; c < nonEmpty.length; c++) {
    const eArr = nonEmpty[c].epochs;
    const qArr = nonEmpty[c].quotes;
    const cLen = eArr.length;
    for (let i = 0; i < cLen; i++) {
      const ep = eArr[i];
      if (ep < minEp || ep > maxEp) continue;
      if (ep === lastEp) {
        outQuotes[outQuotes.length - 1] = qArr[i];
        continue;
      }
      if (ep < lastEp) {
        // Chunk overlapped with earlier chunk; mark for rare fallback dedup/sort
        needsFullSort = true;
      }
      outEpochs.push(ep);
      outQuotes.push(qArr[i]);
      lastEp = ep;
    }
  }

  if (needsFullSort && outEpochs.length > 1) {
    const n = outEpochs.length;
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => outEpochs[a] - outEpochs[b]);

    const sortedE: number[] = [];
    const sortedQ: number[] = [];
    let prevEp = -1;
    for (let k = 0; k < n; k++) {
      const idx = order[k];
      const ep = outEpochs[idx];
      if (ep === prevEp) {
        sortedQ[sortedQ.length - 1] = outQuotes[idx];
      } else {
        sortedE.push(ep);
        sortedQ.push(outQuotes[idx]);
        prevEp = ep;
      }
    }
    return { epochs: sortedE, quotes: sortedQ };
  }

  return { epochs: outEpochs, quotes: outQuotes };
}

/**
 * Shared adaptive concurrency controller (AIMD) so single- or multi-market downloads
 * run at peak Deriv throughput without tripping sustained RateLimit errors.
 */
export class AdaptiveConcurrencyLimiter {
  private currentLimit: number;
  private readonly minLimit: number;
  private readonly maxLimit: number;
  private inFlight = 0;
  private successStreak = 0;
  private cooldownUntil = 0;
  private waiters: Array<() => void> = [];
  private cooldownTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(maxLimit: number, minLimit: number = 2) {
    this.maxLimit = Math.max(1, Math.floor(maxLimit));
    this.minLimit = Math.max(1, Math.min(this.maxLimit, Math.floor(minLimit)));
    this.currentLimit = this.maxLimit;
  }

  get limit(): number {
    return this.currentLimit;
  }

  get active(): number {
    return this.inFlight;
  }

  private scheduleWake(): void {
    const now = Date.now();
    if (this.cooldownUntil > now) {
      if (!this.cooldownTimer) {
        const waitMs = Math.max(20, this.cooldownUntil - now);
        this.cooldownTimer = setTimeout(() => {
          this.cooldownTimer = null;
          this.drain();
        }, waitMs);
      }
      return;
    }
    this.drain();
  }

  private drain(): void {
    while (this.waiters.length > 0 && this.inFlight < this.currentLimit) {
      const now = Date.now();
      if (this.cooldownUntil > now) {
        this.scheduleWake();
        return;
      }
      const next = this.waiters.shift()!;
      this.inFlight++;
      next();
    }
  }

  async acquire(abortToken: { aborted: boolean }): Promise<boolean> {
    if (abortToken.aborted) return false;
    const now = Date.now();
    if (this.waiters.length === 0 && this.inFlight < this.currentLimit && now >= this.cooldownUntil) {
      this.inFlight++;
      return true;
    }
    return new Promise<boolean>((resolve) => {
      const onSlot = () => {
        if (abortToken.aborted) {
          this.inFlight = Math.max(0, this.inFlight - 1);
          this.scheduleWake();
          resolve(false);
          return;
        }
        resolve(true);
      };
      this.waiters.push(onSlot);
      this.scheduleWake();
    });
  }

  release(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.scheduleWake();
  }

  recordSuccess(): void {
    this.successStreak++;
    if (this.successStreak >= 6 && this.currentLimit < this.maxLimit) {
      this.currentLimit++;
      this.successStreak = 0;
      this.scheduleWake();
    }
  }

  recordRateLimit(backoffMs: number = 450): void {
    this.successStreak = 0;
    this.currentLimit = Math.max(this.minLimit, Math.floor(this.currentLimit * 0.6));
    const target = Date.now() + backoffMs;
    if (target > this.cooldownUntil) {
      this.cooldownUntil = target;
    }
    this.scheduleWake();
  }

  recordTimeout(): void {
    this.successStreak = 0;
    this.currentLimit = Math.max(this.minLimit, this.currentLimit - 1);
  }

  dispose(): void {
    if (this.cooldownTimer) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = null;
    }
    while (this.waiters.length > 0) {
      const next = this.waiters.shift()!;
      this.inFlight++;
      next();
    }
  }
}

export interface FetchSegmentsOptions {
  symbol: string;
  segments: HistorySegment[];
  maxTicksPerRequest: number;
  transport: HistoryTransport;
  limiter?: AdaptiveConcurrencyLimiter;
  abortToken: { aborted: boolean };
  maxConcurrency?: number;
  stopOnArchiveCeiling?: boolean;
  maxGapBackfillDepth?: number;
  onChunk?: (info: {
    chunk: HistoryChunkData;
    segment: HistorySegment;
    batchesCompleted: number;
    pendingSegments: number;
    lowestEpoch: number;
    collectedRawTicks: number;
  }) => void;
}

export interface FetchSegmentsResult {
  chunks: Array<{ epochs: number[]; quotes: number[] }>;
  batchesCompleted: number;
  archiveLimitReached: boolean;
  lowestEpoch: number;
  aborted: boolean;
}

/**
 * Execute a set of time-window segments in parallel with automatic gap backfill,
 * adaptive rate-limit backoff, count-limit fallback, and archive ceiling detection.
 */
export async function fetchSegmentsParallel(
  options: FetchSegmentsOptions
): Promise<FetchSegmentsResult> {
  const {
    symbol,
    segments,
    maxTicksPerRequest,
    transport,
    abortToken,
    stopOnArchiveCeiling = true,
    maxGapBackfillDepth = 40,
    onChunk,
  } = options;

  const queue: HistorySegment[] = [...segments];
  const ownLimiter = !options.limiter;
  const targetConcurrency = Math.max(
    1,
    Math.min(
      options.maxConcurrency ?? transport.maxInFlight,
      transport.maxInFlight
    )
  );
  const limiter = options.limiter ?? new AdaptiveConcurrencyLimiter(targetConcurrency, 2);

  const chunks: Array<{ epochs: number[]; quotes: number[] }> = [];
  let batchesCompleted = 0;
  let collectedRawTicks = 0;
  let lowestEpoch = Infinity;
  let archiveLimitReached = false;
  let archiveCeilingEpoch = -Infinity;
  let consecutiveEmptySegments = 0;
  let requestedCount = Math.max(250, Math.min(5000, Math.floor(maxTicksPerRequest)));
  let fatalError: Error | null = null;
  let activeWorkers = 0;
  let wakeWaiters: Array<() => void> = [];

  const notifyWorkers = () => {
    const waiters = wakeWaiters;
    wakeWaiters = [];
    for (let i = 0; i < waiters.length; i++) waiters[i]();
  };

  const waitForWorkOrDone = () =>
    new Promise<void>((resolve) => {
      wakeWaiters.push(resolve);
    });

  const processSegment = async (seg: HistorySegment): Promise<void> => {
    if (abortToken.aborted || fatalError) return;
    if (stopOnArchiveCeiling && archiveLimitReached && seg.segEnd <= archiveCeilingEpoch) {
      return;
    }

    let attempt = 0;
    const maxAttempts = 6;
    let batchData: any = null;
    let lastErr: any = null;

    while (attempt < maxAttempts) {
      if (abortToken.aborted || fatalError) return;
      const acquired = await limiter.acquire(abortToken);
      if (!acquired) return;

      let sentCount = requestedCount;
      try {
        batchData = await transport.send(
          {
            symbol,
            end: seg.segEnd + 1,
            count: sentCount,
            start: Math.max(1, seg.segStart - BOUNDARY_OVERLAP_SEC),
          },
          abortToken
        );
        limiter.release();
        limiter.recordSuccess();
        lastErr = null;
        break;
      } catch (err: any) {
        limiter.release();
        lastErr = err;
        if (abortToken.aborted) return;

        const code = String(err?.code || '');
        const msg = String(err?.message || '').toLowerCase();
        attempt++;

        if (
          code === 'InputValidationFailed' ||
          code === 'WrongResponse' ||
          msg.includes('count') ||
          msg.includes('limit')
        ) {
          if (sentCount === requestedCount) {
            if (requestedCount > 2000) requestedCount = 2000;
            else if (requestedCount > 1000) requestedCount = 1000;
            else if (requestedCount > 500) requestedCount = 500;
            else break;
          }
          await new Promise((r) => setTimeout(r, 120));
        } else if (code === 'RateLimit') {
          const backoffMs = Math.min(3500, 350 * attempt + Math.floor(Math.random() * 200));
          limiter.recordRateLimit(backoffMs);
          await new Promise((r) => setTimeout(r, backoffMs));
        } else if (code === 'RequestTimeout') {
          limiter.recordTimeout();
          if (attempt >= 3 && sentCount === requestedCount && requestedCount > 2000) {
            requestedCount = 2000;
          }
          await new Promise((r) => setTimeout(r, Math.min(2000, 250 * attempt)));
        } else {
          break;
        }
      }
    }

    if (abortToken.aborted) return;
    if (lastErr) {
      fatalError = lastErr instanceof Error ? lastErr : new Error(String(lastErr));
      notifyWorkers();
      return;
    }

    const cleaned = parseDerivHistoryBatch(batchData, seg.minAllowedEp, seg.maxAllowedEp);
    batchesCompleted++;

    if (cleaned.rawCount === 0 || !Number.isFinite(cleaned.earliestBatchEpoch)) {
      const retries = seg.emptyRetries ?? 0;
      if (retries < 1) {
        // Retry once to avoid mistaking a transient empty response for an archive ceiling
        queue.push({ ...seg, emptyRetries: retries + 1 });
        notifyWorkers();
        return;
      }
      consecutiveEmptySegments++;
      if (seg.segEnd > archiveCeilingEpoch) archiveCeilingEpoch = seg.segEnd;
      if (stopOnArchiveCeiling && consecutiveEmptySegments >= 2) {
        archiveLimitReached = true;
      }
      onChunk?.({
        chunk: cleaned,
        segment: seg,
        batchesCompleted,
        pendingSegments: queue.length,
        lowestEpoch,
        collectedRawTicks,
      });
      return;
    }

    consecutiveEmptySegments = 0;

    if (cleaned.epochs.length > 0) {
      chunks.push({ epochs: cleaned.epochs, quotes: cleaned.quotes });
      collectedRawTicks += cleaned.epochs.length;
      if (cleaned.epochs[0] < lowestEpoch) {
        lowestEpoch = cleaned.epochs[0];
      }
    }

    // Automatic gap backfill: if Deriv returned a partial window ending before `seg.segStart`,
    // immediately enqueue the exact uncovered sub-range so zero ticks are ever lost.
    if (cleaned.earliestBatchEpoch > seg.segStart) {
      const nextDepth = (seg.depth ?? 0) + 1;
      const madeProgress =
        seg.prevEarliest === null ||
        seg.prevEarliest === undefined ||
        cleaned.earliestBatchEpoch < seg.prevEarliest;
      const nextStalled = madeProgress ? 0 : (seg.stalledHits ?? 0) + 1;
      const nextEnd =
        cleaned.earliestBatchEpoch >= seg.segEnd + 1
          ? Math.floor(seg.segEnd) - 1
          : Math.floor(cleaned.earliestBatchEpoch) - 1;

      if (nextStalled >= 2) {
        archiveLimitReached = true;
        if (cleaned.earliestBatchEpoch > archiveCeilingEpoch) {
          archiveCeilingEpoch = cleaned.earliestBatchEpoch;
        }
      } else if (nextEnd >= seg.segStart && nextDepth <= maxGapBackfillDepth) {
        // Push to front so gaps are filled immediately before finishing
        queue.unshift({
          segStart: seg.segStart,
          segEnd: nextEnd,
          minAllowedEp: seg.minAllowedEp,
          maxAllowedEp: Math.min(seg.maxAllowedEp, nextEnd),
          depth: nextDepth,
          stalledHits: nextStalled,
          prevEarliest: cleaned.earliestBatchEpoch,
          emptyRetries: 0,
        });
        notifyWorkers();
      }
    }

    onChunk?.({
      chunk: cleaned,
      segment: seg,
      batchesCompleted,
      pendingSegments: queue.length,
      lowestEpoch,
      collectedRawTicks,
    });
  };

  const workerCount = Math.max(1, targetConcurrency);
  const workers = Array.from({ length: workerCount }, async () => {
    while (!abortToken.aborted && !fatalError) {
      const seg = queue.shift();
      if (!seg) {
        if (activeWorkers === 0) {
          notifyWorkers();
          break;
        }
        await waitForWorkOrDone();
        continue;
      }
      if (stopOnArchiveCeiling && archiveLimitReached && seg.segEnd <= archiveCeilingEpoch) {
        continue;
      }
      activeWorkers++;
      try {
        await processSegment(seg);
      } finally {
        activeWorkers--;
        if (queue.length === 0 && activeWorkers === 0) {
          notifyWorkers();
        }
      }
    }
  });

  await Promise.all(workers);

  if (ownLimiter) {
    limiter.dispose();
  }

  if (abortToken.aborted) {
    return {
      chunks,
      batchesCompleted,
      archiveLimitReached,
      lowestEpoch,
      aborted: true,
    };
  }

  if (fatalError) {
    throw fatalError;
  }

  return {
    chunks,
    batchesCompleted,
    archiveLimitReached,
    lowestEpoch,
    aborted: false,
  };
}

interface PooledSocketEntry {
  socket: WebSocket;
  inFlight: number;
  pending: Map<
    number,
    {
      resolve: (data: any) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >;
  seq: number;
  closed: boolean;
  send: (payload: HistoryBatchRequest, abortToken: { aborted: boolean }) => Promise<any>;
  close: () => void;
}

/**
 * Reusable, pipelined WebSocket pool for Deriv `ticks_history` downloads.
 * - Opens sockets in parallel and remembers the fastest responding endpoint.
 * - Multiplexes up to `perSocketPipeline` concurrent `req_id`s per socket.
 * - Automatically replaces dropped sockets and keeps connections warm across markets.
 */
export class DerivHistorySocketPool implements HistoryTransport {
  private readonly endpoints: string[];
  private preferredEndpoint: string | null = null;
  private readonly maxSockets: number;
  private readonly perSocketPipeline: number;
  private readonly connectTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly onSocketOpen?: (ws: WebSocket) => void;
  private readonly onSocketClose?: (ws: WebSocket) => void;
  private readonly fallbackSend?: (payload: HistoryBatchRequest) => Promise<any>;
  private readonly entries: PooledSocketEntry[] = [];
  private openingCount = 0;
  private closed = false;
  private rrCursor = 0;

  constructor(options: PooledSocketOptions) {
    this.endpoints =
      options.endpoints && options.endpoints.length > 0
        ? options.endpoints
        : DEFAULT_DERIV_HISTORY_ENDPOINTS;
    this.maxSockets = Math.max(1, Math.min(10, options.maxSockets ?? 8));
    this.perSocketPipeline = Math.max(1, Math.min(4, options.perSocketPipeline ?? 2));
    this.connectTimeoutMs = options.connectTimeoutMs ?? 6000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 12000;
    this.onSocketOpen = options.onSocketOpen;
    this.onSocketClose = options.onSocketClose;
    this.fallbackSend = options.fallbackSend;
  }

  get maxInFlight(): number {
    return this.maxSockets * this.perSocketPipeline;
  }

  isAlive(): boolean {
    return (
      !this.closed &&
      (this.entries.some((e) => !e.closed && e.socket.readyState === WebSocket.OPEN) ||
        Boolean(this.fallbackSend))
    );
  }

  private getOrderedEndpoints(): string[] {
    if (!this.preferredEndpoint) return this.endpoints;
    return [
      this.preferredEndpoint,
      ...this.endpoints.filter((e) => e !== this.preferredEndpoint),
    ];
  }

  private createEntry(url: string, abortToken: { aborted: boolean }): Promise<PooledSocketEntry> {
    return new Promise<PooledSocketEntry>((resolve, reject) => {
      if (this.closed || abortToken.aborted) {
        reject(new Error('Aborted'));
        return;
      }

      let settled = false;
      const sock = new WebSocket(url);
      const pending = new Map<
        number,
        {
          resolve: (data: any) => void;
          reject: (err: Error) => void;
          timer: ReturnType<typeof setTimeout>;
        }
      >();

      const rejectAllPending = (reason: string) => {
        pending.forEach((p, id) => {
          clearTimeout(p.timer);
          p.reject(Object.assign(new Error(reason), { code: 'RequestTimeout' }));
          pending.delete(id);
        });
      };

      const entry: PooledSocketEntry = {
        socket: sock,
        inFlight: 0,
        pending,
        seq: 1,
        closed: false,
        send: (payload, reqAbort) =>
          new Promise<any>((res, rej) => {
            if (this.closed || reqAbort.aborted) {
              rej(new Error('Backtest sync cancelled by user'));
              return;
            }
            if (entry.closed || sock.readyState !== WebSocket.OPEN) {
              rej(Object.assign(new Error('Historical WebSocket is not open.'), { code: 'RequestTimeout' }));
              return;
            }
            entry.seq += 1;
            const reqId = entry.seq;
            entry.inFlight += 1;
            const timer = setTimeout(() => {
              if (pending.has(reqId)) {
                pending.delete(reqId);
                entry.inFlight = Math.max(0, entry.inFlight - 1);
                rej(Object.assign(new Error('Deriv historical batch request timed out'), { code: 'RequestTimeout' }));
              }
            }, this.requestTimeoutMs);

            pending.set(reqId, {
              resolve: (val) => {
                entry.inFlight = Math.max(0, entry.inFlight - 1);
                res(val);
              },
              reject: (err) => {
                entry.inFlight = Math.max(0, entry.inFlight - 1);
                rej(err);
              },
              timer,
            });

            try {
              const body: Record<string, any> = {
                ticks_history: payload.symbol,
                end: payload.end,
                count: payload.count,
                style: 'ticks',
                adjust_start_time: 1,
                req_id: reqId,
              };
              if (
                typeof payload.start === 'number' &&
                Number.isFinite(payload.start) &&
                payload.start >= 1
              ) {
                body.start = Math.floor(payload.start);
              }
              sock.send(JSON.stringify(body));
            } catch (sendErr: any) {
              clearTimeout(timer);
              pending.delete(reqId);
              entry.inFlight = Math.max(0, entry.inFlight - 1);
              rej(Object.assign(new Error(sendErr?.message || 'Failed to send WebSocket request'), { code: 'RequestTimeout' }));
            }
          }),
        close: () => {
          if (entry.closed) return;
          entry.closed = true;
          rejectAllPending('Historical WebSocket closed');
          this.onSocketClose?.(sock);
          try {
            sock.close();
          } catch {}
        },
      };

      const openTimeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          entry.closed = true;
          this.onSocketClose?.(sock);
          try {
            sock.close();
          } catch {}
          reject(new Error(`Timeout connecting to ${url}`));
        }
      }, this.connectTimeoutMs);

      sock.onopen = () => {
        if (settled) return;
        if (this.closed || abortToken.aborted) {
          settled = true;
          clearTimeout(openTimeout);
          entry.closed = true;
          try {
            sock.close();
          } catch {}
          reject(new Error('Aborted'));
          return;
        }
        settled = true;
        clearTimeout(openTimeout);
        this.preferredEndpoint = url;
        this.onSocketOpen?.(sock);
        resolve(entry);
      };

      sock.onmessage = (msg) => {
        let data: any;
        try {
          data = JSON.parse(msg.data);
        } catch {
          return;
        }
        const incomingReqId =
          typeof data.req_id === 'number' ? data.req_id : Number(data.echo_req?.req_id);
        if (Number.isFinite(incomingReqId) && pending.has(incomingReqId)) {
          const item = pending.get(incomingReqId)!;
          pending.delete(incomingReqId);
          clearTimeout(item.timer);
          if (data.error) {
            const err: any = new Error(data.error?.message || 'Historical fetch failed');
            err.code = data.error?.code;
            item.reject(err);
          } else {
            item.resolve(data);
          }
        }
      };

      sock.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(openTimeout);
          entry.closed = true;
          this.onSocketClose?.(sock);
          reject(new Error(`Failed to connect to ${url}`));
        }
      };

      sock.onclose = () => {
        entry.closed = true;
        this.onSocketClose?.(sock);
        const idx = this.entries.indexOf(entry);
        if (idx !== -1) this.entries.splice(idx, 1);
        if (!settled) {
          settled = true;
          clearTimeout(openTimeout);
          reject(new Error(`Closed before open: ${url}`));
        }
        rejectAllPending('Historical WebSocket closed');
      };
    });
  }

  private async openOneSocket(abortToken: { aborted: boolean }): Promise<PooledSocketEntry | null> {
    if (this.closed || abortToken.aborted) return null;
    this.openingCount++;
    try {
      for (const url of this.getOrderedEndpoints()) {
        if (this.closed || abortToken.aborted) return null;
        try {
          const entry = await this.createEntry(url, abortToken);
          if (this.closed || abortToken.aborted) {
            entry.close();
            return null;
          }
          this.entries.push(entry);
          return entry;
        } catch {
          // Try next endpoint
        }
      }
      return null;
    } finally {
      this.openingCount = Math.max(0, this.openingCount - 1);
    }
  }

  /**
   * Open up to `desiredCount` sockets in parallel (reusing already open ones).
   * Returns number of currently open sockets in the pool.
   */
  async warmUp(desiredCount: number, abortToken: { aborted: boolean }): Promise<number> {
    if (this.closed || abortToken.aborted) return 0;
    this.pruneClosed();
    const target = Math.max(1, Math.min(this.maxSockets, Math.floor(desiredCount)));
    const needed = Math.max(0, target - (this.entries.length + this.openingCount));
    if (needed > 0) {
      await Promise.all(
        Array.from({ length: needed }, () => this.openOneSocket(abortToken))
      );
    }
    this.pruneClosed();
    return this.entries.length;
  }

  private pruneClosed(): void {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (e.closed || e.socket.readyState !== WebSocket.OPEN) {
        this.entries.splice(i, 1);
      }
    }
  }

  private pickBestSocket(): PooledSocketEntry | null {
    this.pruneClosed();
    if (this.entries.length === 0) return null;

    let best: PooledSocketEntry | null = null;
    const len = this.entries.length;
    const start = this.rrCursor % len;
    this.rrCursor = (this.rrCursor + 1) % len;

    for (let k = 0; k < len; k++) {
      const candidate = this.entries[(start + k) % len];
      if (!best || candidate.inFlight < best.inFlight) {
        best = candidate;
        if (candidate.inFlight === 0) break;
      }
    }
    return best;
  }

  async send(payload: HistoryBatchRequest, abortToken: { aborted: boolean }): Promise<any> {
    if (this.closed || abortToken.aborted) {
      throw new Error('Backtest sync cancelled by user');
    }

    let entry = this.pickBestSocket();
    if (!entry) {
      entry = await this.openOneSocket(abortToken);
    }
    if (entry) {
      return entry.send(payload, abortToken);
    }
    if (this.fallbackSend) {
      return this.fallbackSend(payload);
    }
    throw Object.assign(
      new Error('Unable to reach Deriv WebSocket archive. Check your connection and try again.'),
      { code: 'RequestTimeout' }
    );
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const snapshot = [...this.entries];
    this.entries.length = 0;
    snapshot.forEach((entry) => entry.close());
  }
}
