
"use client";

import React, { createContext, useContext, useEffect, useRef, useState, useCallback, useMemo } from 'react';
import type { MarketSymbol, Tick, AuthState, TradeHistoryItem, StrategyType, StrategyParams, ExecutionSettings, BalanceOverride, RobotId, DerivContextType, SessionProtocolSettings, TotalPnlState, HistoricalAnalysisResult, SavedToken, DiscoveredPattern, PayoutChecklistEntry, PayoutChecklistSource, BacktestTickPack, BacktestPackMeta, BacktestSyncOptions, BacktestSyncProgress } from '@/lib/deriv-types';
import { getDigit, getMarketPrecision, registerMarketPrecisions, settleSimulatedTrade, calculateSimulationProfit, TARGET_NET_YIELDS, calcPayoutRatioFromSettlement, formatContractLabel } from '@/lib/simulation-engine';
import { DEFAULT_RATIO_RECOVERY_STATE, type RatioRecoveryState, calcAutoMartingaleLoss, calcMaxConsecutiveLosses, calcMaxStake, getAutoMartingaleNextStake, getContractYieldKey, getRatioRecoveryNextStake, stepRatioRecoveryState } from '@/lib/ratio-recovery';
import { analyzeMagicBox } from '@/lib/magic-box-engine';
import { evaluateOverUnderMagicSignal } from '@/lib/over-under-magic-engine';
import { clearAllSymbolBacktestPacksFromStore, clearBacktestPackFromStore, deleteSymbolBacktestPackFromStore, getDerivVolatilityLimits, listSavedBacktestPackMetas, loadBacktestPackFromStore, loadSymbolBacktestPackFromStore, saveBacktestPackToStore, saveSymbolBacktestPackToStore, scanPatternsFromPrices } from '@/lib/backtest-pack';
import { FALLBACK_DERIV_MARKETS, filterOptionsSyntheticMarkets } from '@/lib/deriv-markets';
import { executeDerivTrade, fetchDerivAccounts, requestDerivWsOtp } from '@/lib/deriv-client';
import { recordClientPayoutSettlement } from '@/lib/payout-checklist-client';
import { toast } from "@/hooks/use-toast";

const DerivContext = createContext<DerivContextType | undefined>(undefined);

registerMarketPrecisions(FALLBACK_DERIV_MARKETS);

const DEFAULT_STRATEGY_PARAMS: StrategyParams = { 
  overBarrier: '4', underBarrier: '5', matchDigit: '0', differDigit: '0', differStrategy: 'static', differDigitsToTrade: '1,7', differEntryTriggers: '1,5,7', continuityContract: 'even_odd', continuityStrategy: 'continuous', continuityPattern1: '', continuityDirection1: 'even', continuityPattern2: '', continuityDirection2: 'odd', matchStrategy: 'scanner', matchDigitsToTrade: '0', matchEntryDigits: '1,5,3,4', matchEntryCount: '1', aiMissingDigitsCount: '3', aiScannerMode: 'over_under', aiGreaterCount: '4', aiLesserCount: '3', magicMultiMarketEnabled: false, magicSelectedMarkets: ['R_10', 'R_25', 'R_50', 'R_75', 'R_100'], magicDominanceDiffThreshold: '0', magicMinAccuracy: '60', isN3MasterEnabled: false, dexTickCount: '1000', dexAnalysisMode: 'even_odd', dexPatternMinLen: '2', dexPatternMaxLen: '4', dexTargetStreak: '5', dexMatchDigit: '0', dexDirection: 'even', dexBarrier: '4', dexMatchPeakDigits: '1'
};

const DEFAULT_EXECUTION_SETTINGS: ExecutionSettings = {
  stake: '0.35', ticks: '1', martingale: '2.1', takeProfit: '15', stopLoss: '30', maxMartingale: '10', maxMartingaleAction: 'reset', maxLimitMode: 'consecutive', maxStakeLimit: '5', virtualHook: '1', lossHook: '1', isVirtualHookEnabled: false, isLossHookEnabled: false, isVirtualShiftsEnabled: false, virtualShifts: '2', tradeOver: true, tradeUnder: true, consecutiveCount: '1', delayTicks: '0', virtualLoss: '0', tickSample: '100', digitsToAnalyze: '1', singleMartingale: false, isHedgeAdd_upEnabled: false, isAddUpEnabled: false, isAddUpBothEnabled: false, isPartialAddUpEnabled: false, addUpSteps: '4', addUpPercentage: '50', isDivideMartingaleEnabled: false, isStepMartingaleEnabled: false, divideMartingaleSteps: '2', entryDigits: '', continuityDiffThreshold: '0', isAutoMartingaleEnabled: false, isHunterCountEnabled: false, hunterCount: '3', isRecoveryDigitEnabled: false, overRecoveryBarrier: '4', underRecoveryBarrier: '5', isRecoveryBarrierEnabled: false, recoveryBarrierDirection: 'over', recoveryBarrierValue: '4', isRatioRecoveryEnabled: false, ratioConsecutivesToSwitch: '3', ratioStepRecovery: '3'
};

const DEFAULT_SESSION_PROTOCOL: SessionProtocolSettings = {
  isSaveSettingsEnabled: false, isAutoRefreshEnabled: false, refreshInterval: '30', refreshUnit: 'min', cumulativeProfit: 0, cumulativeLoss: 0, sessionCount: 0, isDailyTargetEnabled: false, dailyTargetAmount: '10'
};

const DEFAULT_TOTAL_PNL_STATE: TotalPnlState = {
  isEnabled: false,
  totalPnl: 0,
  sessionCount: 0,
  tpHits: 0,
  slHits: 0,
  maxConsecutive: 0,
  maxStake: 0,
  targetAmount: '',
  resetDurationMinutes: '5',
  resetEndsAt: null,
  resumeMonitoring: false,
  resumeMonitoringDex: false,
};

const DEFAULT_BACKTEST_SYNC_PROGRESS: BacktestSyncProgress = {
  isSyncing: false,
  symbol: '',
  daysRequested: 1,
  batchesCompleted: 0,
  estimatedTotalBatches: 0,
  ticksCollected: 0,
  estimatedTotalTicks: 0,
  percent: 0,
  statusMessage: '',
  error: null,
};

export function DerivProvider({ children }: { children: React.ReactNode }) {
  const [isInitializing, setIsInitializing] = useState(true);
  const [isAuthorizing, setIsAuthorizing] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [activeRobotId, setActiveRobotId] = useState<RobotId>('calculation_dex');
  const [history, setHistory] = useState<TradeHistoryItem[]>([]);
  const [currentMartingaleLevel, setCurrentMartingaleLevel] = useState<number>(0);
  const [isMonitoring, setIsMonitoring] = useState<boolean>(false);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('R_10');
  const [strategyType, setStrategyType] = useState<StrategyType>('even_odd');
  const [authState, setAuthState] = useState<AuthState>({ 
    isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 
  });
  const [markets, setMarkets] = useState<MarketSymbol[]>(FALLBACK_DERIV_MARKETS);
  const [currentTicks, setCurrentTicks] = useState<Tick[]>([]);
  const [strategyParams, setStrategyParams] = useState<StrategyParams>(DEFAULT_STRATEGY_PARAMS);
  const [executionSettings, setExecutionSettings] = useState<ExecutionSettings>(DEFAULT_EXECUTION_SETTINGS);
  const [sessionProtocol, setSessionProtocol] = useState<SessionProtocolSettings>(DEFAULT_SESSION_PROTOCOL);
  const [savedTokens, setSavedTokens] = useState<SavedToken[]>([]);
  
  const [isAutoTrading, setIsAutoTrading] = useState(false);
  const [isBotEnabled, setIsBotEnabled] = useState(false);
  const [isHunterEnabled, setIsHunterEnabled] = useState(false);
  const [isHunterActive, setIsHunterActive] = useState(false);
  const [terminalMessage, setTerminalMessage] = useState<any>(null);

  const [historicalAnalysis, setHistoricalAnalysis] = useState<HistoricalAnalysisResult | null>(null);
  const [isAnalyzingDex, setIsAnalyzingDex] = useState(false);
  const [isMonitoringDex, setIsMonitoringDex] = useState(false);
  const [backtestPack, setBacktestPack] = useState<BacktestTickPack | null>(null);
  const [savedBacktestPackMetas, setSavedBacktestPackMetas] = useState<BacktestPackMeta[]>([]);
  const [backtestSyncProgress, setBacktestSyncProgress] = useState<BacktestSyncProgress>(DEFAULT_BACKTEST_SYNC_PROGRESS);
  const [backtestAppendLive, setBacktestAppendLiveState] = useState<boolean>(false);

  // Virtual Hook State Node
  const [consecutiveVirtualLosses, setConsecutiveVirtualLosses] = useState(0);
  const [isHuntingInReal, setIsHuntingInReal] = useState(false);

  // Virtual Shifts State Node (Calculation Dex)
  const [consecutiveRealLosses, setConsecutiveRealLosses] = useState(0);
  const [isVirtualShifted, setIsVirtualShifted] = useState(false);
  const [dexHunterCount, setDexHunterCount] = useState(0);
  const [addUpStep, setAddUpStep] = useState(0);

  // Network Strength & Auto-Recovery State
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [networkGlitch, setNetworkGlitch] = useState(false);
  const [networkStrength, setNetworkStrength] = useState<number>(0);
  const [networkLatencyMs, setNetworkLatencyMs] = useState<number | null>(null);
  const [networkQuality, setNetworkQuality] = useState<'excellent' | 'good' | 'fair' | 'poor' | 'offline'>('offline');
  const [refreshCountdown, setRefreshCountdown] = useState<number | null>(null);
  const [tradeTimer, setTradeTimer] = useState<{ accumulatedMs: number; startedAt: number | null }>({
    accumulatedMs: 0,
    startedAt: null,
  });
  const [ratioRecoveryState, setRatioRecoveryState] = useState<RatioRecoveryState>(DEFAULT_RATIO_RECOVERY_STATE);
  const [totalPnlState, setTotalPnlState] = useState<TotalPnlState>(DEFAULT_TOTAL_PNL_STATE);
  const [payoutChecklist, setPayoutChecklist] = useState<Record<string, PayoutChecklistEntry>>({});
  const [contractYields, setContractYields] = useState<Record<string, number>>({});
  const [dynamicPayout, setDynamicPayout] = useState<number | null>(null);
  const [dynamicOverPayout, setDynamicOverPayout] = useState<number | null>(null);
  const [dynamicUnderPayout, setDynamicUnderPayout] = useState<number | null>(null);
  const [dynamicOverPayouts, setDynamicOverPayouts] = useState<Record<number, number>>({});
  const [dynamicUnderPayouts, setDynamicUnderPayouts] = useState<Record<number, number>>({});

  const ws = useRef<WebSocket | null>(null);
  const pingIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const settingsRef = useRef(executionSettings);
  const historyRef = useRef(history);
  const pendingTradesRef = useRef<TradeHistoryItem[]>([]);
  const patRef = useRef<string | null>(null);
  const selectedSymbolRef = useRef(selectedSymbol);
  const activeRobotIdRef = useRef(activeRobotId);
  const consecutiveRealLossesRef = useRef(0);
  const isVirtualShiftedRef = useRef(false);
  const dexHunterCountRef = useRef(0);
  const addUpStepRef = useRef(0);
  const addUpStakeRef = useRef(0);
  const isHunterActiveRef = useRef(false);
  const isLastTradeHunterRef = useRef(false);
  const lastHunterTradeRef = useRef<{ type: string; barrier?: number; symbol?: string } | null>(null);
  const lastHunterMatchTargetsRef = useRef<number[]>([]);
  const balanceRef = useRef(authState.balance || 0);
  const lastDigitMatchEpochRef = useRef<string | number | null>(null);
  const lastAiTradeEpochRef = useRef<string | number | null>(null);
  const lastAiTradeSignalKeyRef = useRef<string | null>(null);
  const lastDexEpochRef = useRef<string | number | null>(null);
  const lastMagicBoxEpochRef = useRef<string | number | null>(null);
  const lastOverUnderMagicEpochRef = useRef<string | number | null>(null);
  const magicSignalLatchedRef = useRef<Record<string, boolean>>({});
  const magicMultiTicksRef = useRef<Record<string, Tick[]>>({});
  const magicMultiWsRef = useRef<WebSocket | null>(null);
  const [magicMultiPulse, setMagicMultiPulse] = useState(0);
  const latestTickRef = useRef<(Tick & { symbol?: string }) | null>(null);
  const placeTradeRef = useRef<((params: { type: string; barrier?: number; symbol?: string }, tickOverride?: Tick) => Promise<TradeHistoryItem | null>) | null>(null);
  const isUnloadingRef = useRef(false);
  const activeTradeControllersRef = useRef<Set<AbortController>>(new Set());

  // Ping / Recovery Refs
  const pingSentAtRef = useRef<number | null>(null);
  const missedPongsRef = useRef<number>(0);
  const lastMessageAtRef = useRef<number>(0);
  const connectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const isConnectingWsRef = useRef<boolean>(false);
  const isIntentionalCloseRef = useRef<boolean>(false);
  const activeAccountIdRef = useRef<string | null>(null);
  const failedReconnectAttemptsRef = useRef<number>(0);
  const disconnectedAtRef = useRef<number | null>(null);
  const hasCeasedCompletelyRef = useRef<boolean>(false);
  const isRecoveringReloadRef = useRef<boolean>(false);
  const isProbingRecoveryRef = useRef<boolean>(false);

  // State Snapshot Refs for Background Recovery
  const authStateRef = useRef(authState);
  const strategyParamsRef = useRef(strategyParams);
  const strategyTypeRef = useRef(strategyType);
  const isBotEnabledRef = useRef(isBotEnabled);
  const isHunterEnabledRef = useRef(isHunterEnabled);
  const isMonitoringRef = useRef(isMonitoring);
  const isMonitoringDexRef = useRef(isMonitoringDex);
  const currentMartingaleLevelRef = useRef(currentMartingaleLevel);
  const consecutiveVirtualLossesRef = useRef(consecutiveVirtualLosses);
  const isHuntingInRealRef = useRef(isHuntingInReal);
  const isConnectedRef = useRef(isConnected);
  const tradeTimerRef = useRef(tradeTimer);
  const ratioRecoveryStateRef = useRef<RatioRecoveryState>(ratioRecoveryState);
  const totalPnlStateRef = useRef<TotalPnlState>(totalPnlState);
  const sessionProtocolRef = useRef<SessionProtocolSettings>(sessionProtocol);
  const isSessionResettingRef = useRef<boolean>(false);
  const contractYieldsRef = useRef<Record<string, number>>(contractYields);
  const payoutChecklistRef = useRef<Record<string, PayoutChecklistEntry>>(payoutChecklist);
  const proposalSentAtRef = useRef<Record<string, number>>({});
  const derivSettlementCacheRef = useRef<Record<string, { won: boolean; profit: number; stake: number; payout?: number; exitTick?: number; settledAt: number }>>({});
  const pendingContractMetaRef = useRef<Record<string, { tradeId: string; symbol: string; type: string; contractType: string; barrier?: number; stake: number; preTradeBalance: number; placedAt: number }>>({});
  const pendingSettlementTickRef = useRef<Tick | null>(null);
  const pendingSettlementTimerRef = useRef<NodeJS.Timeout | null>(null);
  const lastWsBalanceAtRef = useRef<number>(0);
  const wsBalanceSeqRef = useRef<number>(0);
  const lastSettlementWsSeqRef = useRef<number>(0);
  const backendSyncedSignaturesRef = useRef<Set<string>>(new Set());
  const pendingBacktestRequestsRef = useRef<Map<number, {
    resolve: (data: any) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>>(new Map());
  const backtestReqSeqRef = useRef<number>(900000);
  const backtestAbortRef = useRef<{ aborted: boolean }>({ aborted: false });
  const backtestHistoryWsRef = useRef<WebSocket | null>(null);
  const activeBacktestSocketsRef = useRef<Set<WebSocket>>(new Set());
  const backtestLiveStreamWsRef = useRef<WebSocket | null>(null);
  const backtestPackRef = useRef<BacktestTickPack | null>(null);
  const backtestAppendLiveRef = useRef<boolean>(false);
  const backtestPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const BACKTEST_APPEND_LIVE_KEY = 'deriv_backtest_append_live';

  const RECOVERY_SNAPSHOT_KEY = 'deriv_recovery_snapshot';
  const TRADE_HISTORY_STORAGE_KEY = 'deriv_trade_history';
  const LIVE_TRADING_STATE_KEY = 'deriv_live_trading_state';
  const TRADE_TIMER_STORAGE_KEY = 'deriv_trade_timer';
  const RATIO_RECOVERY_STATE_KEY = 'deriv_ratio_recovery_state';
  const TOTAL_PNL_STORAGE_KEY = 'deriv_total_pnl_state';
  const PAYOUT_CHECKLIST_STORAGE_KEY = 'deriv_payout_checklist';

  const buildLiveTradingSnapshot = useCallback(() => {
    const currentAuth = authStateRef.current;
    const activeAcc = currentAuth.accounts[currentAuth.activeAccountIndex];
    return {
      savedAt: Date.now(),
      selectedSymbol: selectedSymbolRef.current,
      activeRobotId: activeRobotIdRef.current,
      strategyType: strategyTypeRef.current,
      strategyParams: strategyParamsRef.current,
      executionSettings: settingsRef.current,
      isBotEnabled: isBotEnabledRef.current,
      isHunterEnabled: isHunterEnabledRef.current,
      isMonitoring: isMonitoringRef.current,
      isMonitoringDex: isMonitoringDexRef.current,
      currentMartingaleLevel: currentMartingaleLevelRef.current,
      consecutiveRealLosses: consecutiveRealLossesRef.current,
      isVirtualShifted: isVirtualShiftedRef.current,
      consecutiveVirtualLosses: consecutiveVirtualLossesRef.current,
      isHuntingInReal: isHuntingInRealRef.current,
      activeAccountIndex: currentAuth.activeAccountIndex,
      activeAccountId: activeAcc?.account_id,
      tradeTimer: tradeTimerRef.current,
      ratioRecoveryState: ratioRecoveryStateRef.current,
    };
  }, []);

  const writeRecoverySnapshot = useCallback(() => {
    if (typeof window === 'undefined' || isSessionResettingRef.current) return;
    try {
      const liveSnapshot = buildLiveTradingSnapshot();
      const normalizedHistory = historyRef.current.slice(0, 500).map((t) =>
        t.status === 'open' ? { ...t, status: 'nil' as const } : t
      );
      localStorage.setItem(TRADE_HISTORY_STORAGE_KEY, JSON.stringify(normalizedHistory));
      localStorage.setItem(LIVE_TRADING_STATE_KEY, JSON.stringify(liveSnapshot));
      localStorage.setItem(TRADE_TIMER_STORAGE_KEY, JSON.stringify(tradeTimerRef.current));
      localStorage.setItem(RATIO_RECOVERY_STATE_KEY, JSON.stringify(ratioRecoveryStateRef.current));
      sessionStorage.setItem(
        RECOVERY_SNAPSHOT_KEY,
        JSON.stringify({
          ...liveSnapshot,
          history: normalizedHistory,
        })
      );
    } catch (err) {
      console.error('Failed to write recovery snapshot:', err);
    }
  }, [buildLiveTradingSnapshot]);

  const updateNetworkMetricsFromLatency = useCallback((latencyMs: number, glitchDetected: boolean = false) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setNetworkStrength(0);
      setNetworkQuality('offline');
      setNetworkLatencyMs(null);
      setNetworkGlitch(true);
      return;
    }

    let strength = 98;
    if (latencyMs <= 80) strength = 98;
    else if (latencyMs <= 150) strength = Math.round(97 - ((latencyMs - 80) / 70) * 12);
    else if (latencyMs <= 300) strength = Math.round(84 - ((latencyMs - 150) / 150) * 19);
    else if (latencyMs <= 600) strength = Math.round(64 - ((latencyMs - 300) / 300) * 24);
    else if (latencyMs <= 1500) strength = Math.round(39 - ((latencyMs - 600) / 900) * 24);
    else strength = 10;

    if (glitchDetected) {
      strength = Math.max(8, strength - 20);
    }

    const quality: 'excellent' | 'good' | 'fair' | 'poor' | 'offline' =
      strength >= 80 ? 'excellent' :
      strength >= 60 ? 'good' :
      strength >= 35 ? 'fair' :
      strength > 0 ? 'poor' : 'offline';

    setNetworkLatencyMs(latencyMs);
    setNetworkStrength(strength);
    setNetworkQuality(quality);
    setNetworkGlitch(glitchDetected || latencyMs > 650);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const markUnloading = () => {
      isUnloadingRef.current = true;
      isIntentionalCloseRef.current = true;
      activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
      activeTradeControllersRef.current.clear();
    };
    window.addEventListener('beforeunload', markUnloading);
    window.addEventListener('pagehide', markUnloading);
    return () => {
      isUnloadingRef.current = true;
      isIntentionalCloseRef.current = true;
      if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
      if (connectTimeoutRef.current) clearTimeout(connectTimeoutRef.current);
      if (pendingSettlementTimerRef.current) clearTimeout(pendingSettlementTimerRef.current);
      if (ws.current) {
        ws.current.onclose = null;
        ws.current.onerror = null;
        ws.current.close();
      }
      activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
      activeTradeControllersRef.current.clear();
      backtestAbortRef.current.aborted = true;
      pendingBacktestRequestsRef.current.forEach((pending) => {
        clearTimeout(pending.timer);
        pending.reject(new Error('Component unmounted'));
      });
      pendingBacktestRequestsRef.current.clear();
      window.removeEventListener('beforeunload', markUnloading);
      window.removeEventListener('pagehide', markUnloading);
    };
  }, []);

  useEffect(() => {
    let active = true;
    try {
      const savedAppendLive = typeof window !== 'undefined' ? localStorage.getItem(BACKTEST_APPEND_LIVE_KEY) : null;
      if (savedAppendLive === '1') {
        setBacktestAppendLiveState(true);
        backtestAppendLiveRef.current = true;
      }
    } catch {}
    loadBacktestPackFromStore().then((stored) => {
      if (active && stored) {
        backtestPackRef.current = stored;
        setBacktestPack(stored);
      }
    });
    listSavedBacktestPackMetas().then((metas) => {
      if (active) {
        setSavedBacktestPackMetas(metas);
      }
    }).catch(() => {});
    return () => {
      active = false;
      if (backtestPersistTimerRef.current) {
        clearTimeout(backtestPersistTimerRef.current);
        backtestPersistTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    backtestPackRef.current = backtestPack;
  }, [backtestPack]);

  useEffect(() => {
    backtestAppendLiveRef.current = backtestAppendLive;
  }, [backtestAppendLive]);

  const setBacktestAppendLive = useCallback((enabled: boolean) => {
    setBacktestAppendLiveState(enabled);
    backtestAppendLiveRef.current = enabled;
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem(BACKTEST_APPEND_LIVE_KEY, enabled ? '1' : '0');
      }
    } catch {}
  }, []);

  const appendLiveTickToBacktestPack = useCallback((symbol: string, rawEpoch: number, rawQuote: number) => {
    if (!backtestAppendLiveRef.current) return;
    const prev = backtestPackRef.current;
    if (!prev || prev.symbol !== symbol) return;
    if (prev.mode === 'date' && prev.requestedDate) {
      const now = new Date();
      const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      if (prev.requestedDate !== todayIso) return;
    }

    const ep = rawEpoch > 1e12 ? Math.floor(rawEpoch / 1000) : Math.floor(rawEpoch);
    const q = Number(rawQuote);
    if (!Number.isFinite(ep) || !Number.isFinite(q) || ep <= prev.endEpoch) return;

    prev.epochs.push(ep);
    prev.quotes.push(q);
    const nextPack: BacktestTickPack = {
      ...prev,
      tickCount: prev.quotes.length,
      endEpoch: ep,
      epochs: prev.epochs,
      quotes: prev.quotes,
      liveAddedTicks: (prev.liveAddedTicks || 0) + 1,
    };

    backtestPackRef.current = nextPack;
    setBacktestPack(nextPack);

    // Throttle IndexedDB writes longer on large multi-week packs so live streaming stays smooth
    if (!backtestPersistTimerRef.current) {
      const saveDelayMs =
        nextPack.tickCount > 500_000 ? 60_000 : nextPack.tickCount > 150_000 ? 30_000 : 10_000;
      backtestPersistTimerRef.current = setTimeout(() => {
        backtestPersistTimerRef.current = null;
        if (backtestPackRef.current) {
          saveBacktestPackToStore(backtestPackRef.current).catch(() => {});
        }
      }, saveDelayMs);
    }
  }, []);

  const getSessionToken = useCallback(() => {
    if (patRef.current) return patRef.current;
    if (typeof window !== 'undefined') {
      return sessionStorage.getItem('deriv_pat_session') || localStorage.getItem('deriv_token');
    }
    return null;
  }, []);

  const SAVED_PREFERENCES_KEY = 'deriv_saved_preferences';

  const writeSavedSettingsSnapshot = useCallback((overrides?: {
    auth?: AuthState;
    symbol?: string;
    robotId?: RobotId;
    stratType?: StrategyType;
    stratParams?: StrategyParams;
    execSettings?: ExecutionSettings;
    botEnabled?: boolean;
    hunterEnabled?: boolean;
  }) => {
    if (typeof window === 'undefined') return;
    const authSnapshot = overrides?.auth ?? authState;
    const activeAcc = authSnapshot.accounts[authSnapshot.activeAccountIndex];
    const stratParamsSnapshot = overrides?.stratParams ?? strategyParams;
    const execSnapshot = overrides?.execSettings ?? executionSettings;
    const prefs = {
      selectedSymbol: overrides?.symbol ?? selectedSymbol,
      activeRobotId: overrides?.robotId ?? activeRobotId,
      strategyType: overrides?.stratType ?? strategyType,
      strategyParams: stratParamsSnapshot,
      executionSettings: execSnapshot,
      isBotEnabled: overrides?.botEnabled ?? isBotEnabled,
      isHunterEnabled: overrides?.hunterEnabled ?? isHunterEnabled,
      activeAccountId: activeAcc?.account_id,
      activeAccountIndex: authSnapshot.activeAccountIndex,
      isVirtual: activeAcc?.is_virtual ?? authSnapshot.isVirtual,
    };
    localStorage.setItem('deriv_strategy', JSON.stringify(stratParamsSnapshot));
    localStorage.setItem('deriv_execution', JSON.stringify(execSnapshot));
    localStorage.setItem(SAVED_PREFERENCES_KEY, JSON.stringify(prefs));
  }, [authState, selectedSymbol, activeRobotId, strategyType, strategyParams, executionSettings, isBotEnabled, isHunterEnabled]);

  const clearSavedSettingsSnapshot = useCallback(() => {
    if (typeof window === 'undefined') return;
    localStorage.removeItem('deriv_strategy');
    localStorage.removeItem('deriv_execution');
    localStorage.removeItem(SAVED_PREFERENCES_KEY);
  }, []);

  // Function Declarations
  const switchAccount = useCallback(async (index: number) => {
    const acc = authState.accounts[index];
    if (acc) {
      isUnloadingRef.current = true;
      isIntentionalCloseRef.current = true;
      sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
      activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
      activeTradeControllersRef.current.clear();
      const nextAuth: AuthState = {
        ...authState,
        activeAccountIndex: index,
        isVirtual: acc.is_virtual,
        balance: acc.balance,
        currency: acc.currency
      };
      setAuthState(nextAuth);
      localStorage.setItem('deriv_auth', JSON.stringify(nextAuth));
      try {
        const rawLive = localStorage.getItem(LIVE_TRADING_STATE_KEY);
        if (rawLive) {
          const parsedLive = JSON.parse(rawLive);
          localStorage.setItem(LIVE_TRADING_STATE_KEY, JSON.stringify({
            ...parsedLive,
            activeAccountIndex: index,
            activeAccountId: acc.account_id,
          }));
        }
      } catch {}
      if (sessionProtocol.isSaveSettingsEnabled) {
        writeSavedSettingsSnapshot({ auth: nextAuth });
      }
      window.location.reload();
    }
  }, [authState, sessionProtocol.isSaveSettingsEnabled, writeSavedSettingsSnapshot]);

  const removeSavedToken = useCallback((token: string) => {
    setSavedTokens(prev => {
      const filtered = prev.filter(t => t.token !== token);
      localStorage.setItem('deriv_saved_tokens', JSON.stringify(filtered));
      return filtered;
    });
  }, []);

  useEffect(() => {
    settingsRef.current = executionSettings;
  }, [executionSettings]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  useEffect(() => {
    selectedSymbolRef.current = selectedSymbol;
  }, [selectedSymbol]);

  useEffect(() => {
    activeRobotIdRef.current = activeRobotId;
  }, [activeRobotId]);

  useEffect(() => {
    if (!executionSettings.isVirtualShiftsEnabled) {
      consecutiveRealLossesRef.current = 0;
      isVirtualShiftedRef.current = false;
      setConsecutiveRealLosses(0);
      setIsVirtualShifted(false);
    }
  }, [executionSettings.isVirtualShiftsEnabled]);

  useEffect(() => {
    balanceRef.current = authState.balance || 0;
  }, [authState.balance]);

  const applySyncedBalance = useCallback((nextBalance: number, opts?: { currency?: string; fromWs?: boolean }) => {
    const safe = Math.round(((Number.isFinite(nextBalance) ? nextBalance : 0) + Number.EPSILON) * 100) / 100;
    balanceRef.current = safe;
    if (opts?.fromWs) {
      lastWsBalanceAtRef.current = Date.now();
      wsBalanceSeqRef.current += 1;
    }
    setAuthState((prev) => {
      const nextAccounts = prev.accounts.map((acc, idx) =>
        idx === prev.activeAccountIndex
          ? { ...acc, balance: safe, ...(opts?.currency ? { currency: opts.currency } : {}) }
          : acc
      );
      const nextAuth: AuthState = {
        ...prev,
        balance: safe,
        ...(opts?.currency ? { currency: opts.currency } : {}),
        accounts: nextAccounts,
      };
      authStateRef.current = nextAuth;
      return nextAuth;
    });
  }, []);

  useEffect(() => {
    authStateRef.current = authState;
  }, [authState]);

  useEffect(() => {
    strategyParamsRef.current = strategyParams;
  }, [strategyParams]);

  useEffect(() => {
    strategyTypeRef.current = strategyType;
  }, [strategyType]);

  useEffect(() => {
    isBotEnabledRef.current = isBotEnabled;
  }, [isBotEnabled]);

  useEffect(() => {
    isHunterEnabledRef.current = isHunterEnabled;
    if (!isHunterEnabled) {
      isHunterActiveRef.current = false;
      setIsHunterActive(false);
      isLastTradeHunterRef.current = false;
      dexHunterCountRef.current = 0;
      setDexHunterCount(0);
    }
  }, [isHunterEnabled]);

  useEffect(() => {
    isMonitoringRef.current = isMonitoring;
  }, [isMonitoring]);

  useEffect(() => {
    isMonitoringDexRef.current = isMonitoringDex;
  }, [isMonitoringDex]);

  useEffect(() => {
    currentMartingaleLevelRef.current = currentMartingaleLevel;
  }, [currentMartingaleLevel]);

  useEffect(() => {
    consecutiveVirtualLossesRef.current = consecutiveVirtualLosses;
  }, [consecutiveVirtualLosses]);

  useEffect(() => {
    isHuntingInRealRef.current = isHuntingInReal;
  }, [isHuntingInReal]);

  useEffect(() => {
    ratioRecoveryStateRef.current = ratioRecoveryState;
  }, [ratioRecoveryState]);

  const syncDynamicPayoutIndicators = useCallback((symbol: string, contractType: string, barrier: number | undefined, yieldRatio: number) => {
    const cleanType = String(contractType || '').toUpperCase().replace(/^DIGIT/, '');
    const normalizedContract = cleanType.startsWith('DIGIT') ? cleanType : `DIGIT${cleanType}`;
    const yieldKey = getContractYieldKey(normalizedContract, barrier);
    const fullKey = `${symbol}_${yieldKey}`;

    const nextYields = { ...contractYieldsRef.current, [fullKey]: yieldRatio };
    contractYieldsRef.current = nextYields;
    setContractYields(nextYields);

    if (symbol === selectedSymbolRef.current) {
      const baseStakeVal = Math.max(0.35, parseFloat(settingsRef.current.stake || '0.35') || 0.35);
      const scaledPayout = Number((baseStakeVal * (1 + yieldRatio)).toFixed(4));
      setDynamicPayout(scaledPayout);
      const bNum = barrier !== undefined ? parseInt(String(barrier), 10) : NaN;
      if (normalizedContract === 'DIGITOVER' && !Number.isNaN(bNum)) {
        setDynamicOverPayout(scaledPayout);
        setDynamicOverPayouts((prev) => ({ ...prev, [bNum]: scaledPayout }));
      } else if (normalizedContract === 'DIGITUNDER' && !Number.isNaN(bNum)) {
        setDynamicUnderPayout(scaledPayout);
        setDynamicUnderPayouts((prev) => ({ ...prev, [bNum]: scaledPayout }));
      }
    }
  }, []);

  const persistPayoutChecklist = useCallback((nextMap: Record<string, PayoutChecklistEntry>) => {
    payoutChecklistRef.current = nextMap;
    setPayoutChecklist(nextMap);
    if (typeof window !== 'undefined' && !isSessionResettingRef.current) {
      try {
        localStorage.setItem(PAYOUT_CHECKLIST_STORAGE_KEY, JSON.stringify(nextMap));
      } catch (err) {
        console.error('Failed to persist payout checklist:', err);
      }
    }
  }, []);

  const syncChecklistToBackend = useCallback((payload: {
    symbol: string;
    contractType: string;
    barrier?: number;
    stake: number;
    profit?: number;
    totalPayout?: number;
    appProfit?: number;
    contractId?: string | number;
    source: PayoutChecklistSource;
  }) => {
    if (typeof window === 'undefined' || isUnloadingRef.current || isSessionResettingRef.current) return;
    if (payload.source === 'deriv_proposal') return;

    const sig = `${payload.symbol}:${payload.contractType}:${payload.barrier ?? 'none'}:${payload.contractId ?? 'na'}:${payload.profit ?? 'na'}:${payload.totalPayout ?? 'na'}:${payload.appProfit ?? 'na'}:${payload.source}`;
    if (backendSyncedSignaturesRef.current.has(sig)) return;
    backendSyncedSignaturesRef.current.add(sig);
    if (backendSyncedSignaturesRef.current.size > 300) {
      backendSyncedSignaturesRef.current.clear();
    }

    const recorded = recordClientPayoutSettlement(
      {
        symbol: payload.symbol,
        contractType: payload.contractType,
        barrier: payload.barrier,
        stake: payload.stake,
        profit: payload.profit,
        totalPayout: payload.totalPayout,
        appProfit: payload.appProfit,
        contractId: payload.contractId,
        source: payload.source,
      },
      payoutChecklistRef.current
    );

    if (recorded.entry && recorded.entry.key && Number.isFinite(recorded.entry.payoutRatio) && recorded.entry.payoutRatio > 0.01) {
      payoutChecklistRef.current = recorded.checklist;
      setPayoutChecklist(recorded.checklist);
      syncDynamicPayoutIndicators(
        recorded.entry.symbol,
        recorded.entry.contractType,
        recorded.entry.barrier,
        recorded.entry.payoutRatio
      );
    }
  }, [syncDynamicPayoutIndicators]);

  const upsertPayoutChecklistEntry = useCallback((params: {
    symbol: string;
    contractType: string;
    barrier?: number;
    stake: number;
    settlementProfit: number;
    settlementPayout: number;
    payoutRatio: number;
    source: PayoutChecklistSource;
    lastContractId?: string | number;
    lastAppProfit?: number;
    settlementSynced?: boolean;
  }) => {
    const clean = String(params.contractType || '').toUpperCase().replace(/^DIGIT/, '');
    const normalizedContract = clean.startsWith('DIGIT') ? clean : `DIGIT${clean}`;
    const yieldKey = getContractYieldKey(normalizedContract, params.barrier);
    const key = `${params.symbol}_${yieldKey}`;
    const existing = payoutChecklistRef.current[key];
    const ratio = Math.round(params.payoutRatio * 10000) / 10000;
    if (!Number.isFinite(ratio) || ratio <= 0.01) return;

    const isProposalOnly = params.source === 'deriv_proposal';
    const hasLockedOrSettled = existing && (
      existing.source === 'manual' ||
      existing.source === 'deriv_settlement' ||
      existing.source === 'deriv_contract' ||
      existing.source === 'deriv_balance'
    );

    // Keep verified settlement / manual percentage intact across noisy proposals
    if (isProposalOnly && hasLockedOrSettled) {
      syncDynamicPayoutIndicators(params.symbol, normalizedContract, params.barrier, existing.payoutRatio);
      return;
    }

    // Freeze contract payout ratio once captured from the first 1-2 verified trades
    const isAlreadyFixed = Boolean(
      existing &&
      existing.verified &&
      (existing.verifiedTradesCount || 0) >= 2 &&
      Number.isFinite(existing.payoutRatio) &&
      existing.payoutRatio > 0.01
    );
    if (isAlreadyFixed && params.source !== 'manual') {
      syncDynamicPayoutIndicators(params.symbol, normalizedContract, params.barrier, existing.payoutRatio);
      return;
    }

    // Do not downgrade a manual override unless user resets it
    if (existing?.source === 'manual' && params.source !== 'manual') {
      if (params.settlementSynced !== undefined || params.lastAppProfit !== undefined) {
        const updatedManual: PayoutChecklistEntry = {
          ...existing,
          lastStake: params.stake > 0 ? Math.round(params.stake * 100) / 100 : existing.lastStake,
          lastSettlementProfit: params.settlementProfit > 0 ? Math.round(params.settlementProfit * 100) / 100 : existing.lastSettlementProfit,
          lastSettlementPayout: params.settlementPayout > 0 ? Math.round(params.settlementPayout * 100) / 100 : existing.lastSettlementPayout,
          lastContractId: params.lastContractId ?? existing.lastContractId,
          lastAppProfit: params.lastAppProfit ?? existing.lastAppProfit,
          settlementSynced: params.settlementSynced ?? existing.settlementSynced,
          updatedAt: Date.now(),
        };
        persistPayoutChecklist({ ...payoutChecklistRef.current, [key]: updatedManual });
      }
      return;
    }

    const isVerifiedSource = params.source !== 'deriv_proposal';
    const isNewContractCount =
      isVerifiedSource &&
      params.lastContractId !== undefined &&
      String(params.lastContractId) !== String(existing?.lastContractId || '');

    const prevCount = existing?.verifiedTradesCount || 0;
    const nextCount = isVerifiedSource
      ? (existing ? (isNewContractCount ? prevCount + 1 : Math.max(1, prevCount)) : 1)
      : prevCount;

    const nextEntry: PayoutChecklistEntry = {
      key,
      symbol: params.symbol,
      contractType: normalizedContract,
      barrier: params.barrier,
      label: formatContractLabel(normalizedContract, params.barrier),
      lastStake: Math.round(params.stake * 100) / 100,
      lastSettlementProfit: Math.round(params.settlementProfit * 100) / 100,
      lastSettlementPayout: Math.round(params.settlementPayout * 100) / 100,
      payoutRatio: ratio,
      payoutPercent: Math.round(ratio * 10000) / 100,
      source: params.source,
      verified: isVerifiedSource || Boolean(existing?.verified),
      verifiedTradesCount: nextCount,
      lastContractId: params.lastContractId ?? existing?.lastContractId,
      lastAppProfit: params.lastAppProfit ?? existing?.lastAppProfit,
      settlementSynced: params.settlementSynced ?? existing?.settlementSynced,
      updatedAt: Date.now(),
    };

    persistPayoutChecklist({ ...payoutChecklistRef.current, [key]: nextEntry });
    syncDynamicPayoutIndicators(params.symbol, normalizedContract, params.barrier, ratio);
    if (isVerifiedSource) {
      syncChecklistToBackend({
        symbol: params.symbol,
        contractType: normalizedContract,
        barrier: params.barrier,
        stake: params.stake,
        profit: params.source === 'deriv_settlement' ? params.settlementProfit : undefined,
        totalPayout: params.settlementPayout,
        appProfit: params.lastAppProfit,
        contractId: params.lastContractId,
        source: params.source,
      });
    }
  }, [persistPayoutChecklist, syncDynamicPayoutIndicators, syncChecklistToBackend]);

  const reconcileTradeWithDeriv = useCallback((contractId: string, derivData: {
    won: boolean;
    profit: number;
    stake: number;
    payout?: number;
    exitTick?: number;
    symbol?: string;
    contractType?: string;
    barrier?: number;
  }) => {
    const cidStr = String(contractId);
    const meta = pendingContractMetaRef.current[cidStr];
    const matchedHistory = historyRef.current.find((t) => String(t.contract_id) === cidStr);
    const symbol = derivData.symbol || meta?.symbol || matchedHistory?.symbol || selectedSymbolRef.current;
    const contractType = derivData.contractType || meta?.contractType || matchedHistory?.contract_type || '';
    const barrier = derivData.barrier ?? meta?.barrier ?? matchedHistory?.barrier;

    const existingProfit = matchedHistory?.profit;
    const appWonProfit =
      matchedHistory?.status === 'won' && existingProfit !== undefined
        ? existingProfit
        : undefined;

    const ratio = derivData.won
      ? calcPayoutRatioFromSettlement(derivData.stake, derivData.profit, derivData.payout)
      : calcPayoutRatioFromSettlement(derivData.stake, undefined, derivData.payout);

    if (contractType && ratio) {
      const expectedNet = Math.round(derivData.stake * ratio * 100) / 100;
      const totalPayout = derivData.payout && derivData.payout > derivData.stake
        ? derivData.payout
        : derivData.stake + expectedNet;
      const syncedFlag =
        derivData.won && appWonProfit !== undefined
          ? Math.abs(appWonProfit - derivData.profit) <= 0.02
          : (matchedHistory?.status === 'won' || matchedHistory?.status === 'lost' ? matchedHistory.derivSynced : true);

      upsertPayoutChecklistEntry({
        symbol,
        contractType,
        barrier,
        stake: derivData.stake,
        settlementProfit: derivData.won ? derivData.profit : expectedNet,
        settlementPayout: totalPayout,
        payoutRatio: ratio,
        source: derivData.won ? 'deriv_settlement' : 'deriv_contract',
        lastContractId: cidStr,
        lastAppProfit: matchedHistory?.profit ?? derivData.profit,
        settlementSynced: Boolean(syncedFlag),
      });
    }

    if (!matchedHistory) return;
    if (matchedHistory.status === 'open' || matchedHistory.status === 'nil') return;
    if (matchedHistory.derivSynced) return;

    const profitDiff = derivData.profit - (Number(matchedHistory.profit) || 0);
    const needsCorrection = !matchedHistory.derivSynced || Math.abs(profitDiff) > 0.005 || matchedHistory.status !== (derivData.won ? 'won' : 'lost');

    if (needsCorrection) {
      const nextStatus: 'won' | 'lost' = derivData.won ? 'won' : 'lost';
      const nextHistory = historyRef.current.map((t) =>
        String(t.contract_id) === cidStr
          ? {
              ...t,
              status: nextStatus,
              profit: derivData.profit,
              exit_tick: derivData.exitTick ?? t.exit_tick,
              derivSynced: true,
              derivProfit: derivData.profit,
              payoutRatioUsed: ratio ?? t.payoutRatioUsed,
            }
          : t
      );
      historyRef.current = nextHistory;
      setHistory(nextHistory);

      if (totalPnlStateRef.current.isEnabled) {
        const liveMaxConsec = calcMaxConsecutiveLosses(nextHistory);
        const liveMaxStake = calcMaxStake(nextHistory);
        if (
          liveMaxConsec > totalPnlStateRef.current.maxConsecutive ||
          liveMaxStake > totalPnlStateRef.current.maxStake
        ) {
          const updatedPnl: TotalPnlState = {
            ...totalPnlStateRef.current,
            maxConsecutive: Math.max(totalPnlStateRef.current.maxConsecutive, liveMaxConsec),
            maxStake: Math.max(totalPnlStateRef.current.maxStake, liveMaxStake),
          };
          totalPnlStateRef.current = updatedPnl;
          setTotalPnlState(updatedPnl);
          if (typeof window !== 'undefined' && !isSessionResettingRef.current) {
            try {
              localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(updatedPnl));
            } catch {}
          }
        }
      }

      // Adjust local balance if Deriv corrected the profit before a fresh post-settlement WS balance arrived
      if (Math.abs(profitDiff) > 0.005 && wsBalanceSeqRef.current <= lastSettlementWsSeqRef.current) {
        applySyncedBalance((balanceRef.current || 0) + profitDiff);
      }
    }
  }, [upsertPayoutChecklistEntry, applySyncedBalance]);

  const resolveContractYieldForSymbol = useCallback((symbol: string | undefined, type: string, barrier?: number | string): number => {
    const sym = symbol || selectedSymbolRef.current || 'R_10';
    const key = getContractYieldKey(type, barrier);

    const checklistEntry = payoutChecklistRef.current[`${sym}_${key}`];
    if (checklistEntry && Number.isFinite(checklistEntry.payoutRatio) && checklistEntry.payoutRatio > 0.01) {
      return checklistEntry.payoutRatio;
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
  }, []);

  const getContractYield = useCallback((type: string, barrier?: number | string): number => {
    return resolveContractYieldForSymbol(selectedSymbolRef.current, type, barrier);
  }, [resolveContractYieldForSymbol]);

  const isContractPayoutFixed = useCallback((symbol: string, contractType: string, barrier?: number | string): boolean => {
    const clean = String(contractType || '').toUpperCase().replace(/^DIGIT/, '');
    const normalized = clean.startsWith('DIGIT') ? clean : `DIGIT${clean}`;
    const yieldKey = getContractYieldKey(normalized, barrier);
    const entry = payoutChecklistRef.current[`${symbol}_${yieldKey}`];
    return Boolean(
      entry &&
      entry.verified &&
      (entry.verifiedTradesCount || 0) >= 2 &&
      Number.isFinite(entry.payoutRatio) &&
      entry.payoutRatio > 0.01
    );
  }, []);

  const fetchProposal = useCallback((type: string, barrier?: number) => {
    if (!ws.current || ws.current.readyState !== WebSocket.OPEN) return;
    const sym = selectedSymbolRef.current || 'R_10';
    const clean = String(type || '').toUpperCase().replace(/^DIGIT/, '');
    const contractType = clean.startsWith('DIGIT') ? clean : `DIGIT${clean}`;
    const needsBarrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(contractType);

    let barrierNum: number | undefined;
    if (needsBarrier) {
      const parsed = barrier !== undefined ? Number(barrier) : NaN;
      if (!Number.isFinite(parsed)) return;
      barrierNum = Math.floor(parsed);
      if (contractType === 'DIGITOVER' && (barrierNum < 0 || barrierNum > 8)) return;
      if (contractType === 'DIGITUNDER' && (barrierNum < 1 || barrierNum > 9)) return;
      if ((contractType === 'DIGITMATCH' || contractType === 'DIGITDIFF') && (barrierNum < 0 || barrierNum > 9)) return;
    }

    if (isContractPayoutFixed(sym, contractType, barrierNum)) return;

    const yieldKey = getContractYieldKey(contractType, barrierNum);
    const cacheKey = `${sym}_${yieldKey}`;
    const now = Date.now();
    if (now - (proposalSentAtRef.current[cacheKey] || 0) < 1500) return;
    proposalSentAtRef.current[cacheKey] = now;

    try {
      ws.current.send(JSON.stringify({
        proposal: 1,
        amount: 1,
        basis: 'stake',
        contract_type: contractType,
        currency: authStateRef.current.currency || 'USD',
        duration: 1,
        duration_unit: 't',
        symbol: sym,
        ...(needsBarrier && barrierNum !== undefined ? { barrier: String(barrierNum) } : {}),
      }));
    } catch (err) {
      console.warn('Deriv proposal fetch error:', err);
    }
  }, [isContractPayoutFixed]);

  useEffect(() => {
    isConnectedRef.current = isConnected;
    if (!isConnected) {
      lastDexEpochRef.current = null;
      lastDigitMatchEpochRef.current = null;
      lastAiTradeEpochRef.current = null;
      lastAiTradeSignalKeyRef.current = null;
      lastMagicBoxEpochRef.current = null;
      lastOverUnderMagicEpochRef.current = null;
      magicSignalLatchedRef.current = {};
      proposalSentAtRef.current = {};
    }
  }, [isConnected]);

  useEffect(() => {
    totalPnlStateRef.current = totalPnlState;
  }, [totalPnlState]);

  const completeTotalPnlResetCooldown = useCallback((resumeTrading: boolean = true) => {
    const prev = totalPnlStateRef.current;
    if (!prev.resetEndsAt && !prev.resumeMonitoring && !prev.resumeMonitoringDex) return;

    const cleared: TotalPnlState = {
      ...prev,
      totalPnl: 0,
      sessionCount: 0,
      tpHits: 0,
      slHits: 0,
      maxConsecutive: 0,
      maxStake: 0,
      resetEndsAt: null,
      resumeMonitoring: false,
      resumeMonitoringDex: false,
    };
    totalPnlStateRef.current = cleared;
    setTotalPnlState(cleared);

    const nextProto: SessionProtocolSettings = {
      ...sessionProtocolRef.current,
      cumulativeProfit: 0,
      cumulativeLoss: 0,
      sessionCount: 0,
    };
    sessionProtocolRef.current = nextProto;
    setSessionProtocol(nextProto);

    historyRef.current = [];
    setHistory([]);
    currentMartingaleLevelRef.current = 0;
    setCurrentMartingaleLevel(0);
    consecutiveRealLossesRef.current = 0;
    setConsecutiveRealLosses(0);
    isVirtualShiftedRef.current = false;
    setIsVirtualShifted(false);
    consecutiveVirtualLossesRef.current = 0;
    setConsecutiveVirtualLosses(0);
    isHuntingInRealRef.current = false;
    setIsHuntingInReal(false);
    isHunterActiveRef.current = false;
    setIsHunterActive(false);
    isLastTradeHunterRef.current = false;
    lastHunterTradeRef.current = null;
    lastHunterMatchTargetsRef.current = [];
    dexHunterCountRef.current = 0;
    setDexHunterCount(0);
    ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
    setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
    pendingTradesRef.current = [];
    setIsAutoTrading(false);
    lastDexEpochRef.current = null;
    lastDigitMatchEpochRef.current = null;
    lastAiTradeEpochRef.current = null;
    lastAiTradeSignalKeyRef.current = null;
    lastMagicBoxEpochRef.current = null;
    lastOverUnderMagicEpochRef.current = null;
    magicSignalLatchedRef.current = {};
    addUpStepRef.current = 0;
    addUpStakeRef.current = 0;
    setAddUpStep(0);

    const shouldResumeMonitoring = resumeTrading && prev.isEnabled && prev.resumeMonitoring && authStateRef.current.isLoggedIn;
    const shouldResumeDex = resumeTrading && prev.isEnabled && prev.resumeMonitoringDex && authStateRef.current.isLoggedIn;
    const resuming = shouldResumeMonitoring || shouldResumeDex;

    const freshTimer = resuming
      ? { accumulatedMs: 0, startedAt: Date.now() }
      : { accumulatedMs: 0, startedAt: null };
    tradeTimerRef.current = freshTimer;
    setTradeTimer(freshTimer);

    if (typeof window !== 'undefined') {
      try {
        if (cleared.isEnabled) {
          localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(cleared));
        } else {
          localStorage.removeItem(TOTAL_PNL_STORAGE_KEY);
        }
        localStorage.setItem('deriv_protocol', JSON.stringify(nextProto));
        localStorage.removeItem(TRADE_HISTORY_STORAGE_KEY);
        localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
        if (resuming) {
          localStorage.setItem(TRADE_TIMER_STORAGE_KEY, JSON.stringify(freshTimer));
        } else {
          localStorage.removeItem(TRADE_TIMER_STORAGE_KEY);
        }
      } catch (err) {
        console.error('Failed to persist completed Total PnL cooldown reset:', err);
      }
    }

    if (shouldResumeMonitoring) {
      isMonitoringRef.current = true;
      setIsMonitoring(true);
    }
    if (shouldResumeDex) {
      isMonitoringDexRef.current = true;
      setIsMonitoringDex(true);
    }

    if (resuming) {
      toast({
        title: 'Reset Countdown Complete',
        description: 'Total PnL reset to $0.00. Resuming market trading with your saved settings.',
      });
    } else {
      toast({
        title: 'Total PnL Reset Complete',
        description: 'Total PnL and max consecutive count have been reset to zero.',
      });
    }
  }, []);

  useEffect(() => {
    if (isInitializing || totalPnlState.resetEndsAt === null) return;
    if (Date.now() >= totalPnlState.resetEndsAt) {
      completeTotalPnlResetCooldown(true);
      return;
    }
    const interval = setInterval(() => {
      const endsAt = totalPnlStateRef.current.resetEndsAt;
      if (endsAt !== null && Date.now() >= endsAt) {
        clearInterval(interval);
        completeTotalPnlResetCooldown(true);
      }
    }, 500);
    return () => clearInterval(interval);
  }, [totalPnlState.resetEndsAt, isInitializing, completeTotalPnlResetCooldown]);

  useEffect(() => {
    sessionProtocolRef.current = sessionProtocol;
  }, [sessionProtocol]);

  const handleSelfSettlement = useCallback((tick: Tick) => {
    if (pendingSettlementTimerRef.current) {
      clearTimeout(pendingSettlementTimerRef.current);
      pendingSettlementTimerRef.current = null;
    }
    pendingSettlementTickRef.current = null;

    if (isSessionResettingRef.current) return;
    const pendingTrades = pendingTradesRef.current;
    if (pendingTrades.length === 0) return;

    let totalBatchProfit = 0;
    let totalBatchStake = 0;
    let anyWon = false;
    // Anchor real-trade settlement balance to preTradeBalance captured before the buy executed
    // so newBalance = preTradeBalance + exact totalBatchProfit (impossible to double-count or miss stake).
    const firstRealTrade = pendingTrades.find((t) => !t.is_virtual_trade);
    const firstRealMeta =
      firstRealTrade?.contract_id !== undefined && firstRealTrade?.contract_id !== null
        ? pendingContractMetaRef.current[String(firstRealTrade.contract_id)]
        : undefined;
    const baseBalanceForBatch =
      firstRealMeta && Number.isFinite(firstRealMeta.preTradeBalance)
        ? firstRealMeta.preTradeBalance
        : (balanceRef.current || 0);
    let newBalance = baseBalanceForBatch;
    const activeSym = selectedSymbolRef.current;
    let hasUnsyncedRealTrade = false;

    const results = pendingTrades.map(trade => {
      const tradeSym = trade.symbol || activeSym;
      if (trade.is_virtual_trade) {
        const syncedRatio = resolveContractYieldForSymbol(tradeSym, trade.type, trade.barrier);
        const result = settleSimulatedTrade(trade, tick.quote, newBalance, tradeSym, syncedRatio, false);
        if (result.won) anyWon = true;
        return {
          id: trade.id,
          status: result.won ? 'won' as const : 'lost' as const,
          profit: result.profit,
          exit_tick: tick.quote,
          derivSynced: false,
        };
      }

      const cid = trade.contract_id ? String(trade.contract_id) : '';
      const derivSettled = cid ? derivSettlementCacheRef.current[cid] : undefined;
      if (derivSettled) {
        if (derivSettled.won) anyWon = true;
        totalBatchProfit += derivSettled.profit;
        totalBatchStake += derivSettled.stake || trade.stake;
        newBalance = Math.round((newBalance + derivSettled.profit + Number.EPSILON) * 100) / 100;

        const settledRatio = derivSettled.won
          ? calcPayoutRatioFromSettlement(derivSettled.stake || trade.stake, derivSettled.profit, derivSettled.payout)
          : calcPayoutRatioFromSettlement(derivSettled.stake || trade.stake, undefined, derivSettled.payout);

        if (settledRatio) {
          const expectedNet = Math.round(trade.stake * settledRatio * 100) / 100;
          const totalPayout = derivSettled.payout && derivSettled.payout > trade.stake
            ? derivSettled.payout
            : trade.stake + expectedNet;
          upsertPayoutChecklistEntry({
            symbol: trade.symbol || activeSym,
            contractType: trade.contract_type,
            barrier: trade.barrier,
            stake: derivSettled.stake || trade.stake,
            settlementProfit: derivSettled.won ? derivSettled.profit : expectedNet,
            settlementPayout: totalPayout,
            payoutRatio: settledRatio,
            source: derivSettled.won ? 'deriv_settlement' : 'deriv_contract',
            lastContractId: cid,
            lastAppProfit: derivSettled.profit,
            settlementSynced: true,
          });
        }

        return {
          id: trade.id,
          status: derivSettled.won ? 'won' as const : 'lost' as const,
          profit: derivSettled.profit,
          exit_tick: derivSettled.exitTick ?? tick.quote,
          derivSynced: true,
          derivProfit: derivSettled.profit,
          payoutRatioUsed: settledRatio ?? trade.payoutRatioUsed,
        };
      }

      const contractFixed = isContractPayoutFixed(trade.symbol || activeSym, trade.contract_type, trade.barrier);
      if (!contractFixed) {
        hasUnsyncedRealTrade = true;
      }
      const syncedRatio = resolveContractYieldForSymbol(tradeSym, trade.type, trade.barrier);
      const result = settleSimulatedTrade(trade, tick.quote, newBalance, tradeSym, syncedRatio, false);
      if (result.won) anyWon = true;
      totalBatchProfit += result.profit;
      totalBatchStake += trade.stake;
      newBalance = result.newBalance;

      return {
        id: trade.id,
        status: result.won ? 'won' as const : 'lost' as const,
        profit: result.profit,
        exit_tick: tick.quote,
        derivSynced: contractFixed,
        payoutRatioUsed: syncedRatio,
      };
    });

    if (hasUnsyncedRealTrade && ws.current && ws.current.readyState === WebSocket.OPEN) {
      setTimeout(() => {
        if (ws.current && ws.current.readyState === WebSocket.OPEN) {
          try {
            ws.current.send(JSON.stringify({ profit_table: 1, limit: 10, description: 1 }));
          } catch {}
        }
      }, 1200);
    }

    const sessionProfitBefore = historyRef.current
      .filter(t => !t.is_virtual_trade && t.status !== 'nil' && t.status !== 'open')
      .reduce((acc, t) => acc + (t.profit || 0), 0);

    const settledHistory = historyRef.current.map(t => {
      const update = results.find(r => r.id === t.id);
      return update ? { ...t, ...update } : t;
    });
    historyRef.current = settledHistory;
    setHistory(prev => prev.map(t => {
      const update = results.find(r => r.id === t.id);
      return update ? { ...t, ...update } : t;
    }));

    const sessionMaxConsecutive = calcMaxConsecutiveLosses(settledHistory);
    const sessionMaxStake = calcMaxStake(settledHistory);
    if (
      totalPnlStateRef.current.isEnabled &&
      pendingTrades.some(t => !t.is_virtual_trade) &&
      (sessionMaxConsecutive > totalPnlStateRef.current.maxConsecutive ||
        sessionMaxStake > totalPnlStateRef.current.maxStake)
    ) {
      const updatedMaxPnl: TotalPnlState = {
        ...totalPnlStateRef.current,
        maxConsecutive: Math.max(totalPnlStateRef.current.maxConsecutive, sessionMaxConsecutive),
        maxStake: Math.max(totalPnlStateRef.current.maxStake, sessionMaxStake),
      };
      totalPnlStateRef.current = updatedMaxPnl;
      setTotalPnlState(updatedMaxPnl);
      if (typeof window !== 'undefined' && !isSessionResettingRef.current) {
        try {
          localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(updatedMaxPnl));
        } catch {}
      }
    }

    const isDex = activeRobotIdRef.current === 'calculation_dex';
    const parsedMaxM = parseInt(settingsRef.current.maxMartingale || '0', 10);
    const maxM = Number.isFinite(parsedMaxM) && parsedMaxM > 0 ? parsedMaxM : 0;
    const dexMaxMtgAction: 'reset' | 'stop' = settingsRef.current.maxMartingaleAction === 'stop' ? 'stop' : 'reset';
    let hitDexMaxMartingale = false;
    let dexMaxMartingaleCount = 0;

    const updateMartingaleLevel = (next: number) => {
      currentMartingaleLevelRef.current = next;
      setCurrentMartingaleLevel(next);
    };
    const activeMaxMode: 'consecutive' | 'stake' =
      settingsRef.current.maxLimitMode === 'stake' ? 'stake' : 'consecutive';
    const advanceMartingaleLevel = (limit: number): boolean => {
      const next = currentMartingaleLevelRef.current + 1;
      if (activeMaxMode === 'consecutive' && limit > 0 && next >= limit) {
        hitDexMaxMartingale = true;
        dexMaxMartingaleCount = next;
        updateMartingaleLevel(0);
        return true;
      }
      updateMartingaleLevel(next);
      return false;
    };

    let hunterPausedThisTick = false;
    const applyHunterSettlement = (won: boolean, batch: TradeHistoryItem[]) => {
      if (won) {
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        return;
      }

      if (!isHunterActiveRef.current && batch.length > 0) {
        const firstTrade = batch[0];
        lastHunterTradeRef.current = {
          type: firstTrade.type,
          barrier: firstTrade.barrier,
          symbol: firstTrade.symbol,
        };
        if (firstTrade.type === 'match') {
          const matchTargets = batch
            .map((t) => t.barrier)
            .filter((b): b is number => typeof b === 'number' && !Number.isNaN(b));
          if (matchTargets.length > 0) {
            lastHunterMatchTargetsRef.current = matchTargets;
          }
        }
      }
      isHunterActiveRef.current = true;
      setIsHunterActive(true);

      // 1-based strike counting: initial losing trade counts as strike #1
      const nextHunterCount = dexHunterCountRef.current + 1;
      dexHunterCountRef.current = nextHunterCount;
      setDexHunterCount(nextHunterCount);

      if (settingsRef.current.isHunterCountEnabled) {
        const rawLimit = parseInt(settingsRef.current.hunterCount || '0', 10);
        const hunterLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 0;
        if (hunterLimit > 0 && nextHunterCount >= hunterLimit) {
          hunterPausedThisTick = true;
          isHunterActiveRef.current = false;
          setIsHunterActive(false);
          isLastTradeHunterRef.current = false;
          lastHunterTradeRef.current = null;
          lastHunterMatchTargetsRef.current = [];
          dexHunterCountRef.current = 0;
          setDexHunterCount(0);
          toast({
            title: 'Hunter Strike Limit — Paused',
            description: `Executed ${nextHunterCount} Hunter strike${nextHunterCount === 1 ? '' : 's'}. Waiting for the next signal to continue trading.`,
          });
        }
      }
    };

    // Protocol State Machine
    const lastTrade = pendingTrades[0];
    if (lastTrade) {
      const won = anyWon;
      
      if (settingsRef.current.isLossHookEnabled) {
        // VIRTUAL HOOK LOGIC
        if (lastTrade.is_virtual_trade) {
          if (!won) {
            const next = consecutiveVirtualLossesRef.current + 1;
            consecutiveVirtualLossesRef.current = next;
            setConsecutiveVirtualLosses(next);
            const threshold = Math.max(1, parseInt(settingsRef.current.lossHook || '1', 10) || 1);
            if (next >= threshold) {
              isHuntingInRealRef.current = true;
              setIsHuntingInReal(true);
            }
          } else {
            consecutiveVirtualLossesRef.current = 0;
            setConsecutiveVirtualLosses(0); // Win in virtual resets streak
          }
          // Keep Hunter running seamlessly across Virtual Hook (virtual → real) trades
          if (isHunterEnabledRef.current) {
            applyHunterSettlement(won, pendingTrades);
          }
        } else {
          // REAL PHASE LOGIC
          if (won) {
            updateMartingaleLevel(0);
            isHuntingInRealRef.current = false;
            setIsHuntingInReal(false); // Return to virtual hunt
            consecutiveVirtualLossesRef.current = 0;
            setConsecutiveVirtualLosses(0);
          } else {
            advanceMartingaleLevel(maxM);
          }
        }
      } else if (settingsRef.current.isVirtualShiftsEnabled) {
        // VIRTUAL SHIFTS LOGIC (all strategies)
        if (lastTrade.is_virtual_trade) {
          // Stay in virtual until 1 win; real martingale stays paused and no martingale applies in virtual
          if (won) {
            isVirtualShiftedRef.current = false;
            setIsVirtualShifted(false);
            consecutiveRealLossesRef.current = 0;
            setConsecutiveRealLosses(0);
          }
        } else {
          // Real account trade settled
          if (won) {
            updateMartingaleLevel(0);
            consecutiveRealLossesRef.current = 0;
            setConsecutiveRealLosses(0);
            isVirtualShiftedRef.current = false;
            setIsVirtualShifted(false);
          } else {
            const reachedMax = advanceMartingaleLevel(maxM);
            if (reachedMax) {
              consecutiveRealLossesRef.current = 0;
              setConsecutiveRealLosses(0);
              isVirtualShiftedRef.current = false;
              setIsVirtualShifted(false);
            } else {
              const threshold = Math.max(1, parseInt(settingsRef.current.virtualShifts || '2', 10) || 2);
              const nextLosses = consecutiveRealLossesRef.current + 1;
              if (nextLosses >= threshold) {
                consecutiveRealLossesRef.current = 0;
                setConsecutiveRealLosses(0);
                isVirtualShiftedRef.current = true;
                setIsVirtualShifted(true);
              } else {
                consecutiveRealLossesRef.current = nextLosses;
                setConsecutiveRealLosses(nextLosses);
              }
            }
          }
        }
      } else {
        // STANDARD TRADING LOGIC
        if (won) updateMartingaleLevel(0);
        else advanceMartingaleLevel(maxM);
      }
    }

    const hasRealTrade = pendingTrades.some(t => !t.is_virtual_trade);
    if (hasRealTrade && settingsRef.current.isRatioRecoveryEnabled) {
      if (hitDexMaxMartingale) {
        const freshRatio = { ...DEFAULT_RATIO_RECOVERY_STATE };
        ratioRecoveryStateRef.current = freshRatio;
        setRatioRecoveryState(freshRatio);
        updateMartingaleLevel(0);
      } else {
        const ratioWon = pendingTrades.length === 1 ? anyWon : totalBatchProfit >= 0;
        const nextRatio = stepRatioRecoveryState(ratioRecoveryStateRef.current, {
          won: ratioWon,
          stake: totalBatchStake,
          profit: totalBatchProfit,
          consecutivesToSwitch: parseInt(settingsRef.current.ratioConsecutivesToSwitch || '3', 10) || 3,
          stepRecovery: parseInt(settingsRef.current.ratioStepRecovery || '3', 10) || 3,
        });
        ratioRecoveryStateRef.current = nextRatio;
        setRatioRecoveryState(nextRatio);
        if (nextRatio.mode === 0 && nextRatio.defaultStageLoss === 0) {
          updateMartingaleLevel(0);
        }
      }
    }

    // Add Up Protocol (Compounding) — compounds base stake + profit on consecutive real wins up to addUpSteps
    if (hasRealTrade && settingsRef.current.isAddUpEnabled && !settingsRef.current.isRatioRecoveryEnabled) {
      const wasBaseLevel = pendingTrades.every((t) => (t.martingale_level || 0) === 0);
      const maxSteps = Math.max(1, parseInt(settingsRef.current.addUpSteps || '4', 10) || 4);
      if (anyWon && wasBaseLevel && totalBatchProfit > 0) {
        const nextStep = addUpStepRef.current + 1;
        if (nextStep >= maxSteps) {
          addUpStepRef.current = 0;
          addUpStakeRef.current = 0;
          setAddUpStep(0);
        } else {
          addUpStepRef.current = nextStep;
          addUpStakeRef.current = Math.round(((totalBatchStake + totalBatchProfit) + Number.EPSILON) * 100) / 100;
          setAddUpStep(nextStep);
        }
      } else if (!anyWon || !wasBaseLevel) {
        addUpStepRef.current = 0;
        addUpStakeRef.current = 0;
        setAddUpStep(0);
      }
    } else if (hasRealTrade && !settingsRef.current.isAddUpEnabled && (addUpStepRef.current !== 0 || addUpStakeRef.current !== 0)) {
      addUpStepRef.current = 0;
      addUpStakeRef.current = 0;
      setAddUpStep(0);
    }

    if (hasRealTrade) {
      const sessionNet = sessionProfitBefore + totalBatchProfit;

      const tp = parseFloat(settingsRef.current.takeProfit || '0');
      const sl = parseFloat(settingsRef.current.stopLoss || '0');

      const hitTp = tp > 0 && sessionNet >= tp;
      const hitSl = !hitTp && sl > 0 && sessionNet <= -sl;

      const roundedSessionNet = Math.round((sessionNet + Number.EPSILON) * 1000) / 1000;
      const prevPnlSnapshot = totalPnlStateRef.current;
      const targetNum = parseFloat(prevPnlSnapshot.targetAmount || '0');
      const projectedTotalPnl = Math.round((prevPnlSnapshot.totalPnl + roundedSessionNet + Number.EPSILON) * 1000) / 1000;
      const hitTotalPnlTarget =
        prevPnlSnapshot.isEnabled &&
        !prevPnlSnapshot.resetEndsAt &&
        Number.isFinite(targetNum) &&
        targetNum > 0 &&
        projectedTotalPnl >= targetNum;

      if (hitTotalPnlTarget) {
        activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
        activeTradeControllersRef.current.clear();

        const keepMonitoring = isMonitoringRef.current;
        const keepMonitoringDex = isMonitoringDexRef.current;
        const durationMinutes = Math.max(1, parseFloat(prevPnlSnapshot.resetDurationMinutes || '5') || 5);
        const resetEndsAt = Date.now() + Math.round(durationMinutes * 60 * 1000);

        isMonitoringRef.current = false;
        isMonitoringDexRef.current = false;
        setIsMonitoring(false);
        setIsMonitoringDex(false);
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        addUpStepRef.current = 0;
        addUpStakeRef.current = 0;
        setAddUpStep(0);
        currentMartingaleLevelRef.current = 0;
        setCurrentMartingaleLevel(0);
        consecutiveRealLossesRef.current = 0;
        setConsecutiveRealLosses(0);
        isVirtualShiftedRef.current = false;
        setIsVirtualShifted(false);
        consecutiveVirtualLossesRef.current = 0;
        setConsecutiveVirtualLosses(0);
        isHuntingInRealRef.current = false;
        setIsHuntingInReal(false);
        ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
        setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
        historyRef.current = [];
        setHistory([]);
        pendingTradesRef.current = [];
        setIsAutoTrading(false);

        const idleTimer = { accumulatedMs: 0, startedAt: null };
        tradeTimerRef.current = idleTimer;
        setTradeTimer(idleTimer);

        const currentAuth = authStateRef.current;
        const updatedAccounts = currentAuth.accounts.map((acc, idx) =>
          idx === currentAuth.activeAccountIndex ? { ...acc, balance: newBalance } : acc
        );
        const updatedAuth: AuthState = {
          ...currentAuth,
          accounts: updatedAccounts,
          balance: newBalance,
        };
        balanceRef.current = newBalance;
        authStateRef.current = updatedAuth;
        setAuthState(updatedAuth);

        const nextTotalPnl: TotalPnlState = {
          ...prevPnlSnapshot,
          isEnabled: true,
          totalPnl: projectedTotalPnl,
          sessionCount: prevPnlSnapshot.sessionCount + 1,
          tpHits: prevPnlSnapshot.tpHits + (hitSl ? 0 : 1),
          slHits: prevPnlSnapshot.slHits + (hitSl ? 1 : 0),
          maxConsecutive: Math.max(prevPnlSnapshot.maxConsecutive, sessionMaxConsecutive),
          maxStake: Math.max(prevPnlSnapshot.maxStake, sessionMaxStake),
          resetEndsAt,
          resumeMonitoring: keepMonitoring,
          resumeMonitoringDex: keepMonitoringDex,
        };
        totalPnlStateRef.current = nextTotalPnl;
        setTotalPnlState(nextTotalPnl);

        const prevProto = sessionProtocolRef.current;
        const nextProto: SessionProtocolSettings = {
          ...prevProto,
          cumulativeProfit: !hitSl
            ? Math.round(((prevProto.cumulativeProfit || 0) + Math.max(0, roundedSessionNet) + Number.EPSILON) * 1000) / 1000
            : prevProto.cumulativeProfit || 0,
          cumulativeLoss: hitSl
            ? Math.round(((prevProto.cumulativeLoss || 0) + Math.abs(Math.min(0, roundedSessionNet)) + Number.EPSILON) * 1000) / 1000
            : prevProto.cumulativeLoss || 0,
          sessionCount: nextTotalPnl.sessionCount,
        };
        sessionProtocolRef.current = nextProto;
        setSessionProtocol(nextProto);

        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(nextTotalPnl));
            localStorage.setItem('deriv_protocol', JSON.stringify(nextProto));
            localStorage.setItem('deriv_auth', JSON.stringify(updatedAuth));
            localStorage.removeItem(TRADE_HISTORY_STORAGE_KEY);
            localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
            localStorage.removeItem(TRADE_TIMER_STORAGE_KEY);
          } catch (storageErr) {
            console.error('Failed to persist Total PnL cooldown state:', storageErr);
          }
        }

        const durationLabel = durationMinutes >= 60
          ? `${durationMinutes / 60} ${durationMinutes === 60 ? 'hour' : 'hours'}`
          : `${durationMinutes} ${durationMinutes === 1 ? 'min' : 'mins'}`;
        toast({
          title: 'Total PnL Target Reached · Reset Mode',
          description: `Total PnL reached +$${projectedTotalPnl.toFixed(2)} (target $${targetNum.toFixed(2)}). Pausing for ${durationLabel} before resetting and resuming trading.`,
        });
        return;
      }

      if (hitTp || hitSl) {
        if (!totalPnlStateRef.current.isEnabled) {
          activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
          activeTradeControllersRef.current.clear();

          isMonitoringRef.current = false;
          isMonitoringDexRef.current = false;
          setIsMonitoring(false);
          setIsMonitoringDex(false);
          isHunterActiveRef.current = false;
          setIsHunterActive(false);
          isLastTradeHunterRef.current = false;
          lastHunterTradeRef.current = null;
          lastHunterMatchTargetsRef.current = [];
          dexHunterCountRef.current = 0;
          setDexHunterCount(0);
          currentMartingaleLevelRef.current = 0;
          setCurrentMartingaleLevel(0);
          ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
          setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
          consecutiveRealLossesRef.current = 0;
          setConsecutiveRealLosses(0);
          isVirtualShiftedRef.current = false;
          setIsVirtualShifted(false);
          consecutiveVirtualLossesRef.current = 0;
          setConsecutiveVirtualLosses(0);
          isHuntingInRealRef.current = false;
          setIsHuntingInReal(false);
          addUpStepRef.current = 0;
          addUpStakeRef.current = 0;
          setAddUpStep(0);
          pendingTradesRef.current = [];
          setIsAutoTrading(false);
          applySyncedBalance(newBalance);
          if (typeof window !== 'undefined') {
            localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
          }

          setTerminalMessage(
            hitTp
              ? {
                  type: 'tp',
                  title: 'TAKE PROFIT REACHED',
                  description: `Target achieved! Session net profit reached +$${Math.abs(sessionNet).toFixed(2)}. Stake has been reset to base ($${parseFloat(settingsRef.current.stake || '0').toFixed(2)}) and bot execution has been stopped.`,
                }
              : {
                  type: 'sl',
                  title: 'STOP LOSS TRIGGERED',
                  description: `Stop loss limit reached. Session net loss hit -$${Math.abs(sessionNet).toFixed(2)}. Stake has been reset to base ($${parseFloat(settingsRef.current.stake || '0').toFixed(2)}) and bot execution has been stopped.`,
                }
          );
          return;
        }

        isSessionResettingRef.current = true;
        isUnloadingRef.current = true;
        isIntentionalCloseRef.current = true;

        activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
        activeTradeControllersRef.current.clear();

        if (pingIntervalRef.current) {
          clearInterval(pingIntervalRef.current);
          pingIntervalRef.current = null;
        }
        if (connectTimeoutRef.current) {
          clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        if (ws.current) {
          ws.current.onclose = null;
          ws.current.onerror = null;
          ws.current.onmessage = null;
          try {
            ws.current.close();
          } catch {}
          ws.current = null;
        }

        const prevPnl = totalPnlStateRef.current;
        const nextTotalPnl: TotalPnlState = {
          ...prevPnl,
          isEnabled: true,
          totalPnl: projectedTotalPnl,
          sessionCount: prevPnl.sessionCount + 1,
          tpHits: prevPnl.tpHits + (hitTp ? 1 : 0),
          slHits: prevPnl.slHits + (hitSl ? 1 : 0),
          maxConsecutive: Math.max(prevPnl.maxConsecutive, sessionMaxConsecutive),
          maxStake: Math.max(prevPnl.maxStake, sessionMaxStake),
          resetEndsAt: null,
          resumeMonitoring: false,
          resumeMonitoringDex: false,
        };
        totalPnlStateRef.current = nextTotalPnl;
        setTotalPnlState(nextTotalPnl);

        const prevProto = sessionProtocolRef.current;
        const nextProto: SessionProtocolSettings = {
          ...prevProto,
          cumulativeProfit: hitTp
            ? Math.round(((prevProto.cumulativeProfit || 0) + Math.max(0, roundedSessionNet) + Number.EPSILON) * 1000) / 1000
            : prevProto.cumulativeProfit || 0,
          cumulativeLoss: hitSl
            ? Math.round(((prevProto.cumulativeLoss || 0) + Math.abs(Math.min(0, roundedSessionNet)) + Number.EPSILON) * 1000) / 1000
            : prevProto.cumulativeLoss || 0,
          sessionCount: nextTotalPnl.sessionCount,
        };
        sessionProtocolRef.current = nextProto;
        setSessionProtocol(nextProto);

        const keepMonitoring = isMonitoringRef.current;
        const keepMonitoringDex = isMonitoringDexRef.current;
        const keepTrading = keepMonitoring || keepMonitoringDex;
        const freshTimer = keepTrading
          ? { accumulatedMs: 0, startedAt: Date.now() }
          : { accumulatedMs: 0, startedAt: null };

        const currentAuth = authStateRef.current;
        const activeAcc = currentAuth.accounts[currentAuth.activeAccountIndex];
        const updatedAccounts = currentAuth.accounts.map((acc, idx) =>
          idx === currentAuth.activeAccountIndex ? { ...acc, balance: newBalance } : acc
        );
        const updatedAuth: AuthState = {
          ...currentAuth,
          accounts: updatedAccounts,
          balance: newBalance,
        };

        const cleanSnapshot = {
          savedAt: Date.now(),
          reason: hitTp ? ('tp' as const) : ('sl' as const),
          sessionDelta: roundedSessionNet,
          sessionNumber: nextTotalPnl.sessionCount,
          updatedTotalPnl: nextTotalPnl.totalPnl,
          selectedSymbol: selectedSymbolRef.current,
          activeRobotId: activeRobotIdRef.current,
          strategyType: strategyTypeRef.current,
          strategyParams: strategyParamsRef.current,
          executionSettings: settingsRef.current,
          isBotEnabled: isBotEnabledRef.current,
          isHunterEnabled: isHunterEnabledRef.current,
          isMonitoring: keepMonitoring,
          isMonitoringDex: keepMonitoringDex,
          currentMartingaleLevel: 0,
          consecutiveRealLosses: 0,
          isVirtualShifted: false,
          consecutiveVirtualLosses: 0,
          isHuntingInReal: false,
          activeAccountIndex: currentAuth.activeAccountIndex,
          activeAccountId: activeAcc?.account_id,
          tradeTimer: freshTimer,
          ratioRecoveryState: { ...DEFAULT_RATIO_RECOVERY_STATE },
        };

        // Reset session-scoped in-memory state
        historyRef.current = [];
        setHistory([]);
        currentMartingaleLevelRef.current = 0;
        setCurrentMartingaleLevel(0);
        consecutiveRealLossesRef.current = 0;
        setConsecutiveRealLosses(0);
        isVirtualShiftedRef.current = false;
        setIsVirtualShifted(false);
        consecutiveVirtualLossesRef.current = 0;
        setConsecutiveVirtualLosses(0);
        isHuntingInRealRef.current = false;
        setIsHuntingInReal(false);
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        addUpStepRef.current = 0;
        addUpStakeRef.current = 0;
        setAddUpStep(0);
        ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
        setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
        tradeTimerRef.current = freshTimer;
        setTradeTimer(freshTimer);
        setAuthState(updatedAuth);
        pendingTradesRef.current = [];
        setIsAutoTrading(false);

        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(nextTotalPnl));
            localStorage.setItem('deriv_protocol', JSON.stringify(nextProto));
            localStorage.setItem('deriv_auth', JSON.stringify(updatedAuth));
            localStorage.removeItem(TRADE_HISTORY_STORAGE_KEY);
            localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
            if (keepTrading) {
              localStorage.setItem(TRADE_TIMER_STORAGE_KEY, JSON.stringify(freshTimer));
            } else {
              localStorage.removeItem(TRADE_TIMER_STORAGE_KEY);
            }
            localStorage.setItem(LIVE_TRADING_STATE_KEY, JSON.stringify(cleanSnapshot));
            sessionStorage.setItem(
              RECOVERY_SNAPSHOT_KEY,
              JSON.stringify({
                ...cleanSnapshot,
                history: [],
              })
            );
          } catch (storageErr) {
            console.error('Failed to persist session rollover state:', storageErr);
          }

          setTimeout(() => {
            window.location.reload();
          }, 80);
        }
        return;
      }

      if (hitDexMaxMartingale) {
        // Fresh-cycle reset: clears active recovery/hunter/virtual state while keeping history, balance, PnL, and stats intact
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        const freshRatio = { ...DEFAULT_RATIO_RECOVERY_STATE };
        ratioRecoveryStateRef.current = freshRatio;
        setRatioRecoveryState(freshRatio);
        consecutiveRealLossesRef.current = 0;
        setConsecutiveRealLosses(0);
        isVirtualShiftedRef.current = false;
        setIsVirtualShifted(false);
        isHuntingInRealRef.current = false;
        setIsHuntingInReal(false);
        consecutiveVirtualLossesRef.current = 0;
        setConsecutiveVirtualLosses(0);
        addUpStepRef.current = 0;
        addUpStakeRef.current = 0;
        setAddUpStep(0);
        updateMartingaleLevel(0);
        if (typeof window !== 'undefined') {
          localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
        }

        if (dexMaxMtgAction === 'stop') {
          activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
          activeTradeControllersRef.current.clear();

          isMonitoringRef.current = false;
          isMonitoringDexRef.current = false;
          setIsMonitoring(false);
          setIsMonitoringDex(false);
          pendingTradesRef.current = [];
          setIsAutoTrading(false);
          applySyncedBalance(newBalance);

          setTerminalMessage({
            type: 'sl',
            title: 'MAX CONSECUTIVE LIMIT REACHED',
            description: `Reached ${dexMaxMartingaleCount} consecutive losses (Max Consec. limit). Bot execution has been stopped.`,
          });
          return;
        }

        const baseStakeDisplay = Math.max(0.35, parseFloat(settingsRef.current.stake || '0.35') || 0.35).toFixed(2);
        toast({
          title: 'Max Consecutive Reset — Fresh Cycle',
          description: `${dexMaxMartingaleCount} consecutive losses reached. Stake and recovery reset to default ($${baseStakeDisplay}); history and stats kept intact.`,
        });
      } else if (isHunterEnabledRef.current) {
        applyHunterSettlement(anyWon, pendingTrades);
      } else {
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
      }

      lastSettlementWsSeqRef.current = wsBalanceSeqRef.current;
      applySyncedBalance(newBalance);

      // Verify local settled balance against Deriv's authoritative live balance shortly after settlement
      if (ws.current && ws.current.readyState === WebSocket.OPEN) {
        setTimeout(() => {
          if (ws.current && ws.current.readyState === WebSocket.OPEN) {
            try {
              ws.current.send(JSON.stringify({ balance: 1 }));
            } catch {}
          }
        }, 1200);
      }
    }

    pendingTradesRef.current = [];

    // Zero-delay Hunter re-entry: immediately fire the next locked strike on the exact
    // same tick without waiting for Deriv settlement confirmation or a React re-render.
    if (
      !hunterPausedThisTick &&
      isHunterEnabledRef.current &&
      isHunterActiveRef.current &&
      !isSessionResettingRef.current &&
      isConnectedRef.current &&
      !isUnloadingRef.current &&
      placeTradeRef.current
    ) {
      const activeRobot = activeRobotIdRef.current;
      const stillMonitoring =
        activeRobot === 'calculation_dex'
          ? isMonitoringDexRef.current
          : activeRobot === 'digit_match' || activeRobot === 'ai_trade' || activeRobot === 'over_under_magic'
            ? isMonitoringRef.current
            : false;
      const nextUseVirtualHook =
        settingsRef.current.isLossHookEnabled && !isHuntingInRealRef.current;
      const nextUseVirtualShift =
        !settingsRef.current.isLossHookEnabled &&
        settingsRef.current.isVirtualShiftsEnabled &&
        isVirtualShiftedRef.current;
      const canFireHunterNow = !nextUseVirtualShift || nextUseVirtualHook;

      if (stillMonitoring && canFireHunterNow) {
        const tickKey = tick.id || tick.epoch;
        let immediateParams: Array<{ type: string; barrier?: number }> = [];

        if (activeRobot === 'digit_match') {
          if (strategyParamsRef.current.matchStrategy === 'exit_digit') {
            const exitDigit = getDigit(tick.quote, activeSym);
            if (!Number.isNaN(exitDigit)) {
              immediateParams = [{ type: 'match', barrier: exitDigit }];
            }
          } else if (lastHunterMatchTargetsRef.current.length > 0) {
            immediateParams = lastHunterMatchTargetsRef.current.map((d) => ({
              type: 'match',
              barrier: d,
            }));
          }
        } else if (lastHunterTradeRef.current) {
          immediateParams = [lastHunterTradeRef.current];
        }

        if (immediateParams.length > 0) {
          if (activeRobot === 'calculation_dex') {
            lastDexEpochRef.current = tickKey;
          } else if (activeRobot === 'digit_match') {
            lastDigitMatchEpochRef.current = tickKey;
          } else if (activeRobot === 'ai_trade') {
            lastAiTradeEpochRef.current = tickKey;
          } else if (activeRobot === 'over_under_magic') {
            lastOverUnderMagicEpochRef.current = tickKey;
          }
          isLastTradeHunterRef.current = true;
          const placeFn = placeTradeRef.current;

          if (immediateParams.length === 1) {
            placeFn(immediateParams[0], tick)
              .then((t) => {
                const stillOn =
                  activeRobot === 'calculation_dex'
                    ? isMonitoringDexRef.current
                    : isMonitoringRef.current;
                if (t && !isSessionResettingRef.current && stillOn) {
                  pendingTradesRef.current = [t];
                } else {
                  setIsAutoTrading(false);
                }
              })
              .catch((err) => {
                console.error('Immediate Hunter strike error:', err);
                setIsAutoTrading(false);
              });
          } else {
            Promise.all(immediateParams.map((p) => placeFn(p, tick)))
              .then((trades) => {
                const valid = trades.filter((t): t is TradeHistoryItem => Boolean(t));
                if (valid.length > 0 && !isSessionResettingRef.current && isMonitoringRef.current) {
                  pendingTradesRef.current = valid;
                } else {
                  setIsAutoTrading(false);
                }
              })
              .catch((err) => {
                console.error('Immediate Hunter match strike error:', err);
                setIsAutoTrading(false);
              });
          }
          return;
        }
      }
    }

    setIsAutoTrading(false);
  }, [getContractYield, isContractPayoutFixed, upsertPayoutChecklistEntry, applySyncedBalance]);

  const handleSelfSettlementRef = useRef(handleSelfSettlement);
  useEffect(() => {
    handleSelfSettlementRef.current = handleSelfSettlement;
  }, [handleSelfSettlement]);

  const processHistoricalData = useCallback((prices: number[]) => {
    if (prices.length === 0) return;
    setIsAnalyzingDex(true);
    const currentParams = strategyParamsRef.current;
    const activeSym = selectedSymbolRef.current;
    const mode = currentParams.dexAnalysisMode || 'even_odd';
    const parsedBarrier = parseInt(currentParams.dexBarrier ?? '4', 10);
    const barrier = Number.isNaN(parsedBarrier) ? 4 : Math.max(0, Math.min(8, parsedBarrier));
    const minLen = parseInt(currentParams.dexPatternMinLen || '2', 10);
    const maxLen = Math.min(parseInt(currentParams.dexPatternMaxLen || '4', 10), 8);

    const discovered = scanPatternsFromPrices({
      prices,
      symbol: activeSym,
      mode,
      barrier,
      minLen,
      maxLen,
    });

    setHistoricalAnalysis({
      totalSamples: prices.length,
      discoveredPatterns: discovered,
      lastDiscoveryEpoch: Date.now()
    });
    setIsAnalyzingDex(false);
  }, [strategyParams.dexAnalysisMode, strategyParams.dexBarrier, strategyParams.dexPatternMinLen, strategyParams.dexPatternMaxLen, selectedSymbol]);

  const processHistoricalDataRef = useRef(processHistoricalData);
  useEffect(() => {
    processHistoricalDataRef.current = processHistoricalData;
  }, [processHistoricalData]);

  const connect = useCallback(async (accountId: string, options?: { silent?: boolean }) => {
    if (ws.current) {
      isIntentionalCloseRef.current = true;
      ws.current.onclose = null;
      ws.current.onerror = null;
      ws.current.close();
      ws.current = null;
    }
    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }

    isIntentionalCloseRef.current = false;
    isConnectingWsRef.current = true;
    activeAccountIdRef.current = accountId;

    if (!options?.silent) {
      setIsAuthorizing(true);
    }

    try {
      const sessionToken = getSessionToken();
      if (!sessionToken) {
        isConnectingWsRef.current = false;
        patRef.current = null;
        sessionStorage.removeItem('deriv_pat_session');
        localStorage.removeItem('deriv_token');
        sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
        localStorage.removeItem('deriv_auth');
        setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
        setIsConnected(false);
        setIsReconnecting(false);
        setNetworkStrength(0);
        setNetworkLatencyMs(null);
        setNetworkQuality('offline');
        setIsAuthorizing(false);
        toast({ variant: "destructive", title: "Session Expired", description: "Please authorize your Deriv token again." });
        return;
      }

      const otpController = new AbortController();
      // Generous 15s timeout so slow/weak networks can still obtain a WebSocket OTP
      const otpTimeout = setTimeout(() => otpController.abort(), 15000);
      let otpResult: Awaited<ReturnType<typeof requestDerivWsOtp>>;
      try {
        otpResult = await requestDerivWsOtp(accountId, sessionToken, otpController.signal);
      } finally {
        clearTimeout(otpTimeout);
      }

      if (isUnloadingRef.current || isIntentionalCloseRef.current || activeAccountIdRef.current !== accountId) {
        isConnectingWsRef.current = false;
        return;
      }

      if (otpResult.status === 401) {
        isConnectingWsRef.current = false;
        patRef.current = null;
        sessionStorage.removeItem('deriv_pat_session');
        localStorage.removeItem('deriv_token');
        sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
        localStorage.removeItem('deriv_auth');
        setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
        setIsConnected(false);
        setIsReconnecting(false);
        setNetworkStrength(0);
        setNetworkLatencyMs(null);
        setNetworkQuality('offline');
        setIsAuthorizing(false);
        toast({ variant: "destructive", title: "Session Expired", description: "Please authorize your Deriv token again." });
        return;
      }

      const otpData = { ws_url: otpResult.data?.ws_url, error: otpResult.error };
      if (!otpData.ws_url) throw new Error(otpData.error || 'WS URL Request Failed');

      // Abort if another connect attempt or unload superseded this OTP fetch
      if (isUnloadingRef.current || isIntentionalCloseRef.current || activeAccountIdRef.current !== accountId) {
        isConnectingWsRef.current = false;
        return;
      }

      const socket = new WebSocket(otpData.ws_url);
      ws.current = socket;
      let socketDidDisconnect = false;

      // Generous 15s handshake window so weak/slow networks can still open WebSocket
      connectTimeoutRef.current = setTimeout(() => {
        if (ws.current === socket && socket.readyState === WebSocket.CONNECTING) {
          console.warn('WebSocket handshake timed out after 15s on weak link.');
          socket.close();
        }
      }, 15000);

      socket.onopen = () => {
        if (ws.current !== socket) {
          try { socket.close(); } catch {}
          return;
        }
        if (connectTimeoutRef.current) {
          clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        isConnectingWsRef.current = false;
        failedReconnectAttemptsRef.current = 0;
        disconnectedAtRef.current = null;
        hasCeasedCompletelyRef.current = false;

        setIsConnected(true);
        setIsReconnecting(false);
        setNetworkGlitch(false);
        setRefreshCountdown(null);
        missedPongsRef.current = 0;
        pingSentAtRef.current = null;
        lastMessageAtRef.current = Date.now();
        setNetworkStrength((prev) => (prev > 0 ? prev : 85));
        setNetworkQuality((prev) => (prev === 'offline' ? 'excellent' : prev));

        const sendPing = () => {
          if (socket.readyState !== WebSocket.OPEN) return;

          const silenceMs = Date.now() - lastMessageAtRef.current;

          if (pingSentAtRef.current !== null) {
            const waitingMs = performance.now() - pingSentAtRef.current;
            if (waitingMs > 3000) {
              missedPongsRef.current += 1;
              // Reflect weak/slow network in UI WITHOUT tearing down the WebSocket!
              const degraded = Math.max(12, Math.round(45 - Math.min(33, waitingMs / 500)));
              setNetworkStrength(degraded);
              setNetworkQuality(degraded >= 35 ? 'fair' : 'poor');
              setNetworkGlitch(true);
            }

            // Only close zombie socket when browser is offline OR 45 full seconds pass with ZERO messages of any kind
            if ((typeof navigator !== 'undefined' && navigator.onLine === false) || silenceMs > 45000) {
              console.warn('WebSocket completely silent for 45s or offline; closing stale socket for recovery.');
              socket.close();
              return;
            }

            // Do not overwrite in-flight ping timestamp until >= 15s elapsed so slow pongs measure accurate RTT
            if (waitingMs < 15000) return;
          }

          pingSentAtRef.current = performance.now();
          try {
            socket.send(JSON.stringify({ ping: 1 }));
          } catch (sendErr) {
            console.warn('Ping send failed:', sendErr);
          }
        };

        sendPing();
        pingIntervalRef.current = setInterval(sendPing, 5000);

        const sym = selectedSymbolRef.current;
        socket.send(JSON.stringify({ balance: 1, subscribe: 1 }));
        socket.send(JSON.stringify({ ticks_history: sym, adjust_start_time: 1, count: 1000, end: 'latest', style: 'ticks', subscribe: 1 }));
        setTimeout(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ active_symbols: 'brief' }));
          }
        }, 400);
        setTimeout(() => {
          if (socket.readyState === WebSocket.OPEN) {
            try {
              socket.send(JSON.stringify({ profit_table: 1, limit: 15, description: 1 }));
            } catch {}
          }
        }, 700);
      };

      socket.onmessage = (msg) => {
        if (ws.current !== socket) return;
        lastMessageAtRef.current = Date.now();
        let data: any;
        try {
          data = JSON.parse(msg.data);
        } catch (parseErr) {
          console.warn('Deriv WebSocket message parse error:', parseErr);
          return;
        }

        // Route isolated backtest historical-pack requests without touching live streaming ticks
        const incomingReqId = typeof data.req_id === 'number'
          ? data.req_id
          : Number(data.echo_req?.req_id);
        if (Number.isFinite(incomingReqId) && pendingBacktestRequestsRef.current.has(incomingReqId)) {
          const pending = pendingBacktestRequestsRef.current.get(incomingReqId)!;
          pendingBacktestRequestsRef.current.delete(incomingReqId);
          clearTimeout(pending.timer);
          if (data.error) {
            const err: any = new Error(data.error?.message || 'Historical fetch failed');
            err.code = data.error?.code;
            pending.reject(err);
          } else {
            pending.resolve(data);
          }
          return;
        }

        if (data.error) {
          const errCode = data.error?.code;
          const errMsg = data.error?.message || 'Deriv stream fault';
          const isPingError = data.msg_type === 'ping' || Boolean(data.echo_req?.ping);
          const isProposalError = data.msg_type === 'proposal' || Boolean(data.echo_req?.proposal);

          if (isPingError) {
            pingSentAtRef.current = null;
          }

          if (isProposalError) {
            console.warn('Deriv proposal quote notice:', data.error);
            return;
          }

          if (errCode === 'RequestTimeout' || errCode === 'RateLimit' || errCode === 'AlreadySubscribed') {
            console.warn('Deriv WebSocket transient notice:', data.error);
            if (errCode === 'RequestTimeout') {
              updateNetworkMetricsFromLatency(1200, true);
              // Retry ticks_history once with lighter batch if initial 1000-tick request timed out
              const timedOutSym = data.echo_req?.ticks_history;
              const prevCount = Number(data.echo_req?.count || 1000);
              if (timedOutSym && prevCount > 300 && socket.readyState === WebSocket.OPEN) {
                setTimeout(() => {
                  if (socket.readyState === WebSocket.OPEN && timedOutSym === selectedSymbolRef.current) {
                    socket.send(JSON.stringify({
                      ticks_history: timedOutSym,
                      adjust_start_time: 1,
                      count: 300,
                      end: 'latest',
                      style: 'ticks',
                      subscribe: 1,
                    }));
                  }
                }, 1500);
              }
            }
            setIsAuthorizing(false);
            return;
          }

          console.warn('Deriv WebSocket API error:', data.error);
          toast({ variant: "destructive", title: "Stream Error", description: errMsg });
          setIsAuthorizing(false);
          return;
        }

        if (data.msg_type === 'proposal' && data.proposal) {
          const askPrice = Number(data.proposal.ask_price);
          const payout = Number(data.proposal.payout);
          const propSym = String(data.echo_req?.symbol || selectedSymbolRef.current);
          const propType = String(data.echo_req?.contract_type || '');
          const propBarrierRaw = data.echo_req?.barrier;
          const propBarrier = propBarrierRaw !== undefined && propBarrierRaw !== '' ? parseInt(String(propBarrierRaw), 10) : undefined;

          if (Number.isFinite(askPrice) && Number.isFinite(payout) && askPrice > 0 && payout > askPrice && propType) {
            const yieldRatio = Math.round(((payout - askPrice) / askPrice) * 10000) / 10000;
            upsertPayoutChecklistEntry({
              symbol: propSym,
              contractType: propType,
              barrier: Number.isNaN(propBarrier as number) ? undefined : propBarrier,
              stake: askPrice,
              settlementProfit: payout - askPrice,
              settlementPayout: payout,
              payoutRatio: yieldRatio,
              source: 'deriv_proposal',
            });
          }
          return;
        }

        if (data.msg_type === 'proposal_open_contract' && data.proposal_open_contract) {
          const poc = data.proposal_open_contract;
          const cid = poc.contract_id !== undefined ? String(poc.contract_id) : '';
          if (!cid) return;

          const meta = pendingContractMetaRef.current[cid];
          const matchedHist = historyRef.current.find((t) => String(t.contract_id) === cid);
          const symbol = String(poc.underlying || meta?.symbol || matchedHist?.symbol || selectedSymbolRef.current);
          const contractType = String(poc.contract_type || meta?.contractType || matchedHist?.contract_type || '');
          const barrier = meta?.barrier ?? matchedHist?.barrier ?? (poc.barrier !== undefined ? parseInt(String(poc.barrier), 10) : undefined);

          const buyPrice = Number(poc.buy_price) > 0 ? Number(poc.buy_price) : (meta?.stake || matchedHist?.stake || 0);
          const payout = Number(poc.payout);
          const sellPrice = Number(poc.sell_price);
          const rawProfit = Number(poc.profit);
          const exitTickVal = Number(poc.exit_tick_value ?? poc.exit_tick);
          const isSold = Boolean(poc.is_sold || poc.status === 'won' || poc.status === 'lost' || poc.status === 'sold');

          // Capture exact contractual payout ratio immediately (even while open or before loss!)
          if (contractType && buyPrice > 0 && Number.isFinite(payout) && payout > buyPrice) {
            const contractRatio = calcPayoutRatioFromSettlement(buyPrice, undefined, payout);
            if (contractRatio) {
              upsertPayoutChecklistEntry({
                symbol,
                contractType,
                barrier: Number.isNaN(barrier as number) ? undefined : barrier,
                stake: buyPrice,
                settlementProfit: Math.round((payout - buyPrice + Number.EPSILON) * 100) / 100,
                settlementPayout: payout,
                payoutRatio: contractRatio,
                source: 'deriv_contract',
                lastContractId: cid,
              });
            }
          }

          if (isSold && buyPrice > 0) {
            const won =
              poc.status === 'won' ||
              (Number.isFinite(rawProfit) && rawProfit > 0) ||
              (Number.isFinite(sellPrice) && sellPrice > buyPrice);
            const exactProfit = Number.isFinite(rawProfit)
              ? Math.round((rawProfit + Number.EPSILON) * 100) / 100
              : (won && Number.isFinite(sellPrice)
                  ? Math.round((sellPrice - buyPrice + Number.EPSILON) * 100) / 100
                  : -Math.round((buyPrice + Number.EPSILON) * 100) / 100);
            const exactPayout = Number.isFinite(payout) && payout > buyPrice
              ? payout
              : (won ? Math.round((buyPrice + exactProfit + Number.EPSILON) * 100) / 100 : undefined);

            const settlement = {
              won,
              profit: exactProfit,
              stake: buyPrice,
              payout: exactPayout,
              exitTick: Number.isFinite(exitTickVal) ? exitTickVal : undefined,
              settledAt: Date.now(),
            };
            derivSettlementCacheRef.current[cid] = settlement;

            if (poc.id && socket.readyState === WebSocket.OPEN) {
              try {
                socket.send(JSON.stringify({ forget: poc.id }));
              } catch {}
            }

            const isStillPending = pendingTradesRef.current.some((t) => String(t.contract_id) === cid);
            if (isStillPending) {
              const allRealSettled = pendingTradesRef.current.every(
                (t) => t.is_virtual_trade || (t.contract_id && Boolean(derivSettlementCacheRef.current[String(t.contract_id)]))
              );
              if (allRealSettled) {
                if (pendingSettlementTimerRef.current) {
                  clearTimeout(pendingSettlementTimerRef.current);
                  pendingSettlementTimerRef.current = null;
                }
                const tickToUse = pendingSettlementTickRef.current || {
                  quote: settlement.exitTick ?? 0,
                  epoch: Math.floor(Date.now() / 1000),
                  id: `deriv-${cid}`,
                };
                handleSelfSettlementRef.current(tickToUse);
              }
            } else {
              reconcileTradeWithDeriv(cid, {
                ...settlement,
                symbol,
                contractType,
                barrier: Number.isNaN(barrier as number) ? undefined : barrier,
              });
            }
          }
          return;
        }

        if (data.msg_type === 'profit_table' && Array.isArray(data.profit_table?.transactions)) {
          data.profit_table.transactions.forEach((tx: any) => {
            const cid = tx?.contract_id !== undefined ? String(tx.contract_id) : '';
            const buyPrice = Number(tx?.buy_price);
            const sellPrice = Number(tx?.sell_price);
            const payout = Number(tx?.payout);
            if (!cid || !Number.isFinite(buyPrice) || buyPrice <= 0 || !Number.isFinite(sellPrice)) return;

            const exactProfit = Math.round((sellPrice - buyPrice + Number.EPSILON) * 100) / 100;
            const won = exactProfit > 0;
            const shortcode = String(tx?.shortcode || '').toUpperCase();
            let parsedContract = '';
            let parsedSymbol = '';
            let parsedBarrier: number | undefined;
            if (shortcode) {
              const parts = shortcode.split('_');
              if (parts.length >= 2) {
                parsedContract = parts[0];
                parsedSymbol = parts[1];
                const lastPart = parts[parts.length - 1];
                if (/^\d+$/.test(lastPart) && ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(parsedContract)) {
                  parsedBarrier = parseInt(lastPart, 10);
                }
              }
            }

            const settlement = {
              won,
              profit: exactProfit,
              stake: buyPrice,
              payout: Number.isFinite(payout) && payout > buyPrice ? payout : (won ? sellPrice : undefined),
              settledAt: Date.now(),
            };
            derivSettlementCacheRef.current[cid] = {
              ...derivSettlementCacheRef.current[cid],
              ...settlement,
            };

            reconcileTradeWithDeriv(cid, {
              ...settlement,
              symbol: parsedSymbol || undefined,
              contractType: parsedContract || undefined,
              barrier: parsedBarrier,
            });
          });
          return;
        }

        if (data.msg_type === 'pong') {
          const rtt = pingSentAtRef.current !== null ? Math.max(1, Math.round(performance.now() - pingSentAtRef.current)) : null;
          pingSentAtRef.current = null;
          missedPongsRef.current = 0;
          if (rtt !== null) {
            updateNetworkMetricsFromLatency(rtt, rtt > 800);
          } else {
            setNetworkGlitch(false);
          }
        }
        
        if (data.msg_type === 'tick') {
          if (missedPongsRef.current === 0) {
            setNetworkStrength((prev) => (prev === 0 ? 85 : prev));
            setNetworkQuality((prev) => (prev === 'offline' ? 'excellent' : prev));
          }
          const tickSymbol = String(data.tick?.symbol || '');
          if (backtestAppendLiveRef.current && tickSymbol && backtestPackRef.current?.symbol === tickSymbol) {
            appendLiveTickToBacktestPack(tickSymbol, Number(data.tick.epoch), Number(data.tick.quote));
          }
          if (tickSymbol === selectedSymbolRef.current) {
            const newTick = { quote: data.tick.quote, epoch: data.tick.epoch, id: `tick-${data.tick.epoch}` };
            const isDuplicateEpoch =
              latestTickRef.current?.symbol === tickSymbol && latestTickRef.current?.epoch === newTick.epoch;
            latestTickRef.current = { ...newTick, symbol: tickSymbol };
            setCurrentTicks(prev => {
              if (prev.length > 0 && prev[0].epoch === newTick.epoch) return prev;
              return [newTick, ...prev].slice(0, 10000);
            });
            if (!isDuplicateEpoch && pendingTradesRef.current.some((t) => !t.symbol || t.symbol === tickSymbol)) {
              // When Hunter is enabled, always settle immediately on the printed live tick
              // (never wait for Deriv's settlement confirmation or the 1150ms timer).
              // Deriv's authoritative payout/profit reconciles later in the background.
              const canSettleImmediately =
                isHunterEnabledRef.current ||
                pendingTradesRef.current.every(
                  (t) =>
                    t.is_virtual_trade ||
                    isContractPayoutFixed(t.symbol || selectedSymbolRef.current, t.contract_type, t.barrier) ||
                    (t.contract_id !== undefined && Boolean(derivSettlementCacheRef.current[String(t.contract_id)]))
                );
              if (canSettleImmediately) {
                handleSelfSettlementRef.current(newTick);
              } else {
                pendingSettlementTickRef.current = newTick;
                if (!pendingSettlementTimerRef.current) {
                  pendingSettlementTimerRef.current = setTimeout(() => {
                    pendingSettlementTimerRef.current = null;
                    if (pendingTradesRef.current.length > 0) {
                      const tickFallback = pendingSettlementTickRef.current || newTick;
                      handleSelfSettlementRef.current(tickFallback);
                    }
                  }, 1150);
                }
              }
            }
          }
        }
        
        if (data.msg_type === 'active_symbols') {
          if (data.active_symbols && Array.isArray(data.active_symbols)) {
            const filtered = filterOptionsSyntheticMarkets(data.active_symbols);
            const nextMarkets = filtered.length > 0 ? filtered : FALLBACK_DERIV_MARKETS;
            registerMarketPrecisions(nextMarkets);
            setMarkets(nextMarkets);
          }
        }

        if (data.msg_type === 'history') {
          const prices = data.history.prices as number[];
          const times = data.history.times as number[];
          if (prices && prices.length > 0) {
            const historicalTicks: Tick[] = prices.map((p, i) => ({
              quote: p,
              epoch: times ? times[i] : 0,
              id: `hist-${times ? times[i] : i}`
            })).reverse();
            setCurrentTicks(historicalTicks);
            processHistoricalDataRef.current(prices);
          }
        }

        if (data.msg_type === 'balance') {
          applySyncedBalance(Number(data.balance.balance) || 0, {
            currency: data.balance.currency,
            fromWs: true,
          });
          setIsAuthorizing(false);
        }
      };

      const markDisconnected = () => {
        if (ws.current !== socket || socketDidDisconnect) return;
        socketDidDisconnect = true;
        if (connectTimeoutRef.current) {
          clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        if (pingIntervalRef.current) {
          clearInterval(pingIntervalRef.current);
          pingIntervalRef.current = null;
        }
        isConnectingWsRef.current = false;
        pingSentAtRef.current = null;
        if (isIntentionalCloseRef.current || isUnloadingRef.current) return;

        failedReconnectAttemptsRef.current += 1;
        if (disconnectedAtRef.current === null) {
          disconnectedAtRef.current = Date.now();
        }
        if (
          (typeof navigator !== 'undefined' && navigator.onLine === false) ||
          failedReconnectAttemptsRef.current >= 3 ||
          Date.now() - disconnectedAtRef.current >= 30000
        ) {
          hasCeasedCompletelyRef.current = true;
        }

        writeRecoverySnapshot();
        setIsConnected(false);
        setNetworkStrength(0);
        setNetworkLatencyMs(null);
        setNetworkQuality('offline');
        setNetworkGlitch(true);
        setIsReconnecting(true);
        setIsAuthorizing(false);
      };

      socket.onerror = () => {
        if (ws.current !== socket || isIntentionalCloseRef.current || isUnloadingRef.current) return;
        // Browser WebSocket error events carry no message (always { isTrusted: true }); onclose supplies code/reason.
        console.warn(`Deriv WebSocket connection interrupted (readyState=${socket.readyState}); awaiting close/reconnect.`);
        markDisconnected();
      };

      socket.onclose = (closeEvent) => {
        if (ws.current !== socket) return;
        if (!closeEvent.wasClean && !isIntentionalCloseRef.current && !isUnloadingRef.current) {
          console.warn(
            `Deriv WebSocket closed (code=${closeEvent.code}${closeEvent.reason ? `, reason=${closeEvent.reason}` : ''}); scheduling reconnect.`
          );
        }
        markDisconnected();
      };
    } catch (err: any) {
      isConnectingWsRef.current = false;
      if (isUnloadingRef.current || isIntentionalCloseRef.current || activeAccountIdRef.current !== accountId) {
        setIsAuthorizing(false);
        return;
      }

      failedReconnectAttemptsRef.current += 1;
      if (disconnectedAtRef.current === null) {
        disconnectedAtRef.current = Date.now();
      }
      if (
        (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        failedReconnectAttemptsRef.current >= 3 ||
        Date.now() - disconnectedAtRef.current >= 30000
      ) {
        hasCeasedCompletelyRef.current = true;
      }

      const errMsg = String(err?.message || '');
      const isTransientNetwork =
        err?.name === 'AbortError' ||
        err?.name === 'TypeError' ||
        errMsg.includes('Failed to fetch') ||
        errMsg.includes('NetworkError') ||
        errMsg.includes('Load failed') ||
        (typeof navigator !== 'undefined' && navigator.onLine === false);

      console.warn(
        isTransientNetwork
          ? `Deriv WebSocket connect waiting for network/server (${errMsg || 'offline'}); scheduling retry.`
          : 'Deriv WebSocket connect interrupted:',
        isTransientNetwork ? undefined : err
      );

      writeRecoverySnapshot();
      setIsConnected(false);
      setNetworkStrength(0);
      setNetworkLatencyMs(null);
      setNetworkQuality('offline');
      setNetworkGlitch(true);
      setIsReconnecting(true);
      setIsAuthorizing(false);
      if (!options?.silent && !isTransientNetwork) {
        toast({ variant: "destructive", title: "WebSocket Disconnected", description: errMsg || "Retrying persistent WebSocket connection..." });
      }
    }
  }, [getSessionToken, updateNetworkMetricsFromLatency, writeRecoverySnapshot, upsertPayoutChecklistEntry, reconcileTradeWithDeriv, isContractPayoutFixed]);

  useEffect(() => {
    if (!ws.current || ws.current.readyState !== WebSocket.OPEN) return;
    setCurrentTicks([]);
    ws.current.send(JSON.stringify({ forget_all: 'ticks' }));
    ws.current.send(JSON.stringify({ ticks_history: selectedSymbol, adjust_start_time: 1, count: 1000, end: 'latest', style: 'ticks', subscribe: 1 }));
  }, [selectedSymbol]);

  const fetchHistoricalData = (count: number) => {
    if (!ws.current || ws.current.readyState !== WebSocket.OPEN) return;
    ws.current.send(JSON.stringify({
      ticks_history: selectedSymbol,
      adjust_start_time: 1,
      count: Math.min(count, 10000),
      end: 'latest',
      style: 'ticks'
    }));
  };

  const sendBacktestHistoryOnSocket = useCallback((
    socket: WebSocket,
    payload: { symbol: string; end: number | 'latest'; count: number; start?: number }
  ) => {
    return new Promise<any>((resolve, reject) => {
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        reject(new Error('Historical WebSocket is not open.'));
        return;
      }
      backtestReqSeqRef.current += 1;
      const reqId = backtestReqSeqRef.current;
      const timer = setTimeout(() => {
        if (pendingBacktestRequestsRef.current.has(reqId)) {
          pendingBacktestRequestsRef.current.delete(reqId);
          const timeoutErr: any = new Error('Deriv historical batch request timed out');
          timeoutErr.code = 'RequestTimeout';
          reject(timeoutErr);
        }
      }, 15000);

      pendingBacktestRequestsRef.current.set(reqId, { resolve, reject, timer });

      try {
        const reqBody: Record<string, any> = {
          ticks_history: payload.symbol,
          end: payload.end,
          count: payload.count,
          style: 'ticks',
          adjust_start_time: 1,
          req_id: reqId,
        };
        if (typeof payload.start === 'number' && Number.isFinite(payload.start) && payload.start >= 1) {
          reqBody.start = Math.floor(payload.start);
        }
        socket.send(JSON.stringify(reqBody));
      } catch (sendErr: any) {
        clearTimeout(timer);
        pendingBacktestRequestsRef.current.delete(reqId);
        reject(new Error(sendErr?.message || 'Failed to send WebSocket request'));
      }
    });
  }, []);

  const openDedicatedHistorySocket = useCallback((abortToken: { aborted: boolean }): Promise<WebSocket | null> => {
    const endpoints = [
      'wss://ws.derivws.com/websockets/v3?app_id=74546',
      'wss://ws.binaryws.com/websockets/v3?app_id=74546',
    ];

    const tryConnect = (url: string) =>
      new Promise<WebSocket>((resolve, reject) => {
        if (abortToken.aborted) {
          reject(new Error('Aborted'));
          return;
        }
        let settled = false;
        const sock = new WebSocket(url);
        const openTimeout = setTimeout(() => {
          if (!settled) {
            settled = true;
            try { sock.close(); } catch {}
            reject(new Error(`Timeout connecting to ${url}`));
          }
        }, 7000);

        sock.onopen = () => {
          if (settled) return;
          settled = true;
          clearTimeout(openTimeout);
          resolve(sock);
        };

        sock.onmessage = (msg) => {
          let data: any;
          try {
            data = JSON.parse(msg.data);
          } catch {
            return;
          }
          const incomingReqId = typeof data.req_id === 'number'
            ? data.req_id
            : Number(data.echo_req?.req_id);
          if (Number.isFinite(incomingReqId) && pendingBacktestRequestsRef.current.has(incomingReqId)) {
            const pending = pendingBacktestRequestsRef.current.get(incomingReqId)!;
            pendingBacktestRequestsRef.current.delete(incomingReqId);
            clearTimeout(pending.timer);
            if (data.error) {
              const err: any = new Error(data.error?.message || 'Historical fetch failed');
              err.code = data.error?.code;
              pending.reject(err);
            } else {
              pending.resolve(data);
            }
          }
        };

        sock.onerror = () => {
          if (!settled) {
            settled = true;
            clearTimeout(openTimeout);
            reject(new Error(`Failed to connect to ${url}`));
          }
        };

        sock.onclose = () => {
          if (!settled) {
            settled = true;
            clearTimeout(openTimeout);
            reject(new Error(`Closed before open: ${url}`));
          }
          // Reject any in-flight historical requests waiting on this socket immediately
          pendingBacktestRequestsRef.current.forEach((pending, reqId) => {
            clearTimeout(pending.timer);
            pending.reject(Object.assign(new Error('Historical WebSocket closed'), { code: 'RequestTimeout' }));
            pendingBacktestRequestsRef.current.delete(reqId);
          });
        };
      });

    return (async () => {
      for (const url of endpoints) {
        if (abortToken.aborted) return null;
        try {
          const sock = await tryConnect(url);
          backtestHistoryWsRef.current = sock;
          return sock;
        } catch (err) {
          console.warn('Deriv v3 historical endpoint unavailable:', url, err);
        }
      }
      return null;
    })();
  }, []);

  const createIsolatedHistorySocket = useCallback((abortToken: { aborted: boolean }) => {
    const endpoints = [
      'wss://ws.derivws.com/websockets/v3?app_id=74546',
      'wss://ws.binaryws.com/websockets/v3?app_id=74546',
    ];

    type PendingEntry = {
      resolve: (data: any) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    };

    const tryConnect = (url: string) =>
      new Promise<{
        socket: WebSocket;
        sendHistory: (payload: { symbol: string; end: number | 'latest'; count: number; start?: number }) => Promise<any>;
        close: () => void;
      }>((resolve, reject) => {
        if (abortToken.aborted) {
          reject(new Error('Aborted'));
          return;
        }
        let settled = false;
        let localSeq = 1;
        const localPending = new Map<number, PendingEntry>();
        const sock = new WebSocket(url);

        const cleanupPending = (reason: string) => {
          localPending.forEach((p, id) => {
            clearTimeout(p.timer);
            p.reject(Object.assign(new Error(reason), { code: 'RequestTimeout' }));
            localPending.delete(id);
          });
        };

        const openTimeout = setTimeout(() => {
          if (!settled) {
            settled = true;
            activeBacktestSocketsRef.current.delete(sock);
            try { sock.close(); } catch {}
            reject(new Error(`Timeout connecting to ${url}`));
          }
        }, 7000);

        sock.onopen = () => {
          if (settled) return;
          if (abortToken.aborted) {
            settled = true;
            clearTimeout(openTimeout);
            try { sock.close(); } catch {}
            reject(new Error('Aborted'));
            return;
          }
          settled = true;
          clearTimeout(openTimeout);
          activeBacktestSocketsRef.current.add(sock);

          const sendHistory = (payload: { symbol: string; end: number | 'latest'; count: number; start?: number }) =>
            new Promise<any>((res, rej) => {
              if (abortToken.aborted) {
                rej(new Error('Backtest sync cancelled by user'));
                return;
              }
              if (sock.readyState !== WebSocket.OPEN) {
                rej(Object.assign(new Error('Historical WebSocket is not open.'), { code: 'RequestTimeout' }));
                return;
              }
              localSeq += 1;
              const reqId = localSeq;
              const timer = setTimeout(() => {
                if (localPending.has(reqId)) {
                  localPending.delete(reqId);
                  rej(Object.assign(new Error('Deriv historical batch request timed out'), { code: 'RequestTimeout' }));
                }
              }, 15000);
              localPending.set(reqId, { resolve: res, reject: rej, timer });
              try {
                const reqBody: Record<string, any> = {
                  ticks_history: payload.symbol,
                  end: payload.end,
                  count: payload.count,
                  style: 'ticks',
                  adjust_start_time: 1,
                  req_id: reqId,
                };
                if (typeof payload.start === 'number' && Number.isFinite(payload.start) && payload.start >= 1) {
                  reqBody.start = Math.floor(payload.start);
                }
                sock.send(JSON.stringify(reqBody));
              } catch (sendErr: any) {
                clearTimeout(timer);
                localPending.delete(reqId);
                rej(new Error(sendErr?.message || 'Failed to send WebSocket request'));
              }
            });

          const close = () => {
            cleanupPending('Historical WebSocket closed');
            activeBacktestSocketsRef.current.delete(sock);
            try { sock.close(); } catch {}
          };

          resolve({ socket: sock, sendHistory, close });
        };

        sock.onmessage = (msg) => {
          let data: any;
          try {
            data = JSON.parse(msg.data);
          } catch {
            return;
          }
          const incomingReqId = typeof data.req_id === 'number'
            ? data.req_id
            : Number(data.echo_req?.req_id);
          if (Number.isFinite(incomingReqId) && localPending.has(incomingReqId)) {
            const pending = localPending.get(incomingReqId)!;
            localPending.delete(incomingReqId);
            clearTimeout(pending.timer);
            if (data.error) {
              const err: any = new Error(data.error?.message || 'Historical fetch failed');
              err.code = data.error?.code;
              pending.reject(err);
            } else {
              pending.resolve(data);
            }
          }
        };

        sock.onerror = () => {
          if (!settled) {
            settled = true;
            clearTimeout(openTimeout);
            activeBacktestSocketsRef.current.delete(sock);
            reject(new Error(`Failed to connect to ${url}`));
          }
        };

        sock.onclose = () => {
          activeBacktestSocketsRef.current.delete(sock);
          if (!settled) {
            settled = true;
            clearTimeout(openTimeout);
            reject(new Error(`Closed before open: ${url}`));
          }
          cleanupPending('Historical WebSocket closed');
        };
      });

    return (async () => {
      for (const url of endpoints) {
        if (abortToken.aborted) return null;
        try {
          return await tryConnect(url);
        } catch (err) {
          console.warn('Deriv v3 historical endpoint unavailable:', url, err);
        }
      }
      return null;
    })();
  }, []);

  const cancelBacktestSync = useCallback(() => {
    backtestAbortRef.current.aborted = true;
    pendingBacktestRequestsRef.current.forEach((pending) => {
      clearTimeout(pending.timer);
      pending.reject(new Error('Backtest sync cancelled by user'));
    });
    pendingBacktestRequestsRef.current.clear();
    activeBacktestSocketsRef.current.forEach((sock) => {
      try { sock.close(); } catch {}
    });
    activeBacktestSocketsRef.current.clear();
    if (backtestHistoryWsRef.current) {
      try { backtestHistoryWsRef.current.close(); } catch {}
      backtestHistoryWsRef.current = null;
    }
    setBacktestSyncProgress((prev) => ({
      ...prev,
      isSyncing: false,
      statusMessage: 'Sync cancelled',
    }));
  }, []);

  const refreshSavedBacktestPackMetas = useCallback(async () => {
    try {
      const metas = await listSavedBacktestPackMetas();
      setSavedBacktestPackMetas(metas);
    } catch {}
  }, []);

  const clearBacktestPack = useCallback(async () => {
    if (backtestPersistTimerRef.current) {
      clearTimeout(backtestPersistTimerRef.current);
      backtestPersistTimerRef.current = null;
    }
    if (backtestLiveStreamWsRef.current) {
      try { backtestLiveStreamWsRef.current.close(); } catch {}
      backtestLiveStreamWsRef.current = null;
    }
    const prevSymbol = backtestPackRef.current?.symbol;
    backtestPackRef.current = null;
    setBacktestPack(null);
    await clearBacktestPackFromStore();
    if (prevSymbol) {
      await deleteSymbolBacktestPackFromStore(prevSymbol).catch(() => {});
    }
    await refreshSavedBacktestPackMetas();
    setBacktestSyncProgress(DEFAULT_BACKTEST_SYNC_PROGRESS);
    toast({
      title: 'Tick Pack Cleared',
      description: 'Stored historical tick pack has been removed.',
    });
  }, [refreshSavedBacktestPackMetas]);

  const loadSavedBacktestPack = useCallback(async (symbol: string): Promise<BacktestTickPack | null> => {
    const pack = await loadSymbolBacktestPackFromStore(symbol);
    if (!pack) return null;
    backtestPackRef.current = pack;
    setBacktestPack(pack);
    await saveBacktestPackToStore(pack).catch(() => {});
    await refreshSavedBacktestPackMetas();
    return pack;
  }, [refreshSavedBacktestPackMetas]);

  const deleteSavedBacktestPack = useCallback(async (symbol: string): Promise<void> => {
    await deleteSymbolBacktestPackFromStore(symbol);
    if (backtestPackRef.current?.symbol === symbol) {
      backtestPackRef.current = null;
      setBacktestPack(null);
      await clearBacktestPackFromStore().catch(() => {});
    }
    await refreshSavedBacktestPackMetas();
  }, [refreshSavedBacktestPackMetas]);

  const clearAllSavedBacktestPacks = useCallback(async (): Promise<void> => {
    await clearAllSymbolBacktestPacksFromStore();
    await clearBacktestPackFromStore().catch(() => {});
    backtestPackRef.current = null;
    setBacktestPack(null);
    setSavedBacktestPackMetas([]);
    setBacktestSyncProgress(DEFAULT_BACKTEST_SYNC_PROGRESS);
  }, []);

  const applyBacktestPatternsToDex = useCallback((patterns: DiscoveredPattern[], totalSamples: number) => {
    setHistoricalAnalysis({
      totalSamples,
      discoveredPatterns: patterns.slice(0, 50),
      lastDiscoveryEpoch: Date.now(),
    });
    toast({
      title: 'Pack Patterns Loaded',
      description: `Loaded ${Math.min(patterns.length, 50)} patterns analyzed from ${totalSamples.toLocaleString()} stored ticks into Calculation Dex.`,
    });
  }, []);

  const parseAndCleanHistoryBatch = (
    batchData: any,
    minAllowedEp: number,
    maxAllowedEp: number
  ): {
    epochs: number[];
    quotes: number[];
    earliestBatchEpoch: number;
    latestBatchEpoch: number;
    rawCount: number;
  } => {
    const prices: number[] = Array.isArray(batchData?.history?.prices) ? batchData.history.prices : [];
    const times: number[] = Array.isArray(batchData?.history?.times) ? batchData.history.times : [];
    if (prices.length === 0 || times.length === 0) {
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

    for (let i = 0; i < prices.length; i++) {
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
      const order = batchEpochs.map((_, idx) => idx).sort((a, b) => batchEpochs[a] - batchEpochs[b]);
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
        rawCount: prices.length,
      };
    }

    return {
      epochs: batchEpochs,
      quotes: batchQuotes,
      earliestBatchEpoch,
      latestBatchEpoch,
      rawCount: prices.length,
    };
  };

  const mergeSliceChunksDedup = (
    slicesOldToNew: Array<Array<{ epochs: number[]; quotes: number[] }>>
  ): { epochs: number[]; quotes: number[] } => {
    const outEpochs: number[] = [];
    const outQuotes: number[] = [];
    let lastEp = -1;
    let outOfOrder = false;

    for (let s = 0; s < slicesOldToNew.length; s++) {
      const chunks = slicesOldToNew[s];
      for (let c = chunks.length - 1; c >= 0; c--) {
        const chunk = chunks[c];
        for (let i = 0; i < chunk.epochs.length; i++) {
          const ep = chunk.epochs[i];
          const q = chunk.quotes[i];
          if (ep === lastEp) {
            outQuotes[outQuotes.length - 1] = q;
          } else {
            if (lastEp !== -1 && ep < lastEp) {
              outOfOrder = true;
            }
            outEpochs.push(ep);
            outQuotes.push(q);
            lastEp = ep;
          }
        }
        chunks[c] = { epochs: [], quotes: [] };
      }
    }

    if (outOfOrder && outEpochs.length > 1) {
      const order = outEpochs.map((_, idx) => idx).sort((a, b) => outEpochs[a] - outEpochs[b]);
      const sortedE: number[] = [];
      const sortedQ: number[] = [];
      let prevEp = -1;
      for (let k = 0; k < order.length; k++) {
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
  };

  const syncBacktestPack = useCallback(async (days: number, symbolOverride?: string, options?: BacktestSyncOptions): Promise<BacktestTickPack | null> => {
    const saveAsActive = options?.saveAsActive !== false;
    const silent = options?.silent === true;
    const targetSymbol = symbolOverride || selectedSymbolRef.current;
    const marketMeta = markets.find((m) => m.symbol === targetSymbol);
    const limitInfo = getDerivVolatilityLimits(targetSymbol, marketMeta?.display_name);
    const clampedDays = Math.max(0.1, Math.min(limitInfo.maxDays, Number(days) || 1));

    backtestAbortRef.current = { aborted: false };
    const abortToken = backtestAbortRef.current;
    const syncStartedAt = performance.now();

    const targetWindowSeconds = Math.round(clampedDays * 86400);
    const estimatedTotalTicks = Math.round(clampedDays * limitInfo.ticksPerDay);
    const initialEstimatedBatches = Math.max(1, Math.ceil(estimatedTotalTicks / limitInfo.maxTicksPerRequest));

    setBacktestSyncProgress({
      isSyncing: true,
      symbol: targetSymbol,
      daysRequested: clampedDays,
      batchesCompleted: 0,
      estimatedTotalBatches: initialEstimatedBatches,
      ticksCollected: 0,
      estimatedTotalTicks,
      percent: 2,
      statusMessage: `Connecting to Deriv historical archive for ${targetSymbol}...`,
      error: null,
    });

    type IsoWorker = {
      socket: WebSocket;
      sendHistory: (payload: { symbol: string; end: number | 'latest'; count: number; start?: number }) => Promise<any>;
      close: () => void;
    };

    const workersToClose: IsoWorker[] = [];
    const anchorWorker = await createIsolatedHistorySocket(abortToken);
    if (anchorWorker) workersToClose.push(anchorWorker);

    if (abortToken.aborted) {
      workersToClose.forEach((w) => w.close());
      return null;
    }

    const useFallbackPrimary = !anchorWorker && Boolean(ws.current && ws.current.readyState === WebSocket.OPEN);
    if (!anchorWorker && !useFallbackPrimary) {
      setBacktestSyncProgress((prev) => ({
        ...prev,
        isSyncing: false,
        statusMessage: 'Connection failed',
        error: 'Unable to reach Deriv WebSocket archive. Check your connection and try again.',
      }));
      if (!silent) {
        toast({
          variant: 'destructive',
          title: 'WebSocket Disconnected',
          description: 'Connect to Deriv WebSocket before syncing historical tick pack.',
        });
      }
      return null;
    }

    const sendWithFallback = async (
      worker: IsoWorker | null,
      payload: { symbol: string; end: number | 'latest'; count: number; start?: number }
    ) => {
      if (worker) return worker.sendHistory(payload);
      if (ws.current && ws.current.readyState === WebSocket.OPEN) {
        return sendBacktestHistoryOnSocket(ws.current, payload);
      }
      throw Object.assign(new Error('Deriv historical WebSocket disconnected'), { code: 'RequestTimeout' });
    };

    try {
      // 1. Fetch 1 anchor batch (end: 'latest') to discover Deriv's exact serverLatestEpoch
      let anchorBatch: any = null;
      let anchorReqCount = limitInfo.maxTicksPerRequest;
      let anchorErr: any = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        if (abortToken.aborted) return null;
        try {
          anchorBatch = await sendWithFallback(anchorWorker, {
            symbol: targetSymbol,
            end: 'latest',
            count: anchorReqCount,
          });
          anchorErr = null;
          break;
        } catch (err: any) {
          anchorErr = err;
          const code = String(err?.code || '');
          const msg = String(err?.message || '').toLowerCase();
          if (code === 'InputValidationFailed' || code === 'WrongResponse' || msg.includes('count') || msg.includes('limit')) {
            if (anchorReqCount > 2000) anchorReqCount = 2000;
            else if (anchorReqCount > 1000) anchorReqCount = 1000;
            else break;
            await new Promise((r) => setTimeout(r, 150));
          } else if (code === 'RateLimit' || code === 'RequestTimeout') {
            await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
          } else {
            break;
          }
        }
      }
      if (abortToken.aborted) return null;
      if (anchorErr) throw anchorErr;

      const rawAnchor = parseAndCleanHistoryBatch(anchorBatch, 0, Infinity);
      if (rawAnchor.epochs.length === 0 || !Number.isFinite(rawAnchor.latestBatchEpoch)) {
        throw new Error('Deriv returned no historical ticks for the selected window.');
      }

      const serverLatestEpoch = rawAnchor.latestBatchEpoch;
      const targetStartEpoch = serverLatestEpoch - targetWindowSeconds;
      const effectivePageSize = Math.max(250, Math.min(anchorReqCount, rawAnchor.rawCount || anchorReqCount));

      // Keep only anchor ticks within [targetStartEpoch, serverLatestEpoch]
      const anchorEpochs: number[] = [];
      const anchorQuotes: number[] = [];
      for (let i = 0; i < rawAnchor.epochs.length; i++) {
        const ep = rawAnchor.epochs[i];
        if (ep >= targetStartEpoch && ep <= serverLatestEpoch) {
          anchorEpochs.push(ep);
          anchorQuotes.push(rawAnchor.quotes[i]);
        }
      }
      const anchorChunks = anchorEpochs.length > 0 ? [{ epochs: anchorEpochs, quotes: anchorQuotes }] : [];

      let totalCollected = anchorEpochs.length;
      let batchesCompleted = 1;
      let archiveLimitReached = false;
      let lowestCoveredEpoch = anchorEpochs.length > 0 ? anchorEpochs[0] : rawAnchor.earliestBatchEpoch;
      let lastUiUpdateAt = 0;

      const reportProgress = (force = false) => {
        const now = performance.now();
        if (!force && now - lastUiUpdateAt < 80) return;
        lastUiUpdateAt = now;
        const elapsedSec = Math.max(0.1, (now - syncStartedAt) / 1000);
        const speed = Math.round(totalCollected / elapsedSec);
        const coveredSec = Math.max(0, serverLatestEpoch - Math.max(lowestCoveredEpoch, targetStartEpoch));
        const timePct = targetWindowSeconds > 0 ? Math.round((coveredSec / targetWindowSeconds) * 100) : 0;
        const tickPct = estimatedTotalTicks > 0 ? Math.round((totalCollected / estimatedTotalTicks) * 100) : 0;
        const pct = Math.min(98, Math.max(4, Math.max(timePct, tickPct)));
        const dynamicEstBatches = Math.max(
          batchesCompleted,
          Math.ceil(estimatedTotalTicks / Math.max(250, effectivePageSize))
        );
        const coverageLabel =
          clampedDays >= 7
            ? `${(coveredSec / 86400).toFixed(1)}d / ${clampedDays}d`
            : `${(coveredSec / 3600).toFixed(1)}h / ${(clampedDays * 24).toFixed(0)}h`;
        setBacktestSyncProgress({
          isSyncing: true,
          symbol: targetSymbol,
          daysRequested: clampedDays,
          batchesCompleted,
          estimatedTotalBatches: dynamicEstBatches,
          ticksCollected: totalCollected,
          estimatedTotalTicks,
          percent: pct,
          statusMessage: `${totalCollected.toLocaleString()} real ticks · ${speed.toLocaleString()}/s (${coverageLabel})`,
          error: null,
        });
      };

      reportProgress(true);

      // 2. Partition remaining range [targetStartEpoch, firstBatchEarliestEpoch - 1] across parallel Deriv WebSockets
      const remainingEndEpoch = Math.floor(rawAnchor.earliestBatchEpoch) - 1;
      const sliceArrays: Array<Array<{ epochs: number[]; quotes: number[] }>> = [];

      if (remainingEndEpoch >= targetStartEpoch) {
        const remainingSpanSec = remainingEndEpoch - targetStartEpoch + 1;
        const remainingEstTicks = remainingSpanSec / limitInfo.intervalSeconds;
        const remainingEstBatches = Math.ceil(remainingEstTicks / Math.max(250, effectivePageSize));
        const desiredWorkers = anchorWorker
          ? remainingEstBatches >= 14
            ? 6
            : remainingEstBatches >= 5
            ? 4
            : remainingEstBatches >= 2
            ? 2
            : 1
          : 1;

        const sliceCount = desiredWorkers;
        const sliceSpan = Math.ceil(remainingSpanSec / sliceCount);
        const slices: Array<{ segStart: number; segEnd: number }> = [];
        for (let s = 0; s < sliceCount; s++) {
          const segStart = targetStartEpoch + s * sliceSpan;
          const segEnd = s === sliceCount - 1 ? remainingEndEpoch : Math.min(remainingEndEpoch, segStart + sliceSpan - 1);
          if (segStart <= segEnd) {
            slices.push({ segStart, segEnd });
          }
        }

        // Spin up isolated parallel sockets (reuse anchorWorker for slot 0)
        const extraWorkers = await Promise.all(
          slices.slice(1).map(() => createIsolatedHistorySocket(abortToken))
        );
        extraWorkers.forEach((w) => {
          if (w) workersToClose.push(w);
        });
        const pool: Array<IsoWorker | null> = [anchorWorker, ...extraWorkers.filter((w): w is IsoWorker => Boolean(w))];
        if (pool.length === 0) pool.push(null);

        const sliceChunksResults: Array<Array<{ epochs: number[]; quotes: number[] }>> = slices.map(() => []);
        let nextSliceIdx = 0;

        const runWorkerLoop = async (initialWorker: IsoWorker | null, workerIdx: number) => {
          let activeWorker = initialWorker;
          let requestedCount = effectivePageSize;

          while (!abortToken.aborted) {
            const mySliceIdx = nextSliceIdx++;
            if (mySliceIdx >= slices.length) break;
            const { segStart, segEnd } = slices[mySliceIdx];
            const myChunks = sliceChunksResults[mySliceIdx];

            let currentEnd = segEnd;
            let lowestAccepted = Infinity;
            let stalledBatches = 0;
            let prevEarliest: number | null = null;
            let localBatchCount = 0;
            const maxSegBatches = Math.max(40, Math.ceil(((segEnd - segStart + 1) / limitInfo.intervalSeconds) / 250) + 30);

            while (!abortToken.aborted && localBatchCount < maxSegBatches && currentEnd >= segStart) {
              let batchData: any = null;
              let lastErr: any = null;

              for (let attempt = 0; attempt < 6; attempt++) {
                if (abortToken.aborted) break;
                if (activeWorker && activeWorker.socket.readyState !== WebSocket.OPEN) {
                  activeWorker.close();
                  activeWorker = await createIsolatedHistorySocket(abortToken);
                  if (activeWorker) workersToClose.push(activeWorker);
                }
                if (!activeWorker && (!ws.current || ws.current.readyState !== WebSocket.OPEN)) {
                  lastErr = new Error('Deriv historical WebSocket disconnected during sync');
                  await new Promise((r) => setTimeout(r, 700));
                  continue;
                }

                try {
                  batchData = await sendWithFallback(activeWorker, {
                    symbol: targetSymbol,
                    end: currentEnd,
                    count: requestedCount,
                    start: Math.max(1, segStart - 60),
                  });
                  lastErr = null;
                  break;
                } catch (err: any) {
                  lastErr = err;
                  const errCode = String(err?.code || '');
                  const errMsg = String(err?.message || '').toLowerCase();
                  if (errCode === 'InputValidationFailed' || errCode === 'WrongResponse' || errMsg.includes('count') || errMsg.includes('limit')) {
                    if (requestedCount > 2000) requestedCount = 2000;
                    else if (requestedCount > 1000) requestedCount = 1000;
                    else break;
                    await new Promise((r) => setTimeout(r, 150));
                  } else if (errCode === 'RateLimit') {
                    await new Promise((r) => setTimeout(r, 600 * (attempt + 1) + workerIdx * 120));
                  } else if (errCode === 'RequestTimeout') {
                    if (requestedCount > 2000) requestedCount = 2000;
                    await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
                  } else {
                    break;
                  }
                }
              }

              if (abortToken.aborted) return;
              if (lastErr) throw lastErr;

              const cleaned = parseAndCleanHistoryBatch(
                batchData,
                segStart,
                Math.min(segEnd, lowestAccepted - 1)
              );

              if (cleaned.rawCount === 0 || !Number.isFinite(cleaned.earliestBatchEpoch)) {
                archiveLimitReached = true;
                break;
              }

              if (cleaned.epochs.length > 0) {
                myChunks.push({ epochs: cleaned.epochs, quotes: cleaned.quotes });
                totalCollected += cleaned.epochs.length;
                if (cleaned.epochs[0] < lowestAccepted) {
                  lowestAccepted = cleaned.epochs[0];
                }
                if (cleaned.epochs[0] < lowestCoveredEpoch) {
                  lowestCoveredEpoch = cleaned.epochs[0];
                }
              }

              localBatchCount++;
              batchesCompleted++;
              reportProgress(false);

              if (cleaned.earliestBatchEpoch <= segStart) {
                break;
              }

              if (
                cleaned.epochs.length === 0 &&
                prevEarliest !== null &&
                cleaned.earliestBatchEpoch >= prevEarliest
              ) {
                stalledBatches++;
                if (stalledBatches >= 2) {
                  archiveLimitReached = true;
                  break;
                }
              } else {
                stalledBatches = 0;
              }

              prevEarliest = cleaned.earliestBatchEpoch;
              currentEnd =
                cleaned.earliestBatchEpoch >= currentEnd
                  ? Math.floor(currentEnd) - 1
                  : Math.floor(cleaned.earliestBatchEpoch) - 1;

              // Minimal cooperative yield keeps UI smooth without adding 110-260ms dead time per batch
              if (localBatchCount % 4 === 0) {
                await new Promise((r) => setTimeout(r, 0));
              }
            }
          }
        };

        await Promise.all(pool.map((w, idx) => runWorkerLoop(w, idx)));
        if (abortToken.aborted) return null;

        for (let s = 0; s < sliceChunksResults.length; s++) {
          sliceArrays.push(sliceChunksResults[s]);
        }
      }

      // Append anchor batch as the newest slice
      sliceArrays.push(anchorChunks);

      const merged = mergeSliceChunksDedup(sliceArrays);
      if (merged.epochs.length === 0) {
        throw new Error('Deriv returned no historical ticks for the selected window.');
      }

      const pack: BacktestTickPack = {
        symbol: targetSymbol,
        marketName: marketMeta?.display_name || targetSymbol,
        daysRequested: clampedDays,
        intervalSeconds: limitInfo.intervalSeconds,
        ticksPerDay: limitInfo.ticksPerDay,
        tickCount: merged.quotes.length,
        startEpoch: merged.epochs[0],
        endEpoch: merged.epochs[merged.epochs.length - 1],
        syncedAt: Date.now(),
        epochs: merged.epochs,
        quotes: merged.quotes,
        mode: 'days',
        liveAddedTicks: 0,
      };

      if (saveAsActive) {
        backtestPackRef.current = pack;
        setBacktestPack(pack);
        await saveBacktestPackToStore(pack);
      } else {
        await saveSymbolBacktestPackToStore(pack);
      }
      await refreshSavedBacktestPackMetas();

      const elapsedSec = Math.max(0.1, (performance.now() - syncStartedAt) / 1000);
      const finalCoveredSeconds = pack.endEpoch - pack.startEpoch;
      const finalCoveredDays = (finalCoveredSeconds / 86400).toFixed(1);
      const finalCoveredHours = (finalCoveredSeconds / 3600).toFixed(1);
      const hitArchiveCeiling =
        archiveLimitReached && finalCoveredSeconds < targetWindowSeconds * 0.9;
      const finalSpanText = clampedDays >= 7 ? `${finalCoveredDays}d` : `${finalCoveredHours}h`;

      setBacktestSyncProgress({
        isSyncing: false,
        symbol: targetSymbol,
        daysRequested: clampedDays,
        batchesCompleted,
        estimatedTotalBatches: batchesCompleted,
        ticksCollected: pack.tickCount,
        estimatedTotalTicks: pack.tickCount,
        percent: 100,
        statusMessage: hitArchiveCeiling
          ? `Synced ${pack.tickCount.toLocaleString()} real ticks in ${elapsedSec.toFixed(1)}s (${finalSpanText} — archive limit)`
          : `Synced ${pack.tickCount.toLocaleString()} real ticks in ${elapsedSec.toFixed(1)}s (${finalSpanText})`,
        error: null,
      });

      if (!silent) {
        toast({
          title: hitArchiveCeiling ? 'Tick Pack Synced (Archive Limit)' : 'Tick Pack Synchronized',
          description: hitArchiveCeiling
            ? `Deriv only returned ${finalSpanText} (${pack.tickCount.toLocaleString()} real ticks in ${elapsedSec.toFixed(1)}s) out of ${clampedDays}d requested for ${pack.marketName}. All available history has been saved.`
            : `Collected ${pack.tickCount.toLocaleString()} real Deriv ticks covering ${finalSpanText} (${clampedDays}d) in ${elapsedSec.toFixed(1)}s for ${pack.marketName}.`,
        });
      }

      return pack;
    } catch (err: any) {
      if (abortToken.aborted) return null;
      const errMsg = err?.message || 'Failed to synchronize tick pack';
      setBacktestSyncProgress((prev) => ({
        ...prev,
        isSyncing: false,
        statusMessage: 'Sync failed',
        error: errMsg,
      }));
      if (!silent) {
        toast({
          variant: 'destructive',
          title: 'Backtest Sync Error',
          description: errMsg,
        });
      }
      return null;
    } finally {
      workersToClose.forEach((w) => w.close());
    }
  }, [markets, createIsolatedHistorySocket, sendBacktestHistoryOnSocket, refreshSavedBacktestPackMetas]);

  const syncBacktestPackByCount = useCallback(async (count: number, symbolOverride?: string, options?: BacktestSyncOptions): Promise<BacktestTickPack | null> => {
    const saveAsActive = options?.saveAsActive !== false;
    const silent = options?.silent === true;
    const targetSymbol = symbolOverride || selectedSymbolRef.current;
    const marketMeta = markets.find((m) => m.symbol === targetSymbol);
    const limitInfo = getDerivVolatilityLimits(targetSymbol, marketMeta?.display_name);
    const targetCount = Math.max(50, Math.min(200000, Math.floor(Number(count) || 1000)));
    const estimatedTotalBatches = Math.max(1, Math.ceil(targetCount / limitInfo.maxTicksPerRequest));

    backtestAbortRef.current = { aborted: false };
    const abortToken = backtestAbortRef.current;
    const syncStartedAt = performance.now();

    setBacktestSyncProgress({
      isSyncing: true,
      symbol: targetSymbol,
      daysRequested: 0,
      batchesCompleted: 0,
      estimatedTotalBatches,
      ticksCollected: 0,
      estimatedTotalTicks: targetCount,
      percent: 5,
      statusMessage: `Fetching last ${targetCount.toLocaleString()} real ticks for ${targetSymbol}...`,
      error: null,
    });

    type IsoWorker = {
      socket: WebSocket;
      sendHistory: (payload: { symbol: string; end: number | 'latest'; count: number; start?: number }) => Promise<any>;
      close: () => void;
    };

    const workersToClose: IsoWorker[] = [];
    const anchorWorker = await createIsolatedHistorySocket(abortToken);
    if (anchorWorker) workersToClose.push(anchorWorker);

    if (abortToken.aborted) {
      workersToClose.forEach((w) => w.close());
      return null;
    }

    const useFallbackPrimary = !anchorWorker && Boolean(ws.current && ws.current.readyState === WebSocket.OPEN);
    if (!anchorWorker && !useFallbackPrimary) {
      setBacktestSyncProgress((prev) => ({
        ...prev,
        isSyncing: false,
        statusMessage: 'Connection failed',
        error: 'Unable to reach Deriv WebSocket archive. Check your connection and try again.',
      }));
      if (!silent) {
        toast({
          variant: 'destructive',
          title: 'WebSocket Disconnected',
          description: 'Connect to Deriv WebSocket before syncing historical ticks.',
        });
      }
      return null;
    }

    const sendWithFallback = async (
      worker: IsoWorker | null,
      payload: { symbol: string; end: number | 'latest'; count: number; start?: number }
    ) => {
      if (worker) return worker.sendHistory(payload);
      if (ws.current && ws.current.readyState === WebSocket.OPEN) {
        return sendBacktestHistoryOnSocket(ws.current, payload);
      }
      throw Object.assign(new Error('Deriv historical WebSocket disconnected'), { code: 'RequestTimeout' });
    };

    try {
      // 1. Anchor batch
      let anchorReqCount = Math.min(limitInfo.maxTicksPerRequest, targetCount);
      let anchorBatch: any = null;
      let anchorErr: any = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        if (abortToken.aborted) return null;
        try {
          anchorBatch = await sendWithFallback(anchorWorker, {
            symbol: targetSymbol,
            end: 'latest',
            count: anchorReqCount,
          });
          anchorErr = null;
          break;
        } catch (err: any) {
          anchorErr = err;
          const code = String(err?.code || '');
          const msg = String(err?.message || '').toLowerCase();
          if (code === 'InputValidationFailed' || code === 'WrongResponse' || msg.includes('count') || msg.includes('limit')) {
            if (anchorReqCount > 2000) anchorReqCount = 2000;
            else if (anchorReqCount > 1000) anchorReqCount = 1000;
            else break;
            await new Promise((r) => setTimeout(r, 150));
          } else if (code === 'RateLimit' || code === 'RequestTimeout') {
            await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
          } else {
            break;
          }
        }
      }
      if (abortToken.aborted) return null;
      if (anchorErr) throw anchorErr;

      const rawAnchor = parseAndCleanHistoryBatch(anchorBatch, 0, Infinity);
      if (rawAnchor.epochs.length === 0) {
        throw new Error('Deriv returned no historical ticks.');
      }

      let batchesCompleted = 1;
      let totalCollected = rawAnchor.epochs.length;
      const effectivePageSize = Math.max(250, Math.min(anchorReqCount, rawAnchor.rawCount || anchorReqCount));
      const sliceArrays: Array<Array<{ epochs: number[]; quotes: number[] }>> = [];
      let lastUiUpdateAt = 0;

      const reportProgress = (force = false) => {
        const now = performance.now();
        if (!force && now - lastUiUpdateAt < 80) return;
        lastUiUpdateAt = now;
        const elapsedSec = Math.max(0.1, (now - syncStartedAt) / 1000);
        const speed = Math.round(totalCollected / elapsedSec);
        const pct = Math.min(98, Math.max(5, Math.round((totalCollected / targetCount) * 100)));
        setBacktestSyncProgress({
          isSyncing: true,
          symbol: targetSymbol,
          daysRequested: 0,
          batchesCompleted,
          estimatedTotalBatches: Math.max(batchesCompleted, estimatedTotalBatches),
          ticksCollected: Math.min(totalCollected, targetCount),
          estimatedTotalTicks: targetCount,
          percent: pct,
          statusMessage: `${Math.min(totalCollected, targetCount).toLocaleString()} / ${targetCount.toLocaleString()} real ticks · ${speed.toLocaleString()}/s`,
          error: null,
        });
      };

      reportProgress(true);

      // 2. If more ticks are needed, fetch estimated window across parallel workers
      if (totalCollected < targetCount && Number.isFinite(rawAnchor.earliestBatchEpoch)) {
        const remaining = targetCount - totalCollected;
        const windowSeconds = Math.ceil(remaining * limitInfo.intervalSeconds * 1.12);
        const segEndAll = Math.floor(rawAnchor.earliestBatchEpoch) - 1;
        const segStartAll = Math.max(1, segEndAll - windowSeconds + 1);
        const spanSec = Math.max(1, segEndAll - segStartAll + 1);
        const remainingBatches = Math.ceil(remaining / effectivePageSize);
        const desiredWorkers = anchorWorker
          ? remainingBatches >= 12
            ? 6
            : remainingBatches >= 4
            ? 4
            : remainingBatches >= 2
            ? 2
            : 1
          : 1;

        const sliceSpan = Math.ceil(spanSec / desiredWorkers);
        const slices: Array<{ segStart: number; segEnd: number }> = [];
        for (let s = 0; s < desiredWorkers; s++) {
          const segStart = segStartAll + s * sliceSpan;
          const segEnd = s === desiredWorkers - 1 ? segEndAll : Math.min(segEndAll, segStart + sliceSpan - 1);
          if (segStart <= segEnd) slices.push({ segStart, segEnd });
        }

        const extraWorkers = await Promise.all(
          slices.slice(1).map(() => createIsolatedHistorySocket(abortToken))
        );
        extraWorkers.forEach((w) => {
          if (w) workersToClose.push(w);
        });
        const pool: Array<IsoWorker | null> = [anchorWorker, ...extraWorkers.filter((w): w is IsoWorker => Boolean(w))];
        if (pool.length === 0) pool.push(null);

        const sliceResults: Array<Array<{ epochs: number[]; quotes: number[] }>> = slices.map(() => []);
        let nextSliceIdx = 0;

        await Promise.all(
          pool.map(async (initialWorker, workerIdx) => {
            let activeWorker = initialWorker;
            let requestedCount = effectivePageSize;

            while (!abortToken.aborted) {
              const myIdx = nextSliceIdx++;
              if (myIdx >= slices.length) break;
              const { segStart, segEnd } = slices[myIdx];
              const myChunks = sliceResults[myIdx];
              let curEnd = segEnd;
              let lowestAcc = Infinity;
              let prevEarliest: number | null = null;
              let stalled = 0;
              let localCount = 0;

              while (!abortToken.aborted && curEnd >= segStart && localCount < 80) {
                let batchData: any = null;
                let lastErr: any = null;
                for (let attempt = 0; attempt < 5; attempt++) {
                  if (abortToken.aborted) return;
                  if (activeWorker && activeWorker.socket.readyState !== WebSocket.OPEN) {
                    activeWorker.close();
                    activeWorker = await createIsolatedHistorySocket(abortToken);
                    if (activeWorker) workersToClose.push(activeWorker);
                  }
                  try {
                    batchData = await sendWithFallback(activeWorker, {
                      symbol: targetSymbol,
                      end: curEnd,
                      count: requestedCount,
                      start: Math.max(1, segStart - 60),
                    });
                    lastErr = null;
                    break;
                  } catch (err: any) {
                    lastErr = err;
                    const code = String(err?.code || '');
                    if (code === 'RateLimit') {
                      await new Promise((r) => setTimeout(r, 600 * (attempt + 1) + workerIdx * 100));
                    } else if (code === 'RequestTimeout') {
                      if (requestedCount > 2000) requestedCount = 2000;
                      await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
                    } else {
                      break;
                    }
                  }
                }
                if (lastErr) throw lastErr;
                const cleaned = parseAndCleanHistoryBatch(batchData, segStart, Math.min(segEnd, lowestAcc - 1));
                if (cleaned.rawCount === 0 || !Number.isFinite(cleaned.earliestBatchEpoch)) break;
                if (cleaned.epochs.length > 0) {
                  myChunks.push({ epochs: cleaned.epochs, quotes: cleaned.quotes });
                  totalCollected += cleaned.epochs.length;
                  if (cleaned.epochs[0] < lowestAcc) lowestAcc = cleaned.epochs[0];
                }
                localCount++;
                batchesCompleted++;
                reportProgress(false);
                if (cleaned.earliestBatchEpoch <= segStart) break;
                if (cleaned.epochs.length === 0 && prevEarliest !== null && cleaned.earliestBatchEpoch >= prevEarliest) {
                  stalled++;
                  if (stalled >= 2) break;
                } else {
                  stalled = 0;
                }
                prevEarliest = cleaned.earliestBatchEpoch;
                curEnd = cleaned.earliestBatchEpoch >= curEnd ? Math.floor(curEnd) - 1 : Math.floor(cleaned.earliestBatchEpoch) - 1;
              }
            }
          })
        );

        if (abortToken.aborted) return null;
        for (let s = 0; s < sliceResults.length; s++) {
          sliceArrays.push(sliceResults[s]);
        }
      }

      sliceArrays.push([{ epochs: rawAnchor.epochs, quotes: rawAnchor.quotes }]);
      let merged = mergeSliceChunksDedup(sliceArrays);

      // 3. Quick top-up backwards if market gaps left us slightly short of targetCount
      let topUpSafety = 0;
      let topUpEnd = merged.epochs.length > 0 ? merged.epochs[0] - 1 : 0;
      const topUpChunks: Array<{ epochs: number[]; quotes: number[] }> = [];
      while (!abortToken.aborted && merged.epochs.length + topUpChunks.reduce((acc, c) => acc + c.epochs.length, 0) < targetCount && topUpEnd > 0 && topUpSafety < 20) {
        const needed = targetCount - (merged.epochs.length + topUpChunks.reduce((acc, c) => acc + c.epochs.length, 0));
        const topUpStart = Math.max(1, topUpEnd - Math.ceil(needed * limitInfo.intervalSeconds * 2) - 120);
        try {
          const batchData = await sendWithFallback(anchorWorker, {
            symbol: targetSymbol,
            end: topUpEnd,
            count: Math.min(effectivePageSize, Math.max(50, needed)),
            start: topUpStart,
          });
          const cleaned = parseAndCleanHistoryBatch(batchData, 1, topUpEnd);
          if (cleaned.epochs.length === 0) break;
          topUpChunks.push({ epochs: cleaned.epochs, quotes: cleaned.quotes });
          totalCollected += cleaned.epochs.length;
          topUpEnd = cleaned.epochs[0] - 1;
          batchesCompleted++;
          topUpSafety++;
          reportProgress(false);
        } catch {
          break;
        }
      }

      if (topUpChunks.length > 0) {
        merged = mergeSliceChunksDedup([topUpChunks, [{ epochs: merged.epochs, quotes: merged.quotes }]]);
      }

      if (merged.epochs.length === 0) {
        throw new Error('Deriv returned no historical ticks.');
      }

      let epochs = merged.epochs;
      let quotes = merged.quotes;
      if (epochs.length > targetCount) {
        const sliceFrom = epochs.length - targetCount;
        epochs = epochs.slice(sliceFrom);
        quotes = quotes.slice(sliceFrom);
      }

      const elapsedSec = Math.max(0.1, (performance.now() - syncStartedAt) / 1000);
      const coveredDays = Math.max(0.01, Number(((epochs[epochs.length - 1] - epochs[0]) / 86400).toFixed(3)));
      const pack: BacktestTickPack = {
        symbol: targetSymbol,
        marketName: marketMeta?.display_name || targetSymbol,
        daysRequested: coveredDays,
        intervalSeconds: limitInfo.intervalSeconds,
        ticksPerDay: limitInfo.ticksPerDay,
        tickCount: quotes.length,
        startEpoch: epochs[0],
        endEpoch: epochs[epochs.length - 1],
        syncedAt: Date.now(),
        epochs,
        quotes,
        mode: 'count',
        requestedCount: targetCount,
        liveAddedTicks: 0,
      };

      if (saveAsActive) {
        backtestPackRef.current = pack;
        setBacktestPack(pack);
        await saveBacktestPackToStore(pack);
      } else {
        await saveSymbolBacktestPackToStore(pack);
      }
      await refreshSavedBacktestPackMetas();

      setBacktestSyncProgress({
        isSyncing: false,
        symbol: targetSymbol,
        daysRequested: coveredDays,
        batchesCompleted,
        estimatedTotalBatches: batchesCompleted,
        ticksCollected: pack.tickCount,
        estimatedTotalTicks: pack.tickCount,
        percent: 100,
        statusMessage: `Synced last ${pack.tickCount.toLocaleString()} real ticks in ${elapsedSec.toFixed(1)}s`,
        error: null,
      });

      if (!silent) {
        toast({
          title: 'Tick Pack Synchronized',
          description: `Loaded the latest ${pack.tickCount.toLocaleString()} real Deriv ticks in ${elapsedSec.toFixed(1)}s for ${pack.marketName}.`,
        });
      }

      return pack;
    } catch (err: any) {
      if (abortToken.aborted) return null;
      const errMsg = err?.message || 'Failed to load ticks';
      setBacktestSyncProgress((prev) => ({
        ...prev,
        isSyncing: false,
        statusMessage: 'Sync failed',
        error: errMsg,
      }));
      if (!silent) {
        toast({
          variant: 'destructive',
          title: 'Backtest Sync Error',
          description: errMsg,
        });
      }
      return null;
    } finally {
      workersToClose.forEach((w) => w.close());
    }
  }, [markets, createIsolatedHistorySocket, sendBacktestHistoryOnSocket, refreshSavedBacktestPackMetas]);

  const syncBacktestPackByDate = useCallback(async (dateIso: string, symbolOverride?: string, options?: BacktestSyncOptions): Promise<BacktestTickPack | null> => {
    const saveAsActive = options?.saveAsActive !== false;
    const silent = options?.silent === true;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateIso || '').trim());
    if (!match) {
      if (!silent) {
        toast({
          variant: 'destructive',
          title: 'Invalid Date',
          description: 'Please select a valid calendar date to download tick history.',
        });
      }
      return null;
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const dayStartDate = new Date(year, month - 1, day, 0, 0, 0, 0);
    const dayEndDate = new Date(year, month - 1, day, 23, 59, 59, 0);
    const dayStartEpoch = Math.floor(dayStartDate.getTime() / 1000);
    const dayEndEpoch = Math.floor(dayEndDate.getTime() / 1000);
    const now = new Date();
    const nowEpoch = Math.floor(now.getTime() / 1000);
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const isToday = dateIso === todayIso;

    if (!Number.isFinite(dayStartEpoch) || !Number.isFinite(dayEndEpoch) || dayStartEpoch > nowEpoch) {
      toast({
        variant: 'destructive',
        title: 'Future Date Selected',
        description: 'Cannot download tick history for a future date.',
      });
      return null;
    }

    const targetSymbol = symbolOverride || selectedSymbolRef.current;
    const marketMeta = markets.find((m) => m.symbol === targetSymbol);
    const limitInfo = getDerivVolatilityLimits(targetSymbol, marketMeta?.display_name);
    const windowEndEpoch = isToday ? nowEpoch : dayEndEpoch;
    const targetWindowSeconds = Math.max(60, windowEndEpoch - dayStartEpoch);
    const estimatedTotalTicks = Math.max(
      100,
      Math.round((targetWindowSeconds / 86400) * limitInfo.ticksPerDay)
    );
    const initialEstimatedBatches = Math.max(1, Math.ceil(estimatedTotalTicks / limitInfo.maxTicksPerRequest));
    const displayDate = dayStartDate.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });

    backtestAbortRef.current = { aborted: false };
    const abortToken = backtestAbortRef.current;
    const syncStartedAt = performance.now();

    setBacktestSyncProgress({
      isSyncing: true,
      symbol: targetSymbol,
      daysRequested: 1,
      batchesCompleted: 0,
      estimatedTotalBatches: initialEstimatedBatches,
      ticksCollected: 0,
      estimatedTotalTicks,
      percent: 2,
      statusMessage: `Connecting to Deriv archive for ${displayDate}...`,
      error: null,
    });

    type IsoWorker = {
      socket: WebSocket;
      sendHistory: (payload: { symbol: string; end: number | 'latest'; count: number; start?: number }) => Promise<any>;
      close: () => void;
    };

    const workersToClose: IsoWorker[] = [];
    const anchorWorker = await createIsolatedHistorySocket(abortToken);
    if (anchorWorker) workersToClose.push(anchorWorker);

    if (abortToken.aborted) {
      workersToClose.forEach((w) => w.close());
      return null;
    }

    const useFallbackPrimary = !anchorWorker && Boolean(ws.current && ws.current.readyState === WebSocket.OPEN);
    if (!anchorWorker && !useFallbackPrimary) {
      setBacktestSyncProgress((prev) => ({
        ...prev,
        isSyncing: false,
        statusMessage: 'Connection failed',
        error: 'Unable to reach Deriv WebSocket archive. Check your connection and try again.',
      }));
      if (!silent) {
        toast({
          variant: 'destructive',
          title: 'WebSocket Disconnected',
          description: 'Connect to Deriv WebSocket before syncing historical tick pack.',
        });
      }
      return null;
    }

    const sendWithFallback = async (
      worker: IsoWorker | null,
      payload: { symbol: string; end: number | 'latest'; count: number; start?: number }
    ) => {
      if (worker) return worker.sendHistory(payload);
      if (ws.current && ws.current.readyState === WebSocket.OPEN) {
        return sendBacktestHistoryOnSocket(ws.current, payload);
      }
      throw Object.assign(new Error('Deriv historical WebSocket disconnected'), { code: 'RequestTimeout' });
    };

    try {
      let effectiveEndEpoch = windowEndEpoch;
      let totalCollected = 0;
      let batchesCompleted = 0;
      let archiveLimitReached = false;
      let lowestCoveredEpoch = effectiveEndEpoch;
      let lastUiUpdateAt = 0;
      const sliceArrays: Array<Array<{ epochs: number[]; quotes: number[] }>> = [];

      const reportProgress = (force = false) => {
        const nowMs = performance.now();
        if (!force && nowMs - lastUiUpdateAt < 80) return;
        lastUiUpdateAt = nowMs;
        const elapsedSec = Math.max(0.1, (nowMs - syncStartedAt) / 1000);
        const speed = Math.round(totalCollected / elapsedSec);
        const coveredSec = Math.max(0, effectiveEndEpoch - Math.max(lowestCoveredEpoch, dayStartEpoch));
        const timePct = targetWindowSeconds > 0 ? Math.round((coveredSec / targetWindowSeconds) * 100) : 0;
        const tickPct = estimatedTotalTicks > 0 ? Math.round((totalCollected / estimatedTotalTicks) * 100) : 0;
        const pct = Math.min(98, Math.max(4, Math.max(timePct, tickPct)));
        const coveredHours = (coveredSec / 3600).toFixed(1);
        const totalHours = (targetWindowSeconds / 3600).toFixed(isToday ? 1 : 0);
        setBacktestSyncProgress({
          isSyncing: true,
          symbol: targetSymbol,
          daysRequested: 1,
          batchesCompleted,
          estimatedTotalBatches: Math.max(batchesCompleted, initialEstimatedBatches),
          ticksCollected: totalCollected,
          estimatedTotalTicks,
          percent: pct,
          statusMessage: `${displayDate} · ${totalCollected.toLocaleString()} real ticks · ${speed.toLocaleString()}/s (${coveredHours}h / ${totalHours}h)`,
          error: null,
        });
      };

      let rangeEndToSplit = windowEndEpoch;
      let tailAnchorChunks: Array<{ epochs: number[]; quotes: number[] }> = [];

      if (isToday) {
        const anchorData = await sendWithFallback(anchorWorker, {
          symbol: targetSymbol,
          end: 'latest',
          count: limitInfo.maxTicksPerRequest,
          start: Math.max(1, dayStartEpoch - 60),
        });
        batchesCompleted++;
        const rawAnchor = parseAndCleanHistoryBatch(anchorData, dayStartEpoch, dayEndEpoch);
        if (rawAnchor.epochs.length > 0) {
          effectiveEndEpoch = Math.min(dayEndEpoch, rawAnchor.latestBatchEpoch);
          tailAnchorChunks = [{ epochs: rawAnchor.epochs, quotes: rawAnchor.quotes }];
          totalCollected += rawAnchor.epochs.length;
          lowestCoveredEpoch = rawAnchor.epochs[0];
          rangeEndToSplit = rawAnchor.epochs[0] - 1;
          reportProgress(true);
        }
      }

      if (rangeEndToSplit >= dayStartEpoch) {
        const spanSec = rangeEndToSplit - dayStartEpoch + 1;
        const estBatches = Math.ceil((spanSec / limitInfo.intervalSeconds) / limitInfo.maxTicksPerRequest);
        const sliceCount = anchorWorker
          ? estBatches >= 10
            ? 6
            : estBatches >= 4
            ? 4
            : estBatches >= 2
            ? 2
            : 1
          : 1;

        const sliceSpan = Math.ceil(spanSec / sliceCount);
        const slices: Array<{ segStart: number; segEnd: number }> = [];
        for (let s = 0; s < sliceCount; s++) {
          const segStart = dayStartEpoch + s * sliceSpan;
          const segEnd = s === sliceCount - 1 ? rangeEndToSplit : Math.min(rangeEndToSplit, segStart + sliceSpan - 1);
          if (segStart <= segEnd) slices.push({ segStart, segEnd });
        }

        const extraWorkers = await Promise.all(
          slices.slice(1).map(() => createIsolatedHistorySocket(abortToken))
        );
        extraWorkers.forEach((w) => {
          if (w) workersToClose.push(w);
        });
        const pool: Array<IsoWorker | null> = [anchorWorker, ...extraWorkers.filter((w): w is IsoWorker => Boolean(w))];
        if (pool.length === 0) pool.push(null);

        const sliceResults: Array<Array<{ epochs: number[]; quotes: number[] }>> = slices.map(() => []);
        let nextSliceIdx = 0;

        await Promise.all(
          pool.map(async (initialWorker, workerIdx) => {
            let activeWorker = initialWorker;
            let requestedCount = limitInfo.maxTicksPerRequest;

            while (!abortToken.aborted) {
              const myIdx = nextSliceIdx++;
              if (myIdx >= slices.length) break;
              const { segStart, segEnd } = slices[myIdx];
              const myChunks = sliceResults[myIdx];
              let curEnd = segEnd;
              let lowestAcc = Infinity;
              let prevEarliest: number | null = null;
              let stalled = 0;
              let localCount = 0;

              while (!abortToken.aborted && curEnd >= segStart && localCount < 100) {
                let batchData: any = null;
                let lastErr: any = null;
                for (let attempt = 0; attempt < 6; attempt++) {
                  if (abortToken.aborted) return;
                  if (activeWorker && activeWorker.socket.readyState !== WebSocket.OPEN) {
                    activeWorker.close();
                    activeWorker = await createIsolatedHistorySocket(abortToken);
                    if (activeWorker) workersToClose.push(activeWorker);
                  }
                  try {
                    batchData = await sendWithFallback(activeWorker, {
                      symbol: targetSymbol,
                      end: curEnd,
                      count: requestedCount,
                      start: Math.max(1, segStart - 60),
                    });
                    lastErr = null;
                    break;
                  } catch (err: any) {
                    lastErr = err;
                    const code = String(err?.code || '');
                    const msg = String(err?.message || '').toLowerCase();
                    if (code === 'InputValidationFailed' || code === 'WrongResponse' || msg.includes('count') || msg.includes('limit')) {
                      if (requestedCount > 2000) requestedCount = 2000;
                      else if (requestedCount > 1000) requestedCount = 1000;
                      else break;
                      await new Promise((r) => setTimeout(r, 150));
                    } else if (code === 'RateLimit') {
                      await new Promise((r) => setTimeout(r, 600 * (attempt + 1) + workerIdx * 100));
                    } else if (code === 'RequestTimeout') {
                      if (requestedCount > 2000) requestedCount = 2000;
                      await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
                    } else {
                      break;
                    }
                  }
                }
                if (lastErr) throw lastErr;
                const cleaned = parseAndCleanHistoryBatch(batchData, segStart, Math.min(segEnd, lowestAcc - 1));
                if (cleaned.rawCount === 0 || !Number.isFinite(cleaned.earliestBatchEpoch)) {
                  archiveLimitReached = true;
                  break;
                }
                if (cleaned.epochs.length > 0) {
                  myChunks.push({ epochs: cleaned.epochs, quotes: cleaned.quotes });
                  totalCollected += cleaned.epochs.length;
                  if (cleaned.epochs[0] < lowestAcc) lowestAcc = cleaned.epochs[0];
                  if (cleaned.epochs[0] < lowestCoveredEpoch) lowestCoveredEpoch = cleaned.epochs[0];
                }
                localCount++;
                batchesCompleted++;
                reportProgress(false);
                if (cleaned.earliestBatchEpoch <= segStart) break;
                if (cleaned.epochs.length === 0 && prevEarliest !== null && cleaned.earliestBatchEpoch >= prevEarliest) {
                  stalled++;
                  if (stalled >= 2) {
                    archiveLimitReached = true;
                    break;
                  }
                } else {
                  stalled = 0;
                }
                prevEarliest = cleaned.earliestBatchEpoch;
                curEnd = cleaned.earliestBatchEpoch >= curEnd ? Math.floor(curEnd) - 1 : Math.floor(cleaned.earliestBatchEpoch) - 1;
              }
            }
          })
        );

        if (abortToken.aborted) return null;
        for (let s = 0; s < sliceResults.length; s++) {
          sliceArrays.push(sliceResults[s]);
        }
      }

      if (tailAnchorChunks.length > 0) {
        sliceArrays.push(tailAnchorChunks);
      }

      const merged = mergeSliceChunksDedup(sliceArrays);
      if (merged.epochs.length === 0) {
        throw new Error(`Deriv returned no historical ticks for ${displayDate}. That date may be outside Deriv's archive retention for ${targetSymbol}.`);
      }

      const elapsedSec = Math.max(0.1, (performance.now() - syncStartedAt) / 1000);
      const finalCoveredSeconds = merged.epochs[merged.epochs.length - 1] - merged.epochs[0];
      const finalCoveredHours = (finalCoveredSeconds / 3600).toFixed(1);
      const coveredDays = Math.max(0.01, Number((finalCoveredSeconds / 86400).toFixed(3)));
      const hitArchiveCeiling =
        archiveLimitReached && !isToday && finalCoveredSeconds < targetWindowSeconds * 0.9;

      const pack: BacktestTickPack = {
        symbol: targetSymbol,
        marketName: marketMeta?.display_name || targetSymbol,
        daysRequested: coveredDays,
        intervalSeconds: limitInfo.intervalSeconds,
        ticksPerDay: limitInfo.ticksPerDay,
        tickCount: merged.quotes.length,
        startEpoch: merged.epochs[0],
        endEpoch: merged.epochs[merged.epochs.length - 1],
        syncedAt: Date.now(),
        epochs: merged.epochs,
        quotes: merged.quotes,
        mode: 'date',
        requestedDate: dateIso,
        liveAddedTicks: 0,
      };

      if (saveAsActive) {
        backtestPackRef.current = pack;
        setBacktestPack(pack);
        await saveBacktestPackToStore(pack);
      } else {
        await saveSymbolBacktestPackToStore(pack);
      }
      await refreshSavedBacktestPackMetas();

      setBacktestSyncProgress({
        isSyncing: false,
        symbol: targetSymbol,
        daysRequested: coveredDays,
        batchesCompleted,
        estimatedTotalBatches: batchesCompleted,
        ticksCollected: pack.tickCount,
        estimatedTotalTicks: pack.tickCount,
        percent: 100,
        statusMessage: hitArchiveCeiling
          ? `Synced ${displayDate}: ${pack.tickCount.toLocaleString()} real ticks in ${elapsedSec.toFixed(1)}s (${finalCoveredHours}h — partial archive)`
          : `Synced ${displayDate}: ${pack.tickCount.toLocaleString()} real ticks in ${elapsedSec.toFixed(1)}s (${finalCoveredHours}h)`,
        error: null,
      });

      if (!silent) {
        toast({
          title: hitArchiveCeiling ? `${displayDate} Synced (Partial Archive)` : `${displayDate} Tick Pack Synced`,
          description: hitArchiveCeiling
            ? `Deriv returned ${pack.tickCount.toLocaleString()} real ticks (${finalCoveredHours}h) in ${elapsedSec.toFixed(1)}s for ${displayDate} on ${pack.marketName}. All available history was saved.`
            : `Collected ${pack.tickCount.toLocaleString()} real Deriv ticks for ${displayDate} (${finalCoveredHours}h) in ${elapsedSec.toFixed(1)}s on ${pack.marketName}.`,
        });
      }

      return pack;
    } catch (err: any) {
      if (abortToken.aborted) return null;
      const errMsg = err?.message || `Failed to load ticks for ${displayDate}`;
      setBacktestSyncProgress((prev) => ({
        ...prev,
        isSyncing: false,
        statusMessage: 'Sync failed',
        error: errMsg,
      }));
      if (!silent) {
        toast({
          variant: 'destructive',
          title: 'Backtest Sync Error',
          description: errMsg,
        });
      }
      return null;
    } finally {
      workersToClose.forEach((w) => w.close());
    }
  }, [markets, createIsolatedHistorySocket, sendBacktestHistoryOnSocket, refreshSavedBacktestPackMetas]);

  const syncMultipleBacktestPacks = useCallback(async ({
    symbols,
    mode,
    days = 1,
    count = 1000,
    dateIso = '',
    onMarketProgress,
  }: {
    symbols: string[];
    mode: 'days' | 'count' | 'date';
    days?: number;
    count?: number;
    dateIso?: string;
    onMarketProgress?: (info: {
      index: number;
      total: number;
      symbol: string;
      status: 'downloading' | 'done' | 'error';
      tickCount?: number;
      error?: string;
    }) => void;
  }): Promise<BacktestTickPack[]> => {
    const uniqueSymbols = Array.from(new Set(symbols.map((s) => s.trim()).filter(Boolean)));
    const results: BacktestTickPack[] = [];
    for (let i = 0; i < uniqueSymbols.length; i++) {
      const symbol = uniqueSymbols[i];
      if (i > 0 && backtestAbortRef.current.aborted) {
        break;
      }
      onMarketProgress?.({ index: i, total: uniqueSymbols.length, symbol, status: 'downloading' });
      try {
        let pack: BacktestTickPack | null = null;
        const opts: BacktestSyncOptions = { saveAsActive: false, silent: true };
        if (mode === 'days') {
          pack = await syncBacktestPack(days, symbol, opts);
        } else if (mode === 'count') {
          pack = await syncBacktestPackByCount(count, symbol, opts);
        } else {
          pack = await syncBacktestPackByDate(dateIso, symbol, opts);
        }
        if (backtestAbortRef.current.aborted && !pack) {
          break;
        }
        if (pack) {
          results.push(pack);
          onMarketProgress?.({
            index: i,
            total: uniqueSymbols.length,
            symbol,
            status: 'done',
            tickCount: pack.tickCount,
          });
        } else {
          onMarketProgress?.({
            index: i,
            total: uniqueSymbols.length,
            symbol,
            status: 'error',
            error: 'No ticks returned from Deriv archive',
          });
        }
      } catch (err: any) {
        onMarketProgress?.({
          index: i,
          total: uniqueSymbols.length,
          symbol,
          status: 'error',
          error: err?.message || 'Download failed',
        });
      }
    }
    if (results.length > 0 && !backtestPackRef.current) {
      const first = results[0];
      backtestPackRef.current = first;
      setBacktestPack(first);
      await saveBacktestPackToStore(first).catch(() => {});
    }
    await refreshSavedBacktestPackMetas();
    return results;
  }, [syncBacktestPack, syncBacktestPackByCount, syncBacktestPackByDate, refreshSavedBacktestPackMetas]);

  // Dedicated v3 live tick stream for Backtest "Add to Live Stream" when primary socket isn't streaming that symbol
  const backtestPackSymbol = backtestPack?.symbol || null;
  useEffect(() => {
    const needsDedicatedLiveStream =
      backtestAppendLive &&
      Boolean(backtestPackSymbol) &&
      (!isConnected || selectedSymbol !== backtestPackSymbol);

    if (!needsDedicatedLiveStream || !backtestPackSymbol) {
      if (backtestLiveStreamWsRef.current) {
        try { backtestLiveStreamWsRef.current.close(); } catch {}
        backtestLiveStreamWsRef.current = null;
      }
      return;
    }

    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let activeSock: WebSocket | null = null;

    const connect = () => {
      if (cancelled) return;
      const sock = new WebSocket('wss://ws.derivws.com/websockets/v3?app_id=74546');
      activeSock = sock;
      backtestLiveStreamWsRef.current = sock;

      sock.onopen = () => {
        if (cancelled) {
          try { sock.close(); } catch {}
          return;
        }
        try {
          sock.send(JSON.stringify({ ticks: backtestPackSymbol, subscribe: 1 }));
        } catch {}
      };

      sock.onmessage = (msg) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(msg.data);
          if (data?.msg_type === 'tick' && data.tick?.symbol === backtestPackSymbol) {
            appendLiveTickToBacktestPack(
              backtestPackSymbol,
              Number(data.tick.epoch),
              Number(data.tick.quote)
            );
          }
        } catch {}
      };

      sock.onclose = () => {
        if (backtestLiveStreamWsRef.current === sock) {
          backtestLiveStreamWsRef.current = null;
        }
        if (!cancelled) {
          reconnectTimer = setTimeout(connect, 2500);
        }
      };

      sock.onerror = () => {
        try { sock.close(); } catch {}
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (activeSock) {
        try { activeSock.close(); } catch {}
      }
      if (backtestLiveStreamWsRef.current === activeSock) {
        backtestLiveStreamWsRef.current = null;
      }
    };
  }, [backtestAppendLive, backtestPackSymbol, isConnected, selectedSymbol, appendLiveTickToBacktestPack]);

  useEffect(() => {
    if (!isMonitoringDex || activeRobotId !== 'calculation_dex') return;
    const priceBuffer = currentTicks.slice(0, parseInt(strategyParams.dexTickCount || '1000')).map(t => t.quote).reverse();
    if (priceBuffer.length > 0) {
      processHistoricalData(priceBuffer);
    }
  }, [currentTicks.length > 0 ? currentTicks[0].epoch : null, isMonitoringDex, activeRobotId, strategyParams.dexTickCount, strategyParams.dexAnalysisMode, strategyParams.dexBarrier, strategyParams.dexPatternMinLen, strategyParams.dexPatternMaxLen, processHistoricalData]);

  const placeTrade = useCallback(async (params: { type: string; barrier?: number; symbol?: string }, tickOverride?: Tick) => {
    if (isSessionResettingRef.current) return null;
    const targetSymbol = params.symbol || selectedSymbol;
    const baseStake = parseFloat(executionSettings.stake);
    if (!Number.isFinite(baseStake) || baseStake <= 0) return null;
    let stake = baseStake;

    // Virtual execution logic for Virtual Hook or Virtual Shifts (all strategies; refs prevent stale closure flips)
    const useVirtualHook = settingsRef.current.isLossHookEnabled && !isHuntingInRealRef.current;
    const useVirtualShift =
      !settingsRef.current.isLossHookEnabled &&
      settingsRef.current.isVirtualShiftsEnabled &&
      isVirtualShiftedRef.current;
    const useVirtual = useVirtualHook || useVirtualShift;

    const payoutRatio = resolveContractYieldForSymbol(targetSymbol, params.type, params.barrier);
    const activeMtgLevel = currentMartingaleLevelRef.current;

    if (!useVirtual && settingsRef.current.isRatioRecoveryEnabled) {
      stake = getRatioRecoveryNextStake(ratioRecoveryStateRef.current, baseStake, payoutRatio);
    } else if (!useVirtual && activeMtgLevel > 0) {
      if (settingsRef.current.isAutoMartingaleEnabled) {
        stake = getAutoMartingaleNextStake(historyRef.current, activeMtgLevel, baseStake, payoutRatio);
      } else {
        stake = baseStake * Math.pow(parseFloat(executionSettings.martingale), activeMtgLevel);
      }
    } else if (!useVirtual && settingsRef.current.isAddUpEnabled && addUpStepRef.current > 0 && addUpStakeRef.current > 0) {
      stake = addUpStakeRef.current;
    }

    // Maximum Stake limit enforcement before placing a real/demo trade
    const activeMaxMode: 'consecutive' | 'stake' =
      settingsRef.current.maxLimitMode === 'stake' ? 'stake' : 'consecutive';
    const parsedMaxStake = parseFloat(settingsRef.current.maxStakeLimit || '0');
    if (
      !useVirtual &&
      activeMaxMode === 'stake' &&
      Number.isFinite(parsedMaxStake) &&
      parsedMaxStake > 0 &&
      stake > parsedMaxStake &&
      stake > baseStake
    ) {
      // Fresh-cycle reset: clears active recovery/hunter/virtual state while keeping history, balance, PnL, and stats intact
      isHunterActiveRef.current = false;
      setIsHunterActive(false);
      isLastTradeHunterRef.current = false;
      dexHunterCountRef.current = 0;
      setDexHunterCount(0);
      lastHunterTradeRef.current = null;
      lastHunterMatchTargetsRef.current = [];
      const freshRatio = { ...DEFAULT_RATIO_RECOVERY_STATE };
      ratioRecoveryStateRef.current = freshRatio;
      setRatioRecoveryState(freshRatio);
      consecutiveRealLossesRef.current = 0;
      setConsecutiveRealLosses(0);
      isVirtualShiftedRef.current = false;
      setIsVirtualShifted(false);
      isHuntingInRealRef.current = false;
      setIsHuntingInReal(false);
      consecutiveVirtualLossesRef.current = 0;
      setConsecutiveVirtualLosses(0);
      currentMartingaleLevelRef.current = 0;
      setCurrentMartingaleLevel(0);
      addUpStepRef.current = 0;
      addUpStakeRef.current = 0;
      setAddUpStep(0);

      if (settingsRef.current.maxMartingaleAction === 'stop') {
        activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
        activeTradeControllersRef.current.clear();
        isMonitoringRef.current = false;
        isMonitoringDexRef.current = false;
        setIsMonitoring(false);
        setIsMonitoringDex(false);
        pendingTradesRef.current = [];
        setIsAutoTrading(false);
        setTerminalMessage({
          type: 'sl',
          title: 'MAXIMUM STAKE REACHED',
          description: `Next stake ($${stake.toFixed(2)}) exceeded Maximum Stake ($${parsedMaxStake.toFixed(2)}). Bot execution has been stopped.`,
        });
        return null;
      }

      const prevStakeDisplay = stake.toFixed(2);
      stake = baseStake;
      toast({
        title: 'Maximum Stake Reset — Fresh Cycle',
        description: `Next stake ($${prevStakeDisplay}) exceeded $${parsedMaxStake.toFixed(2)}. Stake and recovery reset to $${baseStake.toFixed(2)}; history and stats kept intact.`,
      });
    }

    if (useVirtual) {
      const virtualItem: TradeHistoryItem = {
        id: `virtual-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
        symbol: targetSymbol,
        type: params.type,
        contract_type: `DIGIT${params.type.toUpperCase()}`,
        stake: baseStake,
        status: 'open',
        timestamp: Date.now(),
        entry_epoch: tickOverride?.epoch ?? (magicMultiTicksRef.current[targetSymbol]?.[0]?.epoch ?? latestTickRef.current?.epoch ?? Date.now() / 1000),
        entry_tick: tickOverride?.quote ?? (magicMultiTicksRef.current[targetSymbol]?.[0]?.quote ?? latestTickRef.current?.quote ?? currentTicks[0]?.quote ?? 0),
        barrier: params.barrier,
        martingale_level: 0,
        is_virtual_trade: true
      };
      historyRef.current = [virtualItem, ...historyRef.current];
      setHistory(prev => [virtualItem, ...prev]);
      return virtualItem;
    }

    const account = authState.accounts[authState.activeAccountIndex];
    if (!account || isUnloadingRef.current || !isConnectedRef.current) return null;

    const buyStartedWsSeq = wsBalanceSeqRef.current;
    const preTradeBalanceSnapshot = balanceRef.current || 0;

    const contractTypeUpper = `DIGIT${params.type.toUpperCase()}`;
    const tradeCurrency = authState.currency || account.currency || 'USD';
    const tradeStakeFixed = stake.toFixed(2);

    const executeDirectDerivTrade = async (sessionToken: string) => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      activeTradeControllersRef.current.add(controller);
      try {
        const tradeRes = await executeDerivTrade(
          {
            account_id: account.account_id,
            is_virtual: account.is_virtual,
            contract_type: contractTypeUpper,
            symbol: targetSymbol,
            stake: tradeStakeFixed,
            barrier: params.barrier,
            currency: tradeCurrency,
            duration: 1,
            duration_unit: 't',
          },
          sessionToken,
          controller.signal
        );

        if (!tradeRes.ok || !tradeRes.data) {
          return {
            ok: false,
            status: tradeRes.status,
            error: tradeRes.error || 'Trade execution failed',
          };
        }

        const tx = tradeRes.data;
        const buyPriceNum = Number(tx.buy_price) > 0 ? Number(tx.buy_price) : parseFloat(tradeStakeFixed);
        const txPayoutNum = Number(tx.payout);
        const derivedRatio =
          Number.isFinite(txPayoutNum) && txPayoutNum > buyPriceNum && buyPriceNum > 0
            ? Math.round((((txPayoutNum - buyPriceNum) / buyPriceNum) + Number.EPSILON) * 10000) / 10000
            : null;
        if (derivedRatio !== null) {
          syncChecklistToBackend({
            symbol: targetSymbol,
            contractType: contractTypeUpper,
            barrier: params.barrier,
            stake: buyPriceNum,
            totalPayout: txPayoutNum,
            contractId: tx.contract_id,
            source: 'deriv_contract',
          });
        }
        return {
          ok: true,
          status: 200,
          data: {
            contract_id: tx.contract_id,
            transaction_id: tx.transaction_id,
            buy_price: tx.buy_price,
            ...(Number.isFinite(txPayoutNum) && txPayoutNum > 0 ? { payout: txPayoutNum } : {}),
            ...(derivedRatio !== null ? { checklist_payout_ratio: derivedRatio } : {}),
          },
        };
      } finally {
        clearTimeout(timeoutId);
        activeTradeControllersRef.current.delete(controller);
      }
    };

    try {
      const sessionToken = getSessionToken();
      if (!sessionToken) {
        patRef.current = null;
        sessionStorage.removeItem('deriv_pat_session');
        localStorage.removeItem('deriv_token');
        localStorage.removeItem('deriv_auth');
        setIsMonitoring(false);
        setIsMonitoringDex(false);
        setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
        setIsConnected(false);
        toast({ variant: "destructive", title: "Session Expired", description: "Please authorize your Deriv token again." });
        return null;
      }

      let result: any = null;
      let networkError: any = null;
      const retryDelays = [450, 1100];

      for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
        try {
          result = await executeDirectDerivTrade(sessionToken);
          if (result.ok || result.status === 401 || (result.status >= 400 && result.status < 500)) {
            break;
          }
        } catch (attemptErr: any) {
          if (isUnloadingRef.current || attemptErr?.name === 'AbortError') {
            return null;
          }
          networkError = attemptErr;
        }
        if (attempt < retryDelays.length && !isUnloadingRef.current) {
          await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
          if (isUnloadingRef.current) return null;
        }
      }

      if (result?.status === 401) {
        patRef.current = null;
        sessionStorage.removeItem('deriv_pat_session');
        localStorage.removeItem('deriv_token');
        localStorage.removeItem('deriv_auth');
        setIsMonitoring(false);
        setIsMonitoringDex(false);
        setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
        setIsConnected(false);
        toast({ variant: "destructive", title: "Session Expired", description: "Please authorize your Deriv token again." });
        return null;
      }

      if (!result) {
        result = {
          ok: false,
          error: networkError?.message || 'Empty broker response. Please retry.',
        };
      }

      if (result.ok && result.data) {
        const cid = result.data.contract_id;
        const actualBuyPrice = Number(result.data.buy_price);
        const actualStake = Number.isFinite(actualBuyPrice) && actualBuyPrice > 0
          ? Math.round((actualBuyPrice + Number.EPSILON) * 100) / 100
          : Math.round((stake + Number.EPSILON) * 100) / 100;
        const contractType = contractTypeUpper;
        const tradeId = `trade-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
        const backendRatio = Number(result.data.checklist_payout_ratio);
        const resolvedPayoutRatio =
          Number.isFinite(backendRatio) && backendRatio > 0.01 ? backendRatio : payoutRatio;

        if (!isContractPayoutFixed(targetSymbol, contractType, params.barrier) && Number.isFinite(backendRatio) && backendRatio > 0.01) {
          const txPayout = Number(result.data.payout);
          const expectedNet = Math.round(actualStake * backendRatio * 100) / 100;
          const totalPayout = Number.isFinite(txPayout) && txPayout > actualStake ? txPayout : actualStake + expectedNet;
          upsertPayoutChecklistEntry({
            symbol: targetSymbol,
            contractType,
            barrier: params.barrier,
            stake: actualStake,
            settlementProfit: expectedNet,
            settlementPayout: totalPayout,
            payoutRatio: backendRatio,
            source: 'deriv_contract',
            lastContractId: cid,
            settlementSynced: true,
          });
        }

        const payoutFixedNow = isContractPayoutFixed(targetSymbol, contractType, params.barrier);

        if (cid !== undefined && cid !== null) {
          const cidStr = String(cid);
          pendingContractMetaRef.current[cidStr] = {
            tradeId,
            symbol: targetSymbol,
            type: params.type,
            contractType,
            barrier: params.barrier,
            stake: actualStake,
            preTradeBalance: preTradeBalanceSnapshot,
            placedAt: Date.now(),
          };
        }

        // Immediately reflect the opened stake in balance if Deriv's WS balance push hasn't arrived yet
        if (wsBalanceSeqRef.current === buyStartedWsSeq) {
          applySyncedBalance(Math.max(0, (balanceRef.current || 0) - actualStake));
        }

        if (cid !== undefined && cid !== null) {
          const cidStr = String(cid);
          // Only check Deriv contract settlement during the first 1-2 calibration trades
          if (!payoutFixedNow && ws.current && ws.current.readyState === WebSocket.OPEN) {
            try {
              ws.current.send(JSON.stringify({
                proposal_open_contract: 1,
                contract_id: /^\d+$/.test(cidStr) ? Number(cidStr) : cidStr,
                subscribe: 1,
              }));
            } catch (pocErr) {
              console.warn('Deriv proposal_open_contract subscribe failed:', pocErr);
            }
          }
        }

        const newItem: TradeHistoryItem = {
          id: tradeId,
          symbol: targetSymbol,
          type: params.type,
          contract_type: contractType,
          stake: actualStake,
          status: 'open',
          timestamp: Date.now(),
          entry_epoch: tickOverride?.epoch ?? (magicMultiTicksRef.current[targetSymbol]?.[0]?.epoch ?? latestTickRef.current?.epoch ?? Date.now() / 1000),
          entry_tick: tickOverride?.quote ?? (magicMultiTicksRef.current[targetSymbol]?.[0]?.quote ?? latestTickRef.current?.quote ?? currentTicks[0]?.quote ?? 0),
          barrier: params.barrier,
          martingale_level: activeMtgLevel,
          dynamic_payout: Number((actualStake * (1 + resolvedPayoutRatio)).toFixed(4)),
          contract_id: cid,
          payoutRatioUsed: resolvedPayoutRatio,
        };
        historyRef.current = [newItem, ...historyRef.current];
        setHistory(prev => [newItem, ...prev]);
        return newItem;
      } else {
        throw new Error(result.error || 'Execution Denied');
      }
    } catch (err: any) {
      if (isUnloadingRef.current || err?.name === 'AbortError') {
        return null;
      }
      console.error('Deriv placeTrade error:', err);
      const description = err?.message === 'Failed to fetch'
        ? 'Network request failed while placing trade. Check your connection or refresh.'
        : (err?.message || 'Trade execution failed');
      toast({ variant: "destructive", title: "Execution Fault", description });
      return null;
    }
  }, [executionSettings.stake, executionSettings.martingale, executionSettings.isAutoMartingaleEnabled, currentMartingaleLevel, authState.accounts, authState.activeAccountIndex, authState.currency, selectedSymbol, currentTicks, isHuntingInReal, isVirtualShifted, getSessionToken, getContractYield, isContractPayoutFixed, upsertPayoutChecklistEntry, syncChecklistToBackend, applySyncedBalance]);

  useEffect(() => {
    placeTradeRef.current = placeTrade;
  }, [placeTrade]);

  useEffect(() => {
    if (!isMonitoringDex) {
      lastDexEpochRef.current = null;
      return;
    }
    if (!isConnected || !historicalAnalysis || historicalAnalysis.discoveredPatterns.length === 0 || isAutoTrading || pendingTradesRef.current.length > 0) return;

    const latestTick = currentTicks[0];
    if (!latestTick) return;
    const tickKey = latestTick.id || latestTick.epoch;
    if (lastDexEpochRef.current === tickKey) return;

    const mode = strategyParams.dexAnalysisMode;
    const parsedBarrier = parseInt(strategyParams.dexBarrier ?? '4', 10);
    const barrier = Number.isNaN(parsedBarrier) ? 4 : Math.max(0, Math.min(8, parsedBarrier));

    const resolvePatternTrade = (pattern: DiscoveredPattern): { type: string; barrier?: number } => {
      const outcome = pattern.bestOutcome;
      if (outcome === 'EVEN') return { type: 'even' };
      if (outcome === 'ODD') return { type: 'odd' };
      if (outcome.includes('OVER')) {
        return { type: 'over', barrier: parseInt(outcome.split(' ')[1], 10) };
      }
      if (outcome.includes('UNDER')) {
        return { type: 'under', barrier: parseInt(outcome.split(' ')[1], 10) };
      }
      return { type: 'even' };
    };

    const useVirtualHook = settingsRef.current.isLossHookEnabled && !isHuntingInRealRef.current;
    const useVirtualShift =
      !settingsRef.current.isLossHookEnabled &&
      settingsRef.current.isVirtualShiftsEnabled &&
      isVirtualShiftedRef.current;
    const nextTradeIsVirtual = useVirtualHook || useVirtualShift;
    const hunterKickstarted =
      isHunterEnabled && isHunterActiveRef.current && (!nextTradeIsVirtual || useVirtualHook);
    let tradeToExecute: { type: string; barrier?: number } | null = null;

    if (hunterKickstarted) {
      tradeToExecute = lastHunterTradeRef.current;
    } else {
      const primaryPattern = historicalAnalysis.discoveredPatterns[0];
      if (primaryPattern) {
        const len = primaryPattern.sequence.length;
        if (len > 0 && currentTicks.length >= len) {
          const samples = currentTicks.slice(0, len).reverse();
          const currentSeq = samples.map(t => {
            const d = getDigit(t.quote, selectedSymbol);
            if (mode === 'even_odd') return d % 2 === 0 ? 'E' : 'O';
            return d > barrier ? 'H' : 'L';
          }).join('');

          if (currentSeq === primaryPattern.sequence) {
            tradeToExecute = resolvePatternTrade(primaryPattern);
          }
        }
      }
    }

    if (tradeToExecute) {
      if ((!nextTradeIsVirtual || useVirtualHook) && !isHunterActiveRef.current) {
        lastHunterTradeRef.current = tradeToExecute;
      }
      isLastTradeHunterRef.current = hunterKickstarted;
      lastDexEpochRef.current = tickKey;
      setIsAutoTrading(true);
      placeTrade(tradeToExecute).then(t => {
        if (t) pendingTradesRef.current = [t];
        else setIsAutoTrading(false);
      }).catch(err => {
        console.error('Calculation Dex auto-trade error:', err);
        setIsAutoTrading(false);
      });
    }
  }, [currentTicks, isConnected, isMonitoringDex, isHunterEnabled, isHunterActive, historicalAnalysis, isAutoTrading, strategyParams.dexAnalysisMode, strategyParams.dexBarrier, selectedSymbol, placeTrade]);

  const login = async (pat: string, mode: 'pat' | 'api', remember: boolean = false) => {
    setIsAuthorizing(true);
    try {
      const accountRes = await fetchDerivAccounts(pat);
      const data = {
        ok: accountRes.ok,
        accounts: accountRes.data || [],
        error: accountRes.error,
      };
      if (data.ok && data.accounts.length > 0) {
        patRef.current = pat;
        sessionStorage.setItem('deriv_pat_session', pat);
        localStorage.setItem('deriv_token', pat);

        let targetIndex = 0;
        if (sessionProtocol.isSaveSettingsEnabled) {
          try {
            const rawPrefs = localStorage.getItem(SAVED_PREFERENCES_KEY);
            if (rawPrefs) {
              const prefs = JSON.parse(rawPrefs);
              if (prefs.activeAccountId) {
                const matchedIdx = data.accounts.findIndex((a: any) => a.account_id === prefs.activeAccountId);
                if (matchedIdx >= 0) targetIndex = matchedIdx;
              } else if (typeof prefs.isVirtual === 'boolean') {
                const matchedIdx = data.accounts.findIndex((a: any) => Boolean(a.is_virtual) === prefs.isVirtual);
                if (matchedIdx >= 0) targetIndex = matchedIdx;
              }
            }
          } catch (prefErr) {
            console.error('Failed to read saved account preference on login:', prefErr);
          }
        }

        const primaryAccount = data.accounts[targetIndex] || data.accounts[0];
        const resolvedIndex = data.accounts.indexOf(primaryAccount);
        const newAuthState = {
          ...authState,
          isLoggedIn: true,
          accounts: data.accounts,
          activeAccountIndex: resolvedIndex >= 0 ? resolvedIndex : 0,
          isVirtual: primaryAccount.is_virtual,
          balance: primaryAccount.balance,
          currency: primaryAccount.currency,
          email: primaryAccount.email,
          mode
        };
        setAuthState(newAuthState);
        localStorage.setItem('deriv_auth', JSON.stringify(newAuthState));

        if (remember) {
          const existing = savedTokens.find(t => t.token === pat);
          if (!existing) {
            setSavedTokens(prev => {
              const next = [...prev, { label: data.accounts[0].email || pat.slice(0, 8), token: pat, mode }];
              localStorage.setItem('deriv_saved_tokens', JSON.stringify(next));
              return next;
            });
          }
        }

        connect(primaryAccount.account_id);
      } else {
        throw new Error(data.error || 'Identity Sync Failed');
      }
    } catch (err: any) {
      console.error('Deriv login error:', err);
      toast({ variant: "destructive", title: "Login Fault", description: err.message });
      setIsAuthorizing(false);
    }
  };

  const logout = useCallback(() => {
    isUnloadingRef.current = true;
    isIntentionalCloseRef.current = true;
    sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
    activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
    activeTradeControllersRef.current.clear();
    patRef.current = null;
    sessionStorage.removeItem('deriv_pat_session');
    localStorage.removeItem('deriv_token');
    localStorage.clear();
    window.location.reload();
  }, []);

  const magicSignal = useMemo(() => {
    const result = analyzeMagicBox({
      ticks: currentTicks,
      symbol: selectedSymbol,
      strategyType,
      tickSample: executionSettings.tickSample,
      overBarrier: strategyParams.overBarrier,
      underBarrier: strategyParams.underBarrier,
      minAccuracy: strategyParams.magicMinAccuracy,
      includeBacktest: false,
    });
    if (!result?.signal) return null;
    return {
      type: result.signal.type,
      text: result.signal.text,
      confidence: result.signal.confidence,
      barrier: result.signal.barrier,
    };
  }, [
    currentTicks,
    strategyType,
    strategyParams.overBarrier,
    strategyParams.underBarrier,
    strategyParams.magicMinAccuracy,
    executionSettings.tickSample,
    selectedSymbol,
  ]);

  const matchedDigits = useMemo(() => {
    const samplesCount = Math.max(1, parseInt(executionSettings.tickSample || '30', 10) || 30);
    if (currentTicks.length < samplesCount) return [];
    const stream = currentTicks.slice(0, samplesCount);
    const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 };
    stream.forEach((tick) => {
      const d = getDigit(tick.quote, selectedSymbol);
      if (!Number.isNaN(d) && d >= 0 && d <= 9) counts[d]++;
    });
    return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => counts[d] === 0);
  }, [currentTicks, selectedSymbol, executionSettings.tickSample]);

  const aiGaps = useMemo(() => {
    const samplesCount = Math.max(1, parseInt(executionSettings.tickSample || '20', 10) || 20);
    if (currentTicks.length < samplesCount) return { over: [] as number[], under: [] as number[] };
    const stream = currentTicks.slice(0, samplesCount);
    const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 };
    stream.forEach((tick) => {
      const d = getDigit(tick.quote, selectedSymbol);
      if (!Number.isNaN(d) && d >= 0 && d <= 9) counts[d]++;
    });

    if (strategyParams.aiScannerMode === 'even_odd') {
      return {
        over: [0, 2, 4, 6, 8].filter((d) => counts[d] === 0),
        under: [1, 3, 5, 7, 9].filter((d) => counts[d] === 0),
      };
    }

    const overB = parseInt(strategyParams.overBarrier || '4', 10);
    const underB = parseInt(strategyParams.underBarrier || '5', 10);
    return {
      over: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => d > overB && counts[d] === 0),
      under: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => d < underB && counts[d] === 0),
    };
  }, [currentTicks, selectedSymbol, executionSettings.tickSample, strategyParams.aiScannerMode, strategyParams.overBarrier, strategyParams.underBarrier]);

  useEffect(() => {
    let isMounted = true;

    const initSession = async () => {
      try {
        const savedAuth = localStorage.getItem('deriv_auth');
        const savedProtocol = localStorage.getItem('deriv_protocol');
        const tokens = localStorage.getItem('deriv_saved_tokens');

        if (tokens) setSavedTokens(JSON.parse(tokens));
        if (savedProtocol) {
          const parsedProto = { ...DEFAULT_SESSION_PROTOCOL, ...JSON.parse(savedProtocol) };
          setSessionProtocol(parsedProto);
          sessionProtocolRef.current = parsedProto;
        }

        // Always restore Total PnL & session count unless explicitly reset by the user
        let cooldownRestoredState: TotalPnlState | null = null;
        try {
          const rawTotalPnl = localStorage.getItem(TOTAL_PNL_STORAGE_KEY);
          if (rawTotalPnl) {
            const parsedPnl = JSON.parse(rawTotalPnl);
            if (parsedPnl && typeof parsedPnl === 'object') {
              const rawEndsAt =
                typeof parsedPnl.resetEndsAt === 'number' && Number.isFinite(parsedPnl.resetEndsAt)
                  ? parsedPnl.resetEndsAt
                  : null;
              const restoredPnl: TotalPnlState = {
                isEnabled: typeof parsedPnl.isEnabled === 'boolean' ? parsedPnl.isEnabled : false,
                totalPnl: Number.isFinite(Number(parsedPnl.totalPnl)) ? Number(parsedPnl.totalPnl) : 0,
                sessionCount: Math.max(0, Math.floor(Number(parsedPnl.sessionCount) || 0)),
                tpHits: Math.max(0, Math.floor(Number(parsedPnl.tpHits) || 0)),
                slHits: Math.max(0, Math.floor(Number(parsedPnl.slHits) || 0)),
                maxConsecutive: Math.max(0, Math.floor(Number(parsedPnl.maxConsecutive) || 0)),
                maxStake:
                  Number.isFinite(Number(parsedPnl.maxStake)) && Number(parsedPnl.maxStake) > 0
                    ? Math.round((Number(parsedPnl.maxStake) + Number.EPSILON) * 100) / 100
                    : 0,
                targetAmount: typeof parsedPnl.targetAmount === 'string' ? parsedPnl.targetAmount : '',
                resetDurationMinutes:
                  typeof parsedPnl.resetDurationMinutes === 'string' && parsedPnl.resetDurationMinutes
                    ? parsedPnl.resetDurationMinutes
                    : '5',
                resetEndsAt: rawEndsAt,
                resumeMonitoring: Boolean(parsedPnl.resumeMonitoring),
                resumeMonitoringDex: Boolean(parsedPnl.resumeMonitoringDex),
              };
              cooldownRestoredState = restoredPnl;
              totalPnlStateRef.current = restoredPnl;
              setTotalPnlState(restoredPnl);
            }
          }
        } catch (pnlErr) {
          console.error('Failed to restore Total PnL state:', pnlErr);
        }

        // Always restore saved Deriv payout checklist so confirmed contract payouts persist across sessions
        try {
          const rawChecklist = localStorage.getItem(PAYOUT_CHECKLIST_STORAGE_KEY);
          if (rawChecklist) {
            const parsedChecklist = JSON.parse(rawChecklist);
            if (parsedChecklist && typeof parsedChecklist === 'object') {
              const restoredChecklist: Record<string, PayoutChecklistEntry> = {};
              const seededYields: Record<string, number> = { ...contractYieldsRef.current };
              Object.entries(parsedChecklist).forEach(([k, entry]: [string, any]) => {
                if (entry && Number.isFinite(Number(entry.payoutRatio)) && Number(entry.payoutRatio) > 0.01) {
                  restoredChecklist[k] = entry as PayoutChecklistEntry;
                  seededYields[k] = Number(entry.payoutRatio);
                }
              });
              payoutChecklistRef.current = restoredChecklist;
              setPayoutChecklist(restoredChecklist);
              contractYieldsRef.current = seededYields;
              setContractYields(seededYields);
            }
          }
        } catch (checklistErr) {
          console.error('Failed to restore payout checklist:', checklistErr);
        }

        const proto = savedProtocol ? JSON.parse(savedProtocol) : DEFAULT_SESSION_PROTOCOL;
        let savedPrefs: any = null;
        if (proto.isSaveSettingsEnabled) {
          const savedStrategy = localStorage.getItem('deriv_strategy');
          const savedExec = localStorage.getItem('deriv_execution');
          const rawPrefs = localStorage.getItem(SAVED_PREFERENCES_KEY);

          if (rawPrefs) {
            savedPrefs = JSON.parse(rawPrefs);
            if (savedPrefs.selectedSymbol) {
              setSelectedSymbol(savedPrefs.selectedSymbol);
              selectedSymbolRef.current = savedPrefs.selectedSymbol;
            }
            if (savedPrefs.activeRobotId) setActiveRobotId(savedPrefs.activeRobotId);
            if (savedPrefs.strategyType) setStrategyType(savedPrefs.strategyType);
            if (typeof savedPrefs.isBotEnabled === 'boolean') setIsBotEnabled(savedPrefs.isBotEnabled);
            if (typeof savedPrefs.isHunterEnabled === 'boolean') setIsHunterEnabled(savedPrefs.isHunterEnabled);
            if (savedPrefs.strategyParams) setStrategyParams({ ...DEFAULT_STRATEGY_PARAMS, ...savedPrefs.strategyParams });
            if (savedPrefs.executionSettings) setExecutionSettings({ ...DEFAULT_EXECUTION_SETTINGS, ...savedPrefs.executionSettings });
          }

          if (savedStrategy && !savedPrefs?.strategyParams) setStrategyParams({ ...DEFAULT_STRATEGY_PARAMS, ...JSON.parse(savedStrategy) });
          if (savedExec && !savedPrefs?.executionSettings) setExecutionSettings({ ...DEFAULT_EXECUTION_SETTINGS, ...JSON.parse(savedExec) });
        }

        // Always restore persisted Trade History unless user clicked Clear Trade History
        let restoredHistory: TradeHistoryItem[] = [];
        try {
          const rawHistory = localStorage.getItem(TRADE_HISTORY_STORAGE_KEY);
          if (rawHistory) {
            const parsedHist = JSON.parse(rawHistory);
            if (Array.isArray(parsedHist)) {
              restoredHistory = parsedHist.map((t: TradeHistoryItem) =>
                t && t.status === 'open' ? { ...t, status: 'nil' as const } : t
              );
            }
          }
        } catch (histErr) {
          console.error('Failed to restore trade history:', histErr);
        }

        const rawRecovery = sessionStorage.getItem(RECOVERY_SNAPSHOT_KEY);
        let recoverySnapshot: any = null;
        if (rawRecovery) {
          try {
            const parsedRecovery = JSON.parse(rawRecovery);
            if (parsedRecovery && Date.now() - (parsedRecovery.savedAt || 0) < 30 * 60 * 1000) {
              recoverySnapshot = parsedRecovery;
            }
          } catch (recErr) {
            console.error('Failed to parse recovery snapshot:', recErr);
          }
          sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
        }

        // Also check continuous live trading snapshot so Start Trading never turns off on any refresh
        let liveTradingSnapshot: any = null;
        try {
          const rawLive = localStorage.getItem(LIVE_TRADING_STATE_KEY);
          if (rawLive) {
            const parsedLive = JSON.parse(rawLive);
            if (parsedLive && (parsedLive.isMonitoring || parsedLive.isMonitoringDex)) {
              liveTradingSnapshot = parsedLive;
            }
          }
        } catch (liveErr) {
          console.error('Failed to parse live trading state:', liveErr);
        }

        const activeSnapshot = recoverySnapshot || liveTradingSnapshot;

        if (restoredHistory.length > 0) {
          setHistory(restoredHistory);
          historyRef.current = restoredHistory;
        } else if (Array.isArray(recoverySnapshot?.history) && recoverySnapshot.history.length > 0) {
          const normalized = recoverySnapshot.history.map((t: TradeHistoryItem) =>
            t && t.status === 'open' ? { ...t, status: 'nil' as const } : t
          );
          setHistory(normalized);
          historyRef.current = normalized;
        }

        if (activeSnapshot) {
          if (activeSnapshot.selectedSymbol) {
            setSelectedSymbol(activeSnapshot.selectedSymbol);
            selectedSymbolRef.current = activeSnapshot.selectedSymbol;
          }
          if (activeSnapshot.activeRobotId) {
            setActiveRobotId(activeSnapshot.activeRobotId);
            activeRobotIdRef.current = activeSnapshot.activeRobotId;
          }
          if (activeSnapshot.strategyType) {
            setStrategyType(activeSnapshot.strategyType);
            strategyTypeRef.current = activeSnapshot.strategyType;
          }
          if (activeSnapshot.strategyParams) {
            const mergedParams = { ...DEFAULT_STRATEGY_PARAMS, ...activeSnapshot.strategyParams };
            setStrategyParams(mergedParams);
            strategyParamsRef.current = mergedParams;
          }
          if (activeSnapshot.executionSettings) {
            const mergedExec = { ...DEFAULT_EXECUTION_SETTINGS, ...activeSnapshot.executionSettings };
            setExecutionSettings(mergedExec);
            settingsRef.current = mergedExec;
          }
          if (typeof activeSnapshot.isBotEnabled === 'boolean') setIsBotEnabled(activeSnapshot.isBotEnabled);
          if (typeof activeSnapshot.isHunterEnabled === 'boolean') setIsHunterEnabled(activeSnapshot.isHunterEnabled);
          if (typeof activeSnapshot.currentMartingaleLevel === 'number') {
            setCurrentMartingaleLevel(activeSnapshot.currentMartingaleLevel);
            currentMartingaleLevelRef.current = activeSnapshot.currentMartingaleLevel;
          }
          if (typeof activeSnapshot.consecutiveRealLosses === 'number') {
            setConsecutiveRealLosses(activeSnapshot.consecutiveRealLosses);
            consecutiveRealLossesRef.current = activeSnapshot.consecutiveRealLosses;
          }
          if (typeof activeSnapshot.isVirtualShifted === 'boolean') {
            setIsVirtualShifted(activeSnapshot.isVirtualShifted);
            isVirtualShiftedRef.current = activeSnapshot.isVirtualShifted;
          }
          if (typeof activeSnapshot.consecutiveVirtualLosses === 'number') {
            setConsecutiveVirtualLosses(activeSnapshot.consecutiveVirtualLosses);
            consecutiveVirtualLossesRef.current = activeSnapshot.consecutiveVirtualLosses;
          }
          if (typeof activeSnapshot.isHuntingInReal === 'boolean') {
            setIsHuntingInReal(activeSnapshot.isHuntingInReal);
            isHuntingInRealRef.current = activeSnapshot.isHuntingInReal;
          }
          const isCooldownActive = Boolean(
            cooldownRestoredState?.resetEndsAt && Date.now() < cooldownRestoredState.resetEndsAt
          );
          if (!isCooldownActive) {
            if (typeof activeSnapshot.isMonitoring === 'boolean') {
              setIsMonitoring(activeSnapshot.isMonitoring);
              isMonitoringRef.current = activeSnapshot.isMonitoring;
            }
            if (typeof activeSnapshot.isMonitoringDex === 'boolean') {
              setIsMonitoringDex(activeSnapshot.isMonitoringDex);
              isMonitoringDexRef.current = activeSnapshot.isMonitoringDex;
            }
          }
        }

        // Restore Ratio Recovery state if active
        try {
          const rawRatio = localStorage.getItem(RATIO_RECOVERY_STATE_KEY);
          const parsedRatio = activeSnapshot?.ratioRecoveryState || (rawRatio ? JSON.parse(rawRatio) : null);
          if (parsedRatio && typeof parsedRatio === 'object' && typeof parsedRatio.mode === 'number') {
            const normalizedRatio: RatioRecoveryState = {
              mode: Number(parsedRatio.mode) || 0,
              consecutiveLossesInMode: Number(parsedRatio.consecutiveLossesInMode) || 0,
              defaultStageLoss: Number(parsedRatio.defaultStageLoss) || 0,
              modePoolTarget: Number(parsedRatio.modePoolTarget) || 0,
              stepTargetProfit: Number(parsedRatio.stepTargetProfit) || 0,
              modeLossesAccumulator: Number(parsedRatio.modeLossesAccumulator) || 0,
              subLossPool: Number(parsedRatio.subLossPool) || 0,
              awaitingBaseWin: Boolean(parsedRatio.awaitingBaseWin),
            };
            ratioRecoveryStateRef.current = normalizedRatio;
            setRatioRecoveryState(normalizedRatio);
          }
        } catch (ratioErr) {
          console.error('Failed to restore ratio recovery state:', ratioErr);
        }

        // Always restore persisted Trade Timer unless user clicked Clear Trade History
        try {
          const rawTimer = localStorage.getItem(TRADE_TIMER_STORAGE_KEY);
          const parsedTimer = rawTimer ? JSON.parse(rawTimer) : activeSnapshot?.tradeTimer;
          const restoredIsTrading = Boolean(activeSnapshot?.isMonitoring || activeSnapshot?.isMonitoringDex);

          let restoredAccumulated = 0;
          let restoredStartedAt: number | null = null;

          if (parsedTimer && typeof parsedTimer === 'object') {
            restoredAccumulated = Math.max(0, Number(parsedTimer.accumulatedMs) || 0);
            if (typeof parsedTimer.startedAt === 'number' && Number.isFinite(parsedTimer.startedAt) && parsedTimer.startedAt > 0) {
              restoredStartedAt = parsedTimer.startedAt;
            }
          }

          if (restoredIsTrading) {
            if (restoredStartedAt === null) {
              restoredStartedAt = Date.now();
            }
          } else if (restoredStartedAt !== null) {
            restoredAccumulated += Math.max(0, Date.now() - restoredStartedAt);
            restoredStartedAt = null;
          }

          const nextTimer = { accumulatedMs: restoredAccumulated, startedAt: restoredStartedAt };
          tradeTimerRef.current = nextTimer;
          setTradeTimer(nextTimer);
        } catch (timerErr) {
          console.error('Failed to restore trade timer:', timerErr);
        }

        if (savedAuth) {
          const parsedAuth = JSON.parse(savedAuth);
          if (parsedAuth.isLoggedIn && parsedAuth.accounts?.length > 0) {
            const targetAccId = activeSnapshot?.activeAccountId || (proto.isSaveSettingsEnabled ? savedPrefs?.activeAccountId : undefined);
            const targetAccIdx = typeof activeSnapshot?.activeAccountIndex === 'number'
              ? activeSnapshot.activeAccountIndex
              : (proto.isSaveSettingsEnabled ? savedPrefs?.activeAccountIndex : undefined);

            if (targetAccId || typeof targetAccIdx === 'number') {
              let resolvedIdx = -1;
              if (targetAccId) {
                resolvedIdx = parsedAuth.accounts.findIndex((a: any) => a.account_id === targetAccId);
              }
              if (resolvedIdx < 0 && typeof targetAccIdx === 'number' && parsedAuth.accounts[targetAccIdx]) {
                resolvedIdx = targetAccIdx;
              }
              if (resolvedIdx >= 0) {
                const chosenAcc = parsedAuth.accounts[resolvedIdx];
                parsedAuth.activeAccountIndex = resolvedIdx;
                parsedAuth.isVirtual = chosenAcc.is_virtual;
                parsedAuth.balance = chosenAcc.balance;
                parsedAuth.currency = chosenAcc.currency;
              }
            }

            const hasToken = Boolean(getSessionToken());

            if (hasToken) {
              setAuthState(parsedAuth);
              const activeAcc = parsedAuth.accounts[parsedAuth.activeAccountIndex] || parsedAuth.accounts[0];
              if (activeAcc) {
                connect(activeAcc.account_id);
              }
              if (recoverySnapshot) {
                if (recoverySnapshot.reason === 'tp' || recoverySnapshot.reason === 'sl') {
                  const isTp = recoverySnapshot.reason === 'tp';
                  const delta = Number(recoverySnapshot.sessionDelta) || 0;
                  const tot = Number(recoverySnapshot.updatedTotalPnl) || 0;
                  const sNum = Number(recoverySnapshot.sessionNumber) || 1;
                  const resumed = Boolean(recoverySnapshot.isMonitoring || recoverySnapshot.isMonitoringDex);
                  toast({
                    title: `${isTp ? 'Take Profit' : 'Stop Loss'} Hit · Session #${sNum}`,
                    description: `Session ${delta >= 0 ? '+' : ''}$${delta.toFixed(2)} added to Total PnL (${tot >= 0 ? '+' : ''}$${tot.toFixed(2)}). ${resumed ? 'Refreshed & continuing trading.' : 'Session refreshed.'}`,
                  });
                } else {
                  toast({
                    title: 'Connection Restored',
                    description: 'System auto-refreshed and trading state has resumed.',
                  });
                }
              }
            } else {
              localStorage.removeItem('deriv_auth');
              setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
            }
          } else {
            setAuthState(parsedAuth);
          }
        }
      } catch (err) {
        console.error('Failed to restore persisted Deriv state from localStorage:', err);
      } finally {
        if (isMounted) setIsInitializing(false);
      }
    };

    initSession();
    return () => {
      isMounted = false;
    };
  }, []);

  // Browser online/offline event watchers + Two-Tier Persistent WebSocket / Auto-Refresh Recovery
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleOffline = () => {
      if (!authStateRef.current.isLoggedIn) {
        setNetworkStrength(0);
        setNetworkLatencyMs(null);
        setNetworkQuality('offline');
        setNetworkGlitch(true);
        return;
      }
      hasCeasedCompletelyRef.current = true;
      if (disconnectedAtRef.current === null) {
        disconnectedAtRef.current = Date.now();
      }
      writeRecoverySnapshot();
      setIsConnected(false);
      setNetworkStrength(0);
      setNetworkLatencyMs(null);
      setNetworkQuality('offline');
      setNetworkGlitch(true);
      setIsReconnecting(true);
      if (ws.current) {
        isIntentionalCloseRef.current = true;
        ws.current.onclose = null;
        ws.current.onerror = null;
        ws.current.close();
        ws.current = null;
        isIntentionalCloseRef.current = false;
      }
    };

    window.addEventListener('offline', handleOffline);
    return () => window.removeEventListener('offline', handleOffline);
  }, [writeRecoverySnapshot]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!authState.isLoggedIn || isConnected || isInitializing || isAuthorizing) {
      if (isConnected) {
        setRefreshCountdown(null);
        setIsReconnecting(false);
      }
      return;
    }

    let cancelled = false;
    let countdown = 5;
    setIsReconnecting(true);
    setRefreshCountdown(hasCeasedCompletelyRef.current ? countdown : null);

    const attemptRecovery = async () => {
      if (
        cancelled ||
        isConnectingWsRef.current ||
        isProbingRecoveryRef.current ||
        isRecoveringReloadRef.current ||
        isUnloadingRef.current
      ) {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        hasCeasedCompletelyRef.current = true;
        return;
      }

      const currentAuth = authStateRef.current;
      const activeAcc = currentAuth.accounts[currentAuth.activeAccountIndex] || currentAuth.accounts[0];
      const accountId = activeAccountIdRef.current || activeAcc?.account_id;
      if (!accountId) return;

      // Tier 1: While network has NOT completely ceased (< 3 failed reconnects & < 30s),
      // persistently reconnect the WebSocket in-place WITHOUT refreshing the page.
      const elapsedDisconnect = disconnectedAtRef.current ? Date.now() - disconnectedAtRef.current : 0;
      if (!hasCeasedCompletelyRef.current && failedReconnectAttemptsRef.current < 3 && elapsedDisconnect < 30000) {
        setRefreshCountdown(null);
        await connect(accountId, { silent: true });
        return;
      }

      // Tier 2: Network/WebSocket completely ceased -> probe connectivity in background;
      // only auto-refresh the whole system once network & Deriv WebSocket are restored.
      hasCeasedCompletelyRef.current = true;
      isProbingRecoveryRef.current = true;
      try {
        const sessionToken = getSessionToken();
        if (!sessionToken) {
          patRef.current = null;
          sessionStorage.removeItem('deriv_pat_session');
          localStorage.removeItem('deriv_token');
          sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
          localStorage.removeItem('deriv_auth');
          setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
          setIsReconnecting(false);
          setRefreshCountdown(null);
          return;
        }
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        let otpRes: Awaited<ReturnType<typeof requestDerivWsOtp>>;
        try {
          otpRes = await requestDerivWsOtp(accountId, sessionToken, controller.signal);
        } finally {
          clearTimeout(timeoutId);
        }

        if (cancelled) return;

        if (otpRes.status === 401) {
          patRef.current = null;
          sessionStorage.removeItem('deriv_pat_session');
          localStorage.removeItem('deriv_token');
          sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
          localStorage.removeItem('deriv_auth');
          setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
          setIsReconnecting(false);
          setRefreshCountdown(null);
          return;
        }

        if (!otpRes.ok) return;
        const otpData = otpRes.data;
        if (!otpData?.ws_url || cancelled) return;

        // Confirm live Deriv WebSocket handshake succeeds (10s allowance for very slow recovery)
        const wsHealthy = await new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(wsTimer);
            try {
              probeWs.onopen = null;
              probeWs.onerror = null;
              probeWs.onclose = null;
              if (probeWs.readyState === WebSocket.OPEN || probeWs.readyState === WebSocket.CONNECTING) {
                probeWs.close();
              }
            } catch {}
            resolve(ok);
          };

          const probeWs = new WebSocket(otpData.ws_url);
          const wsTimer = setTimeout(() => finish(false), 10000);
          probeWs.onopen = () => finish(true);
          probeWs.onerror = () => finish(false);
          probeWs.onclose = () => finish(false);
        });

        if (cancelled || !wsHealthy) return;

        // Network & WebSocket confirmed restored after complete outage: persist trading state & auto-refresh
        writeRecoverySnapshot();
        isRecoveringReloadRef.current = true;
        isIntentionalCloseRef.current = true;
        isUnloadingRef.current = true;
        window.location.reload();
      } catch {
        // Still offline/unreachable; keep retrying quietly in background
      } finally {
        isProbingRecoveryRef.current = false;
      }
    };

    const handleOnline = () => {
      if (hasCeasedCompletelyRef.current) {
        countdown = 1;
        setRefreshCountdown(1);
      }
      attemptRecovery();
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        attemptRecovery();
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);

    // Wait 3.5s before first persistent reconnect / probe so brief handshakes aren't churned
    const timer = setInterval(() => {
      if (cancelled || isRecoveringReloadRef.current) return;
      if (isConnectingWsRef.current || isProbingRecoveryRef.current) return;

      countdown -= 1;
      if (countdown <= 0) {
        if (hasCeasedCompletelyRef.current) setRefreshCountdown(0);
        attemptRecovery();
        countdown = 5;
      } else {
        setRefreshCountdown(hasCeasedCompletelyRef.current ? countdown : null);
      }
    }, 1000);

    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [authState.isLoggedIn, isConnected, isInitializing, isAuthorizing, connect, getSessionToken, writeRecoverySnapshot]);

  // Continuously persist trade history until user clicks Clear Trade History
  useEffect(() => {
    if (!isInitializing && !isSessionResettingRef.current && typeof window !== 'undefined') {
      try {
        localStorage.setItem(TRADE_HISTORY_STORAGE_KEY, JSON.stringify(history.slice(0, 500)));
      } catch (err) {
        console.error('Failed to persist trade history:', err);
      }
    }
  }, [history, isInitializing]);

  // Sync Trade Duration Timer with Start/Stop state (only resets on Clear Trade History)
  useEffect(() => {
    if (isInitializing || isSessionResettingRef.current) return;
    const isTradingRunning = isMonitoring || isMonitoringDex;
    setTradeTimer((prev) => {
      if (isTradingRunning) {
        if (prev.startedAt !== null) return prev;
        const next = { ...prev, startedAt: Date.now() };
        tradeTimerRef.current = next;
        return next;
      } else {
        if (prev.startedAt === null) return prev;
        const next = {
          accumulatedMs: prev.accumulatedMs + Math.max(0, Date.now() - prev.startedAt),
          startedAt: null,
        };
        tradeTimerRef.current = next;
        return next;
      }
    });
  }, [isMonitoring, isMonitoringDex, isInitializing]);

  // Continuously persist Trade Timer across refreshes and glitches
  useEffect(() => {
    tradeTimerRef.current = tradeTimer;
    if (!isInitializing && !isSessionResettingRef.current && typeof window !== 'undefined') {
      try {
        if (tradeTimer.accumulatedMs === 0 && tradeTimer.startedAt === null) {
          localStorage.removeItem(TRADE_TIMER_STORAGE_KEY);
        } else {
          localStorage.setItem(TRADE_TIMER_STORAGE_KEY, JSON.stringify(tradeTimer));
        }
      } catch (err) {
        console.error('Failed to persist trade timer:', err);
      }
    }
  }, [tradeTimer, isInitializing]);

  // Continuously persist live trading state so Start Trading and martingale/shift progress survive any refresh
  useEffect(() => {
    if (!isInitializing && !isSessionResettingRef.current && authState.isLoggedIn && typeof window !== 'undefined') {
      try {
        const activeAcc = authState.accounts[authState.activeAccountIndex];
        localStorage.setItem(
          LIVE_TRADING_STATE_KEY,
          JSON.stringify({
            savedAt: Date.now(),
            selectedSymbol,
            activeRobotId,
            strategyType,
            strategyParams,
            executionSettings,
            isBotEnabled,
            isHunterEnabled,
            isMonitoring,
            isMonitoringDex,
            currentMartingaleLevel,
            consecutiveRealLosses,
            isVirtualShifted,
            consecutiveVirtualLosses,
            isHuntingInReal,
            ratioRecoveryState,
            activeAccountIndex: authState.activeAccountIndex,
            activeAccountId: activeAcc?.account_id,
          })
        );
        localStorage.setItem(RATIO_RECOVERY_STATE_KEY, JSON.stringify(ratioRecoveryState));
      } catch (err) {
        console.error('Failed to persist live trading state:', err);
      }
    }
  }, [
    isInitializing,
    authState,
    selectedSymbol,
    activeRobotId,
    strategyType,
    strategyParams,
    executionSettings,
    isBotEnabled,
    isHunterEnabled,
    isMonitoring,
    isMonitoringDex,
    currentMartingaleLevel,
    consecutiveRealLosses,
    isVirtualShifted,
    consecutiveVirtualLosses,
    isHuntingInReal,
    ratioRecoveryState,
  ]);

  // Automatically fetch live Deriv contract proposals whenever connected, market, or barriers change
  useEffect(() => {
    if (!isConnected) return;
    const overB = parseInt(strategyParams.overBarrier || '4', 10);
    const underB = parseInt(strategyParams.underBarrier || '5', 10);
    const dexB = parseInt(strategyParams.dexBarrier ?? '4', 10);
    const matchD = parseInt(strategyParams.matchDigit || '0', 10);

    const requests: Array<{ type: string; barrier?: number }> = [
      { type: 'EVEN' },
      { type: 'ODD' },
      { type: 'OVER', barrier: Number.isNaN(overB) ? 4 : overB },
      { type: 'UNDER', barrier: Number.isNaN(underB) ? 5 : underB },
    ];

    if (!Number.isNaN(dexB)) {
      requests.push({ type: 'OVER', barrier: dexB });
      requests.push({ type: 'UNDER', barrier: 9 - dexB });
    }
    if (!Number.isNaN(matchD)) {
      requests.push({ type: 'MATCH', barrier: matchD });
    }

    const timers: NodeJS.Timeout[] = [];
    requests.forEach((req, idx) => {
      const t = setTimeout(() => {
        fetchProposal(req.type, req.barrier);
      }, 180 + idx * 140);
      timers.push(t);
    });

    return () => {
      timers.forEach((t) => clearTimeout(t));
    };
  }, [
    isConnected,
    selectedSymbol,
    activeRobotId,
    strategyType,
    strategyParams.overBarrier,
    strategyParams.underBarrier,
    strategyParams.dexBarrier,
    strategyParams.matchDigit,
    fetchProposal,
  ]);

  useEffect(() => {
    if (!isInitializing && !isSessionResettingRef.current) {
      localStorage.setItem('deriv_auth', JSON.stringify(authState));
      localStorage.setItem('deriv_protocol', JSON.stringify(sessionProtocol));

      if (sessionProtocol.isSaveSettingsEnabled) {
        writeSavedSettingsSnapshot();
      }
    }
  }, [
    authState,
    selectedSymbol,
    activeRobotId,
    strategyType,
    strategyParams,
    executionSettings,
    isBotEnabled,
    isHunterEnabled,
    sessionProtocol,
    isInitializing,
    writeSavedSettingsSnapshot,
  ]);

  const setSaveSettingsEnabled = useCallback((enabled: boolean) => {
    const nextProtocol: SessionProtocolSettings = {
      ...sessionProtocol,
      isSaveSettingsEnabled: enabled,
    };
    setSessionProtocol(nextProtocol);
    if (typeof window !== 'undefined') {
      localStorage.setItem('deriv_protocol', JSON.stringify(nextProtocol));
      localStorage.setItem('deriv_auth', JSON.stringify(authState));
    }

    if (enabled) {
      writeSavedSettingsSnapshot();
      toast({
        title: 'Save Settings Enabled',
        description: 'Trading settings, selected market, and account type will persist across page refreshes.',
      });
    } else {
      clearSavedSettingsSnapshot();
      toast({
        title: 'Save Settings Disabled',
        description: 'Saved configuration lock cleared. Future refreshes will use default trading settings.',
      });
    }
  }, [sessionProtocol, authState, writeSavedSettingsSnapshot, clearSavedSettingsSnapshot]);

  useEffect(() => {
    if (!isMonitoring) {
      lastDigitMatchEpochRef.current = null;
      lastAiTradeEpochRef.current = null;
      lastAiTradeSignalKeyRef.current = null;
      lastMagicBoxEpochRef.current = null;
      lastOverUnderMagicEpochRef.current = null;
      magicSignalLatchedRef.current = {};
    }
  }, [isMonitoring]);

  useEffect(() => {
    if (!isConnected || !isMonitoring || activeRobotId !== 'digit_match' || isAutoTrading || pendingTradesRef.current.length > 0) return;
    if (currentTicks.length === 0) return;

    const latestTick = currentTicks[0];
    const tickKey = latestTick.id || latestTick.epoch;
    if (lastDigitMatchEpochRef.current === tickKey) return;

    const useVirtualHook = settingsRef.current.isLossHookEnabled && !isHuntingInRealRef.current;
    const useVirtualShift =
      !settingsRef.current.isLossHookEnabled &&
      settingsRef.current.isVirtualShiftsEnabled &&
      isVirtualShiftedRef.current;
    const nextTradeIsVirtual = useVirtualHook || useVirtualShift;
    const hunterKickstarted =
      isHunterEnabled && isHunterActiveRef.current && (!nextTradeIsVirtual || useVirtualHook);
    let targets: number[] = [];

    if (hunterKickstarted) {
      if (strategyParams.matchStrategy === 'exit_digit') {
        const exitDigit = getDigit(latestTick.quote, selectedSymbol);
        if (!Number.isNaN(exitDigit)) targets = [exitDigit];
      } else if (lastHunterMatchTargetsRef.current.length > 0) {
        targets = lastHunterMatchTargetsRef.current;
      }
    } else if (strategyParams.matchStrategy === 'scanner') {
      const samplesCount = Math.max(1, parseInt(executionSettings.tickSample || '30', 10) || 30);
      const analyzeCount = Math.max(1, Math.min(5, parseInt(executionSettings.digitsToAnalyze || '1', 10) || 1));
      if (currentTicks.length < samplesCount || matchedDigits.length < analyzeCount) return;
      targets = matchedDigits.slice(0, analyzeCount);
    } else if (strategyParams.matchStrategy === 'input') {
      const digitsToTrade = (strategyParams.matchDigitsToTrade || '')
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => !Number.isNaN(n) && n >= 0 && n <= 9);
      const entryDigits = (strategyParams.matchEntryDigits || '')
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => !Number.isNaN(n) && n >= 0 && n <= 9);
      const entryCount = Math.max(1, parseInt(strategyParams.matchEntryCount || '1', 10) || 1);

      if (digitsToTrade.length === 0 || entryDigits.length === 0 || currentTicks.length < entryCount) return;
      const recentDigits = currentTicks.slice(0, entryCount).map((t) => getDigit(t.quote, selectedSymbol));
      const entryMet = recentDigits.every((d) => entryDigits.includes(d));
      if (!entryMet) return;
      targets = digitsToTrade;
    } else if (strategyParams.matchStrategy === 'exit_digit') {
      const exitDigit = getDigit(latestTick.quote, selectedSymbol);
      if (Number.isNaN(exitDigit)) return;
      targets = [exitDigit];
    }

    if (targets.length === 0) return;

    if ((!nextTradeIsVirtual || useVirtualHook) && !isHunterActiveRef.current) {
      lastHunterMatchTargetsRef.current = targets;
    }
    isLastTradeHunterRef.current = hunterKickstarted;
    lastDigitMatchEpochRef.current = tickKey;
    setIsAutoTrading(true);

    Promise.all(targets.map((digit) => placeTrade({ type: 'match', barrier: digit })))
      .then((trades) => {
        const validTrades = trades.filter((t): t is TradeHistoryItem => Boolean(t));
        if (validTrades.length > 0) {
          pendingTradesRef.current = validTrades;
        } else {
          setIsAutoTrading(false);
        }
      })
      .catch((err) => {
        console.error('Digit Match auto-trade error:', err);
        setIsAutoTrading(false);
      });
  }, [
    isConnected,
    isMonitoring,
    activeRobotId,
    isAutoTrading,
    isHunterEnabled,
    isHunterActive,
    currentTicks,
    matchedDigits,
    selectedSymbol,
    strategyParams.matchStrategy,
    strategyParams.matchDigitsToTrade,
    strategyParams.matchEntryDigits,
    strategyParams.matchEntryCount,
    executionSettings.tickSample,
    executionSettings.digitsToAnalyze,
    placeTrade,
  ]);

  useEffect(() => {
    if (!isConnected || !isMonitoring || activeRobotId !== 'ai_trade' || isAutoTrading || pendingTradesRef.current.length > 0) return;
    if (currentTicks.length === 0) return;

    const latestTick = currentTicks[0];
    const tickKey = latestTick.id || latestTick.epoch;
    if (lastAiTradeEpochRef.current === tickKey) return;

    const targetMissing = Math.max(1, parseInt(strategyParams.aiMissingDigitsCount || '3', 10) || 3);
    const overMissing = aiGaps.over.length;
    const underMissing = aiGaps.under.length;
    const hasRawSignal = overMissing >= targetMissing || underMissing >= targetMissing;

    let rawSignalParams: { type: string; barrier?: number } | null = null;
    if (hasRawSignal) {
      const tradeStrongerOver = overMissing >= underMissing;
      if (strategyParams.aiScannerMode === 'even_odd') {
        rawSignalParams = { type: tradeStrongerOver ? 'even' : 'odd' };
      } else {
        rawSignalParams = tradeStrongerOver
          ? { type: 'over', barrier: parseInt(strategyParams.overBarrier || '4', 10) }
          : { type: 'under', barrier: parseInt(strategyParams.underBarrier || '5', 10) };
      }
    }
    const rawSignalKey = rawSignalParams ? `${rawSignalParams.type}:${rawSignalParams.barrier ?? ''}` : null;

    const useVirtualHook = settingsRef.current.isLossHookEnabled && !isHuntingInRealRef.current;
    const useVirtualShift =
      !settingsRef.current.isLossHookEnabled &&
      settingsRef.current.isVirtualShiftsEnabled &&
      isVirtualShiftedRef.current;
    const nextTradeIsVirtual = useVirtualHook || useVirtualShift;
    const hunterKickstarted =
      isHunterEnabled && isHunterActiveRef.current && (!nextTradeIsVirtual || useVirtualHook);
    let tradeParams: { type: string; barrier?: number } | null = null;

    if (hunterKickstarted) {
      // Keep last signal key synced so winning or pausing Hunter waits for the next fresh signal
      lastAiTradeSignalKeyRef.current = rawSignalKey;
      tradeParams = lastHunterTradeRef.current;
    } else if (!rawSignalKey) {
      lastAiTradeSignalKeyRef.current = null;
      return;
    } else if (lastAiTradeSignalKeyRef.current === rawSignalKey) {
      return;
    } else {
      lastAiTradeSignalKeyRef.current = rawSignalKey;
      tradeParams = rawSignalParams;
    }

    if (!tradeParams) return;

    if ((!nextTradeIsVirtual || useVirtualHook) && !isHunterActiveRef.current) {
      lastHunterTradeRef.current = tradeParams;
    }
    isLastTradeHunterRef.current = hunterKickstarted;
    lastAiTradeEpochRef.current = tickKey;
    setIsAutoTrading(true);
    placeTrade(tradeParams)
      .then((trade) => {
        if (trade) pendingTradesRef.current = [trade];
        else setIsAutoTrading(false);
      })
      .catch((err) => {
        console.error('AI Trade scanner auto-trade error:', err);
        setIsAutoTrading(false);
      });
  }, [
    isConnected,
    isMonitoring,
    activeRobotId,
    isAutoTrading,
    isHunterEnabled,
    isHunterActive,
    currentTicks,
    aiGaps,
    strategyParams.aiMissingDigitsCount,
    strategyParams.aiScannerMode,
    strategyParams.overBarrier,
    strategyParams.underBarrier,
    placeTrade,
  ]);

  useEffect(() => {
    if (!isConnected || !isMonitoring || activeRobotId !== 'magic_box' || !magicSignal || isAutoTrading || pendingTradesRef.current.length > 0) return;
    if (currentTicks.length === 0) return;
    const latestTick = currentTicks[0];
    const tickKey = latestTick.id || latestTick.epoch;
    if (lastMagicBoxEpochRef.current === tickKey) return;

    const parsedOver = parseInt(strategyParams.overBarrier || '4', 10);
    const parsedUnder = parseInt(strategyParams.underBarrier || '5', 10);
    const barrier =
      magicSignal.barrier !== undefined
        ? magicSignal.barrier
        : magicSignal.type === 'over'
          ? (Number.isFinite(parsedOver) ? parsedOver : 4)
          : magicSignal.type === 'under'
            ? (Number.isFinite(parsedUnder) ? parsedUnder : 5)
            : undefined;
    lastMagicBoxEpochRef.current = tickKey;
    setIsAutoTrading(true);
    placeTrade({ type: magicSignal.type, barrier }).then(trade => {
      if (trade) pendingTradesRef.current = [trade];
      else setIsAutoTrading(false);
    }).catch(err => {
      console.error('Magic Box auto-trade error:', err);
      setIsAutoTrading(false);
    });
  }, [magicSignal, isConnected, isMonitoring, activeRobotId, isAutoTrading, currentTicks, strategyParams.overBarrier, strategyParams.underBarrier, placeTrade]);

  // Multi-market background tick stream for Over Under Magic ("Trade All Market Protocol")
  const magicMultiMarketsKey = (strategyParams.magicSelectedMarkets || []).join(',');
  useEffect(() => {
    const shouldStream =
      isConnected &&
      isMonitoring &&
      activeRobotId === 'over_under_magic' &&
      Boolean(strategyParams.magicMultiMarketEnabled);

    if (!shouldStream) {
      if (magicMultiWsRef.current) {
        try { magicMultiWsRef.current.close(); } catch {}
        magicMultiWsRef.current = null;
      }
      return;
    }

    const extraSymbols = (strategyParams.magicSelectedMarkets || []).filter(
      (sym) => sym && sym !== selectedSymbol
    );
    if (extraSymbols.length === 0) {
      if (magicMultiWsRef.current) {
        try { magicMultiWsRef.current.close(); } catch {}
        magicMultiWsRef.current = null;
      }
      return;
    }

    let cancelled = false;
    let sock: WebSocket | null = null;
    try {
      sock = new WebSocket('wss://ws.derivws.com/websockets/v3?app_id=74546');
      magicMultiWsRef.current = sock;

      sock.onopen = () => {
        if (cancelled || !sock) return;
        extraSymbols.forEach((sym) => {
          try {
            sock?.send(JSON.stringify({ ticks_history: sym, end: 'latest', count: 200, style: 'ticks' }));
            sock?.send(JSON.stringify({ ticks: sym, subscribe: 1 }));
          } catch {}
        });
      };

      sock.onmessage = (evt) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(evt.data);
          if (data?.msg_type === 'history' && data.echo_req?.ticks_history) {
            const sym = String(data.echo_req.ticks_history);
            const prices: number[] = data.history?.prices || [];
            const times: number[] = data.history?.times || [];
            if (prices.length > 0) {
              magicMultiTicksRef.current[sym] = prices
                .map((p, idx) => ({ quote: p, epoch: times[idx] || 0, id: `mm-h-${sym}-${times[idx] || idx}` }))
                .reverse()
                .slice(0, 10000);
              setMagicMultiPulse((n) => n + 1);
            }
          } else if (data?.msg_type === 'tick' && data.tick?.symbol) {
            const sym = String(data.tick.symbol);
            const newTick: Tick = {
              quote: Number(data.tick.quote),
              epoch: Number(data.tick.epoch),
              id: `mm-${sym}-${data.tick.epoch}`,
            };
            const existing = magicMultiTicksRef.current[sym] || [];
            if (existing.length > 0 && existing[0].epoch === newTick.epoch) return;
            magicMultiTicksRef.current[sym] = [newTick, ...existing].slice(0, 10000);

            if (pendingTradesRef.current.some((t) => t.symbol === sym)) {
              const canSettleImmediately =
                isHunterEnabledRef.current ||
                pendingTradesRef.current.every(
                  (t) =>
                    t.is_virtual_trade ||
                    isContractPayoutFixed(t.symbol || sym, t.contract_type, t.barrier) ||
                    (t.contract_id !== undefined && Boolean(derivSettlementCacheRef.current[String(t.contract_id)]))
                );
              if (canSettleImmediately) {
                handleSelfSettlementRef.current(newTick);
              } else {
                pendingSettlementTickRef.current = newTick;
                if (!pendingSettlementTimerRef.current) {
                  pendingSettlementTimerRef.current = setTimeout(() => {
                    pendingSettlementTimerRef.current = null;
                    if (pendingTradesRef.current.length > 0) {
                      handleSelfSettlementRef.current(pendingSettlementTickRef.current || newTick);
                    }
                  }, 1150);
                }
              }
            }
            setMagicMultiPulse((n) => n + 1);
          }
        } catch {}
      };

      sock.onerror = () => {
        try { sock?.close(); } catch {}
      };
    } catch {}

    return () => {
      cancelled = true;
      if (sock) {
        try { sock.close(); } catch {}
      }
      if (magicMultiWsRef.current === sock) {
        magicMultiWsRef.current = null;
      }
    };
  }, [
    isConnected,
    isMonitoring,
    activeRobotId,
    strategyParams.magicMultiMarketEnabled,
    magicMultiMarketsKey,
    selectedSymbol,
    isContractPayoutFixed,
  ]);

  // Live execution engine for Over Under Magic (honors all Magic Wizard Console parameters)
  useEffect(() => {
    if (!isConnected || !isMonitoring || activeRobotId !== 'over_under_magic' || isAutoTrading || pendingTradesRef.current.length > 0) return;

    const useVirtualHook = settingsRef.current.isLossHookEnabled && !isHuntingInRealRef.current;
    const useVirtualShift =
      !settingsRef.current.isLossHookEnabled &&
      settingsRef.current.isVirtualShiftsEnabled &&
      isVirtualShiftedRef.current;
    const nextTradeIsVirtual = useVirtualHook || useVirtualShift;
    const hunterKickstarted =
      isHunterEnabled && isHunterActiveRef.current && (!nextTradeIsVirtual || useVirtualHook);

    let chosenTrade: { type: string; barrier?: number; symbol?: string; tickKey: string | number; tickOverride?: Tick } | null = null;

    if (hunterKickstarted && lastHunterTradeRef.current) {
      const targetSym = lastHunterTradeRef.current.symbol || selectedSymbol;
      const targetTicks =
        targetSym === selectedSymbol
          ? currentTicks
          : (magicMultiTicksRef.current[targetSym] || currentTicks);
      if (targetTicks.length === 0) return;
      const latestTick = targetTicks[0];
      const tickKey = `${targetSym}-${latestTick.id || latestTick.epoch}`;
      if (lastOverUnderMagicEpochRef.current === tickKey) return;
      chosenTrade = {
        type: lastHunterTradeRef.current.type,
        barrier: lastHunterTradeRef.current.barrier,
        symbol: targetSym,
        tickKey,
        tickOverride: latestTick,
      };
    } else {
      const isRecovery = !nextTradeIsVirtual && currentMartingaleLevelRef.current > 0;
      const candidateSymbols =
        strategyParams.magicMultiMarketEnabled && (strategyParams.magicSelectedMarkets || []).length > 0
          ? Array.from(new Set(strategyParams.magicSelectedMarkets))
          : [selectedSymbol];

      let bestSignal: {
        diffPct: number;
        type: 'over' | 'under';
        barrier: number;
        symbol: string;
        tickKey: string | number;
        tickOverride: Tick;
      } | null = null;

      for (const sym of candidateSymbols) {
        const ticks = sym === selectedSymbol ? currentTicks : (magicMultiTicksRef.current[sym] || []);
        if (ticks.length === 0) continue;
        const latestTick = ticks[0];
        const tickKey = `${sym}-${latestTick.id || latestTick.epoch}`;
        if (lastOverUnderMagicEpochRef.current === tickKey) continue;

        const sig = evaluateOverUnderMagicSignal({
          ticks,
          symbol: sym,
          overBarrierRaw: strategyParams.overBarrier,
          underBarrierRaw: strategyParams.underBarrier,
          isRecoveryBarrierEnabled: executionSettings.isRecoveryBarrierEnabled,
          overRecoveryBarrierRaw: executionSettings.overRecoveryBarrier,
          underRecoveryBarrierRaw: executionSettings.underRecoveryBarrier,
          isRecovery,
          tradeOver: executionSettings.tradeOver,
          tradeUnder: executionSettings.tradeUnder,
          dominanceDiffThresholdRaw: strategyParams.magicDominanceDiffThreshold,
          consecutiveCountRaw: executionSettings.consecutiveCount,
          entryDigitsRaw: executionSettings.entryDigits,
        });

        if (!sig) {
          // Sequence is broken — clear latch so the next fresh signal can trigger ONE trade
          if (magicSignalLatchedRef.current[sym]) {
            delete magicSignalLatchedRef.current[sym];
          }
          continue;
        }

        // One trade per signal: ignore repeated ticks while the same sequence remains active
        if (magicSignalLatchedRef.current[sym]) {
          continue;
        }

        if (!bestSignal || sig.diffPct > bestSignal.diffPct) {
          bestSignal = {
            diffPct: sig.diffPct,
            type: sig.type,
            barrier: sig.barrier,
            symbol: sym,
            tickKey,
            tickOverride: latestTick,
          };
        }
      }

      if (bestSignal) {
        chosenTrade = bestSignal;
      }
    }

    if (!chosenTrade) return;

    const chosenSym = chosenTrade.symbol || selectedSymbol;
    if ((!nextTradeIsVirtual || useVirtualHook) && !isHunterActiveRef.current) {
      lastHunterTradeRef.current = {
        type: chosenTrade.type,
        barrier: chosenTrade.barrier,
        symbol: chosenSym,
      };
    }
    // Latch this market's active signal sequence so we don't re-enter until it breaks
    magicSignalLatchedRef.current[chosenSym] = true;
    isLastTradeHunterRef.current = hunterKickstarted;
    lastOverUnderMagicEpochRef.current = chosenTrade.tickKey;
    setIsAutoTrading(true);

    placeTrade(
      { type: chosenTrade.type, barrier: chosenTrade.barrier, symbol: chosenTrade.symbol },
      chosenTrade.tickOverride
    )
      .then((trade) => {
        if (trade) pendingTradesRef.current = [trade];
        else setIsAutoTrading(false);
      })
      .catch((err) => {
        console.error('Over Under Magic auto-trade error:', err);
        setIsAutoTrading(false);
      });
  }, [
    isConnected,
    isMonitoring,
    activeRobotId,
    isAutoTrading,
    isHunterEnabled,
    isHunterActive,
    currentTicks,
    magicMultiPulse,
    selectedSymbol,
    strategyParams.overBarrier,
    strategyParams.underBarrier,
    strategyParams.magicDominanceDiffThreshold,
    strategyParams.magicMultiMarketEnabled,
    magicMultiMarketsKey,
    executionSettings.isRecoveryBarrierEnabled,
    executionSettings.overRecoveryBarrier,
    executionSettings.underRecoveryBarrier,
    executionSettings.tradeOver,
    executionSettings.tradeUnder,
    executionSettings.consecutiveCount,
    executionSettings.entryDigits,
    placeTrade,
  ]);

  const syncDerivSettlements = useCallback(() => {
    if (ws.current && ws.current.readyState === WebSocket.OPEN) {
      try {
        ws.current.send(JSON.stringify({ profit_table: 1, limit: 20, description: 1 }));
      } catch {}
    }
    proposalSentAtRef.current = {};
    const overB = parseInt(strategyParamsRef.current.overBarrier || '4', 10);
    const underB = parseInt(strategyParamsRef.current.underBarrier || '5', 10);
    const dexB = parseInt(strategyParamsRef.current.dexBarrier ?? '4', 10);
    fetchProposal('EVEN');
    fetchProposal('ODD');
    if (!Number.isNaN(overB)) fetchProposal('OVER', overB);
    if (!Number.isNaN(underB)) fetchProposal('UNDER', underB);
    if (!Number.isNaN(dexB)) {
      fetchProposal('OVER', dexB);
      fetchProposal('UNDER', 9 - dexB);
    }
  }, [fetchProposal]);

  return (
    <DerivContext.Provider value={{ 
      authState, markets, currentTicks, history, selectedSymbol, setSelectedSymbol, 
      strategyType, setStrategyType, strategyParams, 
      setStrategyParams: (p) => setStrategyParams(v => ({...v, ...p})), 
      executionSettings, setExecutionSettings: (s) => {
        const patch = { ...s };
        if (patch.isVirtualShiftsEnabled === true && patch.isLossHookEnabled !== true) {
          patch.isLossHookEnabled = false;
        } else if (patch.isLossHookEnabled === true && patch.isVirtualShiftsEnabled !== true) {
          patch.isVirtualShiftsEnabled = false;
        }
        if (patch.isVirtualShiftsEnabled === false) {
          consecutiveRealLossesRef.current = 0;
          isVirtualShiftedRef.current = false;
          setConsecutiveRealLosses(0);
          setIsVirtualShifted(false);
        }
        if (patch.isLossHookEnabled === false) {
          consecutiveVirtualLossesRef.current = 0;
          isHuntingInRealRef.current = false;
          setConsecutiveVirtualLosses(0);
          setIsHuntingInReal(false);
        }
        if (patch.isRatioRecoveryEnabled === false) {
          ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
          setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
          if (typeof window !== 'undefined') {
            localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
          }
        }
        setExecutionSettings(v => ({...v, ...patch}));
      }, 
      sessionProtocol, setSessionProtocol: (p) => setSessionProtocol(v => ({...v, ...p})), 
      setSaveSettingsEnabled,
      login, 
      adminLogin: (email, pass) => email === 'admin' && pass === 'password', 
      logout, 
      placeTrade: async (p) => {
        setIsAutoTrading(true);
        const t = await placeTrade(p);
        if (t) pendingTradesRef.current = [t];
        else setIsAutoTrading(false);
      }, 
      clearHistory: () => {
        setHistory([]);
        historyRef.current = [];
        currentMartingaleLevelRef.current = 0;
        setCurrentMartingaleLevel(0);
        consecutiveRealLossesRef.current = 0;
        setConsecutiveRealLosses(0);
        isVirtualShiftedRef.current = false;
        setIsVirtualShifted(false);
        consecutiveVirtualLossesRef.current = 0;
        setConsecutiveVirtualLosses(0);
        isHuntingInRealRef.current = false;
        setIsHuntingInReal(false);
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        addUpStepRef.current = 0;
        addUpStakeRef.current = 0;
        setAddUpStep(0);
        ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
        setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
        lastAiTradeSignalKeyRef.current = null;
        lastOverUnderMagicEpochRef.current = null;
        magicSignalLatchedRef.current = {};
        const isTradingRunning = isMonitoringRef.current || isMonitoringDexRef.current;
        const resetTimer = isTradingRunning
          ? { accumulatedMs: 0, startedAt: Date.now() }
          : { accumulatedMs: 0, startedAt: null };
        tradeTimerRef.current = resetTimer;
        setTradeTimer(resetTimer);
        if (typeof window !== 'undefined') {
          localStorage.removeItem(TRADE_HISTORY_STORAGE_KEY);
          localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
          if (isTradingRunning) {
            localStorage.setItem(TRADE_TIMER_STORAGE_KEY, JSON.stringify(resetTimer));
          } else {
            localStorage.removeItem(TRADE_TIMER_STORAGE_KEY);
          }
        }
      }, 
      isAutoTrading, isBotEnabled, setIsBotEnabled, isHunterEnabled, isHunterActive, setIsHunterEnabled, 
      isMonitoring,
      setIsMonitoring: (val) => {
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        lastAiTradeSignalKeyRef.current = null;
        lastOverUnderMagicEpochRef.current = null;
        magicSignalLatchedRef.current = {};
        if (val) {
          consecutiveVirtualLossesRef.current = 0;
          setConsecutiveVirtualLosses(0);
          isHuntingInRealRef.current = false;
          setIsHuntingInReal(false);
          consecutiveRealLossesRef.current = 0;
          setConsecutiveRealLosses(0);
          isVirtualShiftedRef.current = false;
          setIsVirtualShifted(false);
          addUpStepRef.current = 0;
          addUpStakeRef.current = 0;
          setAddUpStep(0);
        }
        setIsMonitoring(val);
      }, 
      stopBotSession: () => setIsAutoTrading(false), switchAccount, 
      isInitializing, isAuthorizing, overrides: [], updateOverride: () => {}, 
      deleteOverride: () => {}, 
      dynamicPayout, dynamicOverPayout, dynamicUnderPayout, 
      dynamicOverPayouts, dynamicUnderPayouts, fetchProposal, 
      terminalMessage, setTerminalMessage, acknowledgeTerminalMessage: () => setTerminalMessage(null), 
      sessionStartingBalance: null, sessionStartTime: null, currentMartingaleLevel, 
      isWaitingForSignal: !magicSignal, activeRobotId, 
      setActiveRobotId: (id) => {
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        lastAiTradeSignalKeyRef.current = null;
        lastOverUnderMagicEpochRef.current = null;
        magicSignalLatchedRef.current = {};
        addUpStepRef.current = 0;
        addUpStakeRef.current = 0;
        setAddUpStep(0);
        setActiveRobotId(id);
      }, 
      matchedDigits, protocolStatus: {
        message: executionSettings.isLossHookEnabled
          ? (isHuntingInReal
              ? (executionSettings.isRatioRecoveryEnabled
                  ? `REAL NODE ACTIVE · RATIO ${ratioRecoveryState.mode === 0 ? 'DEFAULT' : `MODE ${ratioRecoveryState.mode}`}`
                  : `REAL NODE ACTIVE (RECOVERY LVL ${currentMartingaleLevel})`)
              : `VIRTUAL NODE: ${consecutiveVirtualLosses}/${executionSettings.lossHook} LOSSES`)
          : (executionSettings.isVirtualShiftsEnabled && isVirtualShifted)
            ? `VIRTUAL SHIFT ACTIVE (MTG LVL ${currentMartingaleLevel} PAUSED)`
            : executionSettings.isRatioRecoveryEnabled
              ? (ratioRecoveryState.mode === 0
                  ? (ratioRecoveryState.awaitingBaseWin ||
                     ratioRecoveryState.consecutiveLossesInMode >= (parseInt(executionSettings.ratioConsecutivesToSwitch || '3', 10) || 3)
                      ? `RATIO WAIT WIN ($${executionSettings.stake}) · LOSS $${ratioRecoveryState.defaultStageLoss.toFixed(2)} (${ratioRecoveryState.consecutiveLossesInMode}/${executionSettings.ratioConsecutivesToSwitch || '3'})`
                      : ratioRecoveryState.defaultStageLoss > 0
                        ? `RATIO COUNT · LOSS $${ratioRecoveryState.defaultStageLoss.toFixed(2)} (${ratioRecoveryState.consecutiveLossesInMode}/${executionSettings.ratioConsecutivesToSwitch || '3'})`
                        : 'RATIO RECOVERY · BASE STAKE')
                  : ratioRecoveryState.awaitingBaseWin
                    ? `RATIO BASE RESET ($${executionSettings.stake}) · POOL $${ratioRecoveryState.modePoolTarget.toFixed(2)}`
                    : `RATIO STEP RECOVERY · POOL $${ratioRecoveryState.modePoolTarget.toFixed(2)} (STEP $${ratioRecoveryState.stepTargetProfit.toFixed(2)})`)
              : executionSettings.isVirtualShiftsEnabled
                ? `REAL ACCOUNT · ${consecutiveRealLosses}/${Math.max(1, parseInt(executionSettings.virtualShifts || '2', 10) || 2)} LOSSES TO SHIFT · LVL ${currentMartingaleLevel}`
                : (isHunterEnabled && isHunterActive)
                  ? (executionSettings.isHunterCountEnabled
                      ? `HUNTER ACTIVE · RECOVERY STRIKES (${dexHunterCount}/${Math.max(1, parseInt(executionSettings.hunterCount || '3', 10) || 3)})`
                      : 'HUNTER ACTIVE · RECOVERY STRIKES')
                  : executionSettings.isAutoMartingaleEnabled && currentMartingaleLevel > 0
                    ? `AUTO MTG LVL ${currentMartingaleLevel} · RECOVER $${calcAutoMartingaleLoss(history, currentMartingaleLevel).toFixed(2)}`
                    : (currentMartingaleLevel > 0
                        ? `RECOVERY LEVEL ${currentMartingaleLevel}`
                        : (isHunterEnabled
                            ? 'HUNTER ARMED · WAITING FOR SIGNAL'
                            : 'BASE STRIKE ACTIVE')),
      },
      isConnected,
      isReconnecting,
      networkGlitch,
      networkStrength,
      networkLatencyMs,
      networkQuality,
      aiGaps,
      refreshCountdown,
      isAnalyzingDex, historicalAnalysis,
      isMonitoringDex,
      setIsMonitoringDex: (val) => {
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        if (val) {
          setConsecutiveVirtualLosses(0);
          setIsHuntingInReal(false);
          consecutiveRealLossesRef.current = 0;
          setConsecutiveRealLosses(0);
          isVirtualShiftedRef.current = false;
          setIsVirtualShifted(false);
        }
        setIsMonitoringDex(val);
      },
      dexHunterCount,
      highestPeakValue: 0,
      resetDexPeak: () => setHistoricalAnalysis(null),
      fetchHistoricalData,
      addUpStep,
      magicSignal,
      savedTokens,
      removeSavedToken,
      tradeTimer,
      isTradingActive: isMonitoring || isMonitoringDex,
      contractYields,
      getContractYield,
      ratioRecoveryState,
      totalPnlState,
      setTotalPnlEnabled: (enabled: boolean) => {
        const next: TotalPnlState = {
          ...totalPnlStateRef.current,
          isEnabled: enabled,
          ...(enabled ? {} : { resetEndsAt: null, resumeMonitoring: false, resumeMonitoringDex: false }),
        };
        totalPnlStateRef.current = next;
        setTotalPnlState(next);
        if (typeof window !== 'undefined' && !isSessionResettingRef.current) {
          try {
            localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(next));
          } catch (err) {
            console.error('Failed to persist Total PnL toggle:', err);
          }
        }
      },
      updateTotalPnlConfig: (config) => {
        const next: TotalPnlState = {
          ...totalPnlStateRef.current,
          ...config,
        };
        totalPnlStateRef.current = next;
        setTotalPnlState(next);
        if (typeof window !== 'undefined' && !isSessionResettingRef.current) {
          try {
            localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(next));
          } catch (err) {
            console.error('Failed to persist Total PnL config:', err);
          }
        }
      },
      resetTotalPnl: () => {
        const prev = totalPnlStateRef.current;
        const cleared: TotalPnlState = {
          ...DEFAULT_TOTAL_PNL_STATE,
          isEnabled: prev.isEnabled,
          targetAmount: prev.targetAmount,
          resetDurationMinutes: prev.resetDurationMinutes,
        };
        totalPnlStateRef.current = cleared;
        setTotalPnlState(cleared);
        const nextProto: SessionProtocolSettings = {
          ...sessionProtocolRef.current,
          cumulativeProfit: 0,
          cumulativeLoss: 0,
          sessionCount: 0,
        };
        sessionProtocolRef.current = nextProto;
        setSessionProtocol(nextProto);
        if (typeof window !== 'undefined') {
          if (cleared.isEnabled || cleared.targetAmount) {
            localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(cleared));
          } else {
            localStorage.removeItem(TOTAL_PNL_STORAGE_KEY);
          }
          localStorage.setItem('deriv_protocol', JSON.stringify(nextProto));
        }
        toast({
          title: 'Total PnL Reset',
          description: 'Total PnL, session count, max consecutive, and max stake have been reset to zero.',
        });
      },
      completeTotalPnlResetCooldown,
      payoutChecklist,
      syncDerivSettlements,
      backtestPack,
      savedBacktestPackMetas,
      backtestSyncProgress,
      backtestAppendLive,
      setBacktestAppendLive,
      syncBacktestPack,
      syncBacktestPackByCount,
      syncBacktestPackByDate,
      syncMultipleBacktestPacks,
      loadSavedBacktestPack,
      deleteSavedBacktestPack,
      clearAllSavedBacktestPacks,
      cancelBacktestSync,
      clearBacktestPack,
      applyBacktestPatternsToDex,
    }}>
      {children}
    </DerivContext.Provider>
  );
}

export const useDeriv = () => { const context = useContext(DerivContext); if (!context) throw new Error('useDeriv error'); return context; };
