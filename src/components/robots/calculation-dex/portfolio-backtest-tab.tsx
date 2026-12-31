"use client";

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
import { useMultiMarketLive } from '@/components/multi-market-live-provider';
import {
  SlotSettingsEditor,
  buildDefaultSlotConfigFromLive,
} from '@/components/dashboard/slot-settings-editor';
import { useToast } from '@/hooks/use-toast';
import { loadSymbolBacktestPackFromStore } from '@/lib/backtest-pack';
import {
  type MultiMarketBacktestProgress,
  type MultiMarketBacktestSummary,
  type MultiMarketSlotConfig,
  formatMultiMarketStrategySummary,
  runPortfolioBacktestAsync,
} from '@/lib/multi-market-engine';
import type { BacktestTickPack } from '@/lib/deriv-types';
import {
  AlertTriangle,
  BarChart3,
  Check,
  ChevronDown,
  ChevronUp,
  History,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface PortfolioBacktestTabProps {
  makeSymbolYieldResolver: (symbol: string) => (type: string, barrier?: number | string) => number;
  onCloseDialog?: () => void;
  onOpenScanner?: () => void;
}

function formatTradeTime(ts?: number, epoch?: number): string {
  const raw =
    Number.isFinite(ts) && (ts as number) > 0
      ? Number(ts)
      : Number.isFinite(epoch) && (epoch as number) > 0
      ? Number(epoch)
      : 0;
  if (raw <= 0) return '--:--:--';
  const d = new Date(raw < 1e12 ? raw * 1000 : raw);
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function formatTradeDateTime(epoch?: number | null): string {
  if (!epoch || !Number.isFinite(epoch)) return '—';
  const ms = epoch < 1e12 ? epoch * 1000 : epoch;
  return new Date(ms).toLocaleString();
}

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

function EquityCurveSparkline({
  points,
  sharedTakeProfit,
  sharedStopLoss,
}: {
  points: Array<{ epoch: number; combinedPnl: number }>;
  sharedTakeProfit: number;
  sharedStopLoss: number;
}) {
  if (points.length < 2) return null;
  const w = 640;
  const h = 96;
  const pad = 8;
  const vals = [0, ...points.map((p) => p.combinedPnl)];
  if (sharedStopLoss > 0) vals.push(-sharedStopLoss);
  if (sharedTakeProfit > 0) vals.push(sharedTakeProfit);
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);
  const span = Math.max(0.01, maxVal - minVal);

  const toX = (i: number) => pad + (i / (points.length - 1)) * (w - pad * 2);
  const toY = (v: number) => h - pad - ((v - minVal) / span) * (h - pad * 2);

  const d = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.combinedPnl).toFixed(1)}`)
    .join(' ');
  const zeroY = toY(0);
  const finalPnl = points[points.length - 1].combinedPnl;
  const stroke = finalPnl >= 0 ? '#22c55e' : '#ef4444';

  return (
    <div className="rounded-xl border border-white/10 bg-background/80 p-3 space-y-1.5">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-semibold text-foreground">Combined Equity Curve</span>
        <span className={cn('font-code font-bold tabular-nums', finalPnl >= 0 ? 'text-green-400' : 'text-red-400')}>
          {finalPnl >= 0 ? '+' : ''}${finalPnl.toFixed(2)}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-24 overflow-visible">
        <line
          x1={pad}
          x2={w - pad}
          y1={zeroY}
          y2={zeroY}
          stroke="rgba(255,255,255,0.2)"
          strokeDasharray="4 4"
          strokeWidth={1}
        />
        {sharedStopLoss > 0 && (
          <line
            x1={pad}
            x2={w - pad}
            y1={toY(-sharedStopLoss)}
            y2={toY(-sharedStopLoss)}
            stroke="rgba(239,68,68,0.55)"
            strokeDasharray="3 3"
            strokeWidth={1}
          />
        )}
        {sharedTakeProfit > 0 && (
          <line
            x1={pad}
            x2={w - pad}
            y1={toY(sharedTakeProfit)}
            y2={toY(sharedTakeProfit)}
            stroke="rgba(34,197,94,0.55)"
            strokeDasharray="3 3"
            strokeWidth={1}
          />
        )}
        <path d={d} fill="none" stroke={stroke} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      </svg>
    </div>
  );
}

export function PortfolioBacktestTab({
  makeSymbolYieldResolver,
  onCloseDialog,
  onOpenScanner,
}: PortfolioBacktestTabProps) {
  const {
    savedBacktestPackMetas,
    backtestPack,
    activeRobotId,
    strategyParams,
    executionSettings,
    isHunterEnabled,
  } = useDeriv();
  const {
    slotConfigs,
    addSlots,
    updateSlotConfig,
    removeSlot,
    clearAllSlots,
    startAllSlots,
    setIsDeskOpen,
  } = useMultiMarketLive();
  const { toast } = useToast();

  // Shared account survival settings
  const [sharedBalance, setSharedBalance] = useState<string>('100');
  const [sharedStopLoss, setSharedStopLoss] = useState<string>('50');
  const [sharedTakeProfit, setSharedTakeProfit] = useState<string>('0');

  // UI state
  const [pickerOpen, setPickerOpen] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [showPnlByMarket, setShowPnlByMarket] = useState(false);
  const [isScanningPnl, setIsScanningPnl] = useState(false);
  const [scanTick, setScanTick] = useState(0);

  // Backtest execution state
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState<MultiMarketBacktestProgress | null>(null);
  const [summary, setSummary] = useState<MultiMarketBacktestSummary | null>(null);
  const cancelRef = useRef(false);

  // Combine saved packs + currently loaded backtestPack cleanly
  const availableDownloaded = useMemo(() => {
    const map = new Map<string, { symbol: string; marketName: string; tickCount: number }>();
    for (const m of savedBacktestPackMetas) {
      map.set(m.symbol, {
        symbol: m.symbol,
        marketName: m.marketName || m.symbol,
        tickCount: m.tickCount,
      });
    }
    if (backtestPack && backtestPack.tickCount >= 20) {
      map.set(backtestPack.symbol, {
        symbol: backtestPack.symbol,
        marketName: backtestPack.marketName || backtestPack.symbol,
        tickCount: backtestPack.tickCount,
      });
    }
    return Array.from(map.values());
  }, [savedBacktestPackMetas, backtestPack]);

  const savedBySymbol = useMemo(() => {
    const map = new Map<string, { symbol: string; marketName: string; tickCount: number }>();
    for (const item of availableDownloaded) map.set(item.symbol, item);
    return map;
  }, [availableDownloaded]);

  const existingSymbols = useMemo(() => new Set(slotConfigs.map((s) => s.symbol)), [slotConfigs]);

  const runnableSlots = useMemo(
    () => slotConfigs.filter((s) => savedBySymbol.has(s.symbol)),
    [slotConfigs, savedBySymbol]
  );

  const buildDefaultConfig = useCallback(() => {
    const bal = Math.max(1, parseFloat(sharedBalance) || 100);
    return buildDefaultSlotConfigFromLive({
      activeRobotId,
      strategyParams,
      executionSettings,
      isHunterEnabled,
      defaultBalance: bal,
    });
  }, [activeRobotId, strategyParams, executionSettings, isHunterEnabled, sharedBalance]);

  const handleToggleDownloadedMarket = useCallback(
    (item: { symbol: string; marketName: string }) => {
      if (existingSymbols.has(item.symbol)) {
        const found = slotConfigs.find((s) => s.symbol === item.symbol);
        if (found) removeSlot(found.id);
        return;
      }
      addSlots(
        [
          {
            symbol: item.symbol,
            marketName: item.marketName,
            config: buildDefaultConfig(),
            sourceLabel: 'Manual',
            autoStart: false,
          },
        ],
        { openDesk: false }
      );
    },
    [existingSymbols, slotConfigs, removeSlot, addSlots, buildDefaultConfig]
  );

  const handleAddAllDownloaded = useCallback(() => {
    const toAdd = availableDownloaded.filter((item) => !existingSymbols.has(item.symbol));
    if (toAdd.length === 0) return;
    const baseCfg = buildDefaultConfig();
    addSlots(
      toAdd.map((item) => ({
        symbol: item.symbol,
        marketName: item.marketName,
        config: { ...baseCfg },
        sourceLabel: 'Manual',
        autoStart: false,
      })),
      { openDesk: false }
    );
    setPickerOpen(false);
  }, [availableDownloaded, existingSymbols, buildDefaultConfig, addSlots]);

  const toggleExpanded = useCallback((slotId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(slotId)) next.delete(slotId);
      else next.add(slotId);
      return next;
    });
  }, []);

  const allExpanded = slotConfigs.length > 0 && slotConfigs.every((s) => expandedIds.has(s.id));

  const toggleAllExpanded = useCallback(() => {
    if (allExpanded) setExpandedIds(new Set());
    else setExpandedIds(new Set(slotConfigs.map((s) => s.id)));
  }, [allExpanded, slotConfigs]);

  const handleAnalyzeAll = useCallback(async () => {
    if (isRunning) {
      cancelRef.current = true;
      return;
    }

    if (runnableSlots.length === 0) {
      toast({
        title: 'No Downloaded Data',
        description: 'Add downloaded markets first to analyze.',
        variant: 'destructive',
      });
      return;
    }

    cancelRef.current = false;
    setIsRunning(true);
    setSummary(null);
    setProgress({
      processedTicks: 0,
      totalTicks: 1,
      percent: 1,
      tradesFound: 0,
      combinedPnl: 0,
    });

    const parsedBal = Math.max(1, parseFloat(sharedBalance) || 100);
    const parsedSl = Math.max(0, parseFloat(sharedStopLoss) || 0);
    const parsedTp = Math.max(0, parseFloat(sharedTakeProfit) || 0);

    try {
      const loaded = await Promise.all(
        runnableSlots.map(async (slot) => {
          const pack =
            backtestPack?.symbol === slot.symbol && backtestPack.tickCount >= 20
              ? backtestPack
              : await loadSymbolBacktestPackFromStore(slot.symbol);
          if (!pack || pack.tickCount < 20) return null;
          return { slot, pack } as { slot: MultiMarketSlotConfig; pack: BacktestTickPack };
        })
      );

      const validEntries = loaded.filter(
        (x): x is { slot: MultiMarketSlotConfig; pack: BacktestTickPack } => x !== null
      );

      if (validEntries.length === 0) {
        toast({
          title: 'Insufficient Ticks',
          description: 'Need at least 20 saved ticks per market.',
          variant: 'destructive',
        });
        return;
      }

      const res = await runPortfolioBacktestAsync({
        entries: validEntries,
        makePayoutRatioResolver: makeSymbolYieldResolver,
        sharedAccount: {
          initialBalance: parsedBal,
          stopLoss: parsedSl,
          takeProfit: parsedTp,
        },
        onProgress: (p) => setProgress(p),
        shouldCancel: () => cancelRef.current,
      });

      if (!res.cancelled) {
        setSummary(res);
      }
    } finally {
      setIsRunning(false);
      setProgress(null);
    }
  }, [
    isRunning,
    runnableSlots,
    backtestPack,
    sharedBalance,
    sharedStopLoss,
    sharedTakeProfit,
    makeSymbolYieldResolver,
    toast,
  ]);

  const handleDeployAllLive = useCallback(() => {
    if (slotConfigs.length === 0) return;
    startAllSlots();
    setIsDeskOpen(true);
    onCloseDialog?.();
    toast({
      title: `Deployed ${slotConfigs.length} Markets Live`,
      description: 'Live trading active.',
    });
  }, [slotConfigs.length, startAllSlots, setIsDeskOpen, onCloseDialog, toast]);

  const triggerPnlScan = () => {
    setIsScanningPnl(true);
    setScanTick((n) => n + 1);
    window.setTimeout(() => setIsScanningPnl(false), 350);
  };

  const sortedPerMarket = useMemo(() => {
    void scanTick;
    if (!summary) return [];
    return summary.perMarket.slice().sort((a, b) => b.netPnl - a.netPnl);
  }, [summary, scanTick]);

  return (
    <div className="space-y-3">
      {/* Shared Account + Action Bar */}
      <div className="rounded-xl border border-white/10 bg-background/80 p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-primary shrink-0" />
            <span className="text-xs font-bold text-foreground uppercase tracking-tight">
              Multi-Market Backtest
            </span>
            <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-code font-bold tabular-nums text-foreground">
              {slotConfigs.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setPickerOpen(true)}
              className="h-7 px-2.5 text-[11px] font-semibold border-primary/40 text-primary hover:bg-primary/10"
            >
              <Plus className="w-3.5 h-3.5 mr-1" />
              Add
            </Button>

            {availableDownloaded.length > 0 &&
              availableDownloaded.some((d) => !existingSymbols.has(d.symbol)) && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleAddAllDownloaded}
                  className="h-7 px-2.5 text-[11px] font-semibold border-white/15 hover:bg-white/5"
                >
                  Add All ({availableDownloaded.length})
                </Button>
              )}

            <Button
              type="button"
              size="sm"
              variant={isRunning ? 'destructive' : 'default'}
              disabled={!isRunning && runnableSlots.length === 0}
              onClick={handleAnalyzeAll}
              className="h-7 px-3 text-[11px] font-semibold whitespace-nowrap"
            >
              {isRunning ? (
                <>
                  <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                  Cancel ({progress?.percent ?? 0}%)
                </>
              ) : (
                <>
                  <Play className="w-3 h-3 mr-1" />
                  Analyze All ({runnableSlots.length})
                </>
              )}
            </Button>

            {slotConfigs.length > 0 && (
              <Button
                type="button"
                size="sm"
                onClick={handleDeployAllLive}
                className="h-7 px-3 text-[11px] font-semibold bg-emerald-500 text-black hover:bg-emerald-400 whitespace-nowrap"
              >
                <Rocket className="w-3 h-3 mr-1" />
                Deploy Live
              </Button>
            )}
          </div>
        </div>

        {/* Shared Account Survival Inputs */}
        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/10">
          <div className="space-y-1">
            <Label className="text-[10px] text-muted-foreground">Account Balance ($)</Label>
            <Input
              type="number"
              min={1}
              step={10}
              value={sharedBalance}
              onChange={(e) => setSharedBalance(e.target.value)}
              className="h-8 text-xs font-code bg-card border-white/10"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-[10px] text-red-400">Shared Stop Loss ($)</Label>
            <Input
              type="number"
              min={0}
              step={5}
              value={sharedStopLoss}
              onChange={(e) => setSharedStopLoss(e.target.value)}
              placeholder="0 = off"
              className="h-8 text-xs font-code bg-card border-white/10"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-[10px] text-green-400">Shared Take Profit ($)</Label>
            <Input
              type="number"
              min={0}
              step={5}
              value={sharedTakeProfit}
              onChange={(e) => setSharedTakeProfit(e.target.value)}
              placeholder="0 = off"
              className="h-8 text-xs font-code bg-card border-white/10"
            />
          </div>
        </div>

        {/* Progress Bar */}
        {isRunning && progress && (
          <div className="pt-2 border-t border-white/10 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-code tabular-nums">
              <span className="text-primary font-semibold flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin" />
                Analyzing {runnableSlots.length} markets...
              </span>
              <span className="text-muted-foreground">
                {progress.processedTicks.toLocaleString()} / {progress.totalTicks.toLocaleString()} ticks ·{' '}
                {progress.tradesFound} trades ·{' '}
                <span className={cn(progress.combinedPnl >= 0 ? 'text-green-400' : 'text-red-400')}>
                  {progress.combinedPnl >= 0 ? '+' : ''}${progress.combinedPnl.toFixed(2)}
                </span>
              </span>
            </div>
            <Progress value={progress.percent} className="h-1.5" />
          </div>
        )}
      </div>

      {/* Market Setups List (Minimize / Maximize with full manual strategy editor) */}
      {slotConfigs.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 bg-card/40 p-6 text-center space-y-2">
          <Layers className="w-6 h-6 text-primary/70 mx-auto" />
          <p className="text-xs text-muted-foreground">No markets added.</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setPickerOpen(true)}
              className="h-7 px-3 text-[11px] font-semibold border-primary/40 text-primary hover:bg-primary/10"
            >
              <Plus className="w-3 h-3 mr-1" />
              Add Downloaded Markets
            </Button>
            {onOpenScanner && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={onOpenScanner}
                className="h-7 px-3 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
              >
                Open Optimizer
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] px-0.5">
            <span className="font-semibold text-muted-foreground">
              Market Setups ({slotConfigs.length})
            </span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={toggleAllExpanded}
                className="h-6 px-2 text-[10px] font-semibold text-muted-foreground hover:text-foreground"
              >
                {allExpanded ? (
                  <>
                    <Minimize2 className="w-3 h-3 mr-1" />
                    Minimize All
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3 h-3 mr-1" />
                    Maximize All
                  </>
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={clearAllSlots}
                className="h-6 px-2 text-[10px] font-semibold text-red-400 hover:bg-red-500/10"
              >
                <Trash2 className="w-3 h-3 mr-1" />
                Clear
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            {slotConfigs.map((slot) => {
              const info = savedBySymbol.get(slot.symbol);
              const hasData = Boolean(info);
              const isExpanded = expandedIds.has(slot.id);
              return (
                <div
                  key={slot.id}
                  className={cn(
                    'rounded-lg border overflow-hidden bg-background/85',
                    hasData ? 'border-white/10' : 'border-amber-500/35'
                  )}
                >
                  {/* Compact Minimized Strip */}
                  <div className="px-2.5 py-2 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => toggleExpanded(slot.id)}
                      className="flex items-center gap-2 min-w-0 flex-1 text-left"
                      title={isExpanded ? 'Minimize settings' : 'Maximize to edit strategy'}
                    >
                      <span
                        className={cn(
                          'w-2 h-2 rounded-full shrink-0',
                          hasData ? 'bg-emerald-400' : 'bg-amber-400'
                        )}
                      />
                      <span className="text-xs font-bold text-foreground truncate">
                        {slot.marketName}
                      </span>
                      {hasData ? (
                        <span className="hidden sm:inline-flex px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-[9px] font-code text-emerald-300 shrink-0 tabular-nums">
                          {info!.tickCount.toLocaleString()}t
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[9px] font-code text-amber-300 shrink-0">
                          <AlertTriangle className="w-2.5 h-2.5" />
                          No data
                        </span>
                      )}
                      <span className="hidden md:inline text-[10px] font-code text-muted-foreground truncate">
                        {formatMultiMarketStrategySummary(slot.config)}
                      </span>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => toggleExpanded(slot.id)}
                        className="h-7 w-7 p-0 border-white/15"
                        title={isExpanded ? 'Minimize' : 'Maximize & Edit Settings'}
                        aria-label={isExpanded ? `Minimize ${slot.marketName}` : `Maximize ${slot.marketName}`}
                      >
                        {isExpanded ? (
                          <Minimize2 className="w-3.5 h-3.5" />
                        ) : (
                          <Maximize2 className="w-3.5 h-3.5" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => removeSlot(slot.id)}
                        className="h-7 w-7 p-0 text-muted-foreground hover:text-red-400 hover:bg-red-500/10"
                        title="Remove"
                      >
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>

                  {/* Maximized Full Manual Strategy Logic Editor */}
                  {isExpanded && (
                    <SlotSettingsEditor
                      config={slot.config}
                      hidePerSlotBalance
                      onPatch={(patch) => updateSlotConfig(slot.id, patch)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Results: Account Survival + Equity Curve + Consecutive Trade History with Profit by Volatility dropdown */}
      {summary && (
        <div className="space-y-3 pt-1">
          {/* Account Survival Banner */}
          <div
            className={cn(
              'rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2',
              summary.sharedAccountStatus === 'survived'
                ? 'border-emerald-500/40 bg-emerald-500/10'
                : summary.sharedAccountStatus === 'stopped_tp'
                ? 'border-green-500/45 bg-green-500/15'
                : 'border-red-500/45 bg-red-500/15'
            )}
          >
            <div className="flex items-center gap-2 min-w-0">
              {summary.sharedAccountStatus === 'survived' || summary.sharedAccountStatus === 'stopped_tp' ? (
                <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-red-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-black uppercase tracking-wide text-foreground">
                  {summary.sharedAccountStatus === 'survived'
                    ? 'Account Survived'
                    : summary.sharedAccountStatus === 'stopped_tp'
                    ? 'Shared Take Profit Hit'
                    : summary.sharedAccountStatus === 'blown'
                    ? 'Account Blown'
                    : 'Shared Stop Loss Hit'}
                </div>
                {summary.sharedStopReason && (
                  <div className="text-[10px] font-code text-muted-foreground truncate">
                    {summary.sharedStopReason}
                    {summary.sharedStopEpoch ? ` · ${formatTradeDateTime(summary.sharedStopEpoch)}` : ''}
                  </div>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-code tabular-nums">
              <span>
                Start: <span className="font-bold text-foreground">${summary.sharedInitialBalance.toFixed(2)}</span>
              </span>
              <span>
                Final:{' '}
                <span
                  className={cn(
                    'font-bold',
                    summary.sharedFinalBalance >= summary.sharedInitialBalance
                      ? 'text-green-400'
                      : 'text-red-400'
                  )}
                >
                  ${summary.sharedFinalBalance.toFixed(2)}
                </span>
              </span>
              <span>
                Lowest:{' '}
                <span className={cn('font-bold', summary.sharedLowestBalance <= 0 ? 'text-red-400' : 'text-amber-300')}>
                  ${summary.sharedLowestBalance.toFixed(2)}
                </span>
              </span>
            </div>
          </div>

          {/* Combined KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            <div className="rounded-lg border border-white/10 bg-background/80 px-2.5 py-2">
              <span className="text-[9px] uppercase text-muted-foreground block">Combined PnL</span>
              <span
                className={cn(
                  'text-sm font-code font-bold tabular-nums',
                  summary.combinedNetPnl >= 0 ? 'text-green-400' : 'text-red-400'
                )}
              >
                {summary.combinedNetPnl >= 0 ? '+' : ''}${summary.combinedNetPnl.toFixed(2)}
              </span>
            </div>
            <div className="rounded-lg border border-white/10 bg-background/80 px-2.5 py-2">
              <span className="text-[9px] uppercase text-muted-foreground block">Profitable Mkts</span>
              <span className="text-sm font-code font-bold tabular-nums text-emerald-400">
                {summary.profitableMarketsCount} / {summary.totalMarkets}
              </span>
            </div>
            <div className="rounded-lg border border-white/10 bg-background/80 px-2.5 py-2">
              <span className="text-[9px] uppercase text-muted-foreground block">Combined W/L</span>
              <span className="text-sm font-code font-bold tabular-nums text-foreground">
                <span className="text-green-400">{summary.combinedWins}</span>/
                <span className="text-red-400">{summary.combinedLosses}</span>{' '}
                <span className="text-[10px] text-muted-foreground">
                  ({summary.combinedWinRate.toFixed(1)}%)
                </span>
              </span>
            </div>
            <div className="rounded-lg border border-white/10 bg-background/80 px-2.5 py-2">
              <span className="text-[9px] uppercase text-muted-foreground block">Max Stake</span>
              <span className="text-sm font-code font-bold tabular-nums text-amber-400">
                ${summary.combinedMaxStake.toFixed(2)}
              </span>
            </div>
            <div className="rounded-lg border border-white/10 bg-background/80 px-2.5 py-2">
              <span className="text-[9px] uppercase text-muted-foreground block">Max Drawdown</span>
              <span className="text-sm font-code font-bold tabular-nums text-foreground">
                ${summary.combinedMaxDrawdown.toFixed(2)}
              </span>
            </div>
            <div className="rounded-lg border border-white/10 bg-background/80 px-2.5 py-2">
              <span className="text-[9px] uppercase text-muted-foreground block">Max Consec.</span>
              <span className="text-sm font-code font-bold tabular-nums text-red-400">
                {summary.combinedMaxConsecutiveLosses}
              </span>
            </div>
          </div>

          <EquityCurveSparkline
            points={summary.equityCurve}
            sharedTakeProfit={summary.sharedTakeProfit}
            sharedStopLoss={summary.sharedStopLoss}
          />

          {/* Single Unified Consecutive Trade History with Profit by Volatility Dropdown */}
          <div className="rounded-xl border border-white/10 bg-background/80 overflow-hidden">
            <div className="px-3 py-2 border-b border-white/10 bg-white/[0.03] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="w-3.5 h-3.5 text-primary shrink-0" />
                <span className="text-xs font-bold text-foreground">Trade History</span>
                <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-code font-bold tabular-nums text-foreground">
                  {summary.combinedTrades.length}
                </span>
                <span className="text-[10px] font-code text-muted-foreground">
                  {(summary.durationMs / 1000).toFixed(1)}s
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const next = !showPnlByMarket;
                    setShowPnlByMarket(next);
                    if (next) triggerPnlScan();
                  }}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[10px] font-bold transition-colors',
                    showPnlByMarket
                      ? 'border-primary/50 bg-primary/15 text-foreground'
                      : 'border-white/10 bg-white/[0.03] text-muted-foreground hover:text-foreground hover:bg-white/[0.06]'
                  )}
                >
                  <BarChart3 className="w-3 h-3 text-primary" />
                  Profit by Volatility ({summary.totalMarkets})
                  {showPnlByMarket ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </button>
                {showPnlByMarket && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={triggerPnlScan}
                    title="Refresh Volatility P&L"
                    className="h-6 w-6 p-0 text-muted-foreground hover:text-primary"
                  >
                    <RefreshCw className={cn('w-3 h-3', isScanningPnl && 'animate-spin')} />
                  </Button>
                )}
              </div>
            </div>

            {showPnlByMarket && (
              <div className="border-b border-white/10 bg-card/50 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="border-white/10 hover:bg-transparent h-7">
                      <TableHead className="text-[10px] h-7 px-2.5">Volatility</TableHead>
                      <TableHead className="text-[10px] h-7 px-2.5 text-right">W/L</TableHead>
                      <TableHead className="text-[10px] h-7 px-2.5 text-right">Win %</TableHead>
                      <TableHead className="text-[10px] h-7 px-2.5 text-right">Max Stake</TableHead>
                      <TableHead className="text-[10px] h-7 px-2.5 text-right">Max DD</TableHead>
                      <TableHead className="text-[10px] h-7 px-2.5 text-right">P&amp;L</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sortedPerMarket.map((pm) => (
                      <TableRow key={pm.slotId} className="border-white/5 h-8">
                        <TableCell className="text-[11px] font-semibold px-2.5 py-1 whitespace-nowrap">
                          {pm.marketName}{' '}
                          <span className="text-[9px] font-code text-muted-foreground">{pm.symbol}</span>
                        </TableCell>
                        <TableCell className="text-[11px] font-code text-right px-2.5 py-1 tabular-nums">
                          {pm.wins}/{pm.losses}
                        </TableCell>
                        <TableCell className="text-[11px] font-code text-right px-2.5 py-1 tabular-nums">
                          {pm.winRate.toFixed(1)}%
                        </TableCell>
                        <TableCell className="text-[11px] font-code text-right text-amber-400 px-2.5 py-1 tabular-nums">
                          ${pm.maxStake.toFixed(2)}
                        </TableCell>
                        <TableCell className="text-[11px] font-code text-right px-2.5 py-1 tabular-nums">
                          ${pm.maxDrawdown.toFixed(2)}
                        </TableCell>
                        <TableCell
                          className={cn(
                            'text-[11px] font-code font-bold text-right px-2.5 py-1 tabular-nums whitespace-nowrap',
                            pm.netPnl > 0 ? 'text-green-400' : pm.netPnl < 0 ? 'text-red-400' : 'text-foreground'
                          )}
                        >
                          {pm.netPnl >= 0 ? '+' : ''}${pm.netPnl.toFixed(2)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            <ScrollArea className="w-full max-h-[360px] overflow-y-auto">
              <Table>
                <TableHeader className="bg-background/95 sticky top-0 z-10 backdrop-blur-md border-b border-white/10">
                  <TableRow className="border-white/10 hover:bg-transparent h-8">
                    <TableHead className="text-[10px] font-bold uppercase px-2.5">Time</TableHead>
                    <TableHead className="text-[10px] font-bold uppercase px-2.5">Market</TableHead>
                    <TableHead className="text-[10px] font-bold uppercase px-2.5">Contract</TableHead>
                    <TableHead className="text-[10px] font-bold uppercase px-2.5 text-center">Digits</TableHead>
                    <TableHead className="text-[10px] font-bold uppercase px-2.5 text-right">Stake</TableHead>
                    <TableHead className="text-[10px] font-bold uppercase px-2.5 text-right">P/L</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {summary.combinedTrades.length === 0 ? (
                    <TableRow className="border-none hover:bg-transparent">
                      <TableCell colSpan={6} className="text-center py-8 text-xs text-muted-foreground">
                        No trades triggered.
                      </TableCell>
                    </TableRow>
                  ) : (
                    summary.combinedTrades.slice(0, 300).map((t) => (
                      <TableRow key={t.id} className="border-white/5 hover:bg-white/[0.03] h-9">
                        <TableCell
                          className="px-2.5 py-1 font-code text-[11px] text-muted-foreground tabular-nums whitespace-nowrap"
                          title={formatTradeDateTime(t.exitEpoch ?? t.entryEpoch)}
                        >
                          {formatTradeTime(t.timestamp, t.exitEpoch ?? t.entryEpoch)}
                        </TableCell>
                        <TableCell className="px-2.5 py-1 text-[11px] font-semibold text-foreground whitespace-nowrap">
                          {t.marketName}
                        </TableCell>
                        <TableCell className="px-2.5 py-1 text-[11px] whitespace-nowrap">
                          <span
                            className={cn(
                              'font-code font-bold',
                              t.type === 'even' || t.type === 'over'
                                ? 'text-green-400'
                                : t.type === 'match'
                                ? 'text-primary'
                                : 'text-red-400'
                            )}
                          >
                            {formatTradeType(t.type, t.barrier)}
                          </span>
                          {t.isVirtual && (
                            <span className="ml-1 px-1 py-0.5 rounded bg-orange-500/20 text-orange-300 text-[9px] font-bold">
                              V
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="px-2.5 py-1 text-center font-code text-[11px] text-muted-foreground tabular-nums whitespace-nowrap">
                          {t.entryDigit}
                          {t.exitDigit !== undefined ? ` → ${t.exitDigit}` : ''}
                        </TableCell>
                        <TableCell className="px-2.5 py-1 text-right font-code text-[11px] tabular-nums whitespace-nowrap">
                          ${t.stake.toFixed(2)}
                        </TableCell>
                        <TableCell className="px-2.5 py-1 text-right font-code text-[11px] font-bold tabular-nums whitespace-nowrap">
                          <span
                            className={cn(
                              t.status === 'won'
                                ? t.isVirtual
                                  ? 'text-green-400/50'
                                  : 'text-green-400'
                                : t.isVirtual
                                ? 'text-red-400/50'
                                : 'text-red-400'
                            )}
                          >
                            {t.profit > 0 ? '+' : ''}${t.profit.toFixed(2)}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </ScrollArea>
          </div>
        </div>
      )}

      {/* Add Downloaded Markets Popup */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="max-w-md max-h-[80vh] flex flex-col bg-card border-white/15 p-0 overflow-hidden">
          <DialogHeader className="px-4 py-3 border-b border-white/10">
            <DialogTitle className="text-sm font-bold flex items-center justify-between gap-2 pr-6">
              <span className="flex items-center gap-2">
                <Plus className="w-4 h-4 text-primary" />
                Add Downloaded Markets
              </span>
              <span className="text-[11px] font-code text-muted-foreground">
                {availableDownloaded.length} saved
              </span>
            </DialogTitle>
          </DialogHeader>

          <ScrollArea className="flex-1 overflow-y-auto px-4 py-3">
            {availableDownloaded.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                No downloaded market data found. Download market ticks first.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-1.5">
                {availableDownloaded.map((item) => {
                  const added = existingSymbols.has(item.symbol);
                  return (
                    <button
                      key={item.symbol}
                      type="button"
                      onClick={() => handleToggleDownloadedMarket(item)}
                      className={cn(
                        'flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left transition-colors',
                        added
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                          : 'border-white/10 bg-background/70 hover:bg-white/5 text-foreground'
                      )}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{item.marketName}</div>
                        <div className="text-[10px] font-code text-muted-foreground">
                          {item.symbol} · {item.tickCount.toLocaleString()} ticks
                        </div>
                      </div>
                      <span
                        className={cn(
                          'w-5 h-5 rounded-full flex items-center justify-center shrink-0 border',
                          added
                            ? 'bg-emerald-500 border-emerald-500 text-black'
                            : 'border-white/20 text-muted-foreground'
                        )}
                      >
                        {added ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </ScrollArea>

          <div className="px-4 py-2.5 border-t border-white/10 flex items-center justify-between gap-2 bg-background/50">
            {availableDownloaded.some((d) => !existingSymbols.has(d.symbol)) ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleAddAllDownloaded}
                className="h-8 px-3 text-xs font-semibold border-primary/40 text-primary hover:bg-primary/10"
              >
                Add All ({availableDownloaded.length})
              </Button>
            ) : (
              <span />
            )}
            <Button
              type="button"
              size="sm"
              onClick={() => setPickerOpen(false)}
              className="h-8 px-4 text-xs font-semibold"
            >
              Done
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
