"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useDeriv } from '@/components/deriv-provider';
import { useToast } from '@/hooks/use-toast';
import { getDerivVolatilityLimits, loadSymbolBacktestPackFromStore } from '@/lib/backtest-pack';
import {
  BACKTEST_STRATEGIES,
  type BacktestAnalysisProgress,
  type BacktestConfig,
  type BacktestRecoveryMode,
  type BacktestRunnerState,
  type BacktestStrategyId,
  computeBacktestAiGaps,
  computeBacktestMatchMissingDigits,
  computeDailyProfitBreakdown,
  createInitialBacktestState,
  runFullBacktestAnalysisAsync,
  stepBacktestRunner,
} from '@/lib/backtest-engine';
import {
  type MultiMarketIndividualOptimizationSummary,
  type MultiMarketOptimizationProgress,
  type OptimizationConstraints,
  type OptimizationProgress,
  type OptimizationSummary,
  type OptimizedCandidateResult,
  type OptimizerAiMode,
  type OptimizerResetMode,
  type OptimizerScanDepth,
  type OptimizerScopeMode,
  type UnifiedCrossMarketCandidate,
  type UnifiedCrossMarketOptimizationSummary,
  optimizeBacktestStrategyAsync,
  optimizeMultipleMarketsIndividuallyAsync,
  optimizeUnifiedCrossMarketAsync,
} from '@/lib/backtest-optimizer';
import { getContractYieldKey } from '@/lib/ratio-recovery';
import { TARGET_NET_YIELDS, getMarketPrecision } from '@/lib/simulation-engine';
import type { BacktestTickPack } from '@/lib/deriv-types';
import {
  AlertTriangle,
  Archive,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  FastForward,
  FlaskConical,
  Gauge,
  Globe,
  History,
  Layers,
  Loader2,
  Minus,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  StepForward,
  Trash2,
  TrendingDown,
  TrendingUp,
  Trophy,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useMultiMarketLive } from '@/components/multi-market-live-provider';
import { MultiMarketScannerDialog } from './multi-market-scanner-dialog';
import { PortfolioBacktestTab } from './portfolio-backtest-tab';

interface BacktestPackPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const SPEED_PRESETS = [1, 2, 5, 15, 50, 200, 500];
const DAY_PRESETS = [1, 3, 7, 14, 21, 30, 60];

function formatTradeType(type: string, barrier?: number): string {
  switch (type) {
    case 'even':
      return 'EVEN';
    case 'odd':
      return 'ODD';
    case 'over':
      return `OVER ${barrier ?? 4}`;
    case 'under':
      return `UNDER ${barrier ?? 5}`;
    case 'match':
      return `MATCH ${barrier ?? 0}`;
    default:
      return String(type).toUpperCase();
  }
}

export function BacktestPackPanel({ open, onOpenChange }: BacktestPackPanelProps) {
  const {
    selectedSymbol,
    setSelectedSymbol,
    markets,
    authState,
    setStrategyType,
    strategyParams,
    setStrategyParams,
    executionSettings,
    setExecutionSettings,
    isHunterEnabled,
    setIsHunterEnabled,
    setActiveRobotId,
    getContractYield,
    payoutChecklist,
    contractYields,
    backtestPack,
    savedBacktestPackMetas,
    loadSavedBacktestPack,
    backtestSyncProgress,
    backtestAppendLive,
    setBacktestAppendLive,
    syncBacktestPack,
    syncBacktestPackByCount,
    syncBacktestPackByDate,
    cancelBacktestSync,
    clearBacktestPack,
    applyBacktestPatternsToDex,
  } = useDeriv();
  const { addSlots: addMultiLiveSlots, slotConfigs: multiLiveSlotConfigs } = useMultiMarketLive();
  const { toast } = useToast();

  const activeMarket = markets.find((m) => m.symbol === selectedSymbol);
  const limitInfo = useMemo(
    () => getDerivVolatilityLimits(selectedSymbol, activeMarket?.display_name),
    [selectedSymbol, activeMarket?.display_name]
  );

  const [loadMode, setLoadMode] = useState<'days' | 'count' | 'date'>('days');
  const [daysInput, setDaysInput] = useState<string>('1');
  const [countInput, setCountInput] = useState<string>('1000');
  const [selectedDate, setSelectedDate] = useState<Date | undefined>(undefined);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [multiScannerOpen, setMultiScannerOpen] = useState(false);

  const initialBalanceDefault = useMemo(() => {
    const bal = authState.balance ?? 0;
    return bal >= 10 ? Math.round(bal * 100) / 100 : 1000;
  }, [authState.balance]);

  const parseIntClamped = useCallback(
    (raw: string | undefined, fallback: number, min: number, max: number): number => {
      const parsed = parseInt(raw ?? '', 10);
      const base = Number.isFinite(parsed) ? parsed : fallback;
      return Math.max(min, Math.min(max, base));
    },
    []
  );

  const buildConfigFromLive = useCallback(
    (
      strategyOverride?: BacktestStrategyId,
      prevConfig?: BacktestConfig
    ): BacktestConfig => {
      const strategy: BacktestStrategyId =
        strategyOverride ??
        (strategyParams.dexAnalysisMode === 'over_under'
          ? 'dex_over_under'
          : 'dex_even_odd');
      const useAiOverBarrier =
        strategy === 'ai_trade' || strategy === 'over_under_dominance';
      const overBarrierRaw = useAiOverBarrier
        ? strategyParams.overBarrier ?? '4'
        : strategyParams.dexBarrier ?? '4';

      const stakeParsed = parseFloat(executionSettings.stake || '0.35');
      const tpParsed = parseFloat(executionSettings.takeProfit || '10');
      const slParsed = parseFloat(executionSettings.stopLoss || '50');
      const mtgParsed = parseFloat(executionSettings.martingale || '2.1');

      return {
        strategy,
        speedLimit: prevConfig?.speedLimit ?? 5,
        initialBalance: prevConfig?.initialBalance ?? initialBalanceDefault,
        stake: Number.isFinite(stakeParsed) && stakeParsed >= 0.35 ? stakeParsed : 0.35,
        takeProfit: Number.isFinite(tpParsed) && tpParsed >= 0 ? tpParsed : 0,
        stopLoss: Number.isFinite(slParsed) && slParsed >= 0 ? slParsed : 0,
        recoveryMode:
          strategy === 'digit_match'
            ? 'standard'
            : executionSettings.isRatioRecoveryEnabled
            ? 'ratio_recovery'
            : executionSettings.isAutoMartingaleEnabled
            ? 'auto_martingale'
            : 'standard',
        martingaleMultiplier: Number.isFinite(mtgParsed) && mtgParsed >= 1 ? mtgParsed : 2.1,
        maxMartingale: parseIntClamped(executionSettings.maxMartingale, 0, 0, 50),
        maxMartingaleAction: executionSettings.maxMartingaleAction || 'reset',
        maxLimitMode: executionSettings.maxLimitMode ?? 'consecutive',
        maxStakeLimit: Math.max(0, parseFloat(executionSettings.maxStakeLimit || '0') || 0),
        isHunterEnabled: Boolean(isHunterEnabled),
        isHunterCountEnabled: Boolean(executionSettings.isHunterCountEnabled),
        hunterCountLimit: executionSettings.isHunterCountEnabled
          ? parseIntClamped(executionSettings.hunterCount, 3, 1, 20)
          : 0,
        isVirtualShiftsEnabled:
          Boolean(executionSettings.isVirtualShiftsEnabled) &&
          !Boolean(executionSettings.isLossHookEnabled),
        virtualShiftsThreshold: parseIntClamped(executionSettings.virtualShifts, 2, 1, 20),
        isLossHookEnabled: Boolean(executionSettings.isLossHookEnabled),
        lossHookThreshold: parseIntClamped(executionSettings.lossHook, 1, 1, 50),
        barrier: parseIntClamped(overBarrierRaw, 4, 0, 8),
        underBarrier: parseIntClamped(strategyParams.underBarrier, 5, 1, 9),
        matchDigit: parseIntClamped(strategyParams.matchDigit, 0, 0, 9),
        matchStrategy: strategyParams.matchStrategy === 'input' ? 'input' : 'scanner',
        matchDigitsToAnalyze: parseIntClamped(executionSettings.digitsToAnalyze, 1, 1, 5),
        matchTickSample: parseIntClamped(executionSettings.tickSample, 30, 1, 5000),
        dexTickCount: parseIntClamped(strategyParams.dexTickCount, 1000, 50, 5000),
        dexPatternMinLen: parseIntClamped(strategyParams.dexPatternMinLen, 2, 2, 7),
        dexPatternMaxLen: parseIntClamped(strategyParams.dexPatternMaxLen, 4, 2, 8),
        streakTarget: parseIntClamped(strategyParams.dexTargetStreak, 3, 2, 10),
        aiScannerMode: strategyParams.aiScannerMode || 'over_under',
        aiTickSample: parseIntClamped(executionSettings.tickSample, 20, 1, 5000),
        aiMissingDigitsCount: parseIntClamped(strategyParams.aiMissingDigitsCount, 3, 1, 9),
        ratioConsecutivesToSwitch: parseIntClamped(
          executionSettings.ratioConsecutivesToSwitch,
          3,
          1,
          50
        ),
        ratioStepRecovery: parseIntClamped(executionSettings.ratioStepRecovery, 3, 1, 50),
      };
    },
    [
      strategyParams,
      executionSettings,
      isHunterEnabled,
      initialBalanceDefault,
      parseIntClamped,
    ]
  );

  const [config, setConfig] = useState<BacktestConfig>(() => buildConfigFromLive());

  const [runner, setRunner] = useState<BacktestRunnerState>(() =>
    createInitialBacktestState(initialBalanceDefault)
  );
  const [workspaceTab, setWorkspaceTab] = useState<'replay' | 'optimizer' | 'portfolio'>('replay');
  const [isAnalyzingAll, setIsAnalyzingAll] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState<BacktestAnalysisProgress | null>(null);
  const [visibleTradesLimit, setVisibleTradesLimit] = useState(200);
  const [historyViewMode, setHistoryViewMode] = useState<'trades' | 'daily'>('trades');
  const [selectedHistoryDate, setSelectedHistoryDate] = useState<string | null>(null);
  const cancelAnalysisRef = useRef(false);

  const [optConstraints, setOptConstraints] = useState<OptimizationConstraints>(() => {
    const initialCfg = buildConfigFromLive();
    const rawMaxMtg = parseInt(executionSettings.maxMartingale || '5', 10);
    const rawStakeLimit = initialCfg.maxStakeLimit ?? 0;
    const safeStakeLimit =
      rawStakeLimit > 0 && rawStakeLimit >= initialCfg.stake
        ? rawStakeLimit
        : Math.max(5, Math.round(initialCfg.stake * 4 * 100) / 100);
    return {
      strategy: initialCfg.strategy,
      initialBalance: initialCfg.initialBalance,
      stake: initialCfg.stake,
      takeProfit: 0, // 0 = run full tick pack to compare true Final PnL across every configuration
      stopLoss: initialCfg.stopLoss > 0 ? initialCfg.stopLoss : 50,
      maxMartingaleAllowed: Number.isFinite(rawMaxMtg) && rawMaxMtg >= 1 ? rawMaxMtg : 5,
      maxStakeAllowed: safeStakeLimit,
      maxLimitMode: initialCfg.maxLimitMode ?? 'consecutive',
      resetMode: 'both',
      scanDepth: 'balanced',
      stdMultMin: initialCfg.strategy === 'digit_match' ? 1.0 : 1.5,
      stdMultMax: initialCfg.strategy === 'digit_match' ? 2.4 : 2.5,
      profitRangeMin: 0,
      profitRangeMax: 0,
      maxDailyDrawdown: 0,
      aiScannerMode: initialCfg.aiScannerMode || 'over_under',
      aiOverBarrier: initialCfg.barrier,
      aiUnderBarrier: initialCfg.underBarrier,
      aiWindowMin: 5,
      aiWindowMax: 30,
      aiMissingMin: 1,
      aiMissingMax: 5,
      matchDigitsMin: 1,
      matchDigitsMax: 3,
      matchSampleMin: 15,
      matchSampleMax: 60,
    };
  });
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [optScope, setOptScope] = useState<OptimizerScopeMode>('single');
  const [optSelectedSymbols, setOptSelectedSymbols] = useState<string[]>([]);
  const [optProgress, setOptProgress] = useState<OptimizationProgress | null>(null);
  const [multiOptProgress, setMultiOptProgress] = useState<MultiMarketOptimizationProgress | null>(null);
  const [optSummary, setOptSummary] = useState<OptimizationSummary | null>(null);
  const [multiIndividualSummary, setMultiIndividualSummary] =
    useState<MultiMarketIndividualOptimizationSummary | null>(null);
  const [multiUnifiedSummary, setMultiUnifiedSummary] =
    useState<UnifiedCrossMarketOptimizationSummary | null>(null);
  const [expandedIndividualMarket, setExpandedIndividualMarket] = useState<Record<string, boolean>>({});
  const cancelOptRef = useRef(false);
  const pendingReplayLoadRef = useRef<{
    sig: string;
    config: BacktestConfig;
    state: BacktestRunnerState;
  } | null>(null);
  const [appliedLiveTag, setAppliedLiveTag] = useState<string | null>(null);
  const appliedLiveTimerRef = useRef<number | null>(null);

  const savedMetaBySymbol = useMemo(() => {
    const map = new Map<string, (typeof savedBacktestPackMetas)[number]>();
    for (const meta of savedBacktestPackMetas) {
      map.set(meta.symbol, meta);
    }
    return map;
  }, [savedBacktestPackMetas]);

  const marketNameBySymbol = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of markets) {
      map.set(m.symbol, m.display_name || m.symbol);
    }
    return map;
  }, [markets]);

  // Keep selected multi-market symbols synced with available saved packs
  useEffect(() => {
    if (savedBacktestPackMetas.length === 0) {
      setOptSelectedSymbols([]);
      return;
    }
    setOptSelectedSymbols((prev) => {
      const valid = prev.filter((s) => savedMetaBySymbol.has(s));
      if (valid.length > 0) return valid;
      return savedBacktestPackMetas.map((m) => m.symbol);
    });
  }, [savedBacktestPackMetas, savedMetaBySymbol]);

  const selectedValidOptSymbols = useMemo(
    () => optSelectedSymbols.filter((s) => {
      const meta = savedMetaBySymbol.get(s);
      return meta !== undefined && meta.tickCount >= 20;
    }),
    [optSelectedSymbols, savedMetaBySymbol]
  );

  useEffect(() => {
    return () => {
      if (appliedLiveTimerRef.current !== null) {
        window.clearTimeout(appliedLiveTimerRef.current);
      }
    };
  }, []);

  // Refs allow smooth speed/strategy adjustments mid-replay without dropping ticks
  const configRef = useRef(config);
  configRef.current = config;

  const packRef = useRef(backtestPack);
  packRef.current = backtestPack;

  const yieldResolverRef = useRef(getContractYield);
  yieldResolverRef.current = getContractYield;

  const payoutChecklistRef = useRef(payoutChecklist);
  payoutChecklistRef.current = payoutChecklist;

  const contractYieldsRef = useRef(contractYields);
  contractYieldsRef.current = contractYields;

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

  const appendLiveRef = useRef(backtestAppendLive);
  appendLiveRef.current = backtestAppendLive;

  // Reset runner cleanly ONLY when a brand new tick pack is loaded or cleared (NOT when live ticks append)
  const packSignature = backtestPack
    ? `${backtestPack.symbol}-${backtestPack.syncedAt}`
    : 'none';
  const prevPackSigRef = useRef<string>(packSignature);

  useEffect(() => {
    if (prevPackSigRef.current !== packSignature) {
      prevPackSigRef.current = packSignature;
      cancelAnalysisRef.current = true;
      setIsAnalyzingAll(false);
      setAnalysisProgress(null);
      setOptSummary(null);
      setVisibleTradesLimit(200);
      setSelectedHistoryDate(null);

      // If switching packs directly from a multi-market optimization card, preserve its exact config & verified trades
      const pending = pendingReplayLoadRef.current;
      if (pending && pending.sig === packSignature) {
        pendingReplayLoadRef.current = null;
        setConfig(pending.config);
        setRunner(pending.state);
        return;
      }

      cancelOptRef.current = true;
      setIsOptimizing(false);
      setOptProgress(null);
      setMultiOptProgress(null);
      setRunner(createInitialBacktestState(configRef.current.initialBalance));
    }
  }, [packSignature]);

  // Pause replay and cancel any running full-pack analysis/optimization if dialog closes
  useEffect(() => {
    if (!open) {
      cancelAnalysisRef.current = true;
      cancelOptRef.current = true;
      setRunner((prev) => (prev.status === 'running' ? { ...prev, status: 'paused' } : prev));
    }
  }, [open]);

  const parsedDays = useMemo(() => {
    const num = parseFloat(daysInput);
    if (!Number.isFinite(num) || num <= 0) return 1;
    return Math.min(limitInfo.maxDays, Math.max(0.25, num));
  }, [daysInput, limitInfo.maxDays]);

  const parsedCount = useMemo(() => {
    const num = parseInt(countInput, 10);
    if (!Number.isFinite(num) || num <= 0) return 1000;
    return Math.min(200000, Math.max(50, num));
  }, [countInput]);

  const estimatedTicks =
    loadMode === 'count'
      ? parsedCount
      : loadMode === 'date'
        ? limitInfo.ticksPerDay
        : Math.round(parsedDays * limitInfo.ticksPerDay);

  const selectedDateIso = selectedDate ? format(selectedDate, 'yyyy-MM-dd') : null;

  const handleSelectCalendarDate = async (date: Date | undefined) => {
    if (!date || backtestSyncProgress.isSyncing) return;
    setSelectedDate(date);
    setLoadMode('date');
    setCalendarOpen(false);
    const iso = format(date, 'yyyy-MM-dd');
    const loaded = await syncBacktestPackByDate(iso, selectedSymbol);
    if (loaded) {
      setRunner(createInitialBacktestState(config.initialBalance));
    }
  };

  const handleLoadPack = async () => {
    const loaded =
      loadMode === 'count'
        ? await syncBacktestPackByCount(parsedCount, selectedSymbol)
        : loadMode === 'date' && selectedDateIso
          ? await syncBacktestPackByDate(selectedDateIso, selectedSymbol)
          : await syncBacktestPack(parsedDays, selectedSymbol);
    if (loaded) {
      setRunner(createInitialBacktestState(config.initialBalance));
    }
  };

  // Playback loop driven by config.speedLimit (ticks/sec)
  useEffect(() => {
    if (!open || runner.status !== 'running' || !packRef.current) return;

    const speed = Math.max(1, Math.min(1000, config.speedLimit || 1));
    const intervalMs = speed <= 20 ? Math.max(50, Math.round(1000 / speed)) : 50;
    const batchSize = speed <= 20 ? 1 : Math.max(1, Math.round(speed / 20));

    const timer = window.setInterval(() => {
      const activePack = packRef.current;
      if (!activePack) return;

      setRunner((prev) => {
        if (prev.status !== 'running') return prev;
        if (prev.cursor >= activePack.tickCount) return prev;
        let next = prev;
        for (let i = 0; i < batchSize; i++) {
          next = stepBacktestRunner(
            next,
            activePack,
            configRef.current,
            yieldResolverRef.current,
            { waitForLiveTicks: appendLiveRef.current }
          );
          if (next.status !== 'running' || next.cursor >= activePack.tickCount) break;
        }
        return next;
      });
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [open, runner.status, config.speedLimit]);

  const handleTogglePlay = useCallback(() => {
    if (!backtestPack || backtestPack.tickCount === 0) return;

    setRunner((prev) => {
      if (prev.status === 'running') {
        return { ...prev, status: 'paused' };
      }
      const isHardStop =
        prev.status === 'stopped_tp' ||
        prev.status === 'stopped_sl' ||
        prev.status === 'stopped_max_mtg' ||
        prev.status === 'stopped_hunter';

      if (isHardStop) {
        const fresh = createInitialBacktestState(configRef.current.initialBalance);
        return { ...fresh, status: 'running' };
      }

      if (prev.status === 'completed' || prev.cursor >= backtestPack.tickCount) {
        if (appendLiveRef.current) {
          return { ...prev, status: 'running', stopReason: null };
        }
        const fresh = createInitialBacktestState(configRef.current.initialBalance);
        return { ...fresh, status: 'running' };
      }

      return { ...prev, status: 'running', stopReason: null };
    });
  }, [backtestPack]);

  const handleStepOne = useCallback(() => {
    if (!backtestPack || backtestPack.tickCount === 0) return;
    setRunner((prev) => {
      const paused = prev.status === 'running' ? { ...prev, status: 'paused' as const } : prev;
      return stepBacktestRunner(paused, backtestPack, configRef.current, yieldResolverRef.current, {
        waitForLiveTicks: appendLiveRef.current,
      });
    });
  }, [backtestPack]);

  const handleWarmup200 = useCallback(() => {
    if (!backtestPack || backtestPack.tickCount === 0) return;
    setRunner((prev) => {
      let next = prev.status === 'running' ? { ...prev, status: 'paused' as const } : prev;
      for (let i = 0; i < 200; i++) {
        const stepped = stepBacktestRunner(
          next,
          backtestPack,
          configRef.current,
          yieldResolverRef.current
        );
        if (stepped === next) break;
        next = stepped;
        if (
          next.status === 'completed' ||
          next.status === 'stopped_tp' ||
          next.status === 'stopped_sl' ||
          next.status === 'stopped_max_mtg' ||
          next.status === 'stopped_hunter'
        ) {
          break;
        }
      }
      return next;
    });
  }, [backtestPack]);

  const handleResetReplay = useCallback(() => {
    cancelAnalysisRef.current = true;
    setIsAnalyzingAll(false);
    setAnalysisProgress(null);
    setVisibleTradesLimit(200);
    setSelectedHistoryDate(null);
    setRunner(createInitialBacktestState(configRef.current.initialBalance));
  }, []);

  const handleAnalyzeAll = useCallback(async () => {
    const activePack = packRef.current;
    if (!activePack || activePack.tickCount === 0) return;

    if (isAnalyzingAll) {
      cancelAnalysisRef.current = true;
      return;
    }

    // Stop any live replay playback before running full-pack analysis
    setRunner((prev) => (prev.status === 'running' ? { ...prev, status: 'paused' } : prev));
    cancelAnalysisRef.current = false;
    setIsAnalyzingAll(true);
    setVisibleTradesLimit(200);
    setSelectedHistoryDate(null);
    setAnalysisProgress({
      processedTicks: 0,
      totalTicks: activePack.tickCount,
      percent: 0,
      tradesFound: 0,
    });

    try {
      const { state } = await runFullBacktestAnalysisAsync({
        pack: activePack,
        config: configRef.current,
        payoutRatioResolver: yieldResolverRef.current,
        onProgress: (p) => setAnalysisProgress(p),
        shouldCancel: () => cancelAnalysisRef.current,
      });
      setRunner(state);
    } finally {
      setIsAnalyzingAll(false);
      setAnalysisProgress(null);
    }
  }, [isAnalyzingAll]);

  const handleSyncFromLive = useCallback(() => {
    setConfig((prev) => buildConfigFromLive(prev.strategy, prev));
  }, [buildConfigFromLive]);

  const handleRunOptimization = useCallback(async () => {
    if (isOptimizing) {
      cancelOptRef.current = true;
      return;
    }

    if (optScope === 'single') {
      const activePack = packRef.current;
      if (!activePack || activePack.tickCount < 20) return;

      cancelAnalysisRef.current = true;
      setIsAnalyzingAll(false);
      setAnalysisProgress(null);
      setRunner((prev) => (prev.status === 'running' ? { ...prev, status: 'paused' } : prev));

      cancelOptRef.current = false;
      setIsOptimizing(true);
      setOptSummary(null);
      setMultiOptProgress(null);
      setOptProgress({
        phase: 'signals',
        label: 'Preparing strategy optimizer...',
        testedCount: 0,
        totalCount: 1,
        percent: 1,
        passedCount: 0,
        bestNetPnl: null,
      });

      try {
        const summary = await optimizeBacktestStrategyAsync({
          pack: activePack,
          baseConfig: configRef.current,
          constraints: optConstraints,
          payoutRatioResolver: yieldResolverRef.current,
          onProgress: (p) => setOptProgress(p),
          shouldCancel: () => cancelOptRef.current,
        });
        if (!summary.cancelled) {
          setOptSummary(summary);
        }
      } finally {
        setIsOptimizing(false);
        setOptProgress(null);
      }
      return;
    }

    // Multi-market modes: load every selected saved pack from IndexedDB
    if (selectedValidOptSymbols.length === 0) {
      toast({
        title: 'Select Saved Markets',
        description: 'Choose at least one downloaded market (or open Download Markets) to run multi-market optimization.',
        variant: 'destructive',
      });
      return;
    }

    cancelAnalysisRef.current = true;
    setIsAnalyzingAll(false);
    setAnalysisProgress(null);
    setRunner((prev) => (prev.status === 'running' ? { ...prev, status: 'paused' } : prev));

    cancelOptRef.current = false;
    setIsOptimizing(true);
    setOptProgress(null);
    setMultiOptProgress({
      mode: optScope,
      phase: 'signals',
      label: `Loading ${selectedValidOptSymbols.length} saved market pack${selectedValidOptSymbols.length === 1 ? '' : 's'}...`,
      marketIndex: 0,
      totalMarkets: selectedValidOptSymbols.length,
      testedCount: 0,
      totalCount: 1,
      percent: 1,
      passedCount: 0,
    });

    try {
      const loaded = await Promise.all(
        selectedValidOptSymbols.map(async (sym) => {
          const pack =
            packRef.current?.symbol === sym && packRef.current.tickCount >= 20
              ? packRef.current
              : await loadSymbolBacktestPackFromStore(sym);
          if (!pack || pack.tickCount < 20) return null;
          const resolvedName = marketNameBySymbol.get(sym) || pack.marketName || sym;
          return pack.marketName ? pack : { ...pack, marketName: resolvedName };
        })
      );
      const validItems = loaded.filter((x): x is BacktestTickPack => x !== null);

      if (validItems.length === 0) {
        toast({
          title: 'No Usable Market Data',
          description: 'Selected markets did not have enough saved ticks to optimize.',
          variant: 'destructive',
        });
        return;
      }

      if (optScope === 'multi_individual') {
        setMultiIndividualSummary(null);
        const summary = await optimizeMultipleMarketsIndividuallyAsync({
          packs: validItems,
          baseConfig: configRef.current,
          constraints: optConstraints,
          makePayoutRatioResolver: makeSymbolYieldResolver,
          onProgress: (p) => setMultiOptProgress(p),
          shouldCancel: () => cancelOptRef.current,
        });
        if (!summary.cancelled) {
          setMultiIndividualSummary(summary);
          const firstWithWinner = summary.entries.find((e) => e.summary.results.length > 0);
          if (firstWithWinner) {
            setExpandedIndividualMarket({ [firstWithWinner.symbol]: false });
          }
        }
      } else {
        setMultiUnifiedSummary(null);
        const summary = await optimizeUnifiedCrossMarketAsync({
          packs: validItems,
          baseConfig: configRef.current,
          constraints: optConstraints,
          makePayoutRatioResolver: makeSymbolYieldResolver,
          onProgress: (p) => setMultiOptProgress(p),
          shouldCancel: () => cancelOptRef.current,
        });
        if (!summary.cancelled) {
          setMultiUnifiedSummary(summary);
        }
      }
    } finally {
      setIsOptimizing(false);
      setMultiOptProgress(null);
    }
  }, [
    isOptimizing,
    optScope,
    optConstraints,
    selectedValidOptSymbols,
    marketNameBySymbol,
    makeSymbolYieldResolver,
    toast,
  ]);

  const handleApplyOptimizedResult = useCallback(
    (result: OptimizedCandidateResult, mode: 'view_trades' | 'live_replay') => {
      cancelAnalysisRef.current = true;
      setIsAnalyzingAll(false);
      setAnalysisProgress(null);
      setVisibleTradesLimit(200);
      setSelectedHistoryDate(null);
      setConfig(result.config);
      if (mode === 'view_trades' && result.verifiedState) {
        setRunner(result.verifiedState);
      } else {
        setRunner(createInitialBacktestState(result.config.initialBalance));
      }
      setWorkspaceTab('replay');
    },
    []
  );

  const handleApplyMultiMarketResult = useCallback(
    async (
      symbol: string,
      targetConfig: BacktestConfig,
      verifiedState: BacktestRunnerState | undefined,
      mode: 'view_trades' | 'live_replay'
    ) => {
      cancelAnalysisRef.current = true;
      setIsAnalyzingAll(false);
      setAnalysisProgress(null);
      setVisibleTradesLimit(200);
      setSelectedHistoryDate(null);

      const nextState =
        mode === 'view_trades' && verifiedState
          ? verifiedState
          : createInitialBacktestState(targetConfig.initialBalance);

      if (packRef.current?.symbol === symbol) {
        setConfig(targetConfig);
        setRunner(nextState);
        setWorkspaceTab('replay');
        return;
      }

      // Queue exact config & state so packSignature effect applies them after loadSavedBacktestPack updates backtestPack
      const meta = savedMetaBySymbol.get(symbol);
      if (meta) {
        pendingReplayLoadRef.current = {
          sig: `${meta.symbol}-${meta.syncedAt}`,
          config: targetConfig,
          state: nextState,
        };
      }
      const loaded = await loadSavedBacktestPack(symbol);
      if (!loaded) {
        pendingReplayLoadRef.current = null;
        toast({
          title: 'Market Pack Missing',
          description: `Could not load saved tick pack for ${symbol}.`,
          variant: 'destructive',
        });
        return;
      }
      pendingReplayLoadRef.current = {
        sig: `${loaded.symbol}-${loaded.syncedAt}`,
        config: targetConfig,
        state: nextState,
      };
      setConfig(targetConfig);
      setRunner(nextState);
      setWorkspaceTab('replay');
    },
    [loadSavedBacktestPack, savedMetaBySymbol, toast]
  );

  const applyConfigToLiveMarket = useCallback(
    (
      c: BacktestConfig,
      tagKey: string,
      summaryLabel: string,
      targetSymbolOverride?: string
    ) => {
      const robotMap: Record<
        BacktestStrategyId,
        'calculation_dex' | 'continuity' | 'ai_trade' | 'over_under_magic' | 'digit_match'
      > = {
        dex_even_odd: 'calculation_dex',
        dex_over_under: 'calculation_dex',
        continuity: 'continuity',
        ai_trade: 'ai_trade',
        over_under_dominance: 'over_under_magic',
        digit_match: 'digit_match',
      };

      const strategyTypeMap: Record<
        BacktestStrategyId,
        'even_odd' | 'over_under' | 'digit_match'
      > = {
        dex_even_odd: 'even_odd',
        dex_over_under: 'over_under',
        continuity: 'even_odd',
        ai_trade: c.aiScannerMode === 'even_odd' ? 'even_odd' : 'over_under',
        over_under_dominance: 'over_under',
        digit_match: 'digit_match',
      };

      const targetSymbol = targetSymbolOverride || backtestPack?.symbol || selectedSymbol;
      if (targetSymbol && targetSymbol !== selectedSymbol) {
        setSelectedSymbol(targetSymbol);
      }

      setActiveRobotId(robotMap[c.strategy]);
      setStrategyType(strategyTypeMap[c.strategy]);
      setStrategyParams({
        dexAnalysisMode: c.strategy === 'dex_over_under' ? 'over_under' : 'even_odd',
        dexTickCount: String(c.dexTickCount),
        dexPatternMinLen: String(c.dexPatternMinLen),
        dexPatternMaxLen: String(c.dexPatternMaxLen),
        dexBarrier: String(c.barrier),
        dexTargetStreak: String(c.streakTarget),
        aiScannerMode: c.aiScannerMode,
        aiMissingDigitsCount: String(c.aiMissingDigitsCount),
        overBarrier: String(c.barrier),
        underBarrier: String(c.underBarrier),
        matchDigit: String(c.matchDigit),
        ...(c.strategy === 'continuity'
          ? { continuityContract: 'even_odd' as const, continuityStrategy: 'continuous' as const }
          : {}),
        ...(c.strategy === 'over_under_dominance'
          ? { magicMultiMarketEnabled: false }
          : {}),
        ...(c.strategy === 'digit_match'
          ? (c.matchStrategy ?? 'scanner') === 'scanner'
            ? {
                matchStrategy: 'scanner' as const,
              }
            : {
                matchStrategy: 'input' as const,
                matchEntryDigits: String(c.matchDigit),
                matchDigitsToTrade: String(c.matchDigit),
                matchEntryCount: '1',
              }
          : {}),
      });
      setExecutionSettings({
        stake: String(c.stake),
        ticks: '1',
        takeProfit: c.takeProfit > 0 ? String(c.takeProfit) : '0',
        stopLoss: c.stopLoss > 0 ? String(c.stopLoss) : '0',
        martingale: String(c.martingaleMultiplier),
        maxLimitMode: c.maxLimitMode ?? 'consecutive',
        maxMartingale: String(c.maxMartingale),
        maxStakeLimit: String(c.maxStakeLimit ?? 0),
        maxMartingaleAction: c.maxMartingaleAction,
        isAutoMartingaleEnabled:
          c.strategy === 'digit_match' ? false : c.recoveryMode === 'auto_martingale',
        isRatioRecoveryEnabled:
          c.strategy === 'digit_match' ? false : c.recoveryMode === 'ratio_recovery',
        ratioConsecutivesToSwitch: String(c.ratioConsecutivesToSwitch),
        ratioStepRecovery: String(c.ratioStepRecovery),
        isLossHookEnabled: c.isLossHookEnabled,
        lossHook: String(c.lossHookThreshold),
        isVirtualShiftsEnabled: c.isVirtualShiftsEnabled && !c.isLossHookEnabled,
        virtualShifts: String(c.virtualShiftsThreshold),
        isHunterCountEnabled: c.isHunterCountEnabled,
        hunterCount: String(c.hunterCountLimit),
        tickSample: String(
          c.strategy === 'digit_match' ? c.matchTickSample ?? 30 : c.aiTickSample
        ),
        ...(c.strategy === 'digit_match'
          ? { digitsToAnalyze: String(c.matchDigitsToAnalyze ?? 1) }
          : {}),
        consecutiveCount: String(c.streakTarget),
      });
      setIsHunterEnabled(c.isHunterEnabled);

      setAppliedLiveTag(tagKey);
      if (appliedLiveTimerRef.current !== null) {
        window.clearTimeout(appliedLiveTimerRef.current);
      }
      appliedLiveTimerRef.current = window.setTimeout(() => {
        setAppliedLiveTag((prev) => (prev === tagKey ? null : prev));
      }, 3000);

      toast({
        title: 'Applied to Live Market',
        description: `${targetSymbol} live environment updated (${summaryLabel}). Backtest settings remain unchanged.`,
      });
    },
    [
      backtestPack?.symbol,
      selectedSymbol,
      setSelectedSymbol,
      setActiveRobotId,
      setStrategyType,
      setStrategyParams,
      setExecutionSettings,
      setIsHunterEnabled,
      toast,
    ]
  );

  const handleApplyOptimizedToLive = useCallback(
    (result: OptimizedCandidateResult, symbolOverride?: string) => {
      const tagKey = symbolOverride
        ? `multi-ind-${symbolOverride}-${result.rank}-${result.summary}`
        : `opt-${result.rank}-${result.summary}`;
      applyConfigToLiveMarket(result.config, tagKey, result.summary, symbolOverride);
    },
    [applyConfigToLiveMarket]
  );

  const handleApplyUnifiedToLive = useCallback(
    (cand: UnifiedCrossMarketCandidate, symbolOverride?: string) => {
      const targetSym =
        symbolOverride ||
        cand.perMarket.find((pm) => pm.symbol === selectedSymbol)?.symbol ||
        cand.perMarket[0]?.symbol ||
        selectedSymbol;
      const tagKey = `multi-uni-${cand.rank}-${cand.summary}`;
      applyConfigToLiveMarket(cand.config, tagKey, cand.summary, targetSym);
    },
    [applyConfigToLiveMarket, selectedSymbol]
  );

  const handleApplyBacktestToLive = useCallback(() => {
    const c = configRef.current;
    const stratLabel =
      BACKTEST_STRATEGIES.find((s) => s.id === c.strategy)?.label ?? c.strategy;
    const recoveryLabel =
      c.recoveryMode === 'ratio_recovery'
        ? `Ratio ${c.ratioConsecutivesToSwitch}/${c.ratioStepRecovery}`
        : c.recoveryMode === 'auto_martingale'
          ? 'Auto MTG'
          : `MTG x${c.martingaleMultiplier}`;
    applyConfigToLiveMarket(
      c,
      'manual-backtest',
      `${stratLabel} · $${c.stake.toFixed(2)} · ${recoveryLabel}`
    );
  }, [applyConfigToLiveMarket]);

  const handleCopyRiskToOptimizer = useCallback(() => {
    setOptConstraints((prev) => {
      const nextMode = config.maxLimitMode ?? 'consecutive';
      const copiedStakeLimit =
        nextMode === 'stake' && (config.maxStakeLimit ?? 0) > 0
          ? config.maxStakeLimit ?? 0
          : prev.maxStakeAllowed;
      const safeMaxStake =
        copiedStakeLimit > 0 && copiedStakeLimit < config.stake
          ? Math.max(5, Math.round(config.stake * 4 * 100) / 100)
          : copiedStakeLimit;
      return {
        ...prev,
        strategy: config.strategy,
        initialBalance: config.initialBalance,
        stake: config.stake,
        takeProfit: 0,
        stopLoss: config.stopLoss,
        maxLimitMode: nextMode,
        maxMartingaleAllowed:
          config.maxMartingale > 0 ? config.maxMartingale : prev.maxMartingaleAllowed,
        maxStakeAllowed: safeMaxStake,
        resetMode:
          (nextMode === 'stake'
            ? (config.maxStakeLimit ?? 0) > 0
            : config.maxMartingale > 0)
            ? config.maxMartingaleAction === 'reset'
              ? 'reset'
              : 'off'
            : prev.resetMode ?? 'both',
        aiScannerMode: config.aiScannerMode,
        aiOverBarrier: config.barrier,
        aiUnderBarrier: config.underBarrier,
      };
    });
  }, [config]);

  const updateConfig = useCallback(<K extends keyof BacktestConfig>(key: K, value: BacktestConfig[K]) => {
    setConfig((prev) => {
      if (key === 'recoveryMode' && prev.strategy === 'digit_match' && value !== 'standard') {
        return { ...prev, recoveryMode: 'standard' };
      }
      return { ...prev, [key]: value };
    });
    if (key === 'initialBalance') {
      const nextBal = Number(value);
      if (Number.isFinite(nextBal) && nextBal >= 0) {
        setRunner((prev) =>
          prev.cursor === 0 && prev.trades.length === 0
            ? { ...prev, balance: nextBal }
            : prev
        );
      }
    }
  }, []);

  const handleStrategyChange = useCallback(
    (nextStrategy: BacktestStrategyId) => {
      cancelAnalysisRef.current = true;
      setIsAnalyzingAll(false);
      setAnalysisProgress(null);
      setConfig((prev) => {
        const useAiOverBarrier =
          nextStrategy === 'ai_trade' || nextStrategy === 'over_under_dominance';
        const nextBarrier = useAiOverBarrier
          ? parseIntClamped(strategyParams.overBarrier, prev.barrier, 0, 8)
          : nextStrategy === 'dex_over_under'
          ? parseIntClamped(strategyParams.dexBarrier, prev.barrier, 0, 8)
          : prev.barrier;
        const isMatch = nextStrategy === 'digit_match';
        return {
          ...prev,
          strategy: nextStrategy,
          barrier: nextBarrier,
          ...(isMatch
            ? {
                recoveryMode: 'standard' as const,
                matchStrategy: prev.matchStrategy ?? 'scanner',
                matchDigitsToAnalyze: prev.matchDigitsToAnalyze ?? 1,
                matchTickSample: prev.matchTickSample ?? 30,
              }
            : {}),
        };
      });
      setRunner((prev) => ({
        ...prev,
        status: prev.status === 'running' ? 'paused' : prev.status,
        discoveredPatterns: [],
        lastPatternScanAtCursor: -1,
      }));
    },
    [strategyParams.overBarrier, strategyParams.dexBarrier, parseIntClamped]
  );

  const precision = getMarketPrecision(backtestPack?.symbol || selectedSymbol);
  const totalTrades = runner.wins + runner.losses;
  const winRate = totalTrades > 0 ? (runner.wins / totalTrades) * 100 : 0;

  const dailyProfits = useMemo(
    () =>
      computeDailyProfitBreakdown({
        trades: runner.trades,
        initialBalance: config.initialBalance,
        startEpoch: backtestPack?.startEpoch,
        endEpoch: backtestPack?.endEpoch,
      }),
    [runner.trades, config.initialBalance, backtestPack?.startEpoch, backtestPack?.endEpoch]
  );

  const dailySummary = useMemo(() => {
    let greenDays = 0;
    let redDays = 0;
    let totalPnl = 0;
    for (let i = 0; i < dailyProfits.length; i++) {
      const d = dailyProfits[i];
      if (d.pnl > 0) greenDays++;
      else if (d.pnl < 0) redDays++;
      totalPnl += d.pnl;
    }
    const avgDailyPnl = dailyProfits.length > 0 ? totalPnl / dailyProfits.length : 0;
    return { greenDays, redDays, avgDailyPnl };
  }, [dailyProfits]);

  const filteredTrades = useMemo(() => {
    if (!selectedHistoryDate) return runner.trades;
    return runner.trades.filter((t) => {
      const dt = new Date(t.epoch * 1000);
      const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      return iso === selectedHistoryDate;
    });
  }, [runner.trades, selectedHistoryDate]);

  const isMultiDayPack = dailyProfits.length > 1;
  const selectedDayLabel = useMemo(() => {
    if (!selectedHistoryDate) return null;
    return dailyProfits.find((d) => d.dateIso === selectedHistoryDate)?.dateLabel ?? selectedHistoryDate;
  }, [selectedHistoryDate, dailyProfits]);
  const replayPercent =
    backtestPack && backtestPack.tickCount > 0
      ? Math.min(100, (runner.cursor / backtestPack.tickCount) * 100)
      : 0;

  const latestTick = runner.recentTicks[0] || null;
  const totalReplayedDigits = runner.cursor;

  const liveAiGaps = useMemo(() => {
    if (!backtestPack || runner.cursor <= 0) {
      return { over: [] as number[], under: [] as number[] };
    }
    return computeBacktestAiGaps(runner.cursor - 1, backtestPack, config);
  }, [
    backtestPack,
    runner.cursor,
    config.aiScannerMode,
    config.aiTickSample,
    config.barrier,
    config.underBarrier,
  ]);

  const liveMatchScanner = useMemo(() => {
    const sampleSize = Math.max(1, Math.min(5000, config.matchTickSample ?? 30));
    const analyzeCount = Math.max(1, Math.min(5, config.matchDigitsToAnalyze ?? 1));
    if (!backtestPack || runner.cursor <= 0 || config.strategy !== 'digit_match') {
      return {
        counts: Array(10).fill(0) as number[],
        missing: [] as number[],
        targets: [] as number[],
        ready: false,
        sampleSize,
        analyzeCount,
      };
    }
    return computeBacktestMatchMissingDigits(runner.cursor - 1, backtestPack, config);
  }, [
    backtestPack,
    runner.cursor,
    config.strategy,
    config.matchTickSample,
    config.matchDigitsToAnalyze,
  ]);

  const activeStrategyInfo = BACKTEST_STRATEGIES.find((s) => s.id === config.strategy);
  const displayPayoutContract = useMemo(() => {
    switch (config.strategy) {
      case 'ai_trade':
        if (config.aiScannerMode === 'even_odd') {
          return {
            label: 'EVEN / ODD',
            ratio: getContractYield('even'),
          };
        }
        return {
          label: `OVER ${config.barrier} / UNDER ${config.underBarrier}`,
          ratio: getContractYield('over', config.barrier),
        };
      case 'dex_over_under':
      case 'over_under_dominance':
        return {
          label: `OVER ${config.barrier} / UNDER ${config.underBarrier}`,
          ratio: getContractYield('over', config.barrier),
        };
      case 'digit_match':
        if ((config.matchStrategy ?? 'scanner') === 'scanner') {
          return {
            label: `MATCH (x${config.matchDigitsToAnalyze ?? 1})`,
            ratio: getContractYield('match', 0),
          };
        }
        return {
          label: `MATCH ${config.matchDigit}`,
          ratio: getContractYield('match', config.matchDigit),
        };
      default:
        return {
          label: 'EVEN / ODD',
          ratio: getContractYield('even'),
        };
    }
  }, [
    config.strategy,
    config.aiScannerMode,
    config.barrier,
    config.underBarrier,
    config.matchDigit,
    config.matchStrategy,
    config.matchDigitsToAnalyze,
    getContractYield,
  ]);

  const liveAddedTicks = backtestPack?.liveAddedTicks || 0;
  const isWaitingForLive =
    Boolean(backtestPack) &&
    runner.status === 'running' &&
    backtestAppendLive &&
    runner.cursor >= (backtestPack?.tickCount || 0);

  const statusLabel = (() => {
    if (runner.status === 'stopped_tp') return { text: 'TP REACHED', tone: 'text-green-400' };
    if (runner.status === 'stopped_sl') return { text: 'SL TRIGGERED', tone: 'text-red-400' };
    if (runner.status === 'stopped_max_mtg') return { text: 'MAX MTG STOP', tone: 'text-amber-400' };
    if (runner.status === 'stopped_hunter') return { text: 'HUNTER STOP', tone: 'text-amber-400' };
    if (isWaitingForLive) return { text: 'WAITING LIVE', tone: 'text-primary' };
    if (runner.status === 'completed') return { text: 'DAY COMPLETE', tone: 'text-green-400' };
    if (config.isLossHookEnabled && !runner.isHuntingInReal) {
      return {
        text: `VIRTUAL ${runner.consecutiveVirtualLosses}/${config.lossHookThreshold}`,
        tone: 'text-purple-400',
      };
    }
    if (runner.isVirtualShifted) return { text: 'VIRTUAL SHIFT', tone: 'text-orange-400' };
    if (config.isHunterEnabled && runner.isHunterActive) {
      return { text: 'HUNTER LIVE', tone: 'text-amber-400' };
    }
    if (config.recoveryMode === 'ratio_recovery') {
      if (runner.ratioRecoveryState.mode > 0) {
        return runner.ratioRecoveryState.awaitingBaseWin
          ? { text: `RATIO BASE WAIT ($${config.stake.toFixed(2)})`, tone: 'text-orange-400' }
          : {
              text: `STEP RECOVERY ($${runner.ratioRecoveryState.modePoolTarget.toFixed(2)})`,
              tone: 'text-amber-400',
            };
      }
      if (
        runner.ratioRecoveryState.awaitingBaseWin ||
        runner.ratioRecoveryState.consecutiveLossesInMode >= config.ratioConsecutivesToSwitch
      ) {
        return {
          text: `RATIO WAIT WIN (${runner.ratioRecoveryState.consecutiveLossesInMode}/${config.ratioConsecutivesToSwitch})`,
          tone: 'text-orange-400',
        };
      }
      if (runner.ratioRecoveryState.consecutiveLossesInMode > 0) {
        return {
          text: `RATIO COUNT ${runner.ratioRecoveryState.consecutiveLossesInMode}/${config.ratioConsecutivesToSwitch}`,
          tone: 'text-primary',
        };
      }
    }
    if (runner.martingaleLevel > 0) {
      return { text: `MTG LVL ${runner.martingaleLevel}`, tone: 'text-primary' };
    }
    if (config.isLossHookEnabled && runner.isHuntingInReal) {
      return { text: 'REAL HOOK ACTIVE', tone: 'text-green-400' };
    }
    if (runner.status === 'running') return { text: 'REPLAYING LIVE', tone: 'text-green-400' };
    if (runner.status === 'paused') return { text: 'PAUSED', tone: 'text-muted-foreground' };
    return { text: 'READY', tone: 'text-muted-foreground' };
  })();

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-6xl w-[96vw] h-[92vh] p-0 overflow-hidden bg-card border-white/10 flex flex-col">
        {/* Top Header + Day Tick Pack Loader */}
        <DialogHeader className="px-5 py-3.5 border-b border-white/10 bg-background shrink-0">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pr-7">
            <div>
              <DialogTitle className="text-base font-bold tracking-tight flex items-center gap-2 text-foreground">
                <FlaskConical className="w-4 h-4 text-primary shrink-0" />
                Backtest Engine · Live Replay
                <span className="text-xs font-code font-normal text-muted-foreground">
                  {activeMarket?.display_name || selectedSymbol} ({selectedSymbol})
                </span>
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-0.5 font-code tabular-nums">
                Deriv Limits: 1 tick / {limitInfo.intervalSeconds}s · {limitInfo.ticksPerDay.toLocaleString()} ticks/day · {limitInfo.maxTicksPerRequest.toLocaleString()} ticks/req · Max {limitInfo.derivRetentionDays}d ({limitInfo.recommendedMaxDays}d rec.)
              </DialogDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="flex items-center gap-1 p-1 bg-card rounded-lg border border-white/10">
                <button
                  type="button"
                  disabled={backtestSyncProgress.isSyncing}
                  onClick={() => {
                    setLoadMode('count');
                    setCountInput('1000');
                  }}
                  className={cn(
                    'px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0',
                    loadMode === 'count'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground hover:bg-white/5',
                    backtestSyncProgress.isSyncing && 'opacity-50 cursor-not-allowed'
                  )}
                >
                  Last N
                </button>
                {DAY_PRESETS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    disabled={backtestSyncProgress.isSyncing}
                    onClick={() => {
                      setLoadMode('days');
                      setDaysInput(String(d));
                    }}
                    className={cn(
                      'px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0',
                      loadMode === 'days' && daysInput === String(d)
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground hover:bg-white/5',
                      backtestSyncProgress.isSyncing && 'opacity-50 cursor-not-allowed'
                    )}
                  >
                    {d}d
                  </button>
                ))}
                <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      disabled={backtestSyncProgress.isSyncing}
                      aria-label="Pick a specific date to download tick history"
                      title="Download tick history for a specific calendar date"
                      className={cn(
                        'inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0',
                        loadMode === 'date'
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:text-foreground hover:bg-white/5',
                        backtestSyncProgress.isSyncing && 'opacity-50 cursor-not-allowed'
                      )}
                    >
                      <CalendarDays className="w-3.5 h-3.5 shrink-0" />
                      {loadMode === 'date' && selectedDate ? format(selectedDate, 'MMM d') : null}
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0 bg-card border-white/10" align="end">
                    <div className="px-3 pt-2.5 pb-1 border-b border-white/10">
                      <p className="text-xs font-semibold text-foreground">Download Specific Date</p>
                      <p className="text-[11px] text-muted-foreground">
                        Click a date to download its full 24h ticks for {selectedSymbol}.
                      </p>
                    </div>
                    <Calendar
                      mode="single"
                      selected={selectedDate}
                      onSelect={handleSelectCalendarDate}
                      disabled={(date) => {
                        const endOfToday = new Date();
                        endOfToday.setHours(23, 59, 59, 999);
                        return date > endOfToday;
                      }}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
              </div>

              {loadMode === 'count' ? (
                <Input
                  type="number"
                  aria-label="Number of latest ticks to load"
                  min="50"
                  max="200000"
                  step="500"
                  value={countInput}
                  disabled={backtestSyncProgress.isSyncing}
                  onChange={(e) => setCountInput(e.target.value)}
                  className="w-24 h-9 font-code tabular-nums text-xs font-bold bg-card border-white/10"
                />
              ) : loadMode === 'days' ? (
                <Input
                  type="number"
                  aria-label="Days to load"
                  min="0.25"
                  max={limitInfo.maxDays}
                  step="0.5"
                  value={daysInput}
                  disabled={backtestSyncProgress.isSyncing}
                  onChange={(e) => setDaysInput(e.target.value)}
                  className="w-20 h-9 font-code tabular-nums text-xs font-bold bg-card border-white/10"
                />
              ) : null}

              {backtestSyncProgress.isSyncing ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={cancelBacktestSync}
                  className="h-9 px-3.5 text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  <X className="w-3.5 h-3.5 mr-1.5" />
                  Cancel
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleLoadPack}
                  className="h-9 px-4 text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 mr-1.5" />
                  {loadMode === 'count'
                    ? `Load ${parsedCount.toLocaleString()} Ticks`
                    : loadMode === 'date' && selectedDate
                      ? `Load ${format(selectedDate, 'MMM d, yyyy')}`
                      : `Load ${parsedDays === 1 ? '1 Day' : `${parsedDays} Days`}`}
                </Button>
              )}

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setMultiScannerOpen(true)}
                className="h-9 px-3 text-xs font-semibold border-primary/40 text-primary hover:bg-primary/10 hover:text-primary whitespace-nowrap shrink-0"
                title="Download multiple markets and backtest your strategy across all saved markets"
              >
                <Layers className="w-3.5 h-3.5 mr-1.5" />
                Multi-Market Scanner
                {savedBacktestPackMetas.length > 0 && (
                  <span className="ml-1.5 px-1.5 py-0.5 rounded bg-primary/15 text-[10px] font-code tabular-nums leading-none">
                    {savedBacktestPackMetas.length}
                  </span>
                )}
              </Button>

              <div
                className={cn(
                  'flex items-center gap-2 h-9 px-3 rounded-md border transition-colors whitespace-nowrap shrink-0',
                  backtestAppendLive
                    ? 'border-green-500/40 bg-green-500/10'
                    : 'border-white/10 bg-card'
                )}
                title="When enabled, live Deriv ticks keep appending to this pack in real time even while replaying"
              >
                <Label
                  htmlFor="backtest-append-live"
                  className={cn(
                    'text-xs font-semibold cursor-pointer whitespace-nowrap',
                    backtestAppendLive ? 'text-green-400' : 'text-muted-foreground'
                  )}
                >
                  Add to Live Stream
                </Label>
                <Switch
                  id="backtest-append-live"
                  checked={backtestAppendLive}
                  onCheckedChange={setBacktestAppendLive}
                  className="h-4 w-8"
                />
              </div>

              {backtestPack && !backtestSyncProgress.isSyncing && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={clearBacktestPack}
                  title="Clear stored tick pack"
                  className="h-9 px-2.5 text-xs font-semibold text-red-400 hover:text-red-300 hover:bg-red-500/10 whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              )}
            </div>
          </div>

          {backtestSyncProgress.isSyncing && (
            <div className="mt-3 pt-2.5 border-t border-white/5 space-y-1.5">
              <div className="flex items-center justify-between text-xs font-code tabular-nums">
                <span className="flex items-center gap-2 text-primary font-semibold">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  {backtestSyncProgress.statusMessage}
                </span>
                <span className="text-muted-foreground font-bold">
                  {backtestSyncProgress.percent}% ({backtestSyncProgress.ticksCollected.toLocaleString()} / ~{backtestSyncProgress.estimatedTotalTicks.toLocaleString()} ticks)
                </span>
              </div>
              <Progress value={backtestSyncProgress.percent} className="h-1.5" />
            </div>
          )}

          {loadMode === 'days' && parsedDays >= 14 && !backtestSyncProgress.isSyncing && (
            <p className="mt-2 text-xs text-amber-400/90 font-code tabular-nums">
              Estimated ~{estimatedTicks.toLocaleString()} ticks (~{Math.ceil(estimatedTicks / limitInfo.maxTicksPerRequest).toLocaleString()} requests). Actual depth depends on Deriv&apos;s archive for {selectedSymbol}; if Deriv stops earlier, all available ticks are saved automatically.
            </p>
          )}

          {backtestSyncProgress.error && !backtestSyncProgress.isSyncing && (
            <p className="mt-2 text-xs text-red-400 font-medium">{backtestSyncProgress.error}</p>
          )}
        </DialogHeader>

        {/* Body */}
        {!backtestPack ? (
          <div className="flex-1 flex items-center justify-center p-8">
            <div className="max-w-md text-center space-y-3 rounded-xl border border-dashed border-white/15 bg-background/50 p-8">
              <Archive className="w-9 h-9 text-muted-foreground/60 mx-auto" />
              <h3 className="text-sm font-bold text-foreground">
                Load{' '}
                {loadMode === 'count'
                  ? `${parsedCount.toLocaleString()} Ticks`
                  : loadMode === 'date' && selectedDate
                    ? `${format(selectedDate, 'MMM d, yyyy')} Ticks`
                    : parsedDays === 1
                      ? '1 Day of Historical Ticks'
                      : `${parsedDays} Days of Historical Ticks`}{' '}
                to Start Backtest
              </h3>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Click{' '}
                <span className="text-foreground font-semibold">
                  {loadMode === 'count'
                    ? `Load ${parsedCount.toLocaleString()} Ticks`
                    : loadMode === 'date' && selectedDate
                      ? `Load ${format(selectedDate, 'MMM d, yyyy')}`
                      : `Load ${parsedDays === 1 ? '1 Day' : `${parsedDays} Days`}`}
                </span>{' '}
                above (or pick any date from the calendar icon) to fetch ~
                {estimatedTicks.toLocaleString()} historical ticks for{' '}
                <span className="font-code text-primary">{selectedSymbol}</span> via WebSocket and
                log every tick for live strategy replay.
              </p>
              <div className="pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setMultiScannerOpen(true)}
                  className="h-8 px-3.5 text-xs font-semibold border-primary/40 text-primary hover:bg-primary/10"
                >
                  <Layers className="w-3.5 h-3.5 mr-1.5" />
                  Open Multi-Market Scanner
                  {savedBacktestPackMetas.length > 0 ? ` (${savedBacktestPackMetas.length} saved)` : ''}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <ScrollArea className="flex-1 overflow-y-auto">
            <div className="p-4 md:p-5 space-y-4">
              {/* Workspace Mode Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-white/10">
                <div className="flex items-center gap-1 p-1 bg-background rounded-lg border border-white/10">
                  <button
                    type="button"
                    onClick={() => setWorkspaceTab('replay')}
                    className={cn(
                      'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0',
                      workspaceTab === 'replay'
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                    )}
                  >
                    <Play className="w-3.5 h-3.5" />
                    Live Replay &amp; Analyze
                  </button>
                  <button
                    type="button"
                    onClick={() => setWorkspaceTab('optimizer')}
                    className={cn(
                      'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0',
                      workspaceTab === 'optimizer'
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                    )}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Strategy Optimizer
                    {optScope === 'single' && optSummary && !optSummary.cancelled && (
                      <span
                        className={cn(
                          'ml-1 px-1.5 py-0.2 rounded text-[10px] font-code font-bold tabular-nums',
                          workspaceTab === 'optimizer'
                            ? 'bg-black/20 text-primary-foreground'
                            : 'bg-green-500/15 text-green-400'
                        )}
                      >
                        {optSummary.results.length} found
                      </span>
                    )}
                    {optScope === 'multi_individual' &&
                      multiIndividualSummary &&
                      !multiIndividualSummary.cancelled && (
                        <span
                          className={cn(
                            'ml-1 px-1.5 py-0.2 rounded text-[10px] font-code font-bold tabular-nums',
                            workspaceTab === 'optimizer'
                              ? 'bg-black/20 text-primary-foreground'
                              : 'bg-green-500/15 text-green-400'
                          )}
                        >
                          {multiIndividualSummary.marketsWithWinners}/{multiIndividualSummary.totalMarkets}
                        </span>
                      )}
                    {optScope === 'multi_unified' &&
                      multiUnifiedSummary &&
                      !multiUnifiedSummary.cancelled && (
                        <span
                          className={cn(
                            'ml-1 px-1.5 py-0.2 rounded text-[10px] font-code font-bold tabular-nums',
                            workspaceTab === 'optimizer'
                              ? 'bg-black/20 text-primary-foreground'
                              : 'bg-green-500/15 text-green-400'
                          )}
                        >
                          {multiUnifiedSummary.universalVerifiedCount > 0
                            ? `${multiUnifiedSummary.universalVerifiedCount} all-win`
                            : `${multiUnifiedSummary.results.length} partial`}
                        </span>
                      )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setWorkspaceTab('portfolio')}
                    className={cn(
                      'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0',
                      workspaceTab === 'portfolio'
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                    )}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    Multi-Market Portfolio
                    {multiLiveSlotConfigs.length > 0 && (
                      <span
                        className={cn(
                          'ml-1 px-1.5 py-0.2 rounded text-[10px] font-code font-bold tabular-nums',
                          workspaceTab === 'portfolio'
                            ? 'bg-black/20 text-primary-foreground'
                            : 'bg-emerald-500/15 text-emerald-400'
                        )}
                      >
                        {multiLiveSlotConfigs.length}
                      </span>
                    )}
                  </button>
                </div>

                <div className="flex items-center gap-2 text-xs font-code tabular-nums text-muted-foreground">
                  <Database className="w-3.5 h-3.5 text-primary shrink-0" />
                  <span className="text-foreground font-semibold">
                    {backtestPack.tickCount.toLocaleString()} ticks
                  </span>
                  <span>·</span>
                  <span>
                    {format(backtestPack.startEpoch * 1000, 'MMM d, HH:mm')} →{' '}
                    {format(backtestPack.endEpoch * 1000, 'MMM d, HH:mm')}
                  </span>
                </div>
              </div>

              {workspaceTab === 'portfolio' ? (
                <PortfolioBacktestTab
                  makeSymbolYieldResolver={makeSymbolYieldResolver}
                  onCloseDialog={() => onOpenChange(false)}
                  onOpenScanner={() => setMultiScannerOpen(true)}
                />
              ) : workspaceTab === 'optimizer' ? (
                <div className="space-y-4">
                  {/* Optimizer Risk Budget & Target Strategy */}
                  <div className="rounded-xl border border-white/10 bg-background/80 p-4 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                          <Sparkles className="w-4 h-4 text-primary shrink-0" />
                          Strategy Risk &amp; Parameter Optimizer
                        </h3>
                        <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                          {optScope === 'single' ? (
                            <>
                              Optimize the currently loaded market across <span className="text-foreground font-semibold">Standard Martingale</span>, <span className="text-foreground font-semibold">Auto Martingale</span>, and <span className="text-foreground font-semibold">Ratio Recovery</span> combined with Virtual Hook, Virtual Shifts, and Hunter Protocol — discarding setups outside your Profit Range or risk limits.
                            </>
                          ) : optScope === 'multi_individual' ? (
                            <>
                              Optimize every selected downloaded market <span className="text-foreground font-semibold">individually</span> using the same risk rules, and review each market&apos;s own best-performing setup side by side.
                            </>
                          ) : (
                            <>
                              Jointly test identical settings across <span className="text-foreground font-semibold">all selected downloaded markets at once</span> to find <span className="text-emerald-400 font-semibold">one single configuration</span> that stays within risk limits and finishes profitable on every selected market.
                            </>
                          )}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={isOptimizing}
                        onClick={handleCopyRiskToOptimizer}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded border border-white/10 bg-card hover:bg-white/5 text-muted-foreground hover:text-foreground whitespace-nowrap shrink-0 self-start transition-colors disabled:opacity-50"
                      >
                        <RefreshCw className="w-3 h-3" />
                        Copy from Replay
                      </button>
                    </div>

                    {/* Optimization Scope Selector */}
                    <div className="space-y-2.5 pt-2 border-t border-white/10">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-card border border-white/10">
                          <button
                            type="button"
                            disabled={isOptimizing}
                            onClick={() => setOptScope('single')}
                            className={cn(
                              'inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50',
                              optScope === 'single'
                                ? 'bg-primary text-primary-foreground'
                                : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                            )}
                          >
                            <Database className="w-3.5 h-3.5" />
                            Single Market
                          </button>
                          <button
                            type="button"
                            disabled={isOptimizing}
                            onClick={() => setOptScope('multi_individual')}
                            className={cn(
                              'inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50',
                              optScope === 'multi_individual'
                                ? 'bg-primary text-primary-foreground'
                                : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                            )}
                          >
                            <Layers className="w-3.5 h-3.5" />
                            Multi · Individual
                            {savedBacktestPackMetas.length > 0 && (
                              <span className="text-[10px] font-code opacity-80">
                                ({savedBacktestPackMetas.length})
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={isOptimizing}
                            onClick={() => setOptScope('multi_unified')}
                            className={cn(
                              'inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50',
                              optScope === 'multi_unified'
                                ? 'bg-emerald-500 text-black'
                                : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                            )}
                          >
                            <Globe className="w-3.5 h-3.5" />
                            Multi · One Setting for All
                            {savedBacktestPackMetas.length > 0 && (
                              <span className="text-[10px] font-code opacity-80">
                                ({savedBacktestPackMetas.length})
                              </span>
                            )}
                          </button>
                        </div>

                        {optScope !== 'single' && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isOptimizing || savedBacktestPackMetas.length === 0}
                              onClick={() =>
                                setOptSelectedSymbols(savedBacktestPackMetas.map((m) => m.symbol))
                              }
                              className="px-2 py-1 text-[10px] font-semibold rounded border border-white/10 bg-card hover:bg-white/5 text-muted-foreground hover:text-foreground disabled:opacity-40"
                            >
                              All
                            </button>
                            <button
                              type="button"
                              disabled={isOptimizing || optSelectedSymbols.length === 0}
                              onClick={() => setOptSelectedSymbols([])}
                              className="px-2 py-1 text-[10px] font-semibold rounded border border-white/10 bg-card hover:bg-white/5 text-muted-foreground hover:text-foreground disabled:opacity-40"
                            >
                              None
                            </button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isOptimizing}
                              onClick={() => setMultiScannerOpen(true)}
                              className="h-7 px-2.5 text-[11px] font-semibold border-primary/40 text-primary hover:bg-primary/10"
                            >
                              <Download className="w-3 h-3 mr-1" />
                              Download Markets
                            </Button>
                          </div>
                        )}
                      </div>

                      {optScope !== 'single' && (
                        <div className="rounded-lg border border-white/10 bg-card/40 p-2.5 space-y-2">
                          {savedBacktestPackMetas.length === 0 ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                              <span>
                                No saved market packs yet. Download markets in the Multi-Market Scanner to optimize them together.
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setMultiScannerOpen(true)}
                                className="h-7 px-2.5 text-[11px] font-semibold border-primary/40 text-primary hover:bg-primary/10"
                              >
                                <Layers className="w-3 h-3 mr-1" />
                                Open Multi-Market Scanner
                              </Button>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="font-semibold text-foreground">
                                  Saved Markets to Optimize{' '}
                                  <span className="font-code text-primary tabular-nums">
                                    ({selectedValidOptSymbols.length} / {savedBacktestPackMetas.length} selected)
                                  </span>
                                </span>
                                {optScope === 'multi_unified' && selectedValidOptSymbols.length === 1 && (
                                  <span className="text-amber-400 text-[10px]">
                                    Select 2+ markets to find a shared setting across markets
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {savedBacktestPackMetas.map((meta) => {
                                  const checked = optSelectedSymbols.includes(meta.symbol);
                                  const disabled = meta.tickCount < 20;
                                  const displayName = marketNameBySymbol.get(meta.symbol) || meta.symbol;
                                  return (
                                    <button
                                      key={meta.symbol}
                                      type="button"
                                      disabled={isOptimizing || disabled}
                                      onClick={() =>
                                        setOptSelectedSymbols((prev) =>
                                          prev.includes(meta.symbol)
                                            ? prev.filter((s) => s !== meta.symbol)
                                            : [...prev, meta.symbol]
                                        )
                                      }
                                      className={cn(
                                        'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors disabled:opacity-40',
                                        checked
                                          ? optScope === 'multi_unified'
                                            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                                            : 'border-primary/50 bg-primary/15 text-foreground'
                                          : 'border-white/10 bg-background/60 text-muted-foreground hover:text-foreground hover:bg-white/5'
                                      )}
                                      title={`${displayName} (${meta.symbol}) — ${meta.tickCount.toLocaleString()} ticks`}
                                    >
                                      <CheckCircle2
                                        className={cn(
                                          'w-3 h-3 shrink-0',
                                          checked
                                            ? optScope === 'multi_unified'
                                              ? 'text-emerald-400'
                                              : 'text-primary'
                                            : 'text-muted-foreground/40'
                                        )}
                                      />
                                      <span className="truncate max-w-[160px]">{displayName}</span>
                                      <span className="font-code text-[10px] opacity-70 tabular-nums">
                                        {meta.tickCount >= 1000
                                          ? `${(meta.tickCount / 1000).toFixed(meta.tickCount >= 10000 ? 0 : 1)}k`
                                          : meta.tickCount}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                      <div className="space-y-1 col-span-2">
                        <Label className="text-[11px] text-muted-foreground">Strategy to Optimize</Label>
                        <Select
                          disabled={isOptimizing}
                          value={optConstraints.strategy}
                          onValueChange={(v) =>
                            setOptConstraints((prev) => ({
                              ...prev,
                              strategy: v as BacktestStrategyId,
                            }))
                          }
                        >
                          <SelectTrigger className="h-9 text-xs font-semibold bg-card border-white/10">
                            <SelectValue placeholder="Choose strategy" />
                          </SelectTrigger>
                          <SelectContent>
                            {BACKTEST_STRATEGIES.map((st) => (
                              <SelectItem key={st.id} value={st.id} className="text-xs">
                                {st.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Capital ($)</Label>
                        <Input
                          type="number"
                          min="1"
                          step="10"
                          disabled={isOptimizing}
                          value={optConstraints.initialBalance}
                          onChange={(e) =>
                            setOptConstraints((prev) => ({
                              ...prev,
                              initialBalance: Math.max(1, parseFloat(e.target.value || '100') || 1),
                            }))
                          }
                          className="h-9 text-xs font-code tabular-nums bg-card border-white/10"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Stake ($)</Label>
                        <Input
                          type="number"
                          min="0.35"
                          step="0.05"
                          disabled={isOptimizing}
                          value={optConstraints.stake}
                          onChange={(e) =>
                            setOptConstraints((prev) => ({
                              ...prev,
                              stake: Math.max(0.35, parseFloat(e.target.value || '0.35') || 0.35),
                            }))
                          }
                          className="h-9 text-xs font-code tabular-nums bg-card border-white/10"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Stop Loss ($)</Label>
                        <Input
                          type="number"
                          min="0"
                          step="1"
                          disabled={isOptimizing}
                          value={optConstraints.stopLoss}
                          onChange={(e) =>
                            setOptConstraints((prev) => ({
                              ...prev,
                              stopLoss: Math.max(0, parseFloat(e.target.value || '0') || 0),
                            }))
                          }
                          className="h-9 text-xs font-code tabular-nums bg-card border-white/10"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label
                          className="text-[11px] text-muted-foreground"
                          title="Leave 0 to run the entire tick pack and compare true Final PnL across every configuration"
                        >
                          TP Cap (0=Full)
                        </Label>
                        <Input
                          type="number"
                          min="0"
                          step="1"
                          disabled={isOptimizing}
                          value={optConstraints.takeProfit}
                          onChange={(e) =>
                            setOptConstraints((prev) => ({
                              ...prev,
                              takeProfit: Math.max(0, parseFloat(e.target.value || '0') || 0),
                            }))
                          }
                          className="h-9 text-xs font-code tabular-nums bg-card border-white/10"
                        />
                      </div>
                    </div>

                    {/* Unified Maximum Limit (Consecutives / Max Stake + Reset/Stop) & Profit Range */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-3 border-t border-white/10">
                      <div className="space-y-1 lg:col-span-7">
                        <Label
                          className="text-[11px] text-amber-400 font-semibold"
                          title="Choose whether Maximum applies to consecutive losses or stake amount ($), then select Reset or Stop mode"
                        >
                          Maximum
                        </Label>
                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                          <Select
                            disabled={isOptimizing}
                            value={optConstraints.maxLimitMode ?? 'consecutive'}
                            onValueChange={(v) =>
                              setOptConstraints((prev) => {
                                const nextMode = v as 'consecutive' | 'stake';
                                const needsBump =
                                  nextMode === 'stake' &&
                                  prev.maxStakeAllowed > 0 &&
                                  prev.maxStakeAllowed < prev.stake;
                                return {
                                  ...prev,
                                  maxLimitMode: nextMode,
                                  maxStakeAllowed: needsBump
                                    ? Math.round(prev.stake * 4 * 100) / 100
                                    : prev.maxStakeAllowed,
                                };
                              })
                            }
                          >
                            <SelectTrigger className="h-9 w-[160px] shrink-0 text-xs font-semibold bg-card border-amber-500/30">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="consecutive" className="text-xs">
                                Max Consecutives
                              </SelectItem>
                              <SelectItem value="stake" className="text-xs">
                                Max Stake ($)
                              </SelectItem>
                            </SelectContent>
                          </Select>

                          {(optConstraints.maxLimitMode ?? 'consecutive') === 'consecutive' ? (
                            <Input
                              type="number"
                              min="1"
                              max="20"
                              step="1"
                              disabled={isOptimizing}
                              value={optConstraints.maxMartingaleAllowed}
                              onChange={(e) =>
                                setOptConstraints((prev) => ({
                                  ...prev,
                                  maxMartingaleAllowed: Math.max(
                                    1,
                                    Math.min(20, parseInt(e.target.value || '5', 10) || 1)
                                  ),
                                }))
                              }
                              className="h-9 w-24 shrink-0 text-xs font-code tabular-nums bg-card border-amber-500/30"
                            />
                          ) : (
                            <Input
                              type="number"
                              min="0.35"
                              step="0.5"
                              placeholder="e.g. 5"
                              disabled={isOptimizing}
                              value={optConstraints.maxStakeAllowed}
                              onChange={(e) =>
                                setOptConstraints((prev) => ({
                                  ...prev,
                                  maxStakeAllowed: Math.max(0, parseFloat(e.target.value || '0') || 0),
                                }))
                              }
                              className="h-9 w-24 shrink-0 text-xs font-code tabular-nums bg-card border-amber-500/30"
                            />
                          )}

                          <Select
                            disabled={isOptimizing}
                            value={optConstraints.resetMode ?? 'both'}
                            onValueChange={(v) =>
                              setOptConstraints((prev) => ({
                                ...prev,
                                resetMode: v as OptimizerResetMode,
                              }))
                            }
                          >
                            <SelectTrigger className="h-9 flex-1 min-w-[155px] text-xs font-semibold bg-card border-white/10">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="reset" className="text-xs">
                                Reset Mode
                              </SelectItem>
                              <SelectItem value="off" className="text-xs">
                                Stop Mode (No Reset)
                              </SelectItem>
                              <SelectItem value="both" className="text-xs">
                                Test Both (Reset &amp; Stop)
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        {(optConstraints.maxLimitMode ?? 'consecutive') === 'stake' &&
                          optConstraints.maxStakeAllowed > 0 &&
                          optConstraints.maxStakeAllowed < optConstraints.stake && (
                            <p className="text-[11px] text-amber-400 font-medium pt-0.5">
                              Max Stake (${optConstraints.maxStakeAllowed.toFixed(2)}) is below Base Stake (${optConstraints.stake.toFixed(2)}) — raise Max Stake or lower Stake to allow trades.
                            </p>
                          )}
                      </div>

                      <div className="space-y-1 lg:col-span-5">
                        <Label
                          className="text-[11px] text-muted-foreground"
                          title="Only configurations finishing inside this profit range pass. Leave 0 for open bounds."
                        >
                          Profit Range ($ · Min / Max)
                        </Label>
                        <div className="flex items-center gap-2">
                          <Input
                            type="number"
                            min="0"
                            step="1"
                            placeholder="Min (0 = >$0)"
                            disabled={isOptimizing}
                            value={optConstraints.profitRangeMin ?? 0}
                            onChange={(e) =>
                              setOptConstraints((prev) => ({
                                ...prev,
                                profitRangeMin: Math.max(0, parseFloat(e.target.value || '0') || 0),
                              }))
                            }
                            className="h-9 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                          <span className="text-xs text-muted-foreground shrink-0">to</span>
                          <Input
                            type="number"
                            min="0"
                            step="1"
                            placeholder="Max (0 = any)"
                            disabled={isOptimizing}
                            value={optConstraints.profitRangeMax ?? 0}
                            onChange={(e) =>
                              setOptConstraints((prev) => ({
                                ...prev,
                                profitRangeMax: Math.max(0, parseFloat(e.target.value || '0') || 0),
                              }))
                            }
                            className="h-9 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Scan Depth, Incremental Multiplier (+0.1 step) & Max Daily Drawdown Controls */}
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-3 border-t border-white/10">
                      <div className="space-y-1 md:col-span-4">
                        <Label className="text-[11px] text-muted-foreground">
                          Scan Mode (Permutation Depth)
                        </Label>
                        <Select
                          disabled={isOptimizing}
                          value={optConstraints.scanDepth ?? 'balanced'}
                          onValueChange={(v) =>
                            setOptConstraints((prev) => ({
                              ...prev,
                              scanDepth: v as OptimizerScanDepth,
                            }))
                          }
                        >
                          <SelectTrigger className="h-9 text-xs font-semibold bg-card border-white/10">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="balanced" className="text-xs">
                              Balanced · All Presets + Deep +0.1/+1 (Top 16)
                            </SelectItem>
                            <SelectItem value="exhaustive" className="text-xs">
                              Exhaustive · Every Single Combination (Zero Skip)
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1 md:col-span-3">
                        <Label
                          className="text-[11px] text-muted-foreground"
                          title="Steps Standard Martingale multiplier by +0.1 one at a time from Min to Max."
                        >
                          Std. Multiplier Range (+0.1)
                        </Label>
                        <div className="flex items-center gap-2">
                          <Input
                            type="number"
                            min="1"
                            max="5"
                            step="0.1"
                            disabled={isOptimizing}
                            value={optConstraints.stdMultMin ?? (optConstraints.strategy === 'digit_match' ? 1.0 : 1.5)}
                            onChange={(e) =>
                              setOptConstraints((prev) => {
                                const raw = parseFloat(e.target.value || '1');
                                const minVal = Number.isFinite(raw) ? Math.max(1, Math.min(5, Math.round(raw * 10) / 10)) : 1.0;
                                const curMax = prev.stdMultMax ?? 2.5;
                                return {
                                  ...prev,
                                  stdMultMin: minVal,
                                  stdMultMax: Math.max(minVal, curMax),
                                };
                              })
                            }
                            className="h-9 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                          <span className="text-xs text-muted-foreground shrink-0">to</span>
                          <Input
                            type="number"
                            min="1"
                            max="5"
                            step="0.1"
                            disabled={isOptimizing}
                            value={optConstraints.stdMultMax ?? (optConstraints.strategy === 'digit_match' ? 2.4 : 2.5)}
                            onChange={(e) =>
                              setOptConstraints((prev) => {
                                const raw = parseFloat(e.target.value || '2.5');
                                const curMin = prev.stdMultMin ?? 1.0;
                                const maxVal = Number.isFinite(raw) ? Math.max(curMin, Math.min(5, Math.round(raw * 10) / 10)) : Math.max(curMin, 2.5);
                                return {
                                  ...prev,
                                  stdMultMax: maxVal,
                                };
                              })
                            }
                            className="h-9 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                        </div>
                      </div>

                      <div className="space-y-1 md:col-span-2">
                        <Label
                          className="text-[11px] text-muted-foreground"
                          title="Maximum allowed intraday drawdown ($) on any trading day. Set 0 to disable."
                        >
                          Max Daily Drawdown ($)
                        </Label>
                        <Input
                          type="number"
                          min="0"
                          step="1"
                          placeholder="0 = Off"
                          disabled={isOptimizing}
                          value={optConstraints.maxDailyDrawdown ?? 0}
                          onChange={(e) =>
                            setOptConstraints((prev) => ({
                              ...prev,
                              maxDailyDrawdown: Math.max(0, parseFloat(e.target.value || '0') || 0),
                            }))
                          }
                          className="h-9 text-xs font-code tabular-nums bg-card border-red-500/30"
                        />
                      </div>

                      <div className="flex items-end md:col-span-3">
                        <p className="text-[11px] text-muted-foreground leading-snug pb-1">
                          {(optConstraints.scanDepth ?? 'balanced') === 'exhaustive'
                            ? 'Tests every combination one by one across Virtual Hook, Virtual Shift, Hunter & Reset.'
                            : 'Scans every signal preset, then sweeps +0.1 multiplier and +1 Ratio/Virtual/Hunter steps on the top 16 per mode.'}
                        </p>
                      </div>
                    </div>

                    {/* AI Trade Specific Mode, Barriers & +1 Sweep Ranges */}
                    {optConstraints.strategy === 'ai_trade' && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 pt-3 border-t border-white/10">
                        <div className="space-y-1">
                          <Label className="text-[11px] text-muted-foreground">Scanner Mode</Label>
                          <Select
                            disabled={isOptimizing}
                            value={optConstraints.aiScannerMode ?? 'over_under'}
                            onValueChange={(v) =>
                              setOptConstraints((prev) => ({
                                ...prev,
                                aiScannerMode: v as OptimizerAiMode,
                              }))
                            }
                          >
                            <SelectTrigger className="h-8 text-xs font-semibold bg-card border-white/10">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="over_under" className="text-xs">
                                Over / Under
                              </SelectItem>
                              <SelectItem value="even_odd" className="text-xs">
                                Even / Odd
                              </SelectItem>
                              <SelectItem value="both" className="text-xs">
                                Both Modes
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        {(optConstraints.aiScannerMode ?? 'over_under') !== 'even_odd' && (
                          <>
                            <div className="space-y-1">
                              <Label className="text-[11px] text-muted-foreground">Over Barrier</Label>
                              <Input
                                type="number"
                                min="0"
                                max="8"
                                disabled={isOptimizing}
                                value={optConstraints.aiOverBarrier ?? 4}
                                onChange={(e) =>
                                  setOptConstraints((prev) => ({
                                    ...prev,
                                    aiOverBarrier: parseIntClamped(e.target.value, 4, 0, 8),
                                  }))
                                }
                                className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-[11px] text-muted-foreground">Under Barrier</Label>
                              <Input
                                type="number"
                                min="1"
                                max="9"
                                disabled={isOptimizing}
                                value={optConstraints.aiUnderBarrier ?? 5}
                                onChange={(e) =>
                                  setOptConstraints((prev) => ({
                                    ...prev,
                                    aiUnderBarrier: parseIntClamped(e.target.value, 5, 1, 9),
                                  }))
                                }
                                className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                              />
                            </div>
                          </>
                        )}

                        <div className="space-y-1">
                          <Label className="text-[11px] text-muted-foreground">Window Min</Label>
                          <Input
                            type="number"
                            min="3"
                            max="120"
                            disabled={isOptimizing}
                            value={optConstraints.aiWindowMin ?? 5}
                            onChange={(e) =>
                              setOptConstraints((prev) => {
                                const minVal = parseIntClamped(e.target.value, 5, 3, 120);
                                return {
                                  ...prev,
                                  aiWindowMin: minVal,
                                  aiWindowMax: Math.max(minVal, prev.aiWindowMax ?? 30),
                                };
                              })
                            }
                            className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                        </div>

                        <div className="space-y-1">
                          <Label className="text-[11px] text-muted-foreground">Window Max</Label>
                          <Input
                            type="number"
                            min="3"
                            max="150"
                            disabled={isOptimizing}
                            value={optConstraints.aiWindowMax ?? 30}
                            onChange={(e) =>
                              setOptConstraints((prev) => ({
                                ...prev,
                                aiWindowMax: parseIntClamped(
                                  e.target.value,
                                  30,
                                  prev.aiWindowMin ?? 5,
                                  150
                                ),
                              }))
                            }
                            className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                        </div>

                        <div className="space-y-1">
                          <Label className="text-[11px] text-muted-foreground">Missing Min</Label>
                          <Input
                            type="number"
                            min="1"
                            max="8"
                            disabled={isOptimizing}
                            value={optConstraints.aiMissingMin ?? 1}
                            onChange={(e) =>
                              setOptConstraints((prev) => {
                                const minVal = parseIntClamped(e.target.value, 1, 1, 8);
                                return {
                                  ...prev,
                                  aiMissingMin: minVal,
                                  aiMissingMax: Math.max(minVal, prev.aiMissingMax ?? 5),
                                };
                              })
                            }
                            className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                        </div>

                        <div className="space-y-1">
                          <Label className="text-[11px] text-muted-foreground">Missing Max</Label>
                          <Input
                            type="number"
                            min="1"
                            max="9"
                            disabled={isOptimizing}
                            value={optConstraints.aiMissingMax ?? 5}
                            onChange={(e) =>
                              setOptConstraints((prev) => ({
                                ...prev,
                                aiMissingMax: parseIntClamped(
                                  e.target.value,
                                  5,
                                  prev.aiMissingMin ?? 1,
                                  9
                                ),
                              }))
                            }
                            className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                        </div>
                      </div>
                    )}

                    {/* Optional Dex Over/Under Barrier Lock */}
                    {optConstraints.strategy === 'dex_over_under' && (
                      <div className="flex flex-wrap items-center gap-3 pt-3 border-t border-white/10">
                        <div className="space-y-1 w-48">
                          <Label className="text-[11px] text-muted-foreground">Over/Under Barrier</Label>
                          <Select
                            disabled={isOptimizing}
                            value={
                              optConstraints.dexOverBarrier === undefined
                                ? 'auto'
                                : String(optConstraints.dexOverBarrier)
                            }
                            onValueChange={(v) =>
                              setOptConstraints((prev) => ({
                                ...prev,
                                dexOverBarrier: v === 'auto' ? undefined : parseInt(v, 10),
                              }))
                            }
                          >
                            <SelectTrigger className="h-8 text-xs font-semibold bg-card border-white/10">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="auto" className="text-xs">
                                Auto-Sweep Barriers (1–5)
                              </SelectItem>
                              {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((b) => (
                                <SelectItem key={b} value={String(b)} className="text-xs">
                                  O{b} / U{9 - b}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    )}

                    {/* Digit Match · Missing Digit Scanner Optimization Ranges */}
                    {optConstraints.strategy === 'digit_match' && (
                      <div className="space-y-2.5 pt-3 border-t border-white/10">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">
                              Digits to Analyze Min
                            </Label>
                            <Input
                              type="number"
                              min="1"
                              max="5"
                              disabled={isOptimizing}
                              value={optConstraints.matchDigitsMin ?? 1}
                              onChange={(e) =>
                                setOptConstraints((prev) => {
                                  const minVal = parseIntClamped(e.target.value, 1, 1, 5);
                                  return {
                                    ...prev,
                                    matchDigitsMin: minVal,
                                    matchDigitsMax: Math.max(minVal, prev.matchDigitsMax ?? 3),
                                  };
                                })
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>

                          <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">
                              Digits to Analyze Max
                            </Label>
                            <Input
                              type="number"
                              min="1"
                              max="5"
                              disabled={isOptimizing}
                              value={optConstraints.matchDigitsMax ?? 3}
                              onChange={(e) =>
                                setOptConstraints((prev) => ({
                                  ...prev,
                                  matchDigitsMax: parseIntClamped(
                                    e.target.value,
                                    3,
                                    prev.matchDigitsMin ?? 1,
                                    5
                                  ),
                                }))
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>

                          <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">
                              Tick Sample Min
                            </Label>
                            <Input
                              type="number"
                              min="5"
                              max="500"
                              disabled={isOptimizing}
                              value={optConstraints.matchSampleMin ?? 15}
                              onChange={(e) =>
                                setOptConstraints((prev) => {
                                  const minVal = parseIntClamped(e.target.value, 15, 5, 500);
                                  return {
                                    ...prev,
                                    matchSampleMin: minVal,
                                    matchSampleMax: Math.max(minVal, prev.matchSampleMax ?? 60),
                                  };
                                })
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>

                          <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">
                              Tick Sample Max
                            </Label>
                            <Input
                              type="number"
                              min="5"
                              max="500"
                              disabled={isOptimizing}
                              value={optConstraints.matchSampleMax ?? 60}
                              onChange={(e) =>
                                setOptConstraints((prev) => ({
                                  ...prev,
                                  matchSampleMax: parseIntClamped(
                                    e.target.value,
                                    60,
                                    prev.matchSampleMin ?? 15,
                                    500
                                  ),
                                }))
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>
                        </div>
                        <p className="text-[11px] text-primary/90 leading-snug">
                          Missing Digit Scanner optimizer sweeps <span className="font-semibold">Digits to Analyze</span> and <span className="font-semibold">Tick Sample Size</span> using <span className="font-semibold">Standard Martingale</span> (multiplier sweep) + <span className="font-semibold">Hunter Protocol</span> only. Auto Martingale and Ratio Recovery are disabled for Digit Match.
                        </p>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground font-code tabular-nums">
                        <span>
                          Capital:{' '}
                          <span className="text-foreground font-semibold">
                            ${optConstraints.initialBalance.toFixed(2)}
                          </span>
                        </span>
                        <span>·</span>
                        <span>
                          Maximum:{' '}
                          <span className="text-amber-400 font-bold">
                            {(optConstraints.maxLimitMode ?? 'consecutive') === 'stake'
                              ? optConstraints.maxStakeAllowed > 0
                                ? `Stake $${optConstraints.maxStakeAllowed.toFixed(2)}`
                                : 'Stake (Any)'
                              : `${optConstraints.maxMartingaleAllowed} Consec.`}
                          </span>
                        </span>
                        <span>·</span>
                        <span>
                          {optConstraints.takeProfit > 0
                            ? `TP Cap: +$${optConstraints.takeProfit.toFixed(2)}`
                            : 'Mode: Full-Pack Final PnL'}
                        </span>
                        <span>·</span>
                        <span>
                          Action:{' '}
                          <span className="text-foreground font-semibold">
                            {(optConstraints.resetMode ?? 'both') === 'both'
                              ? 'Test Both (Reset & Stop)'
                              : optConstraints.resetMode === 'reset'
                              ? 'Reset Mode'
                              : 'Stop Mode'}
                          </span>
                        </span>
                        {((optConstraints.profitRangeMin ?? 0) > 0 ||
                          (optConstraints.profitRangeMax ?? 0) > 0) && (
                          <>
                            <span>·</span>
                            <span>
                              Profit Range:{' '}
                              <span className="text-green-400 font-semibold">
                                ${(optConstraints.profitRangeMin ?? 0).toFixed(2)} –{' '}
                                {(optConstraints.profitRangeMax ?? 0) > 0
                                  ? `$${(optConstraints.profitRangeMax ?? 0).toFixed(2)}`
                                  : '∞'}
                              </span>
                            </span>
                          </>
                        )}
                        {(optConstraints.maxDailyDrawdown ?? 0) > 0 && (
                          <>
                            <span>·</span>
                            <span>
                              Max Daily DD:{' '}
                              <span className="text-red-400 font-semibold">
                                ${(optConstraints.maxDailyDrawdown ?? 0).toFixed(2)}
                              </span>
                            </span>
                          </>
                        )}
                        {optConstraints.stopLoss > 0 && (
                          <>
                            <span>·</span>
                            <span>No SL (-${optConstraints.stopLoss.toFixed(2)})</span>
                          </>
                        )}
                      </div>

                      <Button
                        type="button"
                        variant={isOptimizing ? 'destructive' : 'default'}
                        onClick={handleRunOptimization}
                        disabled={
                          !isOptimizing &&
                          (optScope === 'single'
                            ? backtestPack.tickCount < 20
                            : selectedValidOptSymbols.length === 0)
                        }
                        className={cn(
                          'h-9 px-5 text-xs font-semibold whitespace-nowrap shrink-0',
                          !isOptimizing &&
                            optScope === 'multi_unified' &&
                            'bg-emerald-500 text-black hover:bg-emerald-400'
                        )}
                      >
                        {isOptimizing ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                            Cancel (
                            {(optScope === 'single'
                              ? optProgress?.percent
                              : multiOptProgress?.percent) ?? 0}
                            %)
                          </>
                        ) : optScope === 'multi_individual' ? (
                          <>
                            <Layers className="w-3.5 h-3.5 mr-1.5" />
                            Optimize {selectedValidOptSymbols.length} Market
                            {selectedValidOptSymbols.length === 1 ? '' : 's'}
                          </>
                        ) : optScope === 'multi_unified' ? (
                          <>
                            <Globe className="w-3.5 h-3.5 mr-1.5" />
                            Find 1 Setting for {selectedValidOptSymbols.length} Market
                            {selectedValidOptSymbols.length === 1 ? '' : 's'}
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3.5 h-3.5 mr-1.5" />
                            Optimize Strategy
                          </>
                        )}
                      </Button>
                    </div>

                    {isOptimizing && optScope === 'single' && optProgress && (
                      <div className="pt-2 border-t border-white/10 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-code tabular-nums">
                          <span className="text-primary font-semibold flex items-center gap-2">
                            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            {optProgress.label}
                          </span>
                          <span className="text-muted-foreground font-semibold">
                            {optProgress.testedCount.toLocaleString()} / {optProgress.totalCount.toLocaleString()} tested ·{' '}
                            <span className="text-green-400">
                              {optProgress.passedCount.toLocaleString()} passed
                            </span>
                            {optProgress.bestNetPnl !== null && (
                              <span className="text-primary ml-2">
                                · Best +${optProgress.bestNetPnl.toFixed(2)}
                              </span>
                            )}
                          </span>
                        </div>
                        {optProgress.currentCombo && (
                          <div className="text-[11px] font-code text-muted-foreground truncate">
                            Testing: <span className="text-foreground/90">{optProgress.currentCombo}</span>
                          </div>
                        )}
                        <Progress value={optProgress.percent} className="h-1.5" />
                      </div>
                    )}

                    {isOptimizing && optScope !== 'single' && multiOptProgress && (
                      <div className="pt-2 border-t border-white/10 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-code tabular-nums">
                          <span className="text-primary font-semibold flex items-center gap-2">
                            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            {multiOptProgress.label}
                          </span>
                          <span className="text-muted-foreground font-semibold">
                            {multiOptProgress.testedCount.toLocaleString()} /{' '}
                            {multiOptProgress.totalCount.toLocaleString()} tested ·{' '}
                            <span className="text-green-400">
                              {multiOptProgress.passedCount.toLocaleString()} passed
                            </span>
                            {multiOptProgress.bestMetricLabel && (
                              <span className="text-emerald-400 ml-2">
                                · {multiOptProgress.bestMetricLabel}
                              </span>
                            )}
                          </span>
                        </div>
                        {(multiOptProgress.currentMarket || multiOptProgress.currentCombo) && (
                          <div className="text-[11px] font-code text-muted-foreground truncate">
                            {multiOptProgress.currentMarket && (
                              <span className="text-primary mr-2">
                                [{multiOptProgress.marketIndex}/{multiOptProgress.totalMarkets}{' '}
                                {multiOptProgress.currentMarket}]
                              </span>
                            )}
                            {multiOptProgress.currentCombo && (
                              <span className="text-foreground/90">
                                {multiOptProgress.currentCombo}
                              </span>
                            )}
                          </div>
                        )}
                        <Progress value={multiOptProgress.percent} className="h-1.5" />
                      </div>
                    )}
                  </div>

                  {/* MULTI-MARKET: INDIVIDUAL PER-MARKET RESULTS */}
                  {optScope === 'multi_individual' ? (
                    <div className="space-y-3">
                      {!multiIndividualSummary && !isOptimizing ? (
                        <div className="rounded-xl border border-dashed border-white/15 bg-background/50 p-8 text-center space-y-2">
                          <Layers className="w-8 h-8 text-primary/70 mx-auto" />
                          <h4 className="text-sm font-bold text-foreground">
                            Ready to Optimize Every Selected Market Separately
                          </h4>
                          <p className="text-xs text-muted-foreground max-w-lg mx-auto leading-relaxed">
                            Select your downloaded markets above and click{' '}
                            <span className="text-foreground font-semibold">
                              Optimize {selectedValidOptSymbols.length} Market
                              {selectedValidOptSymbols.length === 1 ? '' : 's'}
                            </span>{' '}
                            to find each market&apos;s own highest-return risk-safe setting.
                          </p>
                        </div>
                      ) : multiIndividualSummary ? (
                        <>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                                Markets Optimized
                              </span>
                              <span className="text-sm font-code font-bold tabular-nums text-foreground">
                                {multiIndividualSummary.totalMarkets}{' '}
                                <span className="text-[10px] text-muted-foreground font-normal">
                                  ({(multiIndividualSummary.durationMs / 1000).toFixed(1)}s)
                                </span>
                              </span>
                            </div>
                            <div className="rounded-lg border border-green-500/25 bg-green-500/5 px-3 py-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-green-400 block">
                                Markets w/ Winners
                              </span>
                              <span className="text-sm font-code font-bold tabular-nums text-green-400">
                                {multiIndividualSummary.marketsWithWinners} /{' '}
                                {multiIndividualSummary.totalMarkets}
                              </span>
                            </div>
                            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                                Total Combos Tested
                              </span>
                              <span className="text-sm font-code font-bold tabular-nums text-foreground">
                                {multiIndividualSummary.entries
                                  .reduce((acc, e) => acc + e.summary.stats.tested, 0)
                                  .toLocaleString()}
                              </span>
                            </div>
                            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                                Best Single-Market PnL
                              </span>
                              <span className="text-sm font-code font-bold tabular-nums text-primary">
                                {(() => {
                                  const best = multiIndividualSummary.entries.reduce<number | null>(
                                    (max, e) => {
                                      const top = e.summary.results[0]?.netPnl;
                                      if (top === undefined) return max;
                                      return max === null || top > max ? top : max;
                                    },
                                    null
                                  );
                                  return best !== null ? `+$${best.toFixed(2)}` : '—';
                                })()}
                              </span>
                            </div>
                          </div>

                          {multiIndividualSummary.marketsWithWinners > 0 && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3.5 py-2.5">
                              <span className="text-xs font-semibold text-emerald-200">
                                {multiIndividualSummary.marketsWithWinners} setups ready
                              </span>
                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    const winningItems = multiIndividualSummary.entries
                                      .filter((e) => e.summary.results.length > 0)
                                      .map((e) => ({
                                        symbol: e.symbol,
                                        marketName: e.marketName,
                                        config: e.summary.results[0].config,
                                        sourceLabel: `Ind #1 · +$${e.summary.results[0].netPnl.toFixed(2)}`,
                                        autoStart: false,
                                      }));
                                    addMultiLiveSlots(winningItems, { replaceExisting: true, openDesk: false });
                                    setWorkspaceTab('portfolio');
                                  }}
                                  className="h-7 px-3 text-[11px] font-semibold border-primary/40 text-primary hover:bg-primary/10"
                                >
                                  <Layers className="w-3 h-3 mr-1" />
                                  Portfolio BT ({multiIndividualSummary.marketsWithWinners})
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() => {
                                    const winningItems = multiIndividualSummary.entries
                                      .filter((e) => e.summary.results.length > 0)
                                      .map((e) => ({
                                        symbol: e.symbol,
                                        marketName: e.marketName,
                                        config: e.summary.results[0].config,
                                        sourceLabel: `Ind #1 · +$${e.summary.results[0].netPnl.toFixed(2)}`,
                                        autoStart: true,
                                      }));
                                    addMultiLiveSlots(winningItems, { replaceExisting: true, openDesk: true });
                                    onOpenChange(false);
                                  }}
                                  className="h-7 px-3 text-[11px] font-semibold bg-emerald-500 text-black hover:bg-emerald-400"
                                >
                                  <Rocket className="w-3 h-3 mr-1" />
                                  Deploy All ({multiIndividualSummary.marketsWithWinners}) Live
                                </Button>
                              </div>
                            </div>
                          )}

                          <div className="space-y-3">
                            {multiIndividualSummary.entries.map((entry) => {
                              const top = entry.summary.results[0];
                              const extras = entry.summary.results.slice(1);
                              const isExpanded = Boolean(expandedIndividualMarket[entry.symbol]);
                              return (
                                <div
                                  key={entry.symbol}
                                  className={cn(
                                    'rounded-xl border p-4 space-y-3',
                                    top
                                      ? 'border-primary/35 bg-background/85'
                                      : 'border-white/10 bg-background/60'
                                  )}
                                >
                                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                                    <div className="space-y-1">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-sm font-bold text-foreground">
                                          {entry.marketName}
                                        </span>
                                        <span className="text-[10px] font-code px-1.5 py-0.5 rounded bg-white/10 text-muted-foreground">
                                          {entry.symbol}
                                        </span>
                                        <span className="text-[10px] font-code text-muted-foreground">
                                          {entry.tickCount.toLocaleString()} ticks ·{' '}
                                          {entry.summary.stats.tested.toLocaleString()} tested
                                        </span>
                                        {top ? (
                                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-green-500/30 bg-green-500/10 text-[10px] font-semibold text-green-400">
                                            <ShieldCheck className="w-3 h-3" />
                                            {entry.summary.results.length} verified
                                          </span>
                                        ) : (
                                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 text-[10px] font-semibold text-amber-400">
                                            No passing setup
                                          </span>
                                        )}
                                      </div>
                                      {top && (
                                        <div className="text-xs font-code font-bold text-foreground">
                                          #1: {top.summary}
                                        </div>
                                      )}
                                    </div>

                                    {top && (
                                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                                        <Button
                                          type="button"
                                          size="sm"
                                          onClick={() =>
                                            handleApplyMultiMarketResult(
                                              entry.symbol,
                                              top.config,
                                              top.verifiedState,
                                              'view_trades'
                                            )
                                          }
                                          className="h-7 px-3 text-[11px] font-semibold whitespace-nowrap"
                                        >
                                          <CheckCircle2 className="w-3 h-3 mr-1" />
                                          Open in Replay
                                        </Button>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                            onClick={() => {
                                              addMultiLiveSlots(
                                                [
                                                  {
                                                    symbol: entry.symbol,
                                                    marketName: entry.marketName,
                                                    config: top.config,
                                                    sourceLabel: `Ind #1 · +$${top.netPnl.toFixed(2)}`,
                                                    autoStart: true,
                                                  },
                                                ],
                                                { openDesk: true }
                                              );
                                              onOpenChange(false);
                                            }}
                                          className="h-7 px-2.5 text-[11px] font-semibold border-primary/40 text-primary hover:bg-primary/10 whitespace-nowrap"
                                        >
                                          <Rocket className="w-3 h-3 mr-1" />
                                          Deploy Live
                                        </Button>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          onClick={() =>
                                            handleApplyOptimizedToLive(top, entry.symbol)
                                          }
                                          className={cn(
                                            'h-7 px-3 text-[11px] font-semibold whitespace-nowrap',
                                            appliedLiveTag ===
                                              `multi-ind-${entry.symbol}-${top.rank}-${top.summary}`
                                              ? 'border-green-500/60 bg-green-500/20 text-green-300'
                                              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                                          )}
                                        >
                                          <ShieldCheck className="w-3 h-3 mr-1" />
                                          {appliedLiveTag ===
                                          `multi-ind-${entry.symbol}-${top.rank}-${top.summary}`
                                            ? 'Applied'
                                            : 'Apply to Live'}
                                        </Button>
                                      </div>
                                    )}
                                  </div>

                                  {top && (
                                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-2 border-t border-white/10">
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Best PnL
                                        </span>
                                        <span className="text-xs font-code font-bold tabular-nums text-green-400">
                                          +${top.netPnl.toFixed(2)}
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Won / Lost
                                        </span>
                                        <span className="text-xs font-code font-bold tabular-nums text-foreground">
                                          <span className="text-green-400">{top.wins}</span>/
                                          <span className="text-red-400">{top.losses}</span>{' '}
                                          <span className="text-[10px] text-muted-foreground">
                                            ({top.winRate.toFixed(1)}%)
                                          </span>
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Max Stake
                                        </span>
                                        <span className="text-xs font-code font-bold tabular-nums text-amber-400">
                                          ${top.maxStake.toFixed(2)}
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Max Consec.
                                        </span>
                                        <span className="text-xs font-code font-bold tabular-nums text-red-400">
                                          {top.maxConsecutiveLosses}
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Resets
                                        </span>
                                        <span className="text-xs font-code font-bold tabular-nums text-foreground">
                                          {top.resetCount > 0 ? `${top.resetCount}x` : '0'}
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Max DD
                                        </span>
                                        <span className="text-xs font-code font-bold tabular-nums text-foreground">
                                          ${top.maxDrawdown.toFixed(2)}
                                        </span>
                                      </div>
                                    </div>
                                  )}

                                  {extras.length > 0 && (
                                    <div className="pt-1">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedIndividualMarket((prev) => ({
                                            ...prev,
                                            [entry.symbol]: !prev[entry.symbol],
                                          }))
                                        }
                                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline"
                                      >
                                        {isExpanded ? (
                                          <ChevronUp className="w-3.5 h-3.5" />
                                        ) : (
                                          <ChevronDown className="w-3.5 h-3.5" />
                                        )}
                                        {isExpanded
                                          ? 'Hide Runner-Up Settings'
                                          : `View #2–#${entry.summary.results.length} Settings (${extras.length} more)`}
                                      </button>
                                      {isExpanded && (
                                        <div className="mt-2 rounded-lg border border-white/10 overflow-x-auto">
                                          <Table>
                                            <TableHeader>
                                              <TableRow className="border-white/10 hover:bg-transparent">
                                                <TableHead className="text-[10px] h-8">Rank</TableHead>
                                                <TableHead className="text-[10px] h-8">Setup</TableHead>
                                                <TableHead className="text-[10px] h-8 text-right">PnL</TableHead>
                                                <TableHead className="text-[10px] h-8 text-right">W/L</TableHead>
                                                <TableHead className="text-[10px] h-8 text-right">Stake</TableHead>
                                                <TableHead className="text-[10px] h-8 text-right">DD</TableHead>
                                                <TableHead className="text-[10px] h-8 text-right">Actions</TableHead>
                                              </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                              {extras.map((ex) => (
                                                <TableRow
                                                  key={`${entry.symbol}-${ex.rank}-${ex.summary}`}
                                                  className="border-white/5"
                                                >
                                                  <TableCell className="text-[11px] font-code py-1.5">
                                                    #{ex.rank}
                                                  </TableCell>
                                                  <TableCell className="text-[11px] font-code py-1.5 max-w-[300px] truncate">
                                                    {ex.summary}
                                                  </TableCell>
                                                  <TableCell className="text-[11px] font-code text-right text-green-400 py-1.5">
                                                    +${ex.netPnl.toFixed(2)}
                                                  </TableCell>
                                                  <TableCell className="text-[11px] font-code text-right py-1.5">
                                                    {ex.wins}/{ex.losses} ({ex.winRate.toFixed(0)}%)
                                                  </TableCell>
                                                  <TableCell className="text-[11px] font-code text-right text-amber-400 py-1.5">
                                                    ${ex.maxStake.toFixed(2)}
                                                  </TableCell>
                                                  <TableCell className="text-[11px] font-code text-right py-1.5">
                                                    ${ex.maxDrawdown.toFixed(2)}
                                                  </TableCell>
                                                  <TableCell className="text-right py-1.5">
                                                    <div className="inline-flex items-center gap-1">
                                                      <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={() =>
                                                          handleApplyMultiMarketResult(
                                                            entry.symbol,
                                                            ex.config,
                                                            ex.verifiedState,
                                                            'view_trades'
                                                          )
                                                        }
                                                        className="h-6 px-2 text-[10px]"
                                                      >
                                                        Replay
                                                      </Button>
                                                      <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={() =>
                                                          handleApplyOptimizedToLive(ex, entry.symbol)
                                                        }
                                                        className="h-6 px-2 text-[10px] border-emerald-500/40 text-emerald-300"
                                                      >
                                                        Live
                                                      </Button>
                                                    </div>
                                                  </TableCell>
                                                </TableRow>
                                              ))}
                                            </TableBody>
                                          </Table>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </>
                      ) : null}
                    </div>
                  ) : optScope === 'multi_unified' ? (
                    /* MULTI-MARKET: ONE UNIFIED SETTING FOR ALL MARKETS */
                    <div className="space-y-3">
                      {!multiUnifiedSummary && !isOptimizing ? (
                        <div className="rounded-xl border border-dashed border-emerald-500/25 bg-emerald-500/5 p-8 text-center space-y-2">
                          <Globe className="w-8 h-8 text-emerald-400/80 mx-auto" />
                          <h4 className="text-sm font-bold text-foreground">
                            Find One Setting Profitable Across All Selected Markets
                          </h4>
                          <p className="text-xs text-muted-foreground max-w-lg mx-auto leading-relaxed">
                            Click{' '}
                            <span className="text-foreground font-semibold">
                              Find 1 Setting for {selectedValidOptSymbols.length} Market
                              {selectedValidOptSymbols.length === 1 ? '' : 's'}
                            </span>{' '}
                            to jointly optimize all chosen markets and surface a single configuration verified profitable and within risk limits on every market.
                          </p>
                        </div>
                      ) : multiUnifiedSummary ? (
                        <>
                          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                                Markets Tested
                              </span>
                              <span className="text-sm font-code font-bold tabular-nums text-foreground">
                                {multiUnifiedSummary.totalMarkets}{' '}
                                <span className="text-[10px] text-muted-foreground font-normal">
                                  ({(multiUnifiedSummary.durationMs / 1000).toFixed(1)}s)
                                </span>
                              </span>
                            </div>
                            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                                Combos Tested
                              </span>
                              <span className="text-sm font-code font-bold tabular-nums text-foreground">
                                {multiUnifiedSummary.combosTested.toLocaleString()}
                              </span>
                            </div>
                            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400 block">
                                All-Market Winners
                              </span>
                              <span className="text-sm font-code font-bold tabular-nums text-emerald-400">
                                {multiUnifiedSummary.universalVerifiedCount}{' '}
                                <span className="text-[10px] font-normal text-muted-foreground">
                                  ({multiUnifiedSummary.totalMarkets}/{multiUnifiedSummary.totalMarkets})
                                </span>
                              </span>
                            </div>
                            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                                Best Combined PnL
                              </span>
                              <span
                                className={cn(
                                  'text-sm font-code font-bold tabular-nums',
                                  (multiUnifiedSummary.results[0]?.combinedNetPnl ?? 0) >= 0
                                    ? 'text-green-400'
                                    : 'text-red-400'
                                )}
                              >
                                {multiUnifiedSummary.results[0]
                                  ? `${multiUnifiedSummary.results[0].combinedNetPnl >= 0 ? '+' : ''}$${multiUnifiedSummary.results[0].combinedNetPnl.toFixed(2)}`
                                  : '—'}
                              </span>
                            </div>
                            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                                Best Worst-Market PnL
                              </span>
                              <span
                                className={cn(
                                  'text-sm font-code font-bold tabular-nums',
                                  (multiUnifiedSummary.results[0]?.minMarketNetPnl ?? -1) > 0
                                    ? 'text-emerald-400'
                                    : 'text-amber-400'
                                )}
                              >
                                {multiUnifiedSummary.results[0]
                                  ? `${multiUnifiedSummary.results[0].minMarketNetPnl >= 0 ? '+' : ''}$${multiUnifiedSummary.results[0].minMarketNetPnl.toFixed(2)}`
                                  : '—'}
                              </span>
                            </div>
                          </div>

                          {multiUnifiedSummary.universalVerifiedCount === 0 &&
                            multiUnifiedSummary.results.length > 0 && (
                              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 flex items-start gap-2 text-xs text-amber-200">
                                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                                <span>
                                  No single setting passed risk limits and stayed profitable on all{' '}
                                  {multiUnifiedSummary.totalMarkets} markets simultaneously. Showing the strongest partial matches below — labeled clearly with how many markets passed. Try widening Profit Range, adjusting Max Consec./SL, enabling Reset Mode, or switching strategy.
                                </span>
                              </div>
                            )}

                          {multiUnifiedSummary.results.length === 0 ? (
                            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-6 text-center space-y-2">
                              <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto" />
                              <h4 className="text-sm font-bold text-foreground">
                                No Matching Shared Setting Found
                              </h4>
                              <p className="text-xs text-muted-foreground max-w-lg mx-auto">
                                None of the tested configurations survived the risk rules across your selected markets. Try relaxing Max Consecutive/Stake, Stop Loss, or Profit Range, or run <span className="text-foreground font-semibold">Multi · Individual</span> to see each market&apos;s best standalone setup.
                              </p>
                            </div>
                          ) : (
                            <div className="space-y-3">
                              {multiUnifiedSummary.results.map((cand) => {
                                const isUniversal =
                                  cand.allMarketsSafe && cand.allMarketsProfitable;
                                const isTop = cand.rank === 1;
                                const tagKey = `multi-uni-${cand.rank}-${cand.summary}`;
                                return (
                                  <div
                                    key={`${cand.rank}-${cand.summary}`}
                                    className={cn(
                                      'rounded-xl border p-4 space-y-3',
                                      isUniversal && isTop
                                        ? 'border-emerald-500/50 bg-emerald-500/5'
                                        : isTop
                                        ? 'border-primary/40 bg-primary/5'
                                        : 'border-white/10 bg-background/85'
                                    )}
                                  >
                                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                                      <div className="space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span
                                            className={cn(
                                              'inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-code font-bold uppercase',
                                              isUniversal && isTop
                                                ? 'bg-emerald-500 text-black'
                                                : isTop
                                                ? 'bg-primary text-primary-foreground'
                                                : 'bg-white/10 text-foreground'
                                            )}
                                          >
                                            {isTop && <Trophy className="w-3 h-3" />}
                                            Rank #{cand.rank}
                                          </span>

                                          <span
                                            className={cn(
                                              'inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold',
                                              cand.recoveryMode === 'standard'
                                                ? 'border-blue-500/30 bg-blue-500/10 text-blue-400'
                                                : cand.recoveryMode === 'auto_martingale'
                                                ? 'border-purple-500/30 bg-purple-500/10 text-purple-400'
                                                : 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                                            )}
                                          >
                                            {cand.recoveryMode === 'standard'
                                              ? 'Standard MTG'
                                              : cand.recoveryMode === 'auto_martingale'
                                              ? 'Auto MTG'
                                              : 'Ratio Recovery'}
                                          </span>

                                          {isUniversal ? (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 text-[10px] font-bold text-emerald-300">
                                              <ShieldCheck className="w-3 h-3" />
                                              All {cand.totalMarkets}/{cand.totalMarkets} Profitable &amp; Safe
                                            </span>
                                          ) : (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/15 text-[10px] font-semibold text-amber-300">
                                              Partial: {cand.profitableMarketsCount}/{cand.totalMarkets} Profitable ·{' '}
                                              {cand.safeMarketsCount}/{cand.totalMarkets} Safe
                                            </span>
                                          )}
                                        </div>

                                        <div className="text-sm font-code font-bold text-foreground">
                                          {cand.summary}
                                        </div>
                                      </div>

                                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                                        <Button
                                          type="button"
                                          size="sm"
                                          onClick={() => {
                                            const first = cand.perMarket[0];
                                            if (first) {
                                              handleApplyMultiMarketResult(
                                                first.symbol,
                                                cand.config,
                                                first.verifiedState,
                                                'view_trades'
                                              );
                                            }
                                          }}
                                          className="h-8 px-3 text-xs font-semibold whitespace-nowrap"
                                        >
                                          <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                                          Replay {cand.perMarket[0]?.symbol ?? 'Market'}
                                        </Button>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          onClick={() => {
                                            const items = cand.perMarket.map((pm) => ({
                                              symbol: pm.symbol,
                                              marketName: pm.marketName,
                                              config: cand.config,
                                              sourceLabel: `Unified #${cand.rank} · ${cand.profitableMarketsCount}/${cand.totalMarkets}`,
                                              autoStart: false,
                                            }));
                                            addMultiLiveSlots(items, { replaceExisting: true, openDesk: false });
                                            setWorkspaceTab('portfolio');
                                          }}
                                          className="h-8 px-3 text-xs font-semibold border-primary/40 text-primary hover:bg-primary/10 whitespace-nowrap"
                                        >
                                          <Layers className="w-3.5 h-3.5 mr-1" />
                                          Portfolio BT
                                        </Button>
                                        <Button
                                          type="button"
                                          size="sm"
                                          onClick={() => {
                                            const items = cand.perMarket.map((pm) => ({
                                              symbol: pm.symbol,
                                              marketName: pm.marketName,
                                              config: cand.config,
                                              sourceLabel: `Unified #${cand.rank} · ${cand.profitableMarketsCount}/${cand.totalMarkets}`,
                                              autoStart: true,
                                            }));
                                            addMultiLiveSlots(items, { replaceExisting: true, openDesk: true });
                                            onOpenChange(false);
                                          }}
                                          className="h-8 px-3 text-xs font-semibold bg-emerald-500 text-black hover:bg-emerald-400 whitespace-nowrap"
                                        >
                                          <Rocket className="w-3.5 h-3.5 mr-1" />
                                          Deploy All ({cand.perMarket.length}) Live
                                        </Button>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          onClick={() => handleApplyUnifiedToLive(cand)}
                                          className={cn(
                                            'h-8 px-3 text-xs font-semibold whitespace-nowrap',
                                            appliedLiveTag === tagKey
                                              ? 'border-green-500/60 bg-green-500/20 text-green-300'
                                              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                                          )}
                                        >
                                          <ShieldCheck className="w-3.5 h-3.5 mr-1" />
                                          {appliedLiveTag === tagKey
                                            ? 'Applied to Live'
                                            : 'Single Live'}
                                        </Button>
                                      </div>
                                    </div>

                                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 pt-2 border-t border-white/10">
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Combined PnL
                                        </span>
                                        <span
                                          className={cn(
                                            'text-xs font-code font-bold tabular-nums',
                                            cand.combinedNetPnl >= 0
                                              ? 'text-green-400'
                                              : 'text-red-400'
                                          )}
                                        >
                                          {cand.combinedNetPnl >= 0 ? '+' : ''}$
                                          {cand.combinedNetPnl.toFixed(2)}
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Worst Market
                                        </span>
                                        <span
                                          className={cn(
                                            'text-xs font-code font-bold tabular-nums',
                                            cand.minMarketNetPnl > 0
                                              ? 'text-emerald-400'
                                              : 'text-red-400'
                                          )}
                                        >
                                          {cand.minMarketNetPnl >= 0 ? '+' : ''}$
                                          {cand.minMarketNetPnl.toFixed(2)}
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Avg Win Rate
                                        </span>
                                        <span className="text-xs font-code font-bold tabular-nums text-foreground">
                                          {cand.avgWinRate.toFixed(1)}%{' '}
                                          <span className="text-[10px] text-muted-foreground">
                                            ({cand.totalWins}/{cand.totalLosses})
                                          </span>
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Worst Stake
                                        </span>
                                        <span className="text-xs font-code font-bold tabular-nums text-amber-400">
                                          ${cand.worstMaxStake.toFixed(2)}
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Worst Consec.
                                        </span>
                                        <span className="text-xs font-code font-bold tabular-nums text-red-400">
                                          {cand.worstConsecutiveLosses}
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Worst DD
                                        </span>
                                        <span className="text-xs font-code font-bold tabular-nums text-foreground">
                                          ${cand.worstDrawdown.toFixed(2)}
                                        </span>
                                      </div>
                                      <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                        <span className="text-[10px] uppercase text-muted-foreground block">
                                          Safe Markets
                                        </span>
                                        <span
                                          className={cn(
                                            'text-xs font-code font-bold tabular-nums',
                                            cand.allMarketsSafe
                                              ? 'text-emerald-400'
                                              : 'text-amber-400'
                                          )}
                                        >
                                          {cand.safeMarketsCount}/{cand.totalMarkets}
                                        </span>
                                      </div>
                                    </div>

                                    {/* Per-market verification breakdown */}
                                    <div className="rounded-lg border border-white/10 overflow-x-auto">
                                      <Table>
                                        <TableHeader>
                                          <TableRow className="border-white/10 hover:bg-transparent">
                                            <TableHead className="text-[10px] h-8">Market</TableHead>
                                            <TableHead className="text-[10px] h-8 text-right">Net PnL</TableHead>
                                            <TableHead className="text-[10px] h-8 text-right">W/L</TableHead>
                                            <TableHead className="text-[10px] h-8 text-right">Win %</TableHead>
                                            <TableHead className="text-[10px] h-8 text-right">Max Stake</TableHead>
                                            <TableHead className="text-[10px] h-8 text-right">Max Consec.</TableHead>
                                            <TableHead className="text-[10px] h-8 text-right">Max DD</TableHead>
                                            <TableHead className="text-[10px] h-8 text-right">Resets</TableHead>
                                            <TableHead className="text-[10px] h-8">Status</TableHead>
                                            <TableHead className="text-[10px] h-8 text-right">Action</TableHead>
                                          </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                          {cand.perMarket.map((pm) => (
                                            <TableRow key={pm.symbol} className="border-white/5">
                                              <TableCell className="text-[11px] py-1.5 font-medium">
                                                <span>{pm.marketName}</span>{' '}
                                                <span className="text-[10px] font-code text-muted-foreground">
                                                  ({pm.symbol})
                                                </span>
                                              </TableCell>
                                              <TableCell
                                                className={cn(
                                                  'text-[11px] font-code font-bold text-right py-1.5 tabular-nums',
                                                  pm.netPnl > 0 ? 'text-green-400' : 'text-red-400'
                                                )}
                                              >
                                                {pm.netPnl >= 0 ? '+' : ''}${pm.netPnl.toFixed(2)}
                                              </TableCell>
                                              <TableCell className="text-[11px] font-code text-right py-1.5 tabular-nums">
                                                {pm.wins}/{pm.losses}
                                              </TableCell>
                                              <TableCell className="text-[11px] font-code text-right py-1.5 tabular-nums">
                                                {pm.winRate.toFixed(1)}%
                                              </TableCell>
                                              <TableCell className="text-[11px] font-code text-right text-amber-400 py-1.5 tabular-nums">
                                                ${pm.maxStake.toFixed(2)}
                                              </TableCell>
                                              <TableCell className="text-[11px] font-code text-right text-red-400 py-1.5 tabular-nums">
                                                {pm.maxConsecutiveLosses}
                                              </TableCell>
                                              <TableCell className="text-[11px] font-code text-right py-1.5 tabular-nums">
                                                ${pm.maxDrawdown.toFixed(2)}
                                              </TableCell>
                                              <TableCell className="text-[11px] font-code text-right py-1.5 tabular-nums">
                                                {pm.resetCount > 0 ? `${pm.resetCount}x` : '0'}
                                              </TableCell>
                                              <TableCell className="py-1.5">
                                                {pm.passedAllRules && pm.profitable ? (
                                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold">
                                                    Pass
                                                  </span>
                                                ) : pm.profitable ? (
                                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] font-semibold">
                                                    Rule Hit
                                                  </span>
                                                ) : (
                                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 text-[10px] font-semibold">
                                                    Loss
                                                  </span>
                                                )}
                                              </TableCell>
                                              <TableCell className="text-right py-1.5">
                                                <Button
                                                  type="button"
                                                  size="sm"
                                                  variant="outline"
                                                  onClick={() =>
                                                    handleApplyMultiMarketResult(
                                                      pm.symbol,
                                                      cand.config,
                                                      pm.verifiedState,
                                                      'view_trades'
                                                    )
                                                  }
                                                  className="h-6 px-2 text-[10px]"
                                                >
                                                  Replay
                                                </Button>
                                              </TableCell>
                                            </TableRow>
                                          ))}
                                        </TableBody>
                                      </Table>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </>
                      ) : null}
                    </div>
                  ) : (
                  <>
                  {/* Rejection & Per-Recovery-Mode Summary */}
                  {optSummary && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
                        <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                            Configs Tested
                          </span>
                          <span className="text-sm font-code font-bold tabular-nums text-foreground">
                            {optSummary.stats.tested.toLocaleString()}{' '}
                            <span className="text-[10px] text-muted-foreground font-normal">
                              ({(optSummary.durationMs / 1000).toFixed(1)}s)
                            </span>
                          </span>
                        </div>

                        <div className="rounded-lg border border-green-500/25 bg-green-500/5 px-3 py-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-green-400 block">
                            Distinct Passed
                          </span>
                          <span className="text-sm font-code font-bold tabular-nums text-green-400 block">
                            {optSummary.results.length} verified
                            {optSummary.stats.passed > optSummary.results.length && (
                              <span className="text-[10px] text-muted-foreground ml-1 font-normal">
                                ({optSummary.stats.passed} raw)
                              </span>
                            )}
                          </span>
                          {optSummary.stats.passed > 0 && (
                            <span className="text-[10px] font-code text-muted-foreground block">
                              {optSummary.stats.passedWithoutReset} clean ·{' '}
                              <span className="text-amber-400">
                                {optSummary.stats.passedWithReset} w/ reset
                              </span>
                            </span>
                          )}
                        </div>

                        <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                            Discarded: Max Consec
                          </span>
                          <span className="text-sm font-code font-bold tabular-nums text-amber-400">
                            {optSummary.stats.discardedMaxMartingale.toLocaleString()}
                          </span>
                        </div>

                        <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                            Discarded: SL / Cap
                          </span>
                          <span className="text-sm font-code font-bold tabular-nums text-red-400">
                            {optSummary.stats.discardedStopLoss.toLocaleString()}
                          </span>
                        </div>

                        <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                            Discarded: Max Stake
                          </span>
                          <span className="text-sm font-code font-bold tabular-nums text-red-400">
                            {optSummary.stats.discardedMaxStake.toLocaleString()}
                          </span>
                        </div>

                        <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                            Discarded: Profit Range
                          </span>
                          <span className="text-sm font-code font-bold tabular-nums text-amber-400">
                            {(optSummary.stats.discardedProfitRange ?? 0).toLocaleString()}
                          </span>
                        </div>

                        <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                            Discarded: Daily DD
                          </span>
                          <span className="text-sm font-code font-bold tabular-nums text-red-400">
                            {(optSummary.stats.discardedMaxDailyDrawdown ?? 0).toLocaleString()}
                          </span>
                        </div>

                        <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                            Discarded: Low/Neg
                          </span>
                          <span className="text-sm font-code font-bold tabular-nums text-muted-foreground">
                            {(
                              optSummary.stats.discardedNegativePnl +
                              optSummary.stats.discardedNoTrades
                            ).toLocaleString()}
                          </span>
                        </div>
                      </div>

                      <div
                        className={cn(
                          'grid gap-2',
                          optSummary.modeSummaries.length === 1
                            ? 'grid-cols-1'
                            : 'grid-cols-1 md:grid-cols-3'
                        )}
                      >
                        {optSummary.modeSummaries.map((ms) => (
                          <div
                            key={ms.mode}
                            className="rounded-lg border border-white/10 bg-background/70 px-3 py-2 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                                {ms.label}
                              </span>
                              <span className="text-[10px] font-code text-muted-foreground truncate block">
                                {ms.tested.toLocaleString()} tested · {ms.passed.toLocaleString()} passed
                              </span>
                            </div>
                            <span
                              className={cn(
                                'text-xs font-code font-bold tabular-nums whitespace-nowrap shrink-0',
                                ms.bestNetPnl !== null ? 'text-green-400' : 'text-muted-foreground'
                              )}
                            >
                              {ms.bestNetPnl !== null ? `+$${ms.bestNetPnl.toFixed(2)}` : 'None passed'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Ranked Optimal Results */}
                  {!optSummary && !isOptimizing ? (
                    <div className="rounded-xl border border-dashed border-white/15 bg-background/50 p-8 text-center space-y-2">
                      <ShieldCheck className="w-8 h-8 text-primary/70 mx-auto" />
                      <h4 className="text-sm font-bold text-foreground">
                        Ready to Find the Safest High-Return Settings
                      </h4>
                      <p className="text-xs text-muted-foreground max-w-lg mx-auto leading-relaxed">
                        Click <span className="text-foreground font-semibold">Optimize Strategy</span> above to scan all parameter combinations across{' '}
                        <span className="font-code text-primary">
                          {backtestPack.tickCount.toLocaleString()}
                        </span>{' '}
                        loaded ticks and return only setups that pass your Stop Loss, Max Martingale, and Max Stake limits.
                      </p>
                    </div>
                  ) : optSummary && optSummary.results.length === 0 ? (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-6 text-center space-y-2">
                      <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto" />
                      <h4 className="text-sm font-bold text-foreground">
                        No Configuration Passed All Risk Limits
                      </h4>
                      <p className="text-xs text-muted-foreground max-w-lg mx-auto leading-relaxed">
                        Every tested configuration for{' '}
                        <span className="text-foreground font-semibold">
                          {BACKTEST_STRATEGIES.find((s) => s.id === optSummary.strategy)?.label}
                        </span>{' '}
                        either exceeded Maximum ({(optConstraints.maxLimitMode ?? 'consecutive') === 'stake'
                          ? `Stake $${optConstraints.maxStakeAllowed.toFixed(2)}`
                          : `${optConstraints.maxMartingaleAllowed} Consec.`}), hit Stop Loss (-${optConstraints.stopLoss.toFixed(2)}), fell outside your Profit Range
                        {(optConstraints.profitRangeMin ?? 0) > 0 || (optConstraints.profitRangeMax ?? 0) > 0
                          ? ` ($${(optConstraints.profitRangeMin ?? 0).toFixed(2)}–${(optConstraints.profitRangeMax ?? 0) > 0 ? `$${(optConstraints.profitRangeMax ?? 0).toFixed(2)}` : '∞'})`
                          : ''}
                        , or ended below zero profit. Try selecting &ldquo;Test Both (Reset &amp; Stop)&rdquo;, widening Profit Range, adjusting Maximum or Stop Loss, or testing a different strategy.
                      </p>
                    </div>
                  ) : optSummary ? (
                    <div className="space-y-3">
                      {optSummary.results.map((res) => {
                        const isTop = res.rank === 1;
                        return (
                          <div
                            key={`${res.rank}-${res.summary}`}
                            className={cn(
                              'rounded-xl border p-4 space-y-3 transition-colors',
                              isTop
                                ? 'border-primary/50 bg-primary/5'
                                : 'border-white/10 bg-background/80'
                            )}
                          >
                            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={cn(
                                      'inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-code font-bold uppercase',
                                      isTop
                                        ? 'bg-primary text-primary-foreground'
                                        : 'bg-white/10 text-foreground'
                                    )}
                                  >
                                    {isTop && <Trophy className="w-3 h-3" />}
                                    Rank #{res.rank}
                                  </span>

                                  <span
                                    className={cn(
                                      'inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold',
                                      res.recoveryMode === 'standard'
                                        ? 'border-blue-500/30 bg-blue-500/10 text-blue-400'
                                        : res.recoveryMode === 'auto_martingale'
                                        ? 'border-purple-500/30 bg-purple-500/10 text-purple-400'
                                        : 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                                    )}
                                  >
                                    {res.isModeBest ? 'Best ' : ''}
                                    {res.recoveryMode === 'standard'
                                      ? 'Standard MTG'
                                      : res.recoveryMode === 'auto_martingale'
                                      ? 'Auto MTG'
                                      : 'Ratio Recovery'}
                                  </span>

                                  {res.verifiedFullPackSafe ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-green-500/30 bg-green-500/10 text-[10px] font-semibold text-green-400">
                                      <ShieldCheck className="w-3 h-3" />
                                      Passed All Rules
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 text-[10px] font-semibold text-amber-400">
                                      Session 1 Pass
                                    </span>
                                  )}

                                  {res.resetCount > 0 ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 text-[10px] font-semibold text-amber-400">
                                      <RotateCcw className="w-3 h-3" />
                                      Reset Mode · {res.resetCount}x Reset
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-[10px] font-semibold text-emerald-400">
                                      No Reset Needed
                                    </span>
                                  )}

                                  {res.status === 'stopped_tp' && optConstraints.takeProfit > 0 && (
                                    <span className="text-[10px] font-code font-semibold text-green-400">
                                      · Hit TP (+${optConstraints.takeProfit.toFixed(2)})
                                    </span>
                                  )}
                                </div>

                                <div className="text-sm font-code font-bold text-foreground">
                                  {res.summary}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() => handleApplyOptimizedResult(res, 'view_trades')}
                                  className="h-8 px-3.5 text-xs font-semibold whitespace-nowrap shrink-0"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                                  Apply &amp; View Trades
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => handleApplyOptimizedResult(res, 'live_replay')}
                                  className="h-8 px-3.5 text-xs font-semibold whitespace-nowrap shrink-0"
                                >
                                  <Play className="w-3.5 h-3.5 mr-1.5" />
                                  Apply for Live Replay
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    addMultiLiveSlots(
                                      [
                                        {
                                          symbol: backtestPack.symbol,
                                          marketName:
                                            marketNameBySymbol.get(backtestPack.symbol) ||
                                            backtestPack.symbol,
                                          config: res.config,
                                          sourceLabel: `Opt #${res.rank} · +$${res.netPnl.toFixed(2)}`,
                                          autoStart: true,
                                        },
                                      ],
                                      { openDesk: true }
                                    );
                                    onOpenChange(false);
                                  }}
                                  title="Add and start this market & setup live in Multi-Market Desk"
                                  className="h-8 px-3 text-xs font-semibold border-primary/40 text-primary hover:bg-primary/10 whitespace-nowrap shrink-0"
                                >
                                  <Rocket className="w-3.5 h-3.5 mr-1" />
                                  Deploy Live
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => handleApplyOptimizedToLive(res)}
                                  title="Send this setup directly to Live Market without changing your Backtest settings"
                                  className={cn(
                                    'h-8 px-3.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors',
                                    appliedLiveTag === `opt-${res.rank}-${res.summary}`
                                      ? 'border-green-500/60 bg-green-500/20 text-green-300 hover:bg-green-500/25'
                                      : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 hover:text-emerald-200'
                                  )}
                                >
                                  {appliedLiveTag === `opt-${res.rank}-${res.summary}` ? (
                                    <>
                                      <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                                      Applied to Live
                                    </>
                                  ) : (
                                    <>
                                      <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
                                      Apply to Live Market
                                    </>
                                  )}
                                </Button>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2 pt-2 border-t border-white/10">
                              <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                <span className="text-[10px] uppercase text-muted-foreground block">
                                  Final PnL
                                </span>
                                <span className="text-xs font-code font-bold tabular-nums text-green-400">
                                  +${res.netPnl.toFixed(2)}
                                </span>
                              </div>

                              <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                <span className="text-[10px] uppercase text-muted-foreground block">
                                  Won / Lost
                                </span>
                                <span className="text-xs font-code font-bold tabular-nums text-foreground">
                                  <span className="text-green-400">{res.wins}</span>/
                                  <span className="text-red-400">{res.losses}</span>{' '}
                                  <span className="text-[10px] text-muted-foreground">
                                    ({res.winRate.toFixed(1)}%)
                                  </span>
                                  {res.virtualWins + res.virtualLosses > 0 && (
                                    <span className="text-[10px] text-purple-400 ml-1">
                                      V:{res.virtualWins}/{res.virtualLosses}
                                    </span>
                                  )}
                                </span>
                              </div>

                              <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                <span className="text-[10px] uppercase text-muted-foreground block">
                                  Max Stake
                                </span>
                                <span className="text-xs font-code font-bold tabular-nums text-amber-400">
                                  ${res.maxStake.toFixed(2)}
                                </span>
                              </div>

                              <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                <span className="text-[10px] uppercase text-muted-foreground block">
                                  Max Consec. Loss
                                </span>
                                <span className="text-xs font-code font-bold tabular-nums text-red-400">
                                  {res.maxConsecutiveLosses}{' '}
                                  <span className="text-[10px] opacity-80">
                                    (-${res.maxConsecutiveLossAmount.toFixed(2)})
                                  </span>
                                </span>
                              </div>

                              <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                <span className="text-[10px] uppercase text-muted-foreground block">
                                  Resets
                                </span>
                                <span
                                  className={cn(
                                    'text-xs font-code font-bold tabular-nums',
                                    res.resetCount > 0 ? 'text-amber-400' : 'text-muted-foreground'
                                  )}
                                >
                                  {res.resetCount > 0
                                    ? `${res.resetCount}x`
                                    : res.usedMaxMtgReset
                                    ? '0 (Armed)'
                                    : 'Off'}
                                </span>
                              </div>

                              <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                <span className="text-[10px] uppercase text-muted-foreground block">
                                  Max Drawdown
                                </span>
                                <span className="text-xs font-code font-bold tabular-nums text-foreground block">
                                  ${res.maxDrawdown.toFixed(2)}
                                </span>
                                <span className="text-[10px] font-code text-muted-foreground tabular-nums block">
                                  Daily: ${res.maxDailyDrawdown.toFixed(2)}
                                </span>
                              </div>

                              <div className="rounded-lg bg-card/60 border border-white/5 px-2.5 py-1.5">
                                <span className="text-[10px] uppercase text-muted-foreground block">
                                  {optConstraints.takeProfit > 0 ? 'Full-Pack Runs' : 'Final Balance'}
                                </span>
                                {optConstraints.takeProfit > 0 ? (
                                  <span className="text-xs font-code font-bold tabular-nums text-foreground">
                                    <span className="text-green-400">
                                      {res.fullPackSessionsPassed} TP
                                    </span>{' '}
                                    / {res.fullPackSlHits} SL{' '}
                                    <span className="text-[10px] text-primary">
                                      (${res.fullPackNetPnl.toFixed(0)})
                                    </span>
                                  </span>
                                ) : (
                                  <span className="text-xs font-code font-bold tabular-nums text-primary">
                                    ${res.finalBalance.toFixed(2)}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                  </>
                  )}
                </div>
              ) : (
                <>
                  {/* Day Tick Log Strip + Performance KPIs */}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
                <div className="rounded-lg border border-primary/25 bg-background/80 px-3 py-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                    {backtestPack.mode === 'count' ? 'Total Ticks' : 'Total Day Ticks'}
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-sm font-code font-bold tabular-nums text-primary">
                      {backtestPack.tickCount.toLocaleString()}
                    </span>
                    {liveAddedTicks > 0 && (
                      <span className="text-[10px] font-code font-bold tabular-nums text-green-400">
                        +{liveAddedTicks.toLocaleString()} live
                      </span>
                    )}
                  </div>
                </div>

                <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                    Replayed Tick
                  </span>
                  <span className="text-sm font-code font-bold tabular-nums text-foreground">
                    {runner.cursor.toLocaleString()} / {backtestPack.tickCount.toLocaleString()}
                  </span>
                </div>

                <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                    Balance
                  </span>
                  <span className="text-sm font-code font-bold tabular-nums text-foreground">
                    ${runner.balance.toFixed(2)}
                  </span>
                </div>

                <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                    Net PnL
                  </span>
                  <span
                    className={cn(
                      'text-sm font-code font-bold tabular-nums',
                      runner.netPnl > 0
                        ? 'text-green-400'
                        : runner.netPnl < 0
                        ? 'text-red-400'
                        : 'text-foreground'
                    )}
                  >
                    {runner.netPnl > 0 ? '+' : ''}
                    ${runner.netPnl.toFixed(2)}
                  </span>
                </div>

                <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                    Won / Lost
                  </span>
                  <span className="text-sm font-code font-bold tabular-nums text-foreground">
                    <span className="text-green-400">{runner.wins}</span>
                    <span className="text-muted-foreground mx-1">/</span>
                    <span className="text-red-400">{runner.losses}</span>
                    <span className="text-[11px] text-muted-foreground ml-1">
                      ({winRate.toFixed(0)}%)
                    </span>
                  </span>
                </div>

                <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                    Max Stake
                  </span>
                  <span className="text-sm font-code font-bold tabular-nums text-amber-400">
                    ${runner.maxStake.toFixed(2)}
                  </span>
                </div>

                <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                    Max Consec. Loss
                  </span>
                  <span className="text-sm font-code font-bold tabular-nums text-red-400">
                    {runner.maxConsecutiveLosses}
                    <span className="text-[11px] ml-1 opacity-80">
                      (-${runner.maxConsecutiveLossAmount.toFixed(2)})
                    </span>
                  </span>
                </div>

                <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                    Status
                  </span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className={cn('text-xs font-code font-bold uppercase', statusLabel.tone)}>
                      {statusLabel.text}
                    </span>
                    {(runner.resetCount ?? 0) > 0 && (
                      <span className="text-[10px] font-code font-bold text-amber-400 tabular-nums">
                        · {runner.resetCount}x Reset
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Live Replay Tick Tape (mirrors live TickTape) */}
              <div className="rounded-xl border border-white/10 bg-background/80 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 font-code tabular-nums">
                    <Database className="w-3.5 h-3.5 text-primary shrink-0" />
                    <span className="font-semibold text-foreground">
                      {backtestPack.marketName} ({backtestPack.symbol})
                    </span>
                    <span className="text-muted-foreground">·</span>
                    <span className="text-muted-foreground">
                      {format(backtestPack.startEpoch * 1000, 'MMM d, HH:mm')} →{' '}
                      {format(backtestPack.endEpoch * 1000, 'MMM d, HH:mm:ss')}{' '}
                      <span className="text-primary font-semibold">
                        {backtestPack.mode === 'count'
                          ? `(Last ${(backtestPack.requestedCount || backtestPack.tickCount).toLocaleString()} + ${liveAddedTicks.toLocaleString()} live)`
                          : backtestPack.mode === 'date' && backtestPack.requestedDate
                            ? `(${backtestPack.requestedDate} · ${((backtestPack.endEpoch - backtestPack.startEpoch) / 3600).toFixed(1)}h${liveAddedTicks > 0 ? ` · +${liveAddedTicks.toLocaleString()} live` : ''})`
                            : backtestPack.daysRequested >= 7
                              ? `(${((backtestPack.endEpoch - backtestPack.startEpoch) / 86400).toFixed(1)}d / ${backtestPack.daysRequested}d${liveAddedTicks > 0 ? ` · +${liveAddedTicks.toLocaleString()} live` : ''})`
                              : `(${((backtestPack.endEpoch - backtestPack.startEpoch) / 3600).toFixed(1)}h / ${(backtestPack.daysRequested * 24).toFixed(0)}h${liveAddedTicks > 0 ? ` · +${liveAddedTicks.toLocaleString()} live` : ''})`}
                      </span>
                      {backtestAppendLive && (
                        <span className="ml-2 text-green-400 font-semibold">
                          · Live Append ON
                        </span>
                      )}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 font-code tabular-nums text-xs">
                    {latestTick ? (
                      <>
                        <span className="text-muted-foreground">
                          Tick Time:{' '}
                          <span className="text-foreground font-semibold">
                            {format(latestTick.epoch * 1000, 'HH:mm:ss')}
                          </span>
                        </span>
                        <span className="text-muted-foreground">
                          Quote:{' '}
                          <span className="text-foreground font-bold">
                            {latestTick.quote.toFixed(precision)}
                          </span>
                        </span>
                        <span className="text-muted-foreground">
                          Digit:{' '}
                          <span className="text-primary font-bold text-sm">{latestTick.digit}</span>
                        </span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">Press Play or Step +1 to start replay</span>
                    )}
                  </div>
                </div>

                {runner.recentTicks.length === 0 ? (
                  <div className="h-14 rounded-lg border border-dashed border-white/10 flex items-center justify-center text-xs text-muted-foreground">
                    {backtestPack.tickCount.toLocaleString()} day ticks logged and ready — press Play to stream digits live
                  </div>
                ) : (
                  <div className="grid grid-cols-5 md:grid-cols-10 gap-1.5">
                    {runner.recentTicks.slice(0, 10).map((t, i) => {
                      const isUp =
                        t.prevQuote !== undefined
                          ? t.quote > t.prevQuote
                            ? true
                            : t.quote < t.prevQuote
                            ? false
                            : null
                          : null;
                      const formatted = t.quote.toFixed(precision);
                      const decPart = formatted.split('.')[1] || '';

                      return (
                        <div
                          key={`${t.index}-${t.epoch}`}
                          className={cn(
                            'h-14 rounded-lg border flex flex-col items-center justify-center transition-colors',
                            i === 0 && 'ring-1 ring-primary/50',
                            isUp === true
                              ? 'bg-green-500/10 border-green-500/25 text-green-500'
                              : isUp === false
                              ? 'bg-red-500/10 border-red-500/25 text-red-500'
                              : 'bg-white/5 border-white/10 text-muted-foreground'
                          )}
                        >
                          <span className="leading-none mb-0.5">
                            {isUp === true ? (
                              <TrendingUp className="w-2.5 h-2.5" />
                            ) : isUp === false ? (
                              <TrendingDown className="w-2.5 h-2.5" />
                            ) : (
                              <Minus className="w-2.5 h-2.5" />
                            )}
                          </span>
                          <span className="text-lg font-code font-bold leading-none tabular-nums">
                            {t.digit}
                          </span>
                          <span className="text-[9px] opacity-65 mt-0.5 font-code tabular-nums">
                            .{decPart}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="space-y-1">
                  <Progress value={replayPercent} className="h-1.5" />
                  {runner.stopReason && (
                    <p className="text-xs font-medium text-amber-400">{runner.stopReason}</p>
                  )}
                </div>
              </div>

              {/* Main 3-Column Live Workspace */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* LEFT COLUMN: Rolling Digit Counts & Live Discovered Patterns */}
                <div className="lg:col-span-3 space-y-4">
                  <div className="rounded-xl border border-white/10 bg-background/70 p-3.5 space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-foreground">Replayed Digits (0–9)</span>
                      <span className="font-code tabular-nums text-muted-foreground">
                        {totalReplayedDigits.toLocaleString()} ticks
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {runner.digitCounts.map((count, d) => {
                        const pct = totalReplayedDigits > 0 ? (count / totalReplayedDigits) * 100 : 0;
                        const highlight =
                          config.strategy === 'dex_over_under' ||
                          config.strategy === 'ai_trade' ||
                          config.strategy === 'over_under_dominance'
                            ? d > config.barrier
                            : config.strategy === 'digit_match'
                            ? (config.matchStrategy ?? 'scanner') === 'scanner'
                              ? liveMatchScanner.targets.includes(d)
                              : d === config.matchDigit
                            : d % 2 === 0;
                        return (
                          <div
                            key={d}
                            className={cn(
                              'rounded-md border p-1.5 text-center',
                              highlight
                                ? 'border-primary/30 bg-primary/5'
                                : 'border-white/10 bg-card/60'
                            )}
                          >
                            <div className="text-xs font-code font-bold text-foreground">{d}</div>
                            <div className="text-[10px] font-code tabular-nums text-muted-foreground">
                              {pct.toFixed(1)}%
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {config.strategy === 'ai_trade' ? (
                    <div className="rounded-xl border border-white/10 bg-background/70 p-3.5 space-y-3.5">
                      <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2">
                        <span className="text-xs font-semibold text-foreground">
                          AI Trade Gap Scanner
                        </span>
                        <span className="text-[11px] font-code tabular-nums text-muted-foreground">
                          {runner.cursor < config.aiTickSample
                            ? `${runner.cursor}/${config.aiTickSample} ticks`
                            : `Last ${config.aiTickSample} ticks`}
                        </span>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-green-400 uppercase flex items-center gap-1.5">
                            <Search className="w-3 h-3" />
                            {config.aiScannerMode === 'even_odd' ? 'Even' : 'Over'} Gap Analysis
                          </span>
                          <span className="text-[11px] font-code tabular-nums font-bold px-1.5 py-0.5 rounded border border-green-500/30 bg-green-500/10 text-green-400">
                            MISSING: {liveAiGaps.over.length} / {config.aiMissingDigitsCount}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 min-h-9 p-2 bg-card/70 rounded-lg border border-white/10">
                          {runner.cursor < config.aiTickSample ? (
                            <span className="text-[11px] text-muted-foreground">
                              Waiting for {config.aiTickSample}-tick window ({runner.cursor}/{config.aiTickSample})...
                            </span>
                          ) : liveAiGaps.over.length > 0 ? (
                            liveAiGaps.over.map((d) => (
                              <span
                                key={d}
                                className="w-6 h-6 rounded flex items-center justify-center bg-green-500/20 text-green-400 font-code font-bold text-xs border border-green-500/30 tabular-nums"
                              >
                                {d}
                              </span>
                            ))
                          ) : (
                            <span className="text-[11px] text-muted-foreground">
                              No Gaps Detected...
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-red-400 uppercase flex items-center gap-1.5">
                            <Search className="w-3 h-3" />
                            {config.aiScannerMode === 'even_odd' ? 'Odd' : 'Under'} Gap Analysis
                          </span>
                          <span className="text-[11px] font-code tabular-nums font-bold px-1.5 py-0.5 rounded border border-red-500/30 bg-red-500/10 text-red-400">
                            MISSING: {liveAiGaps.under.length} / {config.aiMissingDigitsCount}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 min-h-9 p-2 bg-card/70 rounded-lg border border-white/10">
                          {runner.cursor < config.aiTickSample ? (
                            <span className="text-[11px] text-muted-foreground">
                              Waiting for {config.aiTickSample}-tick window ({runner.cursor}/{config.aiTickSample})...
                            </span>
                          ) : liveAiGaps.under.length > 0 ? (
                            liveAiGaps.under.map((d) => (
                              <span
                                key={d}
                                className="w-6 h-6 rounded flex items-center justify-center bg-red-500/20 text-red-400 font-code font-bold text-xs border border-red-500/30 tabular-nums"
                              >
                                {d}
                              </span>
                            ))
                          ) : (
                            <span className="text-[11px] text-muted-foreground">
                              No Gaps Detected...
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : config.strategy === 'digit_match' &&
                    (config.matchStrategy ?? 'scanner') === 'scanner' ? (
                    <div className="rounded-xl border border-white/10 bg-background/70 p-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2">
                        <span className="text-xs font-semibold text-foreground">
                          Missing Digit Scanner
                        </span>
                        <span className="text-[11px] font-code tabular-nums text-muted-foreground">
                          {runner.cursor < liveMatchScanner.sampleSize
                            ? `${runner.cursor}/${liveMatchScanner.sampleSize} ticks`
                            : `Last ${liveMatchScanner.sampleSize} ticks`}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-bold text-primary uppercase flex items-center gap-1.5">
                          <Search className="w-3 h-3" />
                          Target Digits ({liveMatchScanner.analyzeCount})
                        </span>
                        <span
                          className={cn(
                            'font-code tabular-nums font-bold px-1.5 py-0.5 rounded border',
                            liveMatchScanner.ready
                              ? 'border-green-500/30 bg-green-500/10 text-green-400'
                              : 'border-white/10 bg-white/5 text-muted-foreground'
                          )}
                        >
                          {liveMatchScanner.ready
                            ? `READY (${liveMatchScanner.missing.length})`
                            : `MISSING: ${liveMatchScanner.missing.length} / ${liveMatchScanner.analyzeCount}`}
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-1.5 min-h-10 p-2 bg-card/70 rounded-lg border border-white/10">
                        {runner.cursor < liveMatchScanner.sampleSize ? (
                          <span className="text-[11px] text-muted-foreground">
                            Collecting {liveMatchScanner.sampleSize}-tick sample ({runner.cursor}/{liveMatchScanner.sampleSize})...
                          </span>
                        ) : liveMatchScanner.missing.length > 0 ? (
                          liveMatchScanner.missing.map((d) => {
                            const isSelected = liveMatchScanner.targets.includes(d);
                            return (
                              <span
                                key={d}
                                className={cn(
                                  'w-7 h-7 rounded flex items-center justify-center font-code font-bold text-xs border tabular-nums',
                                  isSelected
                                    ? 'bg-primary/20 text-primary border-primary/40'
                                    : 'bg-white/5 text-muted-foreground border-white/10'
                                )}
                              >
                                {d}
                              </span>
                            );
                          })
                        ) : (
                          <span className="text-[11px] text-muted-foreground">
                            No missing digits in last {liveMatchScanner.sampleSize} ticks...
                          </span>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-white/10 bg-background/70 overflow-hidden">
                      <div className="px-3 py-2.5 border-b border-white/10 flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">
                          Live Patterns
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={runner.discoveredPatterns.length === 0}
                          onClick={() =>
                            applyBacktestPatternsToDex(
                              runner.discoveredPatterns,
                              runner.cursor
                            )
                          }
                          className="h-6 px-2 text-[11px] font-semibold text-primary hover:text-primary whitespace-nowrap shrink-0"
                        >
                          <CheckCircle2 className="w-3 h-3 mr-1" />
                          Load to Dex
                        </Button>
                      </div>

                      <div className="max-h-[260px] overflow-y-auto">
                        <Table>
                          <TableHeader>
                            <TableRow className="border-white/10 hover:bg-transparent">
                              <TableHead className="text-[10px] h-7 px-2.5">Seq</TableHead>
                              <TableHead className="text-[10px] h-7 px-2">Pick</TableHead>
                              <TableHead className="text-[10px] h-7 px-2 text-right">Hits</TableHead>
                              <TableHead className="text-[10px] h-7 px-2.5 text-right">Rate</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {runner.discoveredPatterns.length === 0 ? (
                              <TableRow className="border-none">
                                <TableCell
                                  colSpan={4}
                                  className="text-center py-8 text-[11px] text-muted-foreground"
                                >
                                  {config.strategy === 'dex_even_odd' ||
                                  config.strategy === 'dex_over_under'
                                    ? runner.cursor < 25
                                      ? 'Collecting first 25 ticks...'
                                      : 'Scanning sequences as ticks replay...'
                                    : 'Rule-based strategy active'}
                                </TableCell>
                              </TableRow>
                            ) : (
                              runner.discoveredPatterns.slice(0, 10).map((pat) => (
                                <TableRow key={pat.sequence} className="border-white/5 h-8">
                                  <TableCell className="px-2.5 py-1 font-code text-xs font-bold tracking-wider text-foreground">
                                    {pat.sequence}
                                  </TableCell>
                                  <TableCell className="px-2 py-1 font-code text-[11px] font-semibold text-primary">
                                    {pat.bestOutcome}
                                  </TableCell>
                                  <TableCell className="px-2 py-1 text-right font-code tabular-nums text-[11px] text-muted-foreground">
                                    {Math.floor(pat.occurrences)}
                                  </TableCell>
                                  <TableCell className="px-2.5 py-1 text-right font-code tabular-nums text-[11px] font-bold text-green-400">
                                    {pat.confidence.toFixed(1)}%
                                  </TableCell>
                                </TableRow>
                              ))
                            )}
                          </TableBody>
                        </Table>
                      </div>
                    </div>
                  )}
                </div>

                {/* CENTER COLUMN: Playback, Speed Limit, Strategy & Risk Controls */}
                <div className="lg:col-span-5 space-y-4">
                  {/* Playback & Speed Limit */}
                  <div className="rounded-xl border border-white/10 bg-background/70 p-4 space-y-3.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        onClick={handleTogglePlay}
                        disabled={isAnalyzingAll}
                        className={cn(
                          'h-9 px-4 text-xs font-semibold whitespace-nowrap shrink-0',
                          runner.status === 'running'
                            ? 'bg-amber-500 hover:bg-amber-600 text-black'
                            : 'bg-primary hover:bg-primary/90 text-primary-foreground'
                        )}
                      >
                        {runner.status === 'running' ? (
                          <>
                            <Pause className="w-3.5 h-3.5 mr-1.5" />
                            Pause
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5 mr-1.5" />
                            Play Live
                          </>
                        )}
                      </Button>

                      <Button
                        type="button"
                        variant={isAnalyzingAll ? 'destructive' : 'secondary'}
                        size="sm"
                        onClick={handleAnalyzeAll}
                        disabled={backtestPack.tickCount === 0}
                        title="Run an exact full-pack analysis from tick 1 to the last tick and generate the complete trade history"
                        className="h-9 px-3.5 text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        {isAnalyzingAll ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                            Cancel ({analysisProgress?.percent ?? 0}%)
                          </>
                        ) : (
                          <>
                            <BarChart3 className="w-3.5 h-3.5 mr-1.5" />
                            Analyze All
                          </>
                        )}
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleStepOne}
                        disabled={isAnalyzingAll || runner.cursor >= backtestPack.tickCount}
                        className="h-9 px-3 text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        <StepForward className="w-3.5 h-3.5 mr-1" />
                        Step +1
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleWarmup200}
                        disabled={isAnalyzingAll || runner.cursor >= backtestPack.tickCount}
                        title="Advance 200 ticks immediately to populate pattern discovery"
                        className="h-9 px-3 text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        <FastForward className="w-3.5 h-3.5 mr-1" />
                        Warmup +200
                      </Button>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={handleResetReplay}
                        className="h-9 px-3 text-xs font-semibold text-muted-foreground hover:text-foreground whitespace-nowrap shrink-0 ml-auto"
                      >
                        <RotateCcw className="w-3.5 h-3.5 mr-1" />
                        Reset
                      </Button>
                    </div>

                    {isAnalyzingAll && analysisProgress && (
                      <div className="space-y-1.5 pt-1">
                        <div className="flex items-center justify-between text-[11px] font-code tabular-nums">
                          <span className="text-primary font-semibold">
                            Analyzing {analysisProgress.processedTicks.toLocaleString()} /{' '}
                            {analysisProgress.totalTicks.toLocaleString()} ticks…
                          </span>
                          <span className="text-muted-foreground font-semibold">
                            {analysisProgress.percent}% · {analysisProgress.tradesFound.toLocaleString()} trades
                          </span>
                        </div>
                        <Progress value={analysisProgress.percent} className="h-1.5" />
                      </div>
                    )}

                    <div className="pt-2.5 border-t border-white/5 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <Label
                          htmlFor="backtest-speed-limit"
                          className="flex items-center gap-1.5 font-semibold text-foreground"
                        >
                          <Gauge className="w-3.5 h-3.5 text-primary" />
                          Speed Limit (ticks/sec)
                        </Label>
                        <span className="font-code tabular-nums text-primary font-bold">
                          {config.speedLimit} ticks/s
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {SPEED_PRESETS.map((spd) => (
                          <button
                            key={spd}
                            type="button"
                            onClick={() => updateConfig('speedLimit', spd)}
                            className={cn(
                              'px-2 py-1 text-[11px] font-code font-semibold rounded border transition-colors whitespace-nowrap shrink-0',
                              config.speedLimit === spd
                                ? 'bg-primary text-primary-foreground border-primary'
                                : 'bg-card border-white/10 text-muted-foreground hover:text-foreground'
                            )}
                          >
                            {spd}/s
                          </button>
                        ))}
                        <Input
                          id="backtest-speed-limit"
                          type="number"
                          min="1"
                          max="1000"
                          value={config.speedLimit}
                          onChange={(e) => {
                            const val = Math.max(1, Math.min(1000, parseInt(e.target.value || '1', 10) || 1));
                            updateConfig('speedLimit', val);
                          }}
                          className="w-20 h-7 text-xs font-code tabular-nums font-bold bg-card border-white/10 ml-auto"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Strategy Selection & Parameters */}
                  <div className="rounded-xl border border-white/10 bg-background/70 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Label className="text-xs font-semibold text-foreground">
                          Strategy Engine
                        </Label>
                        <button
                          type="button"
                          onClick={handleSyncFromLive}
                          title="Pull current Live trade parameters, barriers, risk & Hunter settings into Backtest"
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold rounded border border-white/10 bg-card hover:bg-white/5 text-muted-foreground hover:text-foreground whitespace-nowrap shrink-0 transition-colors"
                        >
                          <RefreshCw className="w-2.5 h-2.5" />
                          Sync from Live
                        </button>
                        <button
                          type="button"
                          onClick={handleApplyBacktestToLive}
                          title="Apply these manual Backtest strategy & risk settings directly to Live Market"
                          className={cn(
                            'inline-flex items-center gap-1 px-2.5 py-0.5 text-[10px] font-bold rounded border whitespace-nowrap shrink-0 transition-colors',
                            appliedLiveTag === 'manual-backtest'
                              ? 'border-green-500/60 bg-green-500/20 text-green-300'
                              : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                          )}
                        >
                          {appliedLiveTag === 'manual-backtest' ? (
                            <>
                              <CheckCircle2 className="w-2.5 h-2.5" />
                              Applied to Live
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="w-2.5 h-2.5" />
                              Apply to Live Market
                            </>
                          )}
                        </button>
                      </div>
                      <span className="text-[11px] font-code tabular-nums text-green-400 font-semibold">
                        {displayPayoutContract.label} · +{(displayPayoutContract.ratio * 100).toFixed(1)}%
                      </span>
                    </div>

                    <Select
                      value={config.strategy}
                      onValueChange={(v) => handleStrategyChange(v as BacktestStrategyId)}
                    >
                      <SelectTrigger className="h-9 text-xs font-semibold bg-card border-white/10">
                        <SelectValue placeholder="Choose strategy" />
                      </SelectTrigger>
                      <SelectContent>
                        {BACKTEST_STRATEGIES.map((st) => (
                          <SelectItem key={st.id} value={st.id} className="text-xs">
                            {st.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    {activeStrategyInfo && (
                      <p className="text-[11px] text-muted-foreground leading-snug">
                        {activeStrategyInfo.description}
                      </p>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                      {config.strategy === 'ai_trade' && (
                        <>
                          <div className="space-y-1 sm:col-span-1">
                            <Label className="text-[10px] text-muted-foreground">Scanner Mode</Label>
                            <Select
                              value={config.aiScannerMode}
                              onValueChange={(v) =>
                                updateConfig('aiScannerMode', v as 'over_under' | 'even_odd')
                              }
                            >
                              <SelectTrigger className="h-8 text-xs bg-card border-white/10">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="over_under" className="text-xs">
                                  Over / Under
                                </SelectItem>
                                <SelectItem value="even_odd" className="text-xs">
                                  Even / Odd
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>

                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">
                              Analysis Window
                            </Label>
                            <Input
                              type="number"
                              min="1"
                              max="5000"
                              value={config.aiTickSample}
                              onChange={(e) =>
                                updateConfig(
                                  'aiTickSample',
                                  parseIntClamped(e.target.value, 20, 1, 5000)
                                )
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>

                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">
                              Missing Target
                            </Label>
                            <Input
                              type="number"
                              min="1"
                              max="9"
                              value={config.aiMissingDigitsCount}
                              onChange={(e) =>
                                updateConfig(
                                  'aiMissingDigitsCount',
                                  Math.max(1, Math.min(9, parseInt(e.target.value || '3', 10) || 1))
                                )
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>
                        </>
                      )}

                      {(config.strategy === 'dex_over_under' ||
                        (config.strategy === 'ai_trade' && config.aiScannerMode === 'over_under') ||
                        config.strategy === 'over_under_dominance') && (
                        <div className="space-y-1">
                          <Label className="text-[10px] text-muted-foreground">Over Barrier</Label>
                          <Input
                            type="number"
                            min="0"
                            max="8"
                            value={config.barrier}
                            onChange={(e) =>
                              updateConfig(
                                'barrier',
                                parseIntClamped(e.target.value, 4, 0, 8)
                              )
                            }
                            className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                        </div>
                      )}

                      {((config.strategy === 'ai_trade' && config.aiScannerMode === 'over_under') ||
                        config.strategy === 'over_under_dominance') && (
                        <div className="space-y-1">
                          <Label className="text-[10px] text-muted-foreground">Under Barrier</Label>
                          <Input
                            type="number"
                            min="1"
                            max="9"
                            value={config.underBarrier}
                            onChange={(e) =>
                              updateConfig(
                                'underBarrier',
                                Math.max(1, Math.min(9, parseInt(e.target.value || '5', 10) || 1))
                              )
                            }
                            className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                        </div>
                      )}

                      {config.strategy === 'digit_match' && (
                        <>
                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">
                              Execution Strategy
                            </Label>
                            <Select
                              value={config.matchStrategy ?? 'scanner'}
                              onValueChange={(v) =>
                                updateConfig('matchStrategy', v as 'scanner' | 'input')
                              }
                            >
                              <SelectTrigger className="h-8 text-xs bg-card border-white/10">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="scanner" className="text-xs">
                                  Missing Digit Scanner
                                </SelectItem>
                                <SelectItem value="input" className="text-xs">
                                  Input / Single Digit
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>

                          {(config.matchStrategy ?? 'scanner') === 'scanner' ? (
                            <>
                              <div className="space-y-1">
                                <Label className="text-[10px] text-muted-foreground">
                                  Digits to Analyze
                                </Label>
                                <Input
                                  type="number"
                                  min="1"
                                  max="5"
                                  value={config.matchDigitsToAnalyze ?? 1}
                                  onChange={(e) =>
                                    updateConfig(
                                      'matchDigitsToAnalyze',
                                      parseIntClamped(e.target.value, 1, 1, 5)
                                    )
                                  }
                                  className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                                />
                              </div>

                              <div className="space-y-1">
                                <Label className="text-[10px] text-muted-foreground">
                                  Tick Sample Size
                                </Label>
                                <Input
                                  type="number"
                                  min="1"
                                  max="5000"
                                  value={config.matchTickSample ?? 30}
                                  onChange={(e) =>
                                    updateConfig(
                                      'matchTickSample',
                                      parseIntClamped(e.target.value, 30, 1, 5000)
                                    )
                                  }
                                  className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                                />
                              </div>
                            </>
                          ) : (
                            <div className="space-y-1">
                              <Label className="text-[10px] text-muted-foreground">
                                Match Digit
                              </Label>
                              <Input
                                type="number"
                                min="0"
                                max="9"
                                value={config.matchDigit}
                                onChange={(e) =>
                                  updateConfig(
                                    'matchDigit',
                                    Math.max(0, Math.min(9, parseInt(e.target.value || '0', 10) || 0))
                                  )
                                }
                                className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                              />
                            </div>
                          )}
                        </>
                      )}

                      {config.strategy === 'continuity' && (
                        <div className="space-y-1">
                          <Label className="text-[10px] text-muted-foreground">
                            Streak Length
                          </Label>
                          <Input
                            type="number"
                            min="2"
                            max="10"
                            value={config.streakTarget}
                            onChange={(e) =>
                              updateConfig(
                                'streakTarget',
                                Math.max(2, Math.min(10, parseInt(e.target.value || '3', 10) || 2))
                              )
                            }
                            className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                        </div>
                      )}

                      {(config.strategy === 'dex_even_odd' ||
                        config.strategy === 'dex_over_under') && (
                        <>
                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">Sample Window</Label>
                            <Input
                              type="number"
                              min="50"
                              max="5000"
                              step="50"
                              value={config.dexTickCount}
                              onChange={(e) =>
                                updateConfig(
                                  'dexTickCount',
                                  Math.max(
                                    50,
                                    Math.min(5000, parseInt(e.target.value || '1000', 10) || 50)
                                  )
                                )
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">Pattern Min</Label>
                            <Input
                              type="number"
                              min="2"
                              max="7"
                              value={config.dexPatternMinLen}
                              onChange={(e) =>
                                updateConfig(
                                  'dexPatternMinLen',
                                  Math.max(2, Math.min(7, parseInt(e.target.value || '2', 10) || 2))
                                )
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">Pattern Max</Label>
                            <Input
                              type="number"
                              min="2"
                              max="8"
                              value={config.dexPatternMaxLen}
                              onChange={(e) =>
                                updateConfig(
                                  'dexPatternMaxLen',
                                  Math.max(
                                    config.dexPatternMinLen,
                                    Math.min(8, parseInt(e.target.value || '4', 10) || 4)
                                  )
                                )
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Risk, Recovery & Execution Controls */}
                  <div className="rounded-xl border border-white/10 bg-background/70 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        Risk &amp; Recovery Settings
                      </span>
                      <button
                        type="button"
                        onClick={handleApplyBacktestToLive}
                        title="Push your manual Backtest setup directly to Live Market"
                        className={cn(
                          'inline-flex items-center gap-1 px-2.5 py-1 text-[10px] font-bold rounded border whitespace-nowrap shrink-0 transition-colors',
                          appliedLiveTag === 'manual-backtest'
                            ? 'border-green-500/60 bg-green-500/20 text-green-300'
                            : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                        )}
                      >
                        {appliedLiveTag === 'manual-backtest' ? (
                          <>
                            <CheckCircle2 className="w-3 h-3" />
                            Applied to Live
                          </>
                        ) : (
                          <>
                            <ShieldCheck className="w-3 h-3" />
                            Apply to Live Market
                          </>
                        )}
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <div className="space-y-1">
                        <Label className="text-[10px] text-muted-foreground">Balance ($)</Label>
                        <Input
                          type="number"
                          min="10"
                          step="10"
                          value={config.initialBalance}
                          onChange={(e) =>
                            updateConfig(
                              'initialBalance',
                              Math.max(10, parseFloat(e.target.value || '1000') || 10)
                            )
                          }
                          className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="text-[10px] text-muted-foreground">Stake ($)</Label>
                        <Input
                          type="number"
                          min="0.35"
                          step="0.05"
                          value={config.stake}
                          onChange={(e) =>
                            updateConfig(
                              'stake',
                              Math.max(0.35, parseFloat(e.target.value || '0.35') || 0.35)
                            )
                          }
                          className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="text-[10px] text-muted-foreground">Take Profit ($)</Label>
                        <Input
                          type="number"
                          min="0"
                          step="1"
                          value={config.takeProfit}
                          onChange={(e) =>
                            updateConfig(
                              'takeProfit',
                              Math.max(0, parseFloat(e.target.value || '0') || 0)
                            )
                          }
                          className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="text-[10px] text-muted-foreground">Stop Loss ($)</Label>
                        <Input
                          type="number"
                          min="0"
                          step="1"
                          value={config.stopLoss}
                          onChange={(e) =>
                            updateConfig(
                              'stopLoss',
                              Math.max(0, parseFloat(e.target.value || '0') || 0)
                            )
                          }
                          className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                      <div className="space-y-1">
                        <Label className="text-[10px] text-muted-foreground">Recovery Mode</Label>
                        <Select
                          disabled={config.strategy === 'digit_match'}
                          value={
                            config.strategy === 'digit_match' ? 'standard' : config.recoveryMode
                          }
                          onValueChange={(v) =>
                            updateConfig('recoveryMode', v as BacktestRecoveryMode)
                          }
                        >
                          <SelectTrigger className="h-8 text-xs bg-card border-white/10">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="standard" className="text-xs">
                              Standard Martingale
                            </SelectItem>
                            {config.strategy !== 'digit_match' && (
                              <>
                                <SelectItem value="auto_martingale" className="text-xs">
                                  Auto Martingale
                                </SelectItem>
                                <SelectItem value="ratio_recovery" className="text-xs">
                                  Ratio Recovery
                                </SelectItem>
                              </>
                            )}
                          </SelectContent>
                        </Select>
                        {config.strategy === 'digit_match' && (
                          <span className="text-[9px] text-muted-foreground block leading-tight">
                            Standard MTG only for Digit Match
                          </span>
                        )}
                      </div>

                      {(config.recoveryMode === 'standard' ||
                        config.strategy === 'digit_match') && (
                        <div className="space-y-1">
                          <Label className="text-[10px] text-muted-foreground">Multiplier</Label>
                          <Input
                            type="number"
                            min="1"
                            step="0.05"
                            value={config.martingaleMultiplier}
                            onChange={(e) =>
                              updateConfig(
                                'martingaleMultiplier',
                                Math.max(1, parseFloat(e.target.value || '2.1') || 1)
                              )
                            }
                            className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                          />
                        </div>
                      )}

                      {config.recoveryMode === 'ratio_recovery' && (
                        <>
                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">
                              Count to Switch
                            </Label>
                            <Input
                              type="number"
                              min="1"
                              max="20"
                              value={config.ratioConsecutivesToSwitch}
                              onChange={(e) =>
                                updateConfig(
                                  'ratioConsecutivesToSwitch',
                                  Math.max(1, parseInt(e.target.value || '3', 10) || 1)
                                )
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">Step Recovery</Label>
                            <Input
                              type="number"
                              min="1"
                              max="15"
                              value={config.ratioStepRecovery}
                              onChange={(e) =>
                                updateConfig(
                                  'ratioStepRecovery',
                                  Math.max(1, parseInt(e.target.value || '3', 10) || 1)
                                )
                              }
                              className="h-8 text-xs font-code tabular-nums bg-card border-white/10"
                            />
                          </div>
                        </>
                      )}

                      <div className="space-y-1 col-span-full">
                        <Label className="text-[10px] text-amber-400 font-semibold">
                          Maximum
                        </Label>
                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5">
                          <Select
                            value={config.maxLimitMode ?? 'consecutive'}
                            onValueChange={(v) =>
                              updateConfig('maxLimitMode', v as 'consecutive' | 'stake')
                            }
                          >
                            <SelectTrigger className="h-8 w-[145px] shrink-0 text-[11px] font-semibold bg-card border-amber-500/30">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="consecutive" className="text-xs">
                                Max Consecutives
                              </SelectItem>
                              <SelectItem value="stake" className="text-xs">
                                Max Stake ($)
                              </SelectItem>
                            </SelectContent>
                          </Select>

                          {(config.maxLimitMode ?? 'consecutive') === 'consecutive' ? (
                            <Input
                              type="number"
                              min="0"
                              max="25"
                              value={config.maxMartingale}
                              onChange={(e) =>
                                updateConfig(
                                  'maxMartingale',
                                  Math.max(0, parseInt(e.target.value || '0', 10) || 0)
                                )
                              }
                              className="h-8 w-20 shrink-0 text-xs font-code tabular-nums bg-card border-amber-500/30"
                            />
                          ) : (
                            <Input
                              type="number"
                              min="0"
                              step="0.5"
                              placeholder="e.g. 5"
                              value={config.maxStakeLimit ?? 0}
                              onChange={(e) =>
                                updateConfig(
                                  'maxStakeLimit',
                                  Math.max(0, parseFloat(e.target.value || '0') || 0)
                                )
                              }
                              className="h-8 w-20 shrink-0 text-xs font-code tabular-nums bg-card border-amber-500/30"
                            />
                          )}

                          <div className="grid grid-cols-2 gap-0.5 h-8 p-0.5 rounded-md border border-amber-500/30 bg-card shrink-0">
                            <button
                              type="button"
                              onClick={() => updateConfig('maxMartingaleAction', 'reset')}
                              className={cn(
                                'px-2.5 rounded text-[10px] font-black uppercase transition-colors',
                                config.maxMartingaleAction === 'reset'
                                  ? 'bg-primary text-primary-foreground shadow-sm'
                                  : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                              )}
                            >
                              Reset
                            </button>
                            <button
                              type="button"
                              onClick={() => updateConfig('maxMartingaleAction', 'stop')}
                              className={cn(
                                'px-2.5 rounded text-[10px] font-black uppercase transition-colors',
                                config.maxMartingaleAction === 'stop'
                                  ? 'bg-red-500 text-white shadow-sm'
                                  : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                              )}
                            >
                              Stop
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Hunter, Virtual Hook & Virtual Shifts */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-white/5">
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-card/50 px-3 py-2">
                        <div>
                          <span className="text-xs font-semibold text-foreground block">
                            Hunter Protocol
                          </span>
                          <span className="text-[10px] text-muted-foreground font-code tabular-nums">
                            {config.isHunterCountEnabled
                              ? `Pause at ${runner.hunterStrikeCount}/${config.hunterCountLimit} strikes`
                              : 'Strikes limit: Off'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Input
                            type="number"
                            min="0"
                            max="20"
                            disabled={!config.isHunterEnabled}
                            value={config.isHunterCountEnabled ? config.hunterCountLimit : 0}
                            onChange={(e) => {
                              const parsed = parseInt(e.target.value, 10);
                              if (!Number.isFinite(parsed) || parsed <= 0) {
                                updateConfig('hunterCountLimit', 0);
                                updateConfig('isHunterCountEnabled', false);
                              } else {
                                updateConfig('hunterCountLimit', Math.min(20, parsed));
                                updateConfig('isHunterCountEnabled', true);
                              }
                            }}
                            className="h-7 w-14 text-xs font-code tabular-nums bg-background border-white/10"
                            title="0 = No strike limit (hunt until win)"
                          />
                          <Switch
                            checked={config.isHunterEnabled}
                            onCheckedChange={(v) => updateConfig('isHunterEnabled', v)}
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-card/50 px-3 py-2">
                        <div>
                          <span className="text-xs font-semibold text-foreground block">
                            Virtual Hook
                          </span>
                          <span className="text-[10px] text-muted-foreground font-code tabular-nums">
                            {config.isLossHookEnabled
                              ? runner.isHuntingInReal
                                ? 'REAL node active'
                                : `${runner.consecutiveVirtualLosses}/${config.lossHookThreshold} virt losses`
                              : 'Virt losses → real'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Input
                            type="number"
                            min="1"
                            max="50"
                            disabled={!config.isLossHookEnabled}
                            value={config.lossHookThreshold}
                            onChange={(e) =>
                              updateConfig(
                                'lossHookThreshold',
                                parseIntClamped(e.target.value, 1, 1, 50)
                              )
                            }
                            className="h-7 w-14 text-xs font-code tabular-nums bg-background border-white/10"
                          />
                          <Switch
                            checked={config.isLossHookEnabled}
                            onCheckedChange={(v) => {
                              updateConfig('isLossHookEnabled', v);
                              if (v) updateConfig('isVirtualShiftsEnabled', false);
                            }}
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-card/50 px-3 py-2 sm:col-span-2">
                        <div>
                          <span className="text-xs font-semibold text-foreground block">
                            Virtual Shifts
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            Real losses → virtual until 1 virtual win
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Input
                            type="number"
                            min="1"
                            max="10"
                            disabled={!config.isVirtualShiftsEnabled}
                            value={config.virtualShiftsThreshold}
                            onChange={(e) =>
                              updateConfig(
                                'virtualShiftsThreshold',
                                Math.max(1, parseInt(e.target.value || '2', 10) || 1)
                              )
                            }
                            className="h-7 w-14 text-xs font-code tabular-nums bg-background border-white/10"
                          />
                          <Switch
                            checked={config.isVirtualShiftsEnabled}
                            onCheckedChange={(v) => {
                              updateConfig('isVirtualShiftsEnabled', v);
                              if (v) updateConfig('isLossHookEnabled', false);
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* RIGHT COLUMN: Live Backtest Trade History + Daily Profits */}
                <div className="lg:col-span-4 rounded-xl border border-white/10 bg-background/80 overflow-hidden flex flex-col min-h-[420px] max-h-[600px]">
                  <div className="px-3.5 py-2.5 border-b border-white/10 flex items-center justify-between gap-2 bg-white/5 shrink-0">
                    <h3 className="font-bold flex items-center gap-1.5 text-xs text-primary uppercase tracking-tight whitespace-nowrap">
                      {historyViewMode === 'daily' ? (
                        <CalendarDays className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <History className="w-3.5 h-3.5 shrink-0" />
                      )}
                      {historyViewMode === 'daily' ? 'Daily Profits' : 'Backtest Trade History'}
                    </h3>
                    <button
                      type="button"
                      onClick={() =>
                        setHistoryViewMode((prev) => (prev === 'daily' ? 'trades' : 'daily'))
                      }
                      className={cn(
                        'inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[10px] font-bold uppercase tracking-tight transition-colors whitespace-nowrap shrink-0',
                        historyViewMode === 'daily'
                          ? 'border-primary/40 bg-primary/15 text-primary hover:bg-primary/25'
                          : 'border-white/10 bg-background/70 text-foreground hover:border-primary/40 hover:text-primary'
                      )}
                    >
                      {historyViewMode === 'daily' ? (
                        <>
                          <History className="w-3 h-3 shrink-0" />
                          View Trades
                        </>
                      ) : (
                        <>
                          <CalendarDays className="w-3 h-3 shrink-0" />
                          View Daily Profits
                        </>
                      )}
                    </button>
                  </div>

                  {historyViewMode === 'daily' ? (
                    <>
                      <div className="grid grid-cols-3 divide-x divide-white/5 border-b border-white/10 bg-background/50 shrink-0">
                        <div className="p-2 flex flex-col items-center">
                          <span className="text-[10px] font-bold uppercase text-green-500">
                            Profit Days
                          </span>
                          <span className="text-xs font-code font-bold tabular-nums text-green-400">
                            {dailySummary.greenDays}
                          </span>
                        </div>
                        <div className="p-2 flex flex-col items-center">
                          <span className="text-[10px] font-bold uppercase text-red-500">
                            Loss Days
                          </span>
                          <span className="text-xs font-code font-bold tabular-nums text-red-400">
                            {dailySummary.redDays}
                          </span>
                        </div>
                        <div className="p-2 flex flex-col items-center bg-white/[0.03]">
                          <span className="text-[10px] font-bold uppercase text-primary">
                            Avg / Day
                          </span>
                          <span
                            className={cn(
                              'text-xs font-code font-bold tabular-nums',
                              dailySummary.avgDailyPnl > 0
                                ? 'text-green-400'
                                : dailySummary.avgDailyPnl < 0
                                ? 'text-red-400'
                                : 'text-muted-foreground'
                            )}
                          >
                            {dailySummary.avgDailyPnl > 0 ? '+' : ''}
                            {dailySummary.avgDailyPnl.toFixed(2)}
                          </span>
                        </div>
                      </div>

                      <div className="px-3 py-1.5 border-b border-white/10 bg-white/[0.02] flex items-center justify-between text-[11px] font-code tabular-nums shrink-0">
                        <span className="text-muted-foreground">
                          {dailyProfits.length} {dailyProfits.length === 1 ? 'day' : 'days'} · Net{' '}
                          <span
                            className={cn(
                              'font-bold',
                              runner.netPnl > 0
                                ? 'text-green-400'
                                : runner.netPnl < 0
                                ? 'text-red-400'
                                : 'text-foreground'
                            )}
                          >
                            {runner.netPnl > 0 ? '+' : ''}${runner.netPnl.toFixed(2)}
                          </span>
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          Tap day to view trades
                        </span>
                      </div>

                      <div className="flex-1 overflow-y-auto">
                        <Table>
                          <TableHeader className="bg-background/95 sticky top-0 z-10 border-b border-white/10">
                            <TableRow className="hover:bg-transparent border-white/5 h-8">
                              <TableHead className="text-[10px] font-bold uppercase h-8 px-2.5">
                                Date
                              </TableHead>
                              <TableHead className="text-[10px] font-bold uppercase h-8 px-2 text-right">
                                Close Bal
                              </TableHead>
                              <TableHead className="text-[10px] font-bold uppercase h-8 px-2.5 text-right">
                                PnL
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {dailyProfits.length === 0 ? (
                              <TableRow className="border-none">
                                <TableCell
                                  colSpan={3}
                                  className="text-center py-16 text-xs text-muted-foreground"
                                >
                                  Run Replay or Analyze All to see daily profits.
                                </TableCell>
                              </TableRow>
                            ) : (
                              dailyProfits.map((day) => (
                                <TableRow
                                  key={day.dateIso}
                                  onClick={() => {
                                    setSelectedHistoryDate(day.dateIso);
                                    setVisibleTradesLimit(200);
                                    setHistoryViewMode('trades');
                                  }}
                                  title={`Click to view trades on ${day.dateLabel}`}
                                  className="hover:bg-white/5 border-white/5 last:border-0 cursor-pointer"
                                >
                                  <TableCell className="py-2 px-2.5">
                                    <div className="flex flex-col leading-tight">
                                      <span className="text-xs font-semibold text-foreground">
                                        {day.dateLabel}
                                      </span>
                                      <span className="text-[10px] font-code tabular-nums text-muted-foreground mt-0.5">
                                        {day.realTrades === 0
                                          ? 'No real trades'
                                          : `${day.wins}W · ${day.losses}L${day.maxStake > 0 ? ` · Max $${day.maxStake.toFixed(2)}` : ''}`}
                                      </span>
                                    </div>
                                  </TableCell>
                                  <TableCell className="py-2 px-2 text-right font-code tabular-nums text-[11px] text-foreground">
                                    ${day.endingBalance.toFixed(2)}
                                  </TableCell>
                                  <TableCell className="py-2 px-2.5 text-right font-code tabular-nums text-xs font-bold">
                                    <span
                                      className={cn(
                                        day.pnl > 0
                                          ? 'text-green-400'
                                          : day.pnl < 0
                                          ? 'text-red-400'
                                          : 'text-muted-foreground'
                                      )}
                                    >
                                      {day.pnl > 0 ? '+' : day.pnl < 0 ? '-' : ''}$
                                      {Math.abs(day.pnl).toFixed(2)}
                                    </span>
                                  </TableCell>
                                </TableRow>
                              ))
                            )}
                          </TableBody>
                        </Table>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="grid grid-cols-3 divide-x divide-white/5 border-b border-white/10 bg-background/50 shrink-0">
                        <div className="p-2 flex flex-col items-center">
                          <span className="text-[10px] font-bold uppercase text-green-500">Won</span>
                          <span className="text-xs font-code font-bold tabular-nums text-green-400">
                            {runner.wins}
                          </span>
                        </div>
                        <div className="p-2 flex flex-col items-center">
                          <span className="text-[10px] font-bold uppercase text-red-500">Lost</span>
                          <span className="text-xs font-code font-bold tabular-nums text-red-400">
                            {runner.losses}
                          </span>
                        </div>
                        <div className="p-2 flex flex-col items-center bg-white/[0.03]">
                          <span className="text-[10px] font-bold uppercase text-primary">Net</span>
                          <span
                            className={cn(
                              'text-xs font-code font-bold tabular-nums',
                              runner.netPnl > 0
                                ? 'text-green-400'
                                : runner.netPnl < 0
                                ? 'text-red-400'
                                : 'text-muted-foreground'
                            )}
                          >
                            {runner.netPnl > 0 ? '+' : ''}
                            {runner.netPnl.toFixed(2)}
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 divide-x divide-white/5 border-b border-white/10 bg-white/[0.02] shrink-0">
                        <div className="px-2 py-1.5 flex flex-col items-center justify-center text-center">
                          <span className="text-[9px] font-bold uppercase text-amber-400 tracking-tight leading-none mb-0.5">
                            Max Stake
                          </span>
                          <span className="text-xs font-code font-bold tabular-nums text-foreground">
                            ${runner.maxStake.toFixed(2)}
                          </span>
                        </div>
                        <div className="px-2 py-1.5 flex flex-col items-center justify-center text-center">
                          <span className="text-[9px] font-bold uppercase text-red-400 tracking-tight leading-none mb-0.5">
                            Max Consec.
                          </span>
                          <span className="text-xs font-code font-bold tabular-nums text-red-400">
                            {runner.maxConsecutiveLosses}
                          </span>
                        </div>
                        <div className="px-2 py-1.5 flex flex-col items-center justify-center text-center">
                          <span className="text-[9px] font-bold uppercase text-red-400 tracking-tight leading-none mb-0.5">
                            Loss Amt
                          </span>
                          <span className="text-xs font-code font-bold tabular-nums text-red-400">
                            {runner.maxConsecutiveLossAmount > 0
                              ? `-$${runner.maxConsecutiveLossAmount.toFixed(2)}`
                              : '$0.00'}
                          </span>
                        </div>
                      </div>

                      {selectedHistoryDate && (
                        <div className="px-3 py-1.5 border-b border-white/10 bg-primary/10 flex items-center justify-between text-[11px] shrink-0">
                          <span className="font-semibold text-primary">
                            Showing {selectedDayLabel} ({filteredTrades.length})
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedHistoryDate(null);
                              setVisibleTradesLimit(200);
                            }}
                            className="inline-flex items-center gap-0.5 text-[10px] font-bold uppercase text-foreground hover:text-primary"
                          >
                            Clear
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      )}

                      {runner.openTrade && (
                        <div className="px-3 py-1.5 border-b border-white/10 bg-primary/10 flex items-center justify-between text-xs shrink-0">
                          <span className="font-semibold text-primary">
                            OPEN ·{' '}
                            {runner.openTrades && runner.openTrades.length > 1
                              ? `MATCH [${runner.openTrades.map((t) => t.barrier).join(', ')}]`
                              : formatTradeType(runner.openTrade.type, runner.openTrade.barrier)}
                            {runner.openTrade.isVirtual ? ' · VIRT' : ''}
                            {runner.openTrade.isHunter ? ' · HNT' : ''}
                          </span>
                          <span className="font-code tabular-nums text-foreground font-bold">
                            Digit {runner.openTrade.entryDigit} ·{' '}
                            {runner.openTrades && runner.openTrades.length > 1
                              ? `${runner.openTrades.length}× $${runner.openTrade.stake.toFixed(2)}`
                              : `$${runner.openTrade.stake.toFixed(2)}`}
                          </span>
                        </div>
                      )}

                      <div className="flex-1 overflow-y-auto">
                        <Table>
                          <TableHeader className="bg-background/95 sticky top-0 z-10 border-b border-white/10">
                            <TableRow className="hover:bg-transparent border-white/5 h-8">
                              <TableHead className="text-[10px] font-bold uppercase h-8 px-2.5">
                                Time
                              </TableHead>
                              <TableHead className="text-[10px] font-bold uppercase h-8 px-2">
                                Type
                              </TableHead>
                              <TableHead className="text-[10px] font-bold uppercase h-8 px-2 text-center">
                                Digits
                              </TableHead>
                              <TableHead className="text-[10px] font-bold uppercase h-8 px-2 text-right">
                                Stake
                              </TableHead>
                              <TableHead className="text-[10px] font-bold uppercase h-8 px-2.5 text-right">
                                P/L
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {filteredTrades.length === 0 ? (
                              <TableRow className="border-none">
                                <TableCell
                                  colSpan={5}
                                  className="text-center py-16 text-xs text-muted-foreground"
                                >
                                  {selectedHistoryDate
                                    ? `No trades on ${selectedDayLabel}.`
                                    : 'Awaiting first trade trigger...'}
                                </TableCell>
                              </TableRow>
                            ) : (
                              filteredTrades.slice(0, visibleTradesLimit).map((trade) => (
                                <TableRow
                                  key={trade.id}
                                  className="hover:bg-white/5 border-white/5 last:border-0 h-9"
                                >
                                  <TableCell className="py-1 px-2.5 font-code tabular-nums text-[11px] text-muted-foreground">
                                    {isMultiDayPack ? (
                                      <div className="flex flex-col leading-tight">
                                        <span className="text-[9px] text-muted-foreground/80">
                                          {format(trade.epoch * 1000, 'MMM d')}
                                        </span>
                                        <span>{format(trade.epoch * 1000, 'HH:mm:ss')}</span>
                                      </div>
                                    ) : (
                                      format(trade.epoch * 1000, 'HH:mm:ss')
                                    )}
                                  </TableCell>
                                  <TableCell className="py-1 px-2">
                                    <div className="flex flex-col leading-tight">
                                      <span
                                        className={cn(
                                          'text-[11px] font-bold uppercase',
                                          trade.type === 'even' || trade.type === 'over'
                                            ? 'text-green-400'
                                            : trade.type === 'match'
                                            ? 'text-primary'
                                            : 'text-red-400'
                                        )}
                                      >
                                        {formatTradeType(trade.type, trade.barrier)}
                                      </span>
                                      {(trade.isVirtual || trade.isHunter || trade.martingaleLevel > 0) && (
                                        <span className="text-[9px] font-code text-muted-foreground">
                                          {trade.isVirtual ? 'VIRT ' : ''}
                                          {trade.isHunter ? 'HNT ' : ''}
                                          {trade.martingaleLevel > 0 ? `M${trade.martingaleLevel}` : ''}
                                        </span>
                                      )}
                                    </div>
                                  </TableCell>
                                  <TableCell className="py-1 px-2 text-center font-code tabular-nums text-[11px] text-foreground">
                                    {trade.entryDigit} → {trade.exitDigit ?? '…'}
                                  </TableCell>
                                  <TableCell className="py-1 px-2 text-right font-code tabular-nums text-[11px] text-foreground">
                                    {trade.stake.toFixed(2)}
                                  </TableCell>
                                  <TableCell className="py-1 px-2.5 text-right font-code tabular-nums text-[11px] font-bold">
                                    <span
                                      className={cn(
                                        trade.status === 'won'
                                          ? trade.isVirtual
                                            ? 'text-green-400/50'
                                            : 'text-green-400'
                                          : trade.isVirtual
                                          ? 'text-red-400/50'
                                          : 'text-red-400'
                                      )}
                                    >
                                      {trade.profit > 0 ? '+' : ''}
                                      {trade.profit.toFixed(2)}
                                    </span>
                                  </TableCell>
                                </TableRow>
                              ))
                            )}
                          </TableBody>
                        </Table>
                        {filteredTrades.length > visibleTradesLimit && (
                          <div className="p-2.5 border-t border-white/10 bg-background/80 flex items-center justify-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => setVisibleTradesLimit((prev) => prev + 500)}
                              className="h-7 px-3 text-[11px] font-semibold"
                            >
                              Load +500 ({(filteredTrades.length - visibleTradesLimit).toLocaleString()} more)
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setVisibleTradesLimit(filteredTrades.length)}
                              className="h-7 px-2.5 text-[11px] font-semibold text-primary"
                            >
                              Show All ({filteredTrades.length.toLocaleString()})
                            </Button>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>
                </>
              )}
            </div>
          </ScrollArea>
        )}
      </DialogContent>
    </Dialog>

    <MultiMarketScannerDialog
      open={multiScannerOpen}
      onOpenChange={setMultiScannerOpen}
      config={config}
      loadMode={loadMode}
      daysInput={daysInput}
      countInput={countInput}
      selectedDate={selectedDate}
      onLoadModeChange={setLoadMode}
      onDaysInputChange={setDaysInput}
      onCountInputChange={setCountInput}
      onSelectDate={setSelectedDate}
      onOpenedPack={() => setWorkspaceTab('replay')}
    />
  </>
  );
}
