"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useDeriv } from '@/components/deriv-provider';
import { useToast } from '@/hooks/use-toast';
import { executeDerivBulkTrade, executeDerivTrade } from '@/lib/deriv-client';
import {
  emitAtomicCopierPending,
  emitAtomicCopierResults,
  emitLiveTradeToCopiers,
  getActiveAtomicCopiers,
} from '@/lib/copy-trade-engine';
import {
  type BacktestConfig,
  type BacktestRunnerState,
  type BacktestStatus,
  createInitialBacktestState,
  stepBacktestRunner,
} from '@/lib/backtest-engine';
import type { BacktestTickPack } from '@/lib/deriv-types';
import {
  type MultiMarketCombinedTrade,
  type MultiMarketSlotConfig,
  type MultiMarketSlotSnapshot,
  type MultiMarketSlotStatus,
  type MultiMarketTradeTimer,
  type PersistedMultiMarketSlotRuntime,
  type PortfolioStatsSummary,
  clearSavedMultiMarketTimer,
  clearSavedMultiMarketTrades,
  computePortfolioStats,
  createSlotId,
  loadSavedAutoPlayIds,
  loadSavedMultiMarketDeskOpen,
  loadSavedMultiMarketRuntimeMap,
  loadSavedMultiMarketSlots,
  loadSavedMultiMarketTimer,
  loadSavedMultiMarketTrades,
  saveAutoPlayIds,
  saveMultiMarketDeskOpen,
  saveMultiMarketRuntimeMap,
  saveMultiMarketSlots,
  saveMultiMarketTimer,
  saveMultiMarketTrades,
} from '@/lib/multi-market-engine';
import { getContractYieldKey, getRatioRecoveryNextStake } from '@/lib/ratio-recovery';
import { TARGET_NET_YIELDS, getDigit } from '@/lib/simulation-engine';

const PUBLIC_DERIV_WS_ENDPOINTS = [
  'wss://ws.derivws.com/websockets/v3?app_id=74546',
  'wss://ws.binaryws.com/websockets/v3?app_id=74546',
];
const MAX_COMBINED_LIVE_TRADES = 600;
const WARMUP_HISTORY_COUNT = 300;
const MAX_LIVE_BUFFER_TICKS = 5000;
const WS_CONNECT_TIMEOUT_MS = 8000;
const WS_RECONNECT_DELAY_MS = 1500;
const WS_PING_INTERVAL_MS = 20000;

interface SlotRuntime {
  slot: MultiMarketSlotConfig;
  status: MultiMarketSlotStatus;
  statusMessage: string | null;
  pack: BacktestTickPack;
  state: BacktestRunnerState;
  inFlight: boolean;
  lastQuote: number | null;
  lastDigit: number | null;
  recentDigits: number[];
  lastEpoch: number | null;
  lastTickAt: number | null;
  lastTradeResult: MultiMarketSlotSnapshot['lastTradeResult'];
  // Full live stats accumulated across the slot's session even if trade arrays are trimmed
  cumWins: number;
  cumLosses: number;
  cumNetPnl: number;
}

export interface AddSlotInput {
  symbol: string;
  marketName?: string;
  config: BacktestConfig;
  sourceLabel?: string;
  autoStart?: boolean;
}

interface MultiMarketLiveContextValue {
  slots: MultiMarketSlotSnapshot[];
  slotConfigs: MultiMarketSlotConfig[];
  combinedTrades: MultiMarketCombinedTrade[];
  portfolioStats: PortfolioStatsSummary;
  runningCount: number;
  multiTradeTimer: MultiMarketTradeTimer;
  isWsConnected: boolean;
  isDeskOpen: boolean;
  setIsDeskOpen: (open: boolean) => void;
  addSlots: (items: AddSlotInput[], options?: { replaceExisting?: boolean; openDesk?: boolean }) => void;
  updateSlotConfig: (slotId: string, patch: Partial<BacktestConfig>) => void;
  removeSlot: (slotId: string) => void;
  startSlot: (slotId: string) => void;
  pauseSlot: (slotId: string) => void;
  resetSlot: (slotId: string) => void;
  startAllSlots: () => void;
  pauseAllSlots: () => void;
  resetAllSlots: () => void;
  clearAllSlots: () => void;
  clearCombinedTrades: () => void;
  reconnectStream: () => void;
}

const MultiMarketLiveContext = createContext<MultiMarketLiveContextValue | null>(null);

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function makeEmptyLivePack(symbol: string, marketName: string): BacktestTickPack {
  return {
    symbol,
    marketName,
    daysRequested: 1,
    intervalSeconds: 1,
    ticksPerDay: 0,
    tickCount: 0,
    startEpoch: 0,
    endEpoch: 0,
    syncedAt: Date.now(),
    epochs: [],
    quotes: [],
    mode: 'count',
  };
}

function getSessionTokenSafe(authToken?: string): string | null {
  if (authToken && authToken.trim()) return authToken.trim();
  if (typeof window === 'undefined') return null;
  try {
    return (
      window.sessionStorage.getItem('deriv_pat_session') ||
      window.localStorage.getItem('deriv_token') ||
      null
    );
  } catch {
    return null;
  }
}

export function MultiMarketLiveProvider({ children }: { children: React.ReactNode }) {
  const {
    authState,
    markets,
    payoutChecklist,
    contractYields,
    isConnected: derivConnected,
    registerMultiMarketStreamListener,
    syncMultiMarketSubscriptions,
  } = useDeriv();
  const { toast } = useToast();

  const [slotConfigs, setSlotConfigs] = useState<MultiMarketSlotConfig[]>([]);
  const [slotSnapshots, setSlotSnapshots] = useState<MultiMarketSlotSnapshot[]>([]);
  const [combinedTrades, setCombinedTrades] = useState<MultiMarketCombinedTrade[]>([]);
  const [isFallbackWsConnected, setIsFallbackWsConnected] = useState(false);
  const [isDeskOpen, setIsDeskOpen] = useState(false);
  const [multiTradeTimer, setMultiTradeTimer] = useState<MultiMarketTradeTimer>({
    accumulatedMs: 0,
    startedAt: null,
  });

  const derivConnectedRef = useRef(derivConnected);
  derivConnectedRef.current = derivConnected;

  const runtimesRef = useRef<Map<string, SlotRuntime>>(new Map());
  const wsRef = useRef<WebSocket | null>(null);
  const subscribedSymbolsRef = useRef<Set<string>>(new Set());
  const symbolHistoryCacheRef = useRef<Map<string, { epochs: number[]; quotes: number[] }>>(new Map());
  const reconnectTimerRef = useRef<number | null>(null);
  const connectTimeoutRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const endpointIdxRef = useRef(0);
  const lastWsMessageAtRef = useRef(0);
  const mountedRef = useRef(false);
  const hasHydratedRef = useRef(false);
  const combinedTradesRef = useRef<MultiMarketCombinedTrade[]>([]);

  const authRef = useRef(authState);
  authRef.current = authState;

  const marketsRef = useRef(markets);
  marketsRef.current = markets;

  const payoutChecklistRef = useRef(payoutChecklist);
  payoutChecklistRef.current = payoutChecklist;

  const contractYieldsRef = useRef(contractYields);
  contractYieldsRef.current = contractYields;

  const toastRef = useRef(toast);
  toastRef.current = toast;

  const makeSymbolYieldResolver = useCallback((sym: string) => {
    return (type: string, barrier?: number | string): number => {
      const key = getContractYieldKey(type, barrier);
      const entry = payoutChecklistRef.current[`${sym}_${key}`];
      if (entry && Number.isFinite(entry.payoutRatio) && entry.payoutRatio > 0.01) {
        return entry.payoutRatio;
      }
      const liveYield = contractYieldsRef.current[`${sym}_${key}`];
      if (liveYield !== undefined && Number.isFinite(liveYield) && liveYield > 0.01) {
        return liveYield;
      }
      const clean = String(type || '').toLowerCase().replace(/^digit/, '');
      if (clean.includes('even') || clean.includes('odd')) return TARGET_NET_YIELDS['even_odd'] ?? 0.90;
      if (clean.includes('match')) return TARGET_NET_YIELDS['match_any'] ?? 7.90;
      if (clean.includes('diff')) return TARGET_NET_YIELDS['diff_any'] ?? 0.091;
      if (clean.includes('over')) {
        const bVal = barrier !== undefined && barrier !== '' ? Math.floor(Number(barrier)) : 4;
        const fallback = TARGET_NET_YIELDS[`over_${bVal}`];
        return fallback !== undefined && fallback > 0.01 ? fallback : 0.90;
      }
      if (clean.includes('under')) {
        const bVal = barrier !== undefined && barrier !== '' ? Math.floor(Number(barrier)) : 5;
        const fallback = TARGET_NET_YIELDS[`under_${bVal}`];
        return fallback !== undefined && fallback > 0.01 ? fallback : 0.90;
      }
      return 0.90;
    };
  }, []);

  const buildSnapshot = useCallback((rt: SlotRuntime): MultiMarketSlotSnapshot => {
    const cfg = rt.slot.config;
    const st = rt.state;
    const baseStake = Math.max(0.35, round2(cfg.stake || 0.35));
    let stakeEst = baseStake;
    if (cfg.strategy !== 'digit_match' && st.martingaleLevel > 0) {
      if (cfg.recoveryMode === 'standard') {
        stakeEst = round2(baseStake * Math.pow(Math.max(1, cfg.martingaleMultiplier || 2.1), st.martingaleLevel));
      } else if (cfg.recoveryMode === 'ratio_recovery') {
        const estRatio = makeSymbolYieldResolver(rt.slot.symbol)(
          cfg.strategy === 'dex_over_under' || cfg.strategy === 'over_under_dominance' ? 'over' : 'even',
          cfg.barrier
        );
        stakeEst = round2(getRatioRecoveryNextStake(st.ratioRecoveryState, baseStake, estRatio));
      } else {
        stakeEst = round2(Math.max(baseStake, st.maxStake || baseStake));
      }
    }
    const useVirtual =
      (cfg.isLossHookEnabled && !st.isHuntingInReal) ||
      (!cfg.isLossHookEnabled && cfg.isVirtualShiftsEnabled && st.isVirtualShifted);

    return {
      id: rt.slot.id,
      symbol: rt.slot.symbol,
      marketName: rt.slot.marketName,
      config: cfg,
      sourceLabel: rt.slot.sourceLabel,
      status: rt.status,
      statusMessage: rt.statusMessage,
      warmupTicks: rt.pack.tickCount,
      lastQuote: rt.lastQuote,
      lastDigit: rt.lastDigit,
      recentDigits: rt.recentDigits,
      lastEpoch: rt.lastEpoch,
      lastTickAt: rt.lastTickAt,
      netPnl: round2(st.netPnl),
      wins: st.wins,
      losses: st.losses,
      virtualWins: st.virtualWins,
      virtualLosses: st.virtualLosses,
      maxStake: round2(st.maxStake),
      currentLossStreak: st.currentLossStreak,
      maxConsecutiveLosses: st.maxConsecutiveLosses,
      maxConsecutiveLossAmount: round2(st.maxConsecutiveLossAmount),
      resetCount: st.resetCount,
      martingaleLevel: st.martingaleLevel,
      currentStakeEstimate: stakeEst,
      isHunterActive: st.isHunterActive,
      isVirtualMode: useVirtual,
      hasOpenTrade: Boolean(st.openTrade || (st.openTrades && st.openTrades.length > 0)),
      inFlight: rt.inFlight,
      lastTradeResult: rt.lastTradeResult,
    };
  }, []);

  const syncSnapshotsToState = useCallback(() => {
    const next: MultiMarketSlotSnapshot[] = [];
    runtimesRef.current.forEach((rt) => {
      next.push(buildSnapshot(rt));
    });
    setSlotSnapshots(next);
  }, [buildSnapshot]);

  const ensureSlotRuntime = useCallback((cfg: MultiMarketSlotConfig): SlotRuntime => {
    const existing = runtimesRef.current.get(cfg.id);
    if (existing) {
      existing.slot = cfg;
      return existing;
    }
    const cachedHist = symbolHistoryCacheRef.current.get(cfg.symbol);
    const pack = makeEmptyLivePack(cfg.symbol, cfg.marketName);
    if (cachedHist && cachedHist.epochs.length > 0) {
      pack.epochs = cachedHist.epochs.slice();
      pack.quotes = cachedHist.quotes.slice();
      pack.tickCount = pack.epochs.length;
      pack.startEpoch = pack.epochs[0];
      pack.endEpoch = pack.epochs[pack.epochs.length - 1];
    }
    const initialState = createInitialBacktestState(cfg.config.initialBalance || 100);
    // Start cursor at end of warm-up history so it analyzes recent ticks without firing on old history
    initialState.cursor = pack.tickCount;
    const rt: SlotRuntime = {
      slot: cfg,
      status: cfg.autoPlay ? (pack.tickCount >= 20 ? 'running' : 'warming') : 'idle',
      statusMessage:
        cfg.autoPlay && pack.tickCount < 20
          ? `Warming ticks (${pack.tickCount}/20)...`
          : null,
      pack,
      state: cfg.autoPlay ? { ...initialState, status: 'running' } : initialState,
      inFlight: false,
      lastQuote: pack.quotes.length > 0 ? pack.quotes[pack.quotes.length - 1] : null,
      lastDigit:
        pack.quotes.length > 0
          ? getDigit(pack.quotes[pack.quotes.length - 1], cfg.symbol)
          : null,
      recentDigits: pack.quotes
        .slice(-5)
        .map((q) => getDigit(q, cfg.symbol)),
      lastEpoch: pack.epochs.length > 0 ? pack.epochs[pack.epochs.length - 1] : null,
      lastTickAt: pack.epochs.length > 0 ? Date.now() : null,
      lastTradeResult: null,
      cumWins: 0,
      cumLosses: 0,
      cumNetPnl: 0,
    };
    runtimesRef.current.set(cfg.id, rt);
    return rt;
  }, []);

  const persistRuntimes = useCallback(() => {
    if (!hasHydratedRef.current) return;
    const map: Record<string, PersistedMultiMarketSlotRuntime> = {};
    const autoPlayIds: string[] = [];
    const slotList: MultiMarketSlotConfig[] = [];
    runtimesRef.current.forEach((rt, id) => {
      const isPlaying =
        Boolean(rt.slot.autoPlay) || rt.status === 'running' || rt.status === 'warming';
      if (isPlaying) {
        autoPlayIds.push(id);
        if (!rt.slot.autoPlay) {
          rt.slot = { ...rt.slot, autoPlay: true };
        }
      }
      slotList.push(rt.slot);
      const st = rt.state;
      map[id] = {
        slotId: id,
        status: isPlaying ? (rt.status === 'warming' ? 'warming' : 'running') : rt.status,
        statusMessage: rt.statusMessage,
        cumWins: rt.cumWins,
        cumLosses: rt.cumLosses,
        cumNetPnl: rt.cumNetPnl,
        lastTradeResult: rt.lastTradeResult ?? null,
        state: {
          balance: st.balance,
          netPnl: st.netPnl,
          wins: st.wins,
          losses: st.losses,
          virtualWins: st.virtualWins,
          virtualLosses: st.virtualLosses,
          maxStake: st.maxStake,
          currentLossStreak: st.currentLossStreak,
          currentStreakLossAmount: st.currentStreakLossAmount,
          maxConsecutiveLosses: st.maxConsecutiveLosses,
          maxConsecutiveLossAmount: st.maxConsecutiveLossAmount,
          resetCount: st.resetCount,
          martingaleLevel: st.martingaleLevel,
          isHunterActive: st.isHunterActive,
          hunterStrikeCount: st.hunterStrikeCount,
          lastHunterTrade: st.lastHunterTrade,
          ...(st.lastHunterMatchTargets ? { lastHunterMatchTargets: st.lastHunterMatchTargets } : {}),
          isVirtualShifted: st.isVirtualShifted,
          consecutiveRealLosses: st.consecutiveRealLosses,
          consecutiveVirtualLosses: st.consecutiveVirtualLosses,
          isHuntingInReal: st.isHuntingInReal,
          ratioRecoveryState: st.ratioRecoveryState,
          stopReason: st.stopReason,
        },
      };
    });
    saveAutoPlayIds(autoPlayIds);
    saveMultiMarketSlots(slotList);
    saveMultiMarketRuntimeMap(map);
  }, []);

  // Load saved slots, runtime states (auto-resuming active markets), desk open state, and combined trade history on mount
  useEffect(() => {
    const savedTrades = loadSavedMultiMarketTrades();
    if (savedTrades.length > 0) {
      combinedTradesRef.current = savedTrades;
      setCombinedTrades(savedTrades);
    }

    const savedDeskOpen = loadSavedMultiMarketDeskOpen();
    if (savedDeskOpen) {
      setIsDeskOpen(true);
    }

    const savedTimer = loadSavedMultiMarketTimer();
    if (savedTimer.accumulatedMs > 0 || savedTimer.startedAt !== null) {
      setMultiTradeTimer(savedTimer);
    }

    const saved = loadSavedMultiMarketSlots();
    const savedRuntimes = loadSavedMultiMarketRuntimeMap();
    const savedAutoPlayIds = loadSavedAutoPlayIds();
    if (saved.length > 0) {
      saved.forEach((s) => {
        const savedRt = savedRuntimes[s.id];
        const shouldResume =
          Boolean(s.autoPlay) ||
          savedAutoPlayIds.has(s.id) ||
          savedRt?.status === 'running' ||
          savedRt?.status === 'warming';
        const rt = ensureSlotRuntime(shouldResume ? { ...s, autoPlay: true } : s);
        if (savedRt) {
          rt.cumWins = Number(savedRt.cumWins) || 0;
          rt.cumLosses = Number(savedRt.cumLosses) || 0;
          rt.cumNetPnl = Number(savedRt.cumNetPnl) || 0;
          rt.lastTradeResult = savedRt.lastTradeResult ?? null;
          if (savedRt.state && typeof savedRt.state === 'object') {
            rt.state = {
              ...rt.state,
              balance: Number.isFinite(savedRt.state.balance) ? savedRt.state.balance : rt.state.balance,
              netPnl: Number(savedRt.state.netPnl) || 0,
              wins: Number(savedRt.state.wins) || 0,
              losses: Number(savedRt.state.losses) || 0,
              virtualWins: Number(savedRt.state.virtualWins) || 0,
              virtualLosses: Number(savedRt.state.virtualLosses) || 0,
              maxStake: Number(savedRt.state.maxStake) || 0,
              currentLossStreak: Number(savedRt.state.currentLossStreak) || 0,
              currentStreakLossAmount: Number(savedRt.state.currentStreakLossAmount) || 0,
              maxConsecutiveLosses: Number(savedRt.state.maxConsecutiveLosses) || 0,
              maxConsecutiveLossAmount: Number(savedRt.state.maxConsecutiveLossAmount) || 0,
              resetCount: Number(savedRt.state.resetCount) || 0,
              martingaleLevel: Number(savedRt.state.martingaleLevel) || 0,
              isHunterActive: Boolean(savedRt.state.isHunterActive),
              hunterStrikeCount: Number(savedRt.state.hunterStrikeCount) || 0,
              lastHunterTrade: savedRt.state.lastHunterTrade ?? null,
              ...(Array.isArray(savedRt.state.lastHunterMatchTargets)
                ? { lastHunterMatchTargets: savedRt.state.lastHunterMatchTargets }
                : {}),
              isVirtualShifted: Boolean(savedRt.state.isVirtualShifted),
              consecutiveRealLosses: Number(savedRt.state.consecutiveRealLosses) || 0,
              consecutiveVirtualLosses: Number(savedRt.state.consecutiveVirtualLosses) || 0,
              isHuntingInReal: Boolean(savedRt.state.isHuntingInReal),
              ratioRecoveryState: savedRt.state.ratioRecoveryState || rt.state.ratioRecoveryState,
              stopReason: savedRt.state.stopReason ?? null,
              openTrade: null,
              openTrades: [],
            };
          }
        }

        // Immediately resume any market that was playing before the refresh!
        if (shouldResume) {
          rt.slot = { ...rt.slot, autoPlay: true };
          rt.state.status = 'running';
          rt.status = rt.pack.tickCount >= 20 ? 'running' : 'warming';
          rt.statusMessage =
            rt.status === 'warming' ? `Warming ticks (${rt.pack.tickCount}/20)...` : null;
        } else if (savedRt) {
          rt.slot = { ...rt.slot, autoPlay: false };
          rt.status = savedRt.status === 'error' ? 'idle' : savedRt.status || 'idle';
          rt.statusMessage = savedRt.statusMessage ?? null;
          if (savedRt.status === 'paused') {
            rt.state.status = 'paused';
          }
        }
      });
      setSlotConfigs(Array.from(runtimesRef.current.values()).map((r) => r.slot));
      syncSnapshotsToState();
    }

    hasHydratedRef.current = true;
  }, [ensureSlotRuntime, syncSnapshotsToState]);

  // Persist combined trade history whenever it changes (never wiped on refresh)
  useEffect(() => {
    combinedTradesRef.current = combinedTrades;
    if (!hasHydratedRef.current) return;
    if (combinedTrades.length > 0) {
      saveMultiMarketTrades(combinedTrades);
    }
  }, [combinedTrades]);

  // Persist Multi-Live panel open/collapsed state across refreshes
  useEffect(() => {
    if (!hasHydratedRef.current) return;
    saveMultiMarketDeskOpen(isDeskOpen);
  }, [isDeskOpen]);

  // Flush latest runtime states and trades right before manual or automatic refresh
  useEffect(() => {
    const flushNow = () => {
      if (!hasHydratedRef.current) return;
      persistRuntimes();
      if (combinedTradesRef.current.length > 0) {
        saveMultiMarketTrades(combinedTradesRef.current);
      }
    };
    window.addEventListener('beforeunload', flushNow);
    window.addEventListener('pagehide', flushNow);
    return () => {
      window.removeEventListener('beforeunload', flushNow);
      window.removeEventListener('pagehide', flushNow);
    };
  }, [persistRuntimes]);

  const upsertCombinedTrades = useCallback((items: MultiMarketCombinedTrade[]) => {
    if (items.length === 0) return;
    setCombinedTrades((prev) => {
      const byId = new Map<string, MultiMarketCombinedTrade>();
      for (const item of items) {
        byId.set(item.id, item);
      }
      const next: MultiMarketCombinedTrade[] = [];
      for (const item of items) {
        next.push(item);
      }
      for (const existing of prev) {
        if (!byId.has(existing.id)) {
          next.push(existing);
        }
      }
      // Keep newest-first, capped cleanly
      return next.slice(0, MAX_COMBINED_LIVE_TRADES);
    });
  }, []);

  // Process a single incoming live tick for a specific symbol across all matching independent slots
  const handleLiveTickForSymbol = useCallback(
    (symbol: string, quote: number, epoch: number) => {
      if (!Number.isFinite(quote) || !Number.isFinite(epoch)) return;

      // Update shared warm-up cache per symbol
      const hist = symbolHistoryCacheRef.current.get(symbol) || { epochs: [], quotes: [] };
      const lastEp = hist.epochs[hist.epochs.length - 1];
      if (lastEp !== undefined && epoch <= lastEp) return;
      hist.epochs.push(epoch);
      hist.quotes.push(quote);
      if (hist.epochs.length > 400) {
        hist.epochs = hist.epochs.slice(-400);
        hist.quotes = hist.quotes.slice(-400);
      }
      symbolHistoryCacheRef.current.set(symbol, hist);

      const digit = getDigit(quote, symbol);
      let anyChanged = false;

      runtimesRef.current.forEach((rt) => {
        if (rt.slot.symbol !== symbol) return;

        // Append tick to this slot's own isolated tick buffer
        const slotLastEp = rt.pack.epochs[rt.pack.epochs.length - 1];
        if (slotLastEp !== undefined && epoch <= slotLastEp) return;
        rt.pack.epochs.push(epoch);
        rt.pack.quotes.push(quote);
        if (rt.pack.epochs.length > MAX_LIVE_BUFFER_TICKS) {
          const drop = rt.pack.epochs.length - MAX_LIVE_BUFFER_TICKS;
          rt.pack.epochs = rt.pack.epochs.slice(drop);
          rt.pack.quotes = rt.pack.quotes.slice(drop);
          rt.pack.startEpoch = rt.pack.epochs[0];
          rt.state.cursor = Math.max(0, rt.state.cursor - drop);
          rt.state.lastPatternScanAtCursor = Math.max(-1, rt.state.lastPatternScanAtCursor - drop);
        }
        rt.pack.tickCount = rt.pack.epochs.length;
        if (rt.pack.startEpoch === 0) rt.pack.startEpoch = epoch;
        rt.pack.endEpoch = epoch;
        rt.lastQuote = quote;
        rt.lastDigit = digit;
        rt.recentDigits = rt.pack.quotes.slice(-5).map((q) => getDigit(q, symbol));
        rt.lastEpoch = epoch;
        rt.lastTickAt = Date.now();
        anyChanged = true;

        // If slot is not actively trading, keep cursor synced to latest tick so resuming doesn't replay old ticks
        if (rt.status !== 'running' && rt.status !== 'warming') {
          rt.state.cursor = rt.pack.tickCount;
          return;
        }

        // Wait until warm-up buffer has at least 20 ticks before firing live trades
        if (rt.pack.tickCount < 20) {
          rt.status = 'warming';
          rt.statusMessage = `Warming ticks (${rt.pack.tickCount}/20)...`;
          rt.state.cursor = rt.pack.tickCount;
          return;
        } else if (rt.status === 'warming') {
          rt.status = 'running';
          rt.statusMessage = null;
        }

        // Skip strategy evaluation while a broker HTTP buy is actively in flight for this slot
        if (rt.inFlight) {
          return;
        }

        // Remember prior open trade(s) and settled count so we detect settlements vs new opens cleanly
        const prevOpenBatch =
          rt.state.openTrades && rt.state.openTrades.length > 0
            ? rt.state.openTrades
            : rt.state.openTrade
            ? [rt.state.openTrade]
            : [];
        const prevTradesLen = rt.state.trades.length;
        const resolver = makeSymbolYieldResolver(symbol);

        // Advance cursor to the newest arriving tick index
        rt.state.cursor = rt.pack.tickCount - 1;
        const prevStateSnapshot = rt.state;
        const nextState = stepBacktestRunner(
          prevStateSnapshot,
          rt.pack,
          rt.slot.config,
          resolver,
          { waitForLiveTicks: true }
        );

        // 1. Capture any settled trade(s) into the combined trade history stream
        const newlySettledCount = nextState.trades.length - prevTradesLen;
        if (newlySettledCount > 0) {
          const settledItems: MultiMarketCombinedTrade[] = [];
          for (let k = newlySettledCount - 1; k >= 0; k--) {
            const bt = nextState.trades[k];
            const prevOpenMatch = prevOpenBatch.find((o) => o.id === bt.id);
            const tradeId = `${rt.slot.id}-${bt.id}`;
            settledItems.push({
              id: tradeId,
              slotId: rt.slot.id,
              symbol: rt.slot.symbol,
              marketName: rt.slot.marketName,
              type: bt.type,
              barrier: bt.barrier,
              stake: bt.stake,
              entryDigit: bt.entryDigit,
              exitDigit: bt.exitDigit,
              entryEpoch: bt.epoch,
              exitEpoch: epoch,
              timestamp: Date.now(),
              status: bt.status === 'open' ? 'open' : bt.status,
              profit: bt.profit,
              martingaleLevel: bt.martingaleLevel,
              isVirtual: bt.isVirtual,
              isHunter: bt.isHunter,
              contractId: (prevOpenMatch as any)?.contractId,
              payoutRatioUsed: bt.payoutRatioUsed,
              source: 'live',
            });
            if (!bt.isVirtual) {
              rt.lastTradeResult = {
                type: bt.type,
                profit: bt.profit,
                won: bt.status === 'won',
                isVirtual: false,
                timestamp: Date.now(),
              };
            }
          }
          upsertCombinedTrades(settledItems);
          persistRuntimes();
        }

        // 2. Check terminal TP / SL / Max-Limit rules for THIS slot only
        if (
          nextState.status === 'stopped_tp' ||
          nextState.status === 'stopped_sl' ||
          nextState.status === 'stopped_max_mtg' ||
          nextState.status === 'stopped_hunter'
        ) {
          rt.state = {
            ...nextState,
            // Reset stake / recovery cleanly on SL or terminal limit stop
            martingaleLevel: 0,
            isHunterActive: false,
            hunterStrikeCount: 0,
            isVirtualShifted: false,
            consecutiveRealLosses: 0,
            consecutiveVirtualLosses: 0,
            isHuntingInReal: false,
            openTrade: null,
            openTrades: [],
          };
          rt.slot = { ...rt.slot, autoPlay: false };
          rt.status = nextState.status;
          rt.statusMessage = nextState.stopReason || `Stopped (${nextState.status})`;
          toastRef.current({
            title: `${rt.slot.marketName}: ${nextState.status === 'stopped_tp' ? 'Take Profit Hit' : 'Limit Reached'}`,
            description: rt.statusMessage,
            variant: nextState.status === 'stopped_tp' ? 'default' : 'destructive',
          });
          persistRuntimes();
          return;
        }

        // 3. Check if a brand new trade batch opened on this tick
        const newOpenBatch =
          nextState.openTrades && nextState.openTrades.length > 0
            ? nextState.openTrades
            : nextState.openTrade
            ? [nextState.openTrade]
            : [];

        const isNewBatch =
          newOpenBatch.length > 0 &&
          (prevOpenBatch.length === 0 || newOpenBatch[0].id !== prevOpenBatch[0].id);

        if (!isNewBatch) {
          rt.state = nextState;
          return;
        }

        const isVirtualBatch = newOpenBatch[0].isVirtual;
        if (isVirtualBatch) {
          // Virtual trades settle internally on the next tick without hitting the broker
          rt.state = nextState;
          upsertCombinedTrades(
            newOpenBatch.map((bt) => ({
              id: `${rt.slot.id}-${bt.id}`,
              slotId: rt.slot.id,
              symbol: rt.slot.symbol,
              marketName: rt.slot.marketName,
              type: bt.type,
              barrier: bt.barrier,
              stake: bt.stake,
              entryDigit: bt.entryDigit,
              entryEpoch: bt.epoch,
              timestamp: Date.now(),
              status: 'open',
              profit: 0,
              martingaleLevel: 0,
              isVirtual: true,
              isHunter: bt.isHunter,
              payoutRatioUsed: bt.payoutRatioUsed,
              source: 'live',
            }))
          );
          return;
        }

        // Real / Demo broker trade: execute via stateless HTTPS POST without blocking other slots
        const auth = authRef.current;
        const account = auth.accounts[auth.activeAccountIndex];
        const token = getSessionTokenSafe(auth.token);
        if (!account || !token) {
          // Transient auth warm-up (e.g., right after page refresh): keep slot RUNNING so it trades as soon as auth restores!
          rt.state = {
            ...nextState,
            openTrade: null,
            openTrades: [],
          };
          rt.status = 'running';
          rt.statusMessage = 'Waiting for account...';
          return;
        }

        // Temporarily hold openTrade cleared until broker confirms the contract
        rt.state = {
          ...nextState,
          openTrade: null,
          openTrades: [],
        };
        rt.inFlight = true;
        rt.statusMessage = `Executing ${newOpenBatch[0].type.toUpperCase()}...`;

        const slotId = rt.slot.id;
        const currency = auth.currency || account.currency || 'USD';

        Promise.all(
          newOpenBatch.map(async (bt) => {
            const contractTypeUpper = `DIGIT${bt.type.toUpperCase()}`;
            const signalTimestamp = Date.now();
            const signalId = `mm-${rt.slot.id}-${bt.id}-${signalTimestamp}`;
            const atomicTargets = getActiveAtomicCopiers(Boolean(account.is_virtual), account.account_id);

            if (atomicTargets.length > 0) {
              emitAtomicCopierPending({
                batchId: signalId,
                signal: {
                  masterTradeId: signalId,
                  symbol: rt.slot.symbol,
                  contractType: contractTypeUpper,
                  type: bt.type,
                  barrier: bt.barrier,
                  stake: bt.stake,
                  currency,
                  duration: 1,
                  durationUnit: 't',
                  timestamp: signalTimestamp,
                  source: 'multi',
                  isVirtualTrade: false,
                },
                targets: atomicTargets,
              });
            }

            // Fire opposite-mode REST & legacy WS copiers synchronously BEFORE awaiting Deriv
            emitLiveTradeToCopiers({
              masterTradeId: signalId,
              symbol: rt.slot.symbol,
              contractType: contractTypeUpper,
              type: bt.type,
              barrier: bt.barrier,
              stake: bt.stake,
              currency,
              duration: 1,
              durationUnit: 't',
              timestamp: signalTimestamp,
              source: 'multi',
              isVirtualTrade: false,
              excludeCopierIds: atomicTargets.map((t) => t.copierId),
            });

            if (atomicTargets.length > 0) {
              const bulkRes = await executeDerivBulkTrade(
                {
                  is_virtual: account.is_virtual,
                  contract_type: contractTypeUpper,
                  symbol: rt.slot.symbol,
                  stake: bt.stake.toFixed(2),
                  barrier: bt.barrier,
                  currency,
                  duration: 1,
                  duration_unit: 't',
                },
                [
                  { token, account_id: account.account_id },
                  ...atomicTargets.map((t) => ({ token: t.token, account_id: t.accountId })),
                ]
              );

              if (!bulkRes.ok || !bulkRes.data) {
                emitAtomicCopierResults({
                  batchId: signalId,
                  results: atomicTargets.map((t) => ({
                    copierId: t.copierId,
                    accountId: t.accountId,
                    ok: false,
                    error: bulkRes.error || 'Batch rejected — retrying Master alone.',
                  })),
                });
                const soloRes = await executeDerivTrade(
                  {
                    account_id: account.account_id,
                    is_virtual: account.is_virtual,
                    contract_type: contractTypeUpper,
                    symbol: rt.slot.symbol,
                    stake: bt.stake.toFixed(2),
                    barrier: bt.barrier,
                    currency,
                    duration: 1,
                    duration_unit: 't',
                  },
                  token
                );
                return { bt, res: soloRes };
              }

              const masterRes = bulkRes.data[0];
              emitAtomicCopierResults({
                batchId: signalId,
                masterContractId: masterRes?.data?.contract_id,
                results: atomicTargets.map((t, i) => {
                  const cRes = bulkRes.data![i + 1];
                  if (!cRes || !cRes.ok || !cRes.data) {
                    return {
                      copierId: t.copierId,
                      accountId: t.accountId,
                      ok: false,
                      error: cRes?.error || 'Trade rejected by Deriv.',
                    };
                  }
                  const bp = Number(cRes.data.buy_price);
                  const po = Number(cRes.data.payout);
                  return {
                    copierId: t.copierId,
                    accountId: t.accountId,
                    ok: true,
                    contractId: cRes.data.contract_id,
                    ...(Number.isFinite(bp) && bp > 0 ? { buyPrice: bp } : {}),
                    ...(Number.isFinite(po) && po > 0 ? { payout: po } : {}),
                  };
                }),
              });

              return {
                bt,
                res:
                  masterRes && masterRes.ok && masterRes.data
                    ? { ok: true, status: bulkRes.status, data: masterRes.data }
                    : { ok: false, status: 400, error: masterRes?.error || 'Trade rejected' },
              };
            }

            const res = await executeDerivTrade(
              {
                account_id: account.account_id,
                is_virtual: account.is_virtual,
                contract_type: contractTypeUpper,
                symbol: rt.slot.symbol,
                stake: bt.stake.toFixed(2),
                barrier: bt.barrier,
                currency,
                duration: 1,
                duration_unit: 't',
              },
              token
            );
            return { bt, res };
          })
        )
          .then((results) => {
            const liveRt = runtimesRef.current.get(slotId);
            if (!liveRt) return;
            liveRt.inFlight = false;

            const confirmedTrades: typeof newOpenBatch = [];
            const errors: string[] = [];

            for (const { bt, res } of results) {
              if (res.ok && res.data) {
                const buyPrice = Number(res.data.buy_price);
                const actualStake =
                  Number.isFinite(buyPrice) && buyPrice > 0 ? round2(buyPrice) : bt.stake;
                const payout = Number(res.data.payout);
                const ratio =
                  Number.isFinite(payout) && payout > actualStake && actualStake > 0
                    ? Math.round((((payout - actualStake) / actualStake) + Number.EPSILON) * 10000) / 10000
                    : bt.payoutRatioUsed;
                confirmedTrades.push({
                  ...bt,
                  stake: actualStake,
                  payoutRatioUsed: ratio,
                  // Store contractId on record for traceability
                  ...(res.data.contract_id !== undefined ? { contractId: res.data.contract_id } : {}),
                } as any);
              } else {
                errors.push(res.error || 'Trade rejected');
              }
            }

            if (confirmedTrades.length === 0) {
              liveRt.statusMessage = errors[0] || 'Execution failed';
              toastRef.current({
                title: `${liveRt.slot.marketName} Execution Error`,
                description: liveRt.statusMessage,
                variant: 'destructive',
              });
              syncSnapshotsToState();
              return;
            }

            // Stamp open trades onto this slot's state so the NEXT tick settles them cleanly
            liveRt.statusMessage = null;
            liveRt.state = {
              ...liveRt.state,
              openTrade: confirmedTrades[0],
              openTrades: confirmedTrades,
            };
            upsertCombinedTrades(
              confirmedTrades.map((bt) => ({
                id: `${liveRt.slot.id}-${bt.id}`,
                slotId: liveRt.slot.id,
                symbol: liveRt.slot.symbol,
                marketName: liveRt.slot.marketName,
                type: bt.type,
                barrier: bt.barrier,
                stake: bt.stake,
                entryDigit: bt.entryDigit,
                entryEpoch: bt.epoch,
                timestamp: Date.now(),
                status: 'open',
                profit: 0,
                martingaleLevel: bt.martingaleLevel,
                isVirtual: false,
                isHunter: bt.isHunter,
                contractId: (bt as any).contractId,
                payoutRatioUsed: bt.payoutRatioUsed,
                source: 'live',
              }))
            );
            syncSnapshotsToState();
          })
          .catch((err) => {
            const liveRt = runtimesRef.current.get(slotId);
            if (!liveRt) return;
            liveRt.inFlight = false;
            liveRt.statusMessage = err?.message || 'Network error executing trade';
            syncSnapshotsToState();
          });
      });

      if (anyChanged) {
        syncSnapshotsToState();
      }
    },
    [makeSymbolYieldResolver, syncSnapshotsToState, upsertCombinedTrades]
  );

  // Merge a warm-up tick history batch for a symbol without losing any newer live ticks
  const handleHistoryForSymbol = useCallback(
    (sym: string, times: number[], prices: number[]) => {
      if (!sym || times.length === 0 || times.length !== prices.length) return;
      const histEpochs = times.map(Number);
      const histQuotes = prices.map(Number);
      const lastHistEpoch = histEpochs[histEpochs.length - 1];

      const cached = symbolHistoryCacheRef.current.get(sym);
      const mergedEpochs = histEpochs.slice();
      const mergedQuotes = histQuotes.slice();
      if (cached && cached.epochs.length > 0) {
        for (let i = 0; i < cached.epochs.length; i++) {
          if (cached.epochs[i] > lastHistEpoch) {
            mergedEpochs.push(cached.epochs[i]);
            mergedQuotes.push(cached.quotes[i]);
          }
        }
      }
      symbolHistoryCacheRef.current.set(sym, {
        epochs: mergedEpochs.slice(-400),
        quotes: mergedQuotes.slice(-400),
      });

      let updatedAny = false;
      runtimesRef.current.forEach((rt) => {
        if (rt.slot.symbol !== sym) return;
        if (rt.pack.tickCount < 20) {
          const slotMergedEpochs = histEpochs.slice();
          const slotMergedQuotes = histQuotes.slice();
          for (let i = 0; i < rt.pack.epochs.length; i++) {
            if (rt.pack.epochs[i] > lastHistEpoch) {
              slotMergedEpochs.push(rt.pack.epochs[i]);
              slotMergedQuotes.push(rt.pack.quotes[i]);
            }
          }
          rt.pack.epochs = slotMergedEpochs;
          rt.pack.quotes = slotMergedQuotes;
          rt.pack.tickCount = slotMergedEpochs.length;
          rt.pack.startEpoch = slotMergedEpochs[0];
          rt.pack.endEpoch = slotMergedEpochs[slotMergedEpochs.length - 1];
          rt.state.cursor = rt.pack.tickCount;
          rt.lastEpoch = slotMergedEpochs[slotMergedEpochs.length - 1];
          rt.lastQuote = slotMergedQuotes[slotMergedQuotes.length - 1];
          rt.lastDigit = getDigit(rt.lastQuote, sym);
          rt.recentDigits = slotMergedQuotes.slice(-5).map((q) => getDigit(q, sym));
          rt.lastTickAt = Date.now();
          if (rt.status === 'warming' && rt.pack.tickCount >= 20) {
            rt.status = 'running';
            rt.statusMessage = null;
          }
          updatedAny = true;
        }
      });
      if (updatedAny) syncSnapshotsToState();
    },
    [syncSnapshotsToState]
  );

  // Determine unique symbols needed for active/configured slots
  const activeSymbolsKey = useMemo(() => {
    const syms = Array.from(new Set(slotConfigs.map((s) => s.symbol))).sort();
    return syms.join(',');
  }, [slotConfigs]);

  const clearWsTimers = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (connectTimeoutRef.current !== null) {
      window.clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }
    if (pingTimerRef.current !== null) {
      window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
  }, []);

  const closeSocket = useCallback(() => {
    clearWsTimers();
    const sock = wsRef.current;
    wsRef.current = null;
    subscribedSymbolsRef.current.clear();
    if (sock) {
      sock.onopen = null;
      sock.onmessage = null;
      sock.onclose = null;
      sock.onerror = null;
      try {
        sock.close();
      } catch {
        // ignore
      }
    }
    setIsFallbackWsConnected(false);
  }, [clearWsTimers]);

  const subscribeSymbols = useCallback((sock: WebSocket, symbols: string[]) => {
    if (sock.readyState !== WebSocket.OPEN) return;
    for (const sym of symbols) {
      if (!sym || subscribedSymbolsRef.current.has(sym)) continue;
      subscribedSymbolsRef.current.add(sym);
      try {
        // Send live subscription immediately so digits begin streaming right away
        sock.send(JSON.stringify({ ticks: sym, subscribe: 1 }));
        sock.send(
          JSON.stringify({
            ticks_history: sym,
            end: 'latest',
            count: WARMUP_HISTORY_COUNT,
            style: 'ticks',
            adjust_start_time: 1,
          })
        );
      } catch {
        subscribedSymbolsRef.current.delete(sym);
      }
    }
  }, []);

  const openOrEnsureSocket = useCallback(
    (symbolsOverride?: string[]) => {
      if (!mountedRef.current) return;
      const neededSymbols =
        symbolsOverride ??
        Array.from(new Set(Array.from(runtimesRef.current.values()).map((r) => r.slot.symbol)));

      if (neededSymbols.length === 0) {
        closeSocket();
        return;
      }

      // Primary path: multiplex directly over DerivProvider's live authenticated OTP WebSocket
      if (derivConnectedRef.current) {
        closeSocket();
        syncMultiMarketSubscriptions(neededSymbols);
        return;
      }

      const existing = wsRef.current;
      if (
        existing &&
        (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)
      ) {
        if (existing.readyState === WebSocket.OPEN) {
          subscribeSymbols(existing, neededSymbols);
        }
        return;
      }

      clearWsTimers();
      subscribedSymbolsRef.current.clear();

      const endpoint =
        PUBLIC_DERIV_WS_ENDPOINTS[endpointIdxRef.current % PUBLIC_DERIV_WS_ENDPOINTS.length];
      let sock: WebSocket;
      try {
        sock = new WebSocket(endpoint);
      } catch {
        endpointIdxRef.current = (endpointIdxRef.current + 1) % PUBLIC_DERIV_WS_ENDPOINTS.length;
        setIsFallbackWsConnected(false);
        reconnectTimerRef.current = window.setTimeout(() => {
          openOrEnsureSocket();
        }, WS_RECONNECT_DELAY_MS);
        return;
      }

      wsRef.current = sock;
      lastWsMessageAtRef.current = Date.now();

      connectTimeoutRef.current = window.setTimeout(() => {
        if (wsRef.current === sock && sock.readyState === WebSocket.CONNECTING) {
          try {
            sock.close();
          } catch {
            // ignore
          }
        }
      }, WS_CONNECT_TIMEOUT_MS);

      sock.onopen = () => {
        if (!mountedRef.current || wsRef.current !== sock) {
          try {
            sock.close();
          } catch {
            // ignore
          }
          return;
        }
        if (connectTimeoutRef.current !== null) {
          window.clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        lastWsMessageAtRef.current = Date.now();
        setIsFallbackWsConnected(true);

        const currentSyms = Array.from(
          new Set(Array.from(runtimesRef.current.values()).map((r) => r.slot.symbol))
        );
        subscribeSymbols(sock, currentSyms);

        // Keepalive ping & silent-drop watchdog
        if (pingTimerRef.current !== null) {
          window.clearInterval(pingTimerRef.current);
        }
        pingTimerRef.current = window.setInterval(() => {
          if (wsRef.current !== sock || sock.readyState !== WebSocket.OPEN) return;
          if (Date.now() - lastWsMessageAtRef.current > 45000) {
            try {
              sock.close();
            } catch {
              // ignore
            }
            return;
          }
          try {
            sock.send(JSON.stringify({ ping: 1 }));
          } catch {
            // ignore
          }
        }, WS_PING_INTERVAL_MS);
      };

      sock.onmessage = (event) => {
        if (!mountedRef.current || wsRef.current !== sock) return;
        lastWsMessageAtRef.current = Date.now();
        let data: any;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }

        if (data?.error) {
          const code = String(data.error.code || '');
          const failedSym =
            data.echo_req?.ticks || data.echo_req?.ticks_history || '';
          if (code !== 'AlreadySubscribed' && failedSym) {
            subscribedSymbolsRef.current.delete(String(failedSym));
          }
          return;
        }

        if (data?.msg_type === 'history' && data.echo_req?.ticks_history && data.history) {
          const sym = String(data.echo_req.ticks_history);
          const times: number[] = Array.isArray(data.history.times) ? data.history.times : [];
          const prices: number[] = Array.isArray(data.history.prices) ? data.history.prices : [];
          handleHistoryForSymbol(sym, times, prices);
          return;
        }

        if (data?.msg_type === 'tick' && data.tick?.symbol) {
          const sym = String(data.tick.symbol);
          const q = Number(data.tick.quote);
          const ep = Number(data.tick.epoch);
          handleLiveTickForSymbol(sym, q, ep);
        }
      };

      sock.onclose = () => {
        if (wsRef.current === sock) {
          clearWsTimers();
          wsRef.current = null;
          subscribedSymbolsRef.current.clear();
          setIsFallbackWsConnected(false);
          endpointIdxRef.current =
            (endpointIdxRef.current + 1) % PUBLIC_DERIV_WS_ENDPOINTS.length;
        }
        if (mountedRef.current && !derivConnectedRef.current && runtimesRef.current.size > 0) {
          if (reconnectTimerRef.current !== null) {
            window.clearTimeout(reconnectTimerRef.current);
          }
          reconnectTimerRef.current = window.setTimeout(() => {
            openOrEnsureSocket();
          }, WS_RECONNECT_DELAY_MS);
        }
      };

      sock.onerror = () => {
        // onclose rotates endpoint & reconnects cleanly
      };
    },
    [
      clearWsTimers,
      closeSocket,
      handleHistoryForSymbol,
      handleLiveTickForSymbol,
      subscribeSymbols,
      syncMultiMarketSubscriptions,
    ]
  );

  const reconnectStream = useCallback(() => {
    const syms = Array.from(new Set(Array.from(runtimesRef.current.values()).map((r) => r.slot.symbol)));
    if (derivConnectedRef.current) {
      syncMultiMarketSubscriptions(syms, { forceRefresh: true });
      return;
    }
    endpointIdxRef.current = (endpointIdxRef.current + 1) % PUBLIC_DERIV_WS_ENDPOINTS.length;
    closeSocket();
    if (mountedRef.current && syms.length > 0) {
      openOrEnsureSocket(syms);
    }
  }, [closeSocket, openOrEnsureSocket, syncMultiMarketSubscriptions]);

  // Listen to multiplexed live ticks & parallel histories from DerivProvider's authenticated socket
  useEffect(() => {
    return registerMultiMarketStreamListener((event) => {
      if (event.type === 'history') {
        handleHistoryForSymbol(event.symbol, event.times, event.prices);
      } else if (event.type === 'tick') {
        handleLiveTickForSymbol(event.symbol, event.quote, event.epoch);
      }
    });
  }, [handleHistoryForSymbol, handleLiveTickForSymbol, registerMultiMarketStreamListener]);

  // Mount/unmount lifecycle owner (StrictMode-safe)
  useEffect(() => {
    mountedRef.current = true;
    const syms = Array.from(new Set(Array.from(runtimesRef.current.values()).map((r) => r.slot.symbol)));
    if (syms.length > 0) {
      if (derivConnectedRef.current) {
        syncMultiMarketSubscriptions(syms, { forceRefresh: true });
      } else {
        openOrEnsureSocket(syms);
      }
    }
    return () => {
      mountedRef.current = false;
      closeSocket();
    };
  }, [closeSocket, openOrEnsureSocket, syncMultiMarketSubscriptions]);

  // Keep DerivProvider multiplexed subscriptions (or fallback WS) synced with all configured symbols
  useEffect(() => {
    if (!mountedRef.current) return;
    const neededSymbols = activeSymbolsKey ? activeSymbolsKey.split(',') : [];
    syncMultiMarketSubscriptions(neededSymbols);
    if (neededSymbols.length === 0 || derivConnected) {
      closeSocket();
      return;
    }
    openOrEnsureSocket(neededSymbols);
  }, [activeSymbolsKey, derivConnected, closeSocket, openOrEnsureSocket, syncMultiMarketSubscriptions]);

  const persistSlots = useCallback((next: MultiMarketSlotConfig[]) => {
    setSlotConfigs(next);
    saveMultiMarketSlots(next);
  }, []);

  const addSlots = useCallback(
    (items: AddSlotInput[], options?: { replaceExisting?: boolean; openDesk?: boolean }) => {
      if (items.length === 0) return;

      const marketLookup = new Map<string, string>();
      for (const m of marketsRef.current) {
        marketLookup.set(m.symbol, m.display_name || m.symbol);
      }

      const replace = Boolean(options?.replaceExisting);
      if (replace) {
        runtimesRef.current.clear();
      }

      const baseList = replace ? [] : Array.from(runtimesRef.current.values()).map((r) => r.slot);
      const nextBySymbol = new Map<string, MultiMarketSlotConfig>();
      for (const existing of baseList) {
        nextBySymbol.set(existing.symbol, existing);
      }

      for (const item of items) {
        const marketName = item.marketName || marketLookup.get(item.symbol) || item.symbol;
        const prev = nextBySymbol.get(item.symbol);
        const slotCfg: MultiMarketSlotConfig = {
          id: prev?.id ?? createSlotId(item.symbol),
          symbol: item.symbol,
          marketName,
          config: { ...item.config },
          sourceLabel: item.sourceLabel,
          addedAt: Date.now(),
          autoPlay: Boolean(item.autoStart),
        };
        nextBySymbol.set(item.symbol, slotCfg);

        const rt = ensureSlotRuntime(slotCfg);
        // Fresh reset when applying a new strategy setup to a slot
        const fresh = createInitialBacktestState(slotCfg.config.initialBalance || 100);
        fresh.cursor = rt.pack.tickCount;
        rt.state = fresh;
        rt.inFlight = false;
        rt.statusMessage = null;
        rt.status = item.autoStart
          ? rt.pack.tickCount >= 20
            ? 'running'
            : 'warming'
          : 'idle';
        if (rt.status === 'running' || rt.status === 'warming') {
          rt.state.status = 'running';
        }
        if (rt.status === 'warming') {
          rt.statusMessage = `Warming ticks (${rt.pack.tickCount}/20)...`;
        }
      }

      const nextList = Array.from(nextBySymbol.values());
      persistSlots(nextList);
      persistRuntimes();
      syncSnapshotsToState();
      openOrEnsureSocket(nextList.map((s) => s.symbol));

      if (options?.openDesk !== false) {
        setIsDeskOpen(true);
      }

      toastRef.current({
        title:
          items.length === 1
            ? `Added ${items[0].marketName || items[0].symbol}`
            : `Deployed ${items.length} Markets`,
        description: items.some((i) => i.autoStart)
          ? 'Live trading active.'
          : undefined,
      });
    },
    [ensureSlotRuntime, persistRuntimes, persistSlots, syncSnapshotsToState]
  );

  const updateSlotConfig = useCallback(
    (slotId: string, patch: Partial<BacktestConfig>) => {
      const rt = runtimesRef.current.get(slotId);
      if (!rt) return;
      const strategyChanged = patch.strategy !== undefined && patch.strategy !== rt.slot.config.strategy;
      const nextConfig: BacktestConfig = { ...rt.slot.config, ...patch };
      rt.slot = { ...rt.slot, config: nextConfig };
      if (strategyChanged) {
        rt.state = {
          ...rt.state,
          discoveredPatterns: [],
          lastPatternScanAtCursor: -1,
          aiLastSignalKey: null,
        };
      }
      const nextList = Array.from(runtimesRef.current.values()).map((r) => r.slot);
      persistSlots(nextList);
      syncSnapshotsToState();
    },
    [persistSlots, syncSnapshotsToState]
  );

  const removeSlot = useCallback(
    (slotId: string) => {
      runtimesRef.current.delete(slotId);
      const nextList = Array.from(runtimesRef.current.values()).map((r) => r.slot);
      persistSlots(nextList);
      persistRuntimes();
      syncSnapshotsToState();
    },
    [persistRuntimes, persistSlots, syncSnapshotsToState]
  );

  const startSlot = useCallback(
    (slotId: string) => {
      const rt = runtimesRef.current.get(slotId);
      if (!rt) return;
      if (
        rt.status === 'stopped_tp' ||
        rt.status === 'stopped_sl' ||
        rt.status === 'stopped_max_mtg' ||
        rt.status === 'stopped_hunter'
      ) {
        const fresh = createInitialBacktestState(rt.slot.config.initialBalance || 100);
        fresh.cursor = rt.pack.tickCount;
        rt.state = fresh;
      } else {
        rt.state.cursor = rt.pack.tickCount;
      }
      rt.slot = { ...rt.slot, autoPlay: true };
      rt.state.status = 'running';
      rt.status = rt.pack.tickCount >= 20 ? 'running' : 'warming';
      rt.statusMessage = rt.status === 'warming' ? `Warming ticks (${rt.pack.tickCount}/20)...` : null;
      persistRuntimes();
      syncSnapshotsToState();
      openOrEnsureSocket();
    },
    [openOrEnsureSocket, persistRuntimes, syncSnapshotsToState]
  );

  const pauseSlot = useCallback(
    (slotId: string) => {
      const rt = runtimesRef.current.get(slotId);
      if (!rt) return;
      rt.slot = { ...rt.slot, autoPlay: false };
      rt.status = 'paused';
      rt.state.status = 'paused';
      rt.statusMessage = null;
      persistRuntimes();
      syncSnapshotsToState();
    },
    [persistRuntimes, syncSnapshotsToState]
  );

  const resetSlot = useCallback(
    (slotId: string) => {
      const rt = runtimesRef.current.get(slotId);
      if (!rt) return;
      rt.slot = { ...rt.slot, autoPlay: false };
      const fresh = createInitialBacktestState(rt.slot.config.initialBalance || 100);
      fresh.cursor = rt.pack.tickCount;
      rt.state = fresh;
      rt.inFlight = false;
      rt.status = 'idle';
      rt.statusMessage = null;
      rt.lastTradeResult = null;
      persistRuntimes();
      syncSnapshotsToState();
    },
    [persistRuntimes, syncSnapshotsToState]
  );

  const startAllSlots = useCallback(() => {
    runtimesRef.current.forEach((rt) => {
      if (
        rt.status === 'stopped_tp' ||
        rt.status === 'stopped_sl' ||
        rt.status === 'stopped_max_mtg' ||
        rt.status === 'stopped_hunter'
      ) {
        const fresh = createInitialBacktestState(rt.slot.config.initialBalance || 100);
        fresh.cursor = rt.pack.tickCount;
        rt.state = fresh;
      } else {
        rt.state.cursor = rt.pack.tickCount;
      }
      rt.slot = { ...rt.slot, autoPlay: true };
      rt.state.status = 'running';
      rt.status = rt.pack.tickCount >= 20 ? 'running' : 'warming';
      rt.statusMessage = rt.status === 'warming' ? `Warming ticks (${rt.pack.tickCount}/20)...` : null;
    });
    persistRuntimes();
    syncSnapshotsToState();
    openOrEnsureSocket();
  }, [openOrEnsureSocket, persistRuntimes, syncSnapshotsToState]);

  const pauseAllSlots = useCallback(() => {
    runtimesRef.current.forEach((rt) => {
      rt.slot = { ...rt.slot, autoPlay: false };
      if (rt.status === 'running' || rt.status === 'warming') {
        rt.status = 'paused';
        rt.state.status = 'paused';
        rt.statusMessage = null;
      }
    });
    persistRuntimes();
    syncSnapshotsToState();
  }, [persistRuntimes, syncSnapshotsToState]);

  const resetAllSlots = useCallback(() => {
    runtimesRef.current.forEach((rt) => {
      rt.slot = { ...rt.slot, autoPlay: false };
      const fresh = createInitialBacktestState(rt.slot.config.initialBalance || 100);
      fresh.cursor = rt.pack.tickCount;
      rt.state = fresh;
      rt.inFlight = false;
      rt.status = 'idle';
      rt.statusMessage = null;
      rt.lastTradeResult = null;
    });
    persistRuntimes();
    syncSnapshotsToState();
  }, [persistRuntimes, syncSnapshotsToState]);

  const clearAllSlots = useCallback(() => {
    runtimesRef.current.clear();
    persistSlots([]);
    saveAutoPlayIds([]);
    persistRuntimes();
    syncSnapshotsToState();
  }, [persistRuntimes, persistSlots, syncSnapshotsToState]);

  const clearCombinedTrades = useCallback(() => {
    combinedTradesRef.current = [];
    setCombinedTrades([]);
    clearSavedMultiMarketTrades();
    clearSavedMultiMarketTimer();
    setMultiTradeTimer((prev) => ({
      accumulatedMs: 0,
      startedAt: prev.startedAt !== null ? Date.now() : null,
    }));
    // Reset stake/recovery/stats cleanly across all slots when clearing combined trade history
    runtimesRef.current.forEach((rt) => {
      const fresh = createInitialBacktestState(rt.slot.config.initialBalance || 100);
      fresh.cursor = rt.pack.tickCount;
      const keepStatus: MultiMarketSlotStatus =
        rt.status === 'running' || rt.status === 'warming' ? rt.status : 'idle';
      rt.state = {
        ...fresh,
        status: keepStatus === 'running' ? 'running' : 'idle',
      };
      rt.lastTradeResult = null;
      if (keepStatus !== 'running' && keepStatus !== 'warming') {
        rt.status = 'idle';
      }
    });
    persistRuntimes();
    syncSnapshotsToState();
  }, [persistRuntimes, syncSnapshotsToState]);

  const portfolioStats = useMemo(
    () => computePortfolioStats(combinedTrades, 'ALL'),
    [combinedTrades]
  );

  const runningCount = useMemo(
    () => slotSnapshots.filter((s) => s.status === 'running' || s.status === 'warming').length,
    [slotSnapshots]
  );

  // Sync Multi-Market Trade Timer with active playing markets (persisted across refreshes)
  useEffect(() => {
    if (!hasHydratedRef.current) return;
    const isMultiRunning = runningCount > 0;
    setMultiTradeTimer((prev) => {
      if (isMultiRunning) {
        if (prev.startedAt !== null) return prev;
        return { ...prev, startedAt: Date.now() };
      }
      if (prev.startedAt === null) return prev;
      return {
        accumulatedMs: prev.accumulatedMs + Math.max(0, Date.now() - prev.startedAt),
        startedAt: null,
      };
    });
  }, [runningCount]);

  useEffect(() => {
    if (!hasHydratedRef.current) return;
    saveMultiMarketTimer(multiTradeTimer);
  }, [multiTradeTimer]);

  const isWsConnected = derivConnected || isFallbackWsConnected;

  const value = useMemo<MultiMarketLiveContextValue>(
    () => ({
      slots: slotSnapshots,
      slotConfigs,
      combinedTrades,
      portfolioStats,
      runningCount,
      multiTradeTimer,
      isWsConnected,
      isDeskOpen,
      setIsDeskOpen,
      addSlots,
      updateSlotConfig,
      removeSlot,
      startSlot,
      pauseSlot,
      resetSlot,
      startAllSlots,
      pauseAllSlots,
      resetAllSlots,
      clearAllSlots,
      clearCombinedTrades,
      reconnectStream,
    }),
    [
      slotSnapshots,
      slotConfigs,
      combinedTrades,
      portfolioStats,
      runningCount,
      multiTradeTimer,
      isWsConnected,
      isDeskOpen,
      addSlots,
      updateSlotConfig,
      removeSlot,
      startSlot,
      pauseSlot,
      resetSlot,
      startAllSlots,
      pauseAllSlots,
      resetAllSlots,
      clearAllSlots,
      clearCombinedTrades,
      reconnectStream,
    ]
  );

  return (
    <MultiMarketLiveContext.Provider value={value}>
      {children}
    </MultiMarketLiveContext.Provider>
  );
}

export function useMultiMarketLive(): MultiMarketLiveContextValue {
  const ctx = useContext(MultiMarketLiveContext);
  if (!ctx) {
    throw new Error('useMultiMarketLive must be used within MultiMarketLiveProvider');
  }
  return ctx;
}
