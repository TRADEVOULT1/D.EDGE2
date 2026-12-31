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
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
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
import { loadSymbolBacktestPackFromStore } from '@/lib/backtest-pack';
import {
  BACKTEST_STRATEGIES,
  type BacktestConfig,
  type BacktestStatus,
  runFullBacktestAnalysisAsync,
} from '@/lib/backtest-engine';
import {
  MARKET_CATEGORY_LABELS,
  type MarketCategoryKey,
  getMarketCategory,
  groupDerivedMarkets,
} from '@/lib/deriv-markets';
import { getContractYieldKey } from '@/lib/ratio-recovery';
import { TARGET_NET_YIELDS } from '@/lib/simulation-engine';
import type { BacktestPackMeta } from '@/lib/deriv-types';
import {
  AlertCircle,
  ArrowUpDown,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  Layers,
  Loader2,
  Play,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';

const DAY_PRESETS = [1, 3, 7, 14, 30];

interface MultiMarketScannerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: BacktestConfig;
  loadMode: 'days' | 'count' | 'date';
  daysInput: string;
  countInput: string;
  selectedDate: Date | undefined;
  onLoadModeChange: (mode: 'days' | 'count' | 'date') => void;
  onDaysInputChange: (val: string) => void;
  onCountInputChange: (val: string) => void;
  onSelectDate: (date: Date | undefined) => void;
  onOpenedPack: (symbol: string) => void;
}

type DownloadStatusItem = {
  status: 'pending' | 'downloading' | 'done' | 'error';
  tickCount?: number;
  error?: string;
};

type MultiMarketBacktestRow = {
  symbol: string;
  marketName: string;
  categoryLabel: string;
  tickCount: number;
  startEpoch: number;
  endEpoch: number;
  status: BacktestStatus;
  stopReason: string | null;
  wins: number;
  losses: number;
  virtualWins: number;
  virtualLosses: number;
  winRate: number;
  maxConsecutiveLosses: number;
  maxStake: number;
  resetCount: number;
  netPnl: number;
  error?: string;
};

type SortKey =
  | 'netPnl'
  | 'winRate'
  | 'maxConsecutiveLosses'
  | 'maxStake'
  | 'tickCount'
  | 'marketName';

function formatShortEpochDate(epoch: number): string {
  if (!epoch || !Number.isFinite(epoch)) return '-';
  return new Date(epoch * 1000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

function formatStatusLabel(row: MultiMarketBacktestRow): { label: string; className: string } {
  if (row.error) return { label: 'ERROR', className: 'text-red-400 bg-red-500/10 border-red-500/30' };
  const reason = (row.stopReason || '').toLowerCase();
  if (row.status === 'stopped_tp' || reason.includes('take profit')) {
    return { label: 'TP HIT', className: 'text-green-400 bg-green-500/10 border-green-500/30' };
  }
  if (row.status === 'stopped_sl' || reason.includes('stop loss')) {
    return { label: 'SL HIT', className: 'text-red-400 bg-red-500/10 border-red-500/30' };
  }
  if (reason.includes('stake limit')) {
    return { label: 'MAX STAKE', className: 'text-amber-400 bg-amber-500/10 border-amber-500/30' };
  }
  if (row.status === 'stopped_max_mtg' || reason.includes('consecutive')) {
    return { label: 'MAX CONSEC', className: 'text-amber-400 bg-amber-500/10 border-amber-500/30' };
  }
  if (row.status === 'stopped_hunter') {
    return { label: 'STRIKE CAP', className: 'text-amber-400 bg-amber-500/10 border-amber-500/30' };
  }
  return { label: 'DONE', className: 'text-muted-foreground bg-white/5 border-white/10' };
}

function describeRecovery(config: BacktestConfig): string {
  if (config.recoveryMode === 'auto_martingale') return 'Auto Martingale';
  if (config.recoveryMode === 'ratio_recovery') {
    return `Ratio (${config.ratioConsecutivesToSwitch ?? 3}→${config.ratioStepRecovery ?? 3})`;
  }
  return `Standard ×${config.martingaleMultiplier}`;
}

export function MultiMarketScannerDialog({
  open,
  onOpenChange,
  config,
  loadMode,
  daysInput,
  countInput,
  selectedDate,
  onLoadModeChange,
  onDaysInputChange,
  onCountInputChange,
  onSelectDate,
  onOpenedPack,
}: MultiMarketScannerDialogProps) {
  const {
    markets,
    selectedSymbol,
    setSelectedSymbol,
    savedBacktestPackMetas,
    backtestSyncProgress,
    syncMultipleBacktestPacks,
    cancelBacktestSync,
    loadSavedBacktestPack,
    deleteSavedBacktestPack,
    clearAllSavedBacktestPacks,
    payoutChecklist,
    contractYields,
  } = useDeriv();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<'download' | 'backtest'>('download');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDownloadSymbols, setSelectedDownloadSymbols] = useState<string[]>([]);
  const [selectedTestSymbols, setSelectedTestSymbols] = useState<string[]>([]);
  const [calendarOpen, setCalendarOpen] = useState(false);

  const [isBatchDownloading, setIsBatchDownloading] = useState(false);
  const [batchDownloadCursor, setBatchDownloadCursor] = useState<{ index: number; total: number; symbol: string } | null>(null);
  const [downloadStatuses, setDownloadStatuses] = useState<Record<string, DownloadStatusItem>>({});

  const [isMultiTesting, setIsMultiTesting] = useState(false);
  const [multiTestProgress, setMultiTestProgress] = useState<{
    index: number;
    total: number;
    symbol: string;
    marketName: string;
    tickPercent: number;
  } | null>(null);
  const multiTestCancelRef = useRef(false);
  const [results, setResults] = useState<MultiMarketBacktestRow[]>([]);
  const [sortKey, setSortKey] = useState<SortKey>('netPnl');
  const [sortDesc, setSortDesc] = useState(true);
  const [openingSymbol, setOpeningSymbol] = useState<string | null>(null);

  const savedMetaBySymbol = useMemo(() => {
    const map = new Map<string, BacktestPackMeta>();
    savedBacktestPackMetas.forEach((m) => map.set(m.symbol, m));
    return map;
  }, [savedBacktestPackMetas]);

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

  // Initialize default selections when opened
  useEffect(() => {
    if (!open) return;
    setSelectedDownloadSymbols((prev) => (prev.length > 0 ? prev : [selectedSymbol]));
    setSelectedTestSymbols((prev) => {
      const validSaved = prev.filter((s) => savedMetaBySymbol.has(s));
      if (validSaved.length > 0) return validSaved;
      return savedBacktestPackMetas.map((m) => m.symbol);
    });
  }, [open, selectedSymbol, savedBacktestPackMetas, savedMetaBySymbol]);

  const filteredMarkets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return markets;
    return markets.filter((m) => {
      const cat = getMarketCategory(m);
      return (
        m.symbol.toLowerCase().includes(q) ||
        m.display_name.toLowerCase().includes(q) ||
        (cat ? MARKET_CATEGORY_LABELS[cat].toLowerCase().includes(q) : false)
      );
    });
  }, [markets, searchQuery]);

  const groupedFilteredMarkets = useMemo(
    () => groupDerivedMarkets(filteredMarkets),
    [filteredMarkets]
  );

  const toggleDownloadSymbol = useCallback((sym: string) => {
    setSelectedDownloadSymbols((prev) =>
      prev.includes(sym) ? prev.filter((s) => s !== sym) : [...prev, sym]
    );
  }, []);

  const selectCategory = useCallback(
    (category: MarketCategoryKey | 'all' | 'saved' | 'none') => {
      if (category === 'none') {
        setSelectedDownloadSymbols([]);
        return;
      }
      if (category === 'all') {
        setSelectedDownloadSymbols(markets.map((m) => m.symbol));
        return;
      }
      if (category === 'saved') {
        setSelectedDownloadSymbols(savedBacktestPackMetas.map((m) => m.symbol));
        return;
      }
      setSelectedDownloadSymbols(
        markets.filter((m) => getMarketCategory(m) === category).map((m) => m.symbol)
      );
    },
    [markets, savedBacktestPackMetas]
  );

  const toggleTestSymbol = useCallback((sym: string) => {
    setSelectedTestSymbols((prev) =>
      prev.includes(sym) ? prev.filter((s) => s !== sym) : [...prev, sym]
    );
  }, []);

  const parsedDays = useMemo(() => {
    const n = parseFloat(daysInput);
    return Number.isFinite(n) && n > 0 ? Math.max(0.1, Math.min(60, n)) : 1;
  }, [daysInput]);

  const parsedCount = useMemo(() => {
    const n = parseInt(countInput, 10);
    return Number.isFinite(n) && n >= 50 ? Math.min(200000, n) : 1000;
  }, [countInput]);

  const selectedDateIso = selectedDate ? format(selectedDate, 'yyyy-MM-dd') : '';

  const handleBatchDownload = useCallback(async () => {
    if (selectedDownloadSymbols.length === 0) {
      toast({
        variant: 'destructive',
        title: 'No Markets Selected',
        description: 'Select at least one market to download.',
      });
      return;
    }
    if (loadMode === 'date' && !selectedDateIso) {
      toast({
        variant: 'destructive',
        title: 'No Date Selected',
        description: 'Choose a calendar date before downloading.',
      });
      return;
    }

    setIsBatchDownloading(true);
    const initialStatuses: Record<string, DownloadStatusItem> = {};
    selectedDownloadSymbols.forEach((sym) => {
      initialStatuses[sym] = { status: 'pending' };
    });
    setDownloadStatuses(initialStatuses);
    setBatchDownloadCursor({
      index: 0,
      total: selectedDownloadSymbols.length,
      symbol: selectedDownloadSymbols[0],
    });

    try {
      const packs = await syncMultipleBacktestPacks({
        symbols: selectedDownloadSymbols,
        mode: loadMode,
        days: parsedDays,
        count: parsedCount,
        dateIso: selectedDateIso,
        onMarketProgress: (info) => {
          setBatchDownloadCursor({
            index: info.index,
            total: info.total,
            symbol: info.symbol,
          });
          setDownloadStatuses((prev) => ({
            ...prev,
            [info.symbol]: {
              status: info.status,
              tickCount: info.tickCount,
              error: info.error,
            },
          }));
        },
      });

      if (packs.length > 0) {
        setSelectedTestSymbols((prev) => {
          const merged = new Set([...prev, ...packs.map((p) => p.symbol)]);
          return Array.from(merged);
        });
        toast({
          title: 'Multi-Market Download Complete',
          description: `Saved ${packs.length} of ${selectedDownloadSymbols.length} selected market packs locally.`,
        });
      } else {
        toast({
          variant: 'destructive',
          title: 'Download Incomplete',
          description: 'No market data was downloaded. Check your Deriv connection and try again.',
        });
      }
    } finally {
      setIsBatchDownloading(false);
      setBatchDownloadCursor(null);
    }
  }, [
    selectedDownloadSymbols,
    loadMode,
    parsedDays,
    parsedCount,
    selectedDateIso,
    syncMultipleBacktestPacks,
    toast,
  ]);

  const handleCancelBatchDownload = useCallback(() => {
    cancelBacktestSync();
    setIsBatchDownloading(false);
    setBatchDownloadCursor(null);
  }, [cancelBacktestSync]);

  const handleRunMultiBacktest = useCallback(async () => {
    const targets = savedBacktestPackMetas.filter((m) =>
      selectedTestSymbols.includes(m.symbol)
    );
    if (targets.length === 0) {
      toast({
        variant: 'destructive',
        title: 'No Saved Markets Selected',
        description: 'Download market data first and select at least one saved market to backtest.',
      });
      return;
    }

    multiTestCancelRef.current = false;
    setIsMultiTesting(true);
    setResults([]);

    const collected: MultiMarketBacktestRow[] = [];

    try {
      for (let i = 0; i < targets.length; i++) {
        if (multiTestCancelRef.current) break;
        const meta = targets[i];
        const marketObj = markets.find((m) => m.symbol === meta.symbol);
        const marketCat = marketObj ? getMarketCategory(marketObj) : null;
        const categoryLabel = marketCat ? MARKET_CATEGORY_LABELS[marketCat] : 'Synthetic';

        setMultiTestProgress({
          index: i,
          total: targets.length,
          symbol: meta.symbol,
          marketName: meta.marketName || meta.symbol,
          tickPercent: 0,
        });

        try {
          const pack = await loadSymbolBacktestPackFromStore(meta.symbol);
          if (!pack || pack.tickCount === 0) {
            collected.push({
              symbol: meta.symbol,
              marketName: meta.marketName || meta.symbol,
              categoryLabel,
              tickCount: 0,
              startEpoch: meta.startEpoch,
              endEpoch: meta.endEpoch,
              status: 'completed',
              stopReason: null,
              wins: 0,
              losses: 0,
              virtualWins: 0,
              virtualLosses: 0,
              winRate: 0,
              maxConsecutiveLosses: 0,
              maxStake: 0,
              resetCount: 0,
              netPnl: 0,
              error: 'Saved pack not found',
            });
            setResults([...collected]);
            continue;
          }

          const { state, cancelled } = await runFullBacktestAnalysisAsync({
            pack,
            config,
            payoutRatioResolver: makeSymbolYieldResolver(pack.symbol),
            shouldCancel: () => multiTestCancelRef.current,
            onProgress: (p) => {
              setMultiTestProgress({
                index: i,
                total: targets.length,
                symbol: meta.symbol,
                marketName: pack.marketName || meta.symbol,
                tickPercent: p.percent,
              });
            },
          });

          if (cancelled || multiTestCancelRef.current) {
            break;
          }

          const totalReal = state.wins + state.losses;
          collected.push({
            symbol: pack.symbol,
            marketName: pack.marketName || pack.symbol,
            categoryLabel,
            tickCount: pack.tickCount,
            startEpoch: pack.startEpoch,
            endEpoch: pack.endEpoch,
            status: state.status,
            stopReason: state.stopReason,
            wins: state.wins,
            losses: state.losses,
            virtualWins: state.virtualWins,
            virtualLosses: state.virtualLosses,
            winRate: totalReal > 0 ? (state.wins / totalReal) * 100 : 0,
            maxConsecutiveLosses: state.maxConsecutiveLosses,
            maxStake: state.maxStake,
            resetCount: state.resetCount,
            netPnl: state.netPnl,
          });
          setResults([...collected]);
        } catch (err: any) {
          collected.push({
            symbol: meta.symbol,
            marketName: meta.marketName || meta.symbol,
            categoryLabel,
            tickCount: meta.tickCount,
            startEpoch: meta.startEpoch,
            endEpoch: meta.endEpoch,
            status: 'completed',
            stopReason: null,
            wins: 0,
            losses: 0,
            virtualWins: 0,
            virtualLosses: 0,
            winRate: 0,
            maxConsecutiveLosses: 0,
            maxStake: 0,
            resetCount: 0,
            netPnl: 0,
            error: err?.message || 'Backtest failed',
          });
          setResults([...collected]);
        }
      }

      if (!multiTestCancelRef.current && collected.length > 0) {
        const profitableCount = collected.filter((r) => !r.error && r.netPnl > 0).length;
        toast({
          title: 'Multi-Market Backtest Complete',
          description: `Tested ${collected.length} market${collected.length === 1 ? '' : 's'} — ${profitableCount} profitable.`,
        });
      }
    } finally {
      setIsMultiTesting(false);
      setMultiTestProgress(null);
    }
  }, [savedBacktestPackMetas, selectedTestSymbols, markets, config, makeSymbolYieldResolver, toast]);

  const handleOpenInReplay = useCallback(
    async (symbol: string) => {
      setOpeningSymbol(symbol);
      try {
        const pack = await loadSavedBacktestPack(symbol);
        if (!pack) {
          toast({
            variant: 'destructive',
            title: 'Pack Not Found',
            description: `Could not load saved data for ${symbol}.`,
          });
          return;
        }
        setSelectedSymbol(symbol);
        onOpenedPack(symbol);
        onOpenChange(false);
      } finally {
        setOpeningSymbol(null);
      }
    },
    [loadSavedBacktestPack, setSelectedSymbol, onOpenedPack, onOpenChange, toast]
  );

  const handleClearAllSaved = useCallback(async () => {
    await clearAllSavedBacktestPacks();
    setSelectedTestSymbols([]);
    setResults([]);
    toast({
      title: 'Saved Markets Cleared',
      description: 'All locally saved market tick packs have been removed.',
    });
  }, [clearAllSavedBacktestPacks, toast]);

  const sortedResults = useMemo(() => {
    const copy = [...results];
    copy.sort((a, b) => {
      if (a.error && !b.error) return 1;
      if (!a.error && b.error) return -1;
      if (sortKey === 'marketName') {
        return sortDesc
          ? b.marketName.localeCompare(a.marketName)
          : a.marketName.localeCompare(b.marketName);
      }
      const diff = (a[sortKey] as number) - (b[sortKey] as number);
      return sortDesc ? -diff : diff;
    });
    return copy;
  }, [results, sortKey, sortDesc]);

  const toggleSort = useCallback(
    (key: SortKey) => {
      if (sortKey === key) {
        setSortDesc((prev) => !prev);
      } else {
        setSortKey(key);
        setSortDesc(key !== 'marketName' && key !== 'maxConsecutiveLosses');
      }
    },
    [sortKey]
  );

  const summaryStats = useMemo(() => {
    const valid = results.filter((r) => !r.error);
    const profitable = valid.filter((r) => r.netPnl > 0).length;
    const tpHits = valid.filter(
      (r) => r.status === 'stopped_tp' || (r.stopReason || '').toLowerCase().includes('take profit')
    ).length;
    const combinedPnl = valid.reduce((sum, r) => sum + r.netPnl, 0);
    return { total: results.length, profitable, tpHits, combinedPnl };
  }, [results]);

  const strategyLabel = useMemo(
    () => BACKTEST_STRATEGIES.find((s) => s.id === config.strategy)?.label || config.strategy,
    [config.strategy]
  );

  const activeDurationSummary =
    loadMode === 'count'
      ? `Last ${parsedCount.toLocaleString()} ticks`
      : loadMode === 'date' && selectedDate
        ? format(selectedDate, 'MMM d, yyyy')
        : `${parsedDays === 1 ? '1 day' : `${parsedDays} days`}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl w-[95vw] h-[88vh] p-0 overflow-hidden bg-card border-white/10 flex flex-col">
        <DialogHeader className="px-5 py-3.5 border-b border-white/10 bg-background shrink-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pr-7">
            <div>
              <DialogTitle className="text-base font-bold tracking-tight flex items-center gap-2 text-foreground">
                <Layers className="w-4 h-4 text-primary shrink-0" />
                Multi-Market Scanner
                <span className="text-xs font-code font-normal text-muted-foreground">
                  {markets.length} markets · {savedBacktestPackMetas.length} saved
                </span>
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                Batch-download Deriv options markets in parallel, then run your current strategy across every saved market.
              </DialogDescription>
            </div>

            <div className="flex items-center gap-1 p-1 bg-card rounded-lg border border-white/10 shrink-0 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => setActiveTab('download')}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap',
                  activeTab === 'download'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                )}
              >
                <Download className="w-3.5 h-3.5" />
                Markets &amp; Download
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('backtest')}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap',
                  activeTab === 'backtest'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-white/5'
                )}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                Backtest All ({savedBacktestPackMetas.length})
              </button>
            </div>
          </div>
        </DialogHeader>

        {activeTab === 'download' ? (
          <div className="flex-1 flex flex-col min-h-0">
            {/* Controls Bar */}
            <div className="px-5 py-3 border-b border-white/10 bg-background/60 space-y-2.5 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <Input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search market or symbol..."
                      className="h-8 w-52 pl-8 text-xs bg-card border-white/10"
                    />
                  </div>
                  {(
                    [
                      ['all', 'All'],
                      ['vol_2s', 'Vol (2s)'],
                      ['vol_1s', 'Vol (1s)'],
                      ['step', 'Step'],
                      ['jump', 'Jump'],
                      ['saved', 'Saved'],
                      ['none', 'Clear'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      disabled={isBatchDownloading}
                      onClick={() => selectCategory(key)}
                      className="px-2.5 py-1 text-[11px] font-semibold rounded-md border border-white/10 bg-card text-muted-foreground hover:text-foreground hover:bg-white/5 transition-colors disabled:opacity-50"
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* Duration selector */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="flex items-center gap-0.5 p-0.5 bg-card rounded-md border border-white/10">
                    <button
                      type="button"
                      disabled={isBatchDownloading}
                      onClick={() => onLoadModeChange('count')}
                      className={cn(
                        'px-2 py-1 text-[11px] font-semibold rounded transition-colors',
                        loadMode === 'count'
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      Last N
                    </button>
                    {DAY_PRESETS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        disabled={isBatchDownloading}
                        onClick={() => {
                          onLoadModeChange('days');
                          onDaysInputChange(String(d));
                        }}
                        className={cn(
                          'px-2 py-1 text-[11px] font-semibold rounded transition-colors',
                          loadMode === 'days' && daysInput === String(d)
                            ? 'bg-primary text-primary-foreground'
                            : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {d}d
                      </button>
                    ))}
                    <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          disabled={isBatchDownloading}
                          className={cn(
                            'inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded transition-colors',
                            loadMode === 'date'
                              ? 'bg-primary text-primary-foreground'
                              : 'text-muted-foreground hover:text-foreground'
                          )}
                        >
                          <CalendarDays className="w-3 h-3" />
                          {loadMode === 'date' && selectedDate ? format(selectedDate, 'MMM d') : 'Date'}
                        </button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0 bg-card border-white/10" align="end">
                        <Calendar
                          mode="single"
                          selected={selectedDate}
                          onSelect={(d) => {
                            if (d) {
                              onSelectDate(d);
                              onLoadModeChange('date');
                            }
                            setCalendarOpen(false);
                          }}
                          disabled={(date) => {
                            const end = new Date();
                            end.setHours(23, 59, 59, 999);
                            return date > end;
                          }}
                          initialFocus
                        />
                      </PopoverContent>
                    </Popover>
                  </div>

                  {loadMode === 'count' ? (
                    <Input
                      type="number"
                      min="50"
                      max="200000"
                      step="500"
                      value={countInput}
                      disabled={isBatchDownloading}
                      onChange={(e) => onCountInputChange(e.target.value)}
                      className="w-24 h-8 text-xs font-code tabular-nums bg-card border-white/10"
                    />
                  ) : loadMode === 'days' ? (
                    <Input
                      type="number"
                      min="0.25"
                      max="60"
                      step="0.5"
                      value={daysInput}
                      disabled={isBatchDownloading}
                      onChange={(e) => onDaysInputChange(e.target.value)}
                      className="w-16 h-8 text-xs font-code tabular-nums bg-card border-white/10"
                    />
                  ) : null}
                </div>
              </div>

              {isBatchDownloading && batchDownloadCursor && (() => {
                const statusValues = Object.values(downloadStatuses);
                const finishedCount = statusValues.filter((s) => s.status === 'done' || s.status === 'error').length;
                const activeCount = statusValues.filter((s) => s.status === 'downloading').length;
                return (
                  <div className="rounded-lg border border-primary/25 bg-primary/5 p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs font-code tabular-nums">
                      <span className="flex items-center gap-2 text-primary font-semibold truncate">
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        Fast Parallel Sync · {finishedCount}/{batchDownloadCursor.total} done{activeCount > 0 ? ` (${activeCount} active)` : ''}
                      </span>
                      <span className="text-muted-foreground shrink-0">
                        {backtestSyncProgress.percent}% · {backtestSyncProgress.ticksCollected.toLocaleString()} ticks
                      </span>
                    </div>
                    <Progress value={backtestSyncProgress.percent} className="h-1.5" />
                    {backtestSyncProgress.statusMessage && (
                      <p className="text-[11px] font-code tabular-nums text-muted-foreground truncate">
                        {backtestSyncProgress.statusMessage}
                      </p>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Grouped Market Checklist */}
            <ScrollArea className="flex-1 px-5 py-3">
              <div className="space-y-4">
                {groupedFilteredMarkets.map((group) => (
                  <div key={group.key} className="space-y-1.5">
                    <div className="flex items-center justify-between border-b border-white/5 pb-1">
                      <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        {group.label} ({group.markets.length})
                      </h4>
                      <button
                        type="button"
                        disabled={isBatchDownloading}
                        onClick={() => {
                          const groupSymbols = group.markets.map((m) => m.symbol);
                          const allSelected = groupSymbols.every((s) =>
                            selectedDownloadSymbols.includes(s)
                          );
                          setSelectedDownloadSymbols((prev) =>
                            allSelected
                              ? prev.filter((s) => !groupSymbols.includes(s))
                              : Array.from(new Set([...prev, ...groupSymbols]))
                          );
                        }}
                        className="text-[10px] font-semibold text-primary hover:underline disabled:opacity-50"
                      >
                        {group.markets.every((m) => selectedDownloadSymbols.includes(m.symbol))
                          ? 'Unselect group'
                          : 'Select group'}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {group.markets.map((m) => {
                        const checked = selectedDownloadSymbols.includes(m.symbol);
                        const saved = savedMetaBySymbol.get(m.symbol);
                        const dlStatus = downloadStatuses[m.symbol];
                        return (
                          <div
                            key={m.symbol}
                            className={cn(
                              'flex items-start gap-2.5 p-2.5 rounded-lg border transition-colors',
                              checked
                                ? 'border-primary/40 bg-primary/5'
                                : 'border-white/10 bg-background/40 hover:bg-white/5'
                            )}
                          >
                            <Checkbox
                              id={`mm-dl-${m.symbol}`}
                              checked={checked}
                              disabled={isBatchDownloading}
                              onCheckedChange={() => toggleDownloadSymbol(m.symbol)}
                              className="mt-0.5"
                            />
                            <div className="flex-1 min-w-0">
                              <label
                                htmlFor={`mm-dl-${m.symbol}`}
                                className="flex items-center justify-between gap-1.5 cursor-pointer"
                              >
                                <span className="text-xs font-semibold text-foreground truncate">
                                  {m.display_name}
                                </span>
                                <span className="text-[10px] font-code text-muted-foreground shrink-0">
                                  {m.symbol}
                                </span>
                              </label>
                              <div className="mt-1 flex items-center justify-between gap-1">
                                <div className="flex items-center gap-1.5 text-[10px] font-code tabular-nums min-w-0">
                                  {dlStatus?.status === 'downloading' ? (
                                    <span className="inline-flex items-center gap-1 text-primary font-semibold">
                                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                      Syncing...
                                    </span>
                                  ) : dlStatus?.status === 'done' ? (
                                    <span className="inline-flex items-center gap-1 text-green-400 font-semibold">
                                      <CheckCircle2 className="w-2.5 h-2.5" />
                                      {(dlStatus.tickCount ?? saved?.tickCount ?? 0).toLocaleString()} ticks
                                    </span>
                                  ) : dlStatus?.status === 'error' ? (
                                    <span className="inline-flex items-center gap-1 text-red-400 truncate" title={dlStatus.error}>
                                      <AlertCircle className="w-2.5 h-2.5 shrink-0" />
                                      Failed
                                    </span>
                                  ) : saved ? (
                                    <span className="inline-flex items-center gap-1 text-emerald-400/90 truncate">
                                      <Database className="w-2.5 h-2.5 shrink-0" />
                                      {saved.tickCount.toLocaleString()} · {formatShortEpochDate(saved.startEpoch)}–{formatShortEpochDate(saved.endEpoch)}
                                    </span>
                                  ) : (
                                    <span className="text-muted-foreground/60">Not downloaded</span>
                                  )}
                                </div>

                                {saved && !isBatchDownloading && (
                                  <button
                                    type="button"
                                    title={`Delete saved data for ${m.display_name}`}
                                    onClick={() => deleteSavedBacktestPack(m.symbol)}
                                    className="text-muted-foreground/60 hover:text-red-400 p-0.5 transition-colors shrink-0"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
                {groupedFilteredMarkets.length === 0 && (
                  <p className="text-center text-xs text-muted-foreground py-8">
                    No markets match &ldquo;{searchQuery}&rdquo;.
                  </p>
                )}
              </div>
            </ScrollArea>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-white/10 bg-background flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span>
                  <strong className="text-foreground font-code tabular-nums">
                    {selectedDownloadSymbols.length}
                  </strong>{' '}
                  selected · Duration:{' '}
                  <strong className="text-foreground">{activeDurationSummary}</strong>
                </span>
                {savedBacktestPackMetas.length > 0 && !isBatchDownloading && (
                  <button
                    type="button"
                    onClick={handleClearAllSaved}
                    className="text-[11px] font-semibold text-red-400 hover:text-red-300 hover:underline"
                  >
                    Clear All Saved ({savedBacktestPackMetas.length})
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {savedBacktestPackMetas.length > 0 && !isBatchDownloading && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setActiveTab('backtest')}
                    className="h-8 text-xs font-semibold"
                  >
                    <BarChart3 className="w-3.5 h-3.5 mr-1.5" />
                    Go to Backtest ({savedBacktestPackMetas.length})
                  </Button>
                )}
                {isBatchDownloading ? (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={handleCancelBatchDownload}
                    className="h-8 px-4 text-xs font-semibold"
                  >
                    <X className="w-3.5 h-3.5 mr-1.5" />
                    Cancel Download
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    disabled={selectedDownloadSymbols.length === 0}
                    onClick={handleBatchDownload}
                    className="h-8 px-4 text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5 mr-1.5" />
                    Download Selected ({selectedDownloadSymbols.length})
                  </Button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col min-h-0">
            {/* Strategy Config Snapshot + Target Saved Markets */}
            <div className="px-5 py-3 border-b border-white/10 bg-background/60 space-y-2.5 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-code tabular-nums text-muted-foreground">
                  <span className="text-foreground font-semibold font-sans">{strategyLabel}</span>
                  <span>Stake ${config.stake}</span>
                  <span>TP ${config.takeProfit}</span>
                  <span>SL ${config.stopLoss}</span>
                  <span>{describeRecovery(config)}</span>
                  <span>
                    {config.isHunterEnabled
                      ? config.isHunterCountEnabled && config.hunterCountLimit > 0
                        ? `Hunter (${config.hunterCountLimit} limit)`
                        : 'Hunter ON'
                      : 'Hunter OFF'}
                  </span>
                  {config.isLossHookEnabled && <span>V-Hook {config.lossHookThreshold}</span>}
                  {!config.isLossHookEnabled && config.isVirtualShiftsEnabled && (
                    <span>V-Shift {config.virtualShiftsThreshold}</span>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {isMultiTesting ? (
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={() => {
                        multiTestCancelRef.current = true;
                      }}
                      className="h-8 px-3.5 text-xs font-semibold"
                    >
                      <X className="w-3.5 h-3.5 mr-1.5" />
                      Cancel
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      disabled={selectedTestSymbols.length === 0 || savedBacktestPackMetas.length === 0}
                      onClick={handleRunMultiBacktest}
                      className="h-8 px-4 text-xs font-semibold"
                    >
                      <Play className="w-3.5 h-3.5 mr-1.5" />
                      Backtest {selectedTestSymbols.filter((s) => savedMetaBySymbol.has(s)).length} Market
                      {selectedTestSymbols.filter((s) => savedMetaBySymbol.has(s)).length === 1 ? '' : 's'}
                    </Button>
                  )}
                </div>
              </div>

              {savedBacktestPackMetas.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mr-1">
                    Saved:
                  </span>
                  {savedBacktestPackMetas.map((meta) => {
                    const active = selectedTestSymbols.includes(meta.symbol);
                    return (
                      <button
                        key={meta.symbol}
                        type="button"
                        disabled={isMultiTesting}
                        onClick={() => toggleTestSymbol(meta.symbol)}
                        className={cn(
                          'px-2 py-0.5 text-[11px] font-code rounded border transition-colors',
                          active
                            ? 'border-primary/50 bg-primary/15 text-primary font-semibold'
                            : 'border-white/10 bg-card text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {meta.symbol}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    disabled={isMultiTesting}
                    onClick={() => setSelectedTestSymbols(savedBacktestPackMetas.map((m) => m.symbol))}
                    className="text-[10px] font-semibold text-primary hover:underline ml-1"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    disabled={isMultiTesting}
                    onClick={() => setSelectedTestSymbols([])}
                    className="text-[10px] font-semibold text-muted-foreground hover:text-foreground"
                  >
                    None
                  </button>
                </div>
              )}

              {isMultiTesting && multiTestProgress && (
                <div className="rounded-lg border border-primary/25 bg-primary/5 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-code tabular-nums">
                    <span className="flex items-center gap-2 text-primary font-semibold">
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      Testing {multiTestProgress.index + 1}/{multiTestProgress.total}: {multiTestProgress.marketName} ({multiTestProgress.symbol})
                    </span>
                    <span className="text-muted-foreground">{multiTestProgress.tickPercent}%</span>
                  </div>
                  <Progress
                    value={Math.round(
                      ((multiTestProgress.index + multiTestProgress.tickPercent / 100) /
                        Math.max(1, multiTestProgress.total)) *
                        100
                    )}
                    className="h-1.5"
                  />
                </div>
              )}
            </div>

            {/* Results Body */}
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
              {savedBacktestPackMetas.length === 0 ? (
                <div className="flex-1 flex items-center justify-center p-8 text-center">
                  <div className="max-w-sm space-y-3">
                    <Database className="w-8 h-8 text-muted-foreground/50 mx-auto" />
                    <p className="text-sm font-semibold text-foreground">No Saved Market Data Yet</p>
                    <p className="text-xs text-muted-foreground">
                      Switch to <span className="text-foreground font-semibold">Markets &amp; Download</span>, select the markets you want to scan, and download their tick history first.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setActiveTab('download')}
                      className="h-8 text-xs font-semibold"
                    >
                      <Download className="w-3.5 h-3.5 mr-1.5" />
                      Select Markets to Download
                    </Button>
                  </div>
                </div>
              ) : results.length === 0 && !isMultiTesting ? (
                <div className="flex-1 flex items-center justify-center p-8 text-center">
                  <div className="max-w-md space-y-2">
                    <BarChart3 className="w-8 h-8 text-muted-foreground/50 mx-auto" />
                    <p className="text-sm font-semibold text-foreground">Ready to Test Your Strategy</p>
                    <p className="text-xs text-muted-foreground">
                      Click <span className="text-foreground font-semibold">Backtest {selectedTestSymbols.filter((s) => savedMetaBySymbol.has(s)).length} Markets</span> above to run your exact manual settings sequentially across each selected market.
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  {/* KPI Summary Bar */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 px-5 py-3 border-b border-white/10 shrink-0">
                    <div className="rounded-lg border border-white/10 bg-background/60 px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Tested
                      </div>
                      <div className="text-sm font-code font-bold tabular-nums text-foreground">
                        {summaryStats.total}
                      </div>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-background/60 px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Profitable
                      </div>
                      <div className="text-sm font-code font-bold tabular-nums text-green-400">
                        {summaryStats.profitable} / {summaryStats.total}
                      </div>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-background/60 px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        TP Hits
                      </div>
                      <div className="text-sm font-code font-bold tabular-nums text-primary">
                        {summaryStats.tpHits}
                      </div>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-background/60 px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Combined Net P&amp;L
                      </div>
                      <div
                        className={cn(
                          'text-sm font-code font-bold tabular-nums',
                          summaryStats.combinedPnl > 0
                            ? 'text-green-400'
                            : summaryStats.combinedPnl < 0
                              ? 'text-red-400'
                              : 'text-foreground'
                        )}
                      >
                        {summaryStats.combinedPnl >= 0 ? '+' : ''}${summaryStats.combinedPnl.toFixed(2)}
                      </div>
                    </div>
                  </div>

                  {/* Per-Market Results Table */}
                  <ScrollArea className="flex-1">
                    <Table>
                      <TableHeader className="sticky top-0 bg-card z-10 border-b border-white/10">
                        <TableRow className="hover:bg-transparent border-white/10">
                          <TableHead className="text-[10px] uppercase font-bold">
                            <button
                              type="button"
                              onClick={() => toggleSort('marketName')}
                              className="inline-flex items-center gap-1 hover:text-foreground"
                            >
                              Market <ArrowUpDown className="w-3 h-3" />
                            </button>
                          </TableHead>
                          <TableHead className="text-[10px] uppercase font-bold text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort('tickCount')}
                              className="inline-flex items-center gap-1 hover:text-foreground"
                            >
                              Ticks <ArrowUpDown className="w-3 h-3" />
                            </button>
                          </TableHead>
                          <TableHead className="text-[10px] uppercase font-bold">Status</TableHead>
                          <TableHead className="text-[10px] uppercase font-bold text-right">W / L</TableHead>
                          <TableHead className="text-[10px] uppercase font-bold text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort('winRate')}
                              className="inline-flex items-center gap-1 hover:text-foreground"
                            >
                              Win % <ArrowUpDown className="w-3 h-3" />
                            </button>
                          </TableHead>
                          <TableHead className="text-[10px] uppercase font-bold text-right">Virt W/L</TableHead>
                          <TableHead className="text-[10px] uppercase font-bold text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort('maxConsecutiveLosses')}
                              className="inline-flex items-center gap-1 hover:text-foreground"
                            >
                              Max Consec <ArrowUpDown className="w-3 h-3" />
                            </button>
                          </TableHead>
                          <TableHead className="text-[10px] uppercase font-bold text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort('maxStake')}
                              className="inline-flex items-center gap-1 hover:text-foreground"
                            >
                              Max Stake <ArrowUpDown className="w-3 h-3" />
                            </button>
                          </TableHead>
                          <TableHead className="text-[10px] uppercase font-bold text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort('netPnl')}
                              className="inline-flex items-center gap-1 hover:text-foreground"
                            >
                              Net P&amp;L <ArrowUpDown className="w-3 h-3" />
                            </button>
                          </TableHead>
                          <TableHead className="text-[10px] uppercase font-bold text-right w-20">
                            Replay
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {sortedResults.map((row) => {
                          const badge = formatStatusLabel(row);
                          return (
                            <TableRow key={row.symbol} className="border-white/5 hover:bg-white/[0.03]">
                              <TableCell className="py-2.5">
                                <div className="font-semibold text-xs text-foreground">
                                  {row.marketName}
                                </div>
                                <div className="text-[10px] font-code text-muted-foreground">
                                  {row.symbol} · {row.categoryLabel}
                                </div>
                              </TableCell>
                              <TableCell className="py-2.5 text-right font-code text-xs tabular-nums text-muted-foreground">
                                {row.tickCount.toLocaleString()}
                              </TableCell>
                              <TableCell className="py-2.5">
                                <span
                                  className={cn(
                                    'inline-block px-1.5 py-0.5 text-[10px] font-bold rounded border whitespace-nowrap',
                                    badge.className
                                  )}
                                  title={row.error || row.stopReason || undefined}
                                >
                                  {badge.label}
                                </span>
                              </TableCell>
                              <TableCell className="py-2.5 text-right font-code text-xs tabular-nums">
                                <span className="text-green-400">{row.wins}</span>
                                <span className="text-muted-foreground mx-0.5">/</span>
                                <span className="text-red-400">{row.losses}</span>
                              </TableCell>
                              <TableCell className="py-2.5 text-right font-code text-xs tabular-nums text-foreground">
                                {row.winRate.toFixed(1)}%
                              </TableCell>
                              <TableCell className="py-2.5 text-right font-code text-xs tabular-nums text-muted-foreground">
                                {row.virtualWins}/{row.virtualLosses}
                              </TableCell>
                              <TableCell className="py-2.5 text-right font-code text-xs tabular-nums text-foreground">
                                {row.maxConsecutiveLosses}
                              </TableCell>
                              <TableCell className="py-2.5 text-right font-code text-xs tabular-nums text-foreground">
                                ${row.maxStake.toFixed(2)}
                              </TableCell>
                              <TableCell
                                className={cn(
                                  'py-2.5 text-right font-code text-xs font-bold tabular-nums',
                                  row.netPnl > 0
                                    ? 'text-green-400'
                                    : row.netPnl < 0
                                      ? 'text-red-400'
                                      : 'text-muted-foreground'
                                )}
                              >
                                {row.netPnl >= 0 ? '+' : ''}${row.netPnl.toFixed(2)}
                              </TableCell>
                              <TableCell className="py-2.5 text-right">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={Boolean(row.error) || openingSymbol === row.symbol}
                                  onClick={() => handleOpenInReplay(row.symbol)}
                                  className="h-7 px-2 text-[11px] font-semibold text-primary hover:text-primary hover:bg-primary/10"
                                >
                                  {openingSymbol === row.symbol ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <>
                                      Open
                                      <ExternalLink className="w-3 h-3 ml-1" />
                                    </>
                                  )}
                                </Button>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </ScrollArea>
                </>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
