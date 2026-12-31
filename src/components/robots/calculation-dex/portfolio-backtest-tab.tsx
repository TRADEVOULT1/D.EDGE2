"use client";

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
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
import { useToast } from '@/hooks/use-toast';
import { loadSymbolBacktestPackFromStore } from '@/lib/backtest-pack';
import { CombinedTradeHistory } from '@/components/dashboard/combined-trade-history';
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
  Layers,
  Loader2,
  Play,
  Rocket,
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

function EquityCurveSparkline({ points }: { points: Array<{ epoch: number; combinedPnl: number }> }) {
  if (points.length < 2) return null;
  const w = 640;
  const h = 92;
  const pad = 8;
  const vals = [0, ...points.map((p) => p.combinedPnl)];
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
        <span className="font-semibold text-foreground">Combined Equity Curve (Chronological)</span>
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
          stroke="rgba(255,255,255,0.18)"
          strokeDasharray="4 4"
          strokeWidth={1}
        />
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
  const { savedBacktestPackMetas, backtestPack } = useDeriv();
  const { slotConfigs, removeSlot, clearAllSlots, startAllSlots, setIsDeskOpen } = useMultiMarketLive();
  const { toast } = useToast();

  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState<MultiMarketBacktestProgress | null>(null);
  const [summary, setSummary] = useState<MultiMarketBacktestSummary | null>(null);
  const cancelRef = useRef(false);

  const savedMetaBySymbol = useMemo(() => {
    const map = new Map<string, (typeof savedBacktestPackMetas)[number]>();
    for (const m of savedBacktestPackMetas) map.set(m.symbol, m);
    return map;
  }, [savedBacktestPackMetas]);

  const runnableSlots = useMemo(
    () => slotConfigs.filter((s) => savedMetaBySymbol.has(s.symbol) || backtestPack?.symbol === s.symbol),
    [slotConfigs, savedMetaBySymbol, backtestPack?.symbol]
  );

  const handleRunPortfolioBacktest = useCallback(async () => {
    if (isRunning) {
      cancelRef.current = true;
      return;
    }

    if (runnableSlots.length === 0) {
      toast({
        title: 'No Saved Data for Queued Markets',
        description: 'Download tick data for your queued markets first (or apply setups from Strategy Optimizer).',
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
          title: 'Insufficient Saved Ticks',
          description: 'None of the queued markets have at least 20 saved ticks to backtest.',
          variant: 'destructive',
        });
        return;
      }

      const res = await runPortfolioBacktestAsync({
        entries: validEntries,
        makePayoutRatioResolver: makeSymbolYieldResolver,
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
  }, [isRunning, runnableSlots, backtestPack, makeSymbolYieldResolver, toast]);

  const handleLaunchLive = useCallback(
    (autoStart: boolean) => {
      if (slotConfigs.length === 0) return;
      if (autoStart) {
        startAllSlots();
      }
      setIsDeskOpen(true);
      onCloseDialog?.();
      toast({
        title: autoStart ? 'Multi-Live Started' : 'Opened Multi-Live Desk',
        description: `${slotConfigs.length} independent market slot${slotConfigs.length === 1 ? '' : 's'} ready on the live dashboard.`,
      });
    },
    [slotConfigs.length, startAllSlots, setIsDeskOpen, onCloseDialog, toast]
  );

  return (
    <div className="space-y-4">
      {/* Header Card */}
      <div className="rounded-xl border border-white/10 bg-background/80 p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
              <Layers className="w-4 h-4 text-primary shrink-0" />
              Multi-Market Portfolio Backtest
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
              Replay all queued markets <span className="text-foreground font-semibold">at the same time in true chronological order</span>. Each volatility runs its own independent setup and risk logic, while all trades merge into one combined history with per-market profit breakdown.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant={isRunning ? 'destructive' : 'default'}
              disabled={!isRunning && runnableSlots.length === 0}
              onClick={handleRunPortfolioBacktest}
              className="h-8 px-3.5 text-xs font-semibold whitespace-nowrap"
            >
              {isRunning ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  Cancel ({progress?.percent ?? 0}%)
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 mr-1.5" />
                  Run Portfolio Backtest ({runnableSlots.length})
                </>
              )}
            </Button>

            {slotConfigs.length > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => handleLaunchLive(false)}
                className="h-8 px-3 text-xs font-semibold border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 whitespace-nowrap"
              >
                <Rocket className="w-3.5 h-3.5 mr-1.5" />
                Open Multi-Live Desk ({slotConfigs.length})
              </Button>
            )}
          </div>
        </div>

        {/* Queued Market Setups */}
        {slotConfigs.length === 0 ? (
          <div className="rounded-lg border border-dashed border-white/15 bg-card/40 p-6 text-center space-y-2">
            <Layers className="w-7 h-7 text-primary/70 mx-auto" />
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              Queue multiple markets from <span className="text-foreground font-semibold">Strategy Optimizer</span> (click{' '}
              <span className="text-emerald-400 font-semibold">Apply All to Multi-Live</span>) or click{' '}
              <span className="text-primary font-semibold">+ Multi-Live</span> on any winning result card to test them together here.
            </p>
            {onOpenScanner && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onOpenScanner}
                className="h-7 px-3 text-[11px] font-semibold border-primary/40 text-primary hover:bg-primary/10"
              >
                Open Multi-Market Scanner
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-foreground">
                Queued Market Setups ({slotConfigs.length})
              </span>
              <button
                type="button"
                onClick={clearAllSlots}
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground hover:text-red-400"
              >
                <Trash2 className="w-3 h-3" />
                Clear All
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {slotConfigs.map((slot) => {
                const meta = savedMetaBySymbol.get(slot.symbol);
                const hasData = Boolean(meta) || backtestPack?.symbol === slot.symbol;
                const tickCount =
                  backtestPack?.symbol === slot.symbol
                    ? backtestPack.tickCount
                    : meta?.tickCount ?? 0;
                return (
                  <div
                    key={slot.id}
                    className={cn(
                      'rounded-lg border px-3 py-2 flex items-start justify-between gap-2',
                      hasData
                        ? 'border-white/10 bg-card/60'
                        : 'border-amber-500/30 bg-amber-500/5'
                    )}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-foreground truncate">
                          {slot.marketName}
                        </span>
                        <span className="text-[10px] font-code text-muted-foreground">
                          {slot.symbol}
                        </span>
                      </div>
                      <div className="text-[10px] font-code text-muted-foreground truncate">
                        {formatMultiMarketStrategySummary(slot.config)}
                      </div>
                      <div className="text-[10px] font-code">
                        {hasData ? (
                          <span className="text-emerald-400">
                            {tickCount.toLocaleString()} saved ticks ready
                          </span>
                        ) : (
                          <span className="text-amber-400 inline-flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" />
                            No saved pack
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeSlot(slot.id)}
                      className="p-1 rounded text-muted-foreground hover:text-red-400 hover:bg-red-500/10 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {isRunning && progress && (
          <div className="pt-2 border-t border-white/10 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-code tabular-nums">
              <span className="text-primary font-semibold flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Replaying {runnableSlots.length} markets chronologically...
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

      {/* Portfolio Results */}
      {summary && (
        <div className="space-y-4">
          {/* Combined KPI Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
              <span className="text-[10px] uppercase text-muted-foreground block">Combined PnL</span>
              <span
                className={cn(
                  'text-sm font-code font-bold tabular-nums',
                  summary.combinedNetPnl >= 0 ? 'text-green-400' : 'text-red-400'
                )}
              >
                {summary.combinedNetPnl >= 0 ? '+' : ''}${summary.combinedNetPnl.toFixed(2)}
              </span>
            </div>
            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
              <span className="text-[10px] uppercase text-muted-foreground block">Profitable Mkts</span>
              <span className="text-sm font-code font-bold tabular-nums text-emerald-400">
                {summary.profitableMarketsCount} / {summary.totalMarkets}
              </span>
            </div>
            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
              <span className="text-[10px] uppercase text-muted-foreground block">Combined W/L</span>
              <span className="text-sm font-code font-bold tabular-nums text-foreground">
                <span className="text-green-400">{summary.combinedWins}</span>/
                <span className="text-red-400">{summary.combinedLosses}</span>{' '}
                <span className="text-[10px] text-muted-foreground">
                  ({summary.combinedWinRate.toFixed(1)}%)
                </span>
              </span>
            </div>
            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
              <span className="text-[10px] uppercase text-muted-foreground block">Max Stake</span>
              <span className="text-sm font-code font-bold tabular-nums text-amber-400">
                ${summary.combinedMaxStake.toFixed(2)}
              </span>
            </div>
            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
              <span className="text-[10px] uppercase text-muted-foreground block">Max Drawdown</span>
              <span className="text-sm font-code font-bold tabular-nums text-foreground">
                ${summary.combinedMaxDrawdown.toFixed(2)}
              </span>
            </div>
            <div className="rounded-lg border border-white/10 bg-background/80 px-3 py-2">
              <span className="text-[10px] uppercase text-muted-foreground block">Max Consec.</span>
              <span className="text-sm font-code font-bold tabular-nums text-red-400">
                {summary.combinedMaxConsecutiveLosses}
              </span>
            </div>
          </div>

          <EquityCurveSparkline points={summary.equityCurve} />

          {/* Per-Market Summary Breakdown */}
          <div className="rounded-xl border border-white/10 bg-background/80 overflow-hidden">
            <div className="px-3.5 py-2 border-b border-white/10 bg-white/[0.03] flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                <BarChart3 className="w-3.5 h-3.5 text-primary" />
                Individual Market Breakdown ({summary.totalMarkets} markets · {(summary.durationMs / 1000).toFixed(1)}s)
              </span>
              <Button
                type="button"
                size="sm"
                onClick={() => handleLaunchLive(true)}
                className="h-7 px-3 text-[11px] font-semibold bg-emerald-500 text-black hover:bg-emerald-400"
              >
                <ShieldCheck className="w-3 h-3 mr-1" />
                Launch All {summary.totalMarkets} Live
              </Button>
            </div>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="border-white/10 hover:bg-transparent">
                    <TableHead className="text-[10px] h-8">Market</TableHead>
                    <TableHead className="text-[10px] h-8">Setup</TableHead>
                    <TableHead className="text-[10px] h-8 text-right">Net PnL</TableHead>
                    <TableHead className="text-[10px] h-8 text-right">W/L</TableHead>
                    <TableHead className="text-[10px] h-8 text-right">Win %</TableHead>
                    <TableHead className="text-[10px] h-8 text-right">Max Stake</TableHead>
                    <TableHead className="text-[10px] h-8 text-right">Max DD</TableHead>
                    <TableHead className="text-[10px] h-8 text-right">Resets</TableHead>
                    <TableHead className="text-[10px] h-8">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {summary.perMarket.map((pm) => (
                    <TableRow key={pm.slotId} className="border-white/5">
                      <TableCell className="text-[11px] py-1.5 font-medium whitespace-nowrap">
                        {pm.marketName}{' '}
                        <span className="text-[10px] font-code text-muted-foreground">{pm.symbol}</span>
                      </TableCell>
                      <TableCell className="text-[10px] font-code text-muted-foreground py-1.5 max-w-[260px] truncate">
                        {formatMultiMarketStrategySummary(pm.config)}
                      </TableCell>
                      <TableCell
                        className={cn(
                          'text-[11px] font-code font-bold text-right py-1.5 tabular-nums whitespace-nowrap',
                          pm.netPnl > 0 ? 'text-green-400' : pm.netPnl < 0 ? 'text-red-400' : 'text-foreground'
                        )}
                      >
                        {pm.netPnl >= 0 ? '+' : ''}${pm.netPnl.toFixed(2)}
                      </TableCell>
                      <TableCell className="text-[11px] font-code text-right py-1.5 tabular-nums whitespace-nowrap">
                        {pm.wins}/{pm.losses}
                      </TableCell>
                      <TableCell className="text-[11px] font-code text-right py-1.5 tabular-nums whitespace-nowrap">
                        {pm.winRate.toFixed(1)}%
                      </TableCell>
                      <TableCell className="text-[11px] font-code text-right text-amber-400 py-1.5 tabular-nums whitespace-nowrap">
                        ${pm.maxStake.toFixed(2)}
                      </TableCell>
                      <TableCell className="text-[11px] font-code text-right py-1.5 tabular-nums whitespace-nowrap">
                        ${pm.maxDrawdown.toFixed(2)}
                      </TableCell>
                      <TableCell className="text-[11px] font-code text-right py-1.5 tabular-nums whitespace-nowrap">
                        {pm.resetCount > 0 ? `${pm.resetCount}x` : '0'}
                      </TableCell>
                      <TableCell className="py-1.5 whitespace-nowrap">
                        <span
                          className={cn(
                            'px-1.5 py-0.5 rounded text-[10px] font-semibold',
                            pm.status === 'stopped_tp'
                              ? 'bg-green-500/15 text-green-300'
                              : pm.status === 'stopped_sl' || pm.status === 'stopped_max_mtg'
                              ? 'bg-red-500/15 text-red-300'
                              : 'bg-white/10 text-muted-foreground'
                          )}
                        >
                          {pm.status.replace('stopped_', '').toUpperCase()}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>

          {/* Full Combined Trade History with Per-Market Filter */}
          <CombinedTradeHistory
            trades={summary.combinedTrades}
            title="Portfolio Backtest Combined Trade History"
            maxHeightClass="max-h-[360px]"
          />
        </div>
      )}
    </div>
  );
}
