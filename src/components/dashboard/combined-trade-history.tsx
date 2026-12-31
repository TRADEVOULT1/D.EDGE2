"use client";

import React, { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  type MultiMarketCombinedTrade,
  computePortfolioStats,
} from '@/lib/multi-market-engine';
import { History, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';

interface CombinedTradeHistoryProps {
  trades: MultiMarketCombinedTrade[];
  title?: string;
  onClear?: () => void;
  maxHeightClass?: string;
  emptyText?: string;
  className?: string;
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

function formatTime(ts?: number, epoch?: number): string {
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

export function CombinedTradeHistory({
  trades,
  title = 'Combined Multi-Market Trade History',
  onClear,
  maxHeightClass = 'max-h-[320px]',
  emptyText = 'No trades yet. Start your market slots to begin recording trades.',
  className,
}: CombinedTradeHistoryProps) {
  const [selectedSymbol, setSelectedSymbol] = useState<string>('ALL');

  const allStats = useMemo(() => computePortfolioStats(trades, 'ALL'), [trades]);
  const activeStats = useMemo(
    () => (selectedSymbol === 'ALL' ? allStats : computePortfolioStats(trades, selectedSymbol)),
    [allStats, trades, selectedSymbol]
  );

  // If the filtered market disappears (e.g. cleared), fall back cleanly to ALL
  const effectiveFilter =
    selectedSymbol !== 'ALL' && !allStats.perMarket.some((m) => m.symbol === selectedSymbol)
      ? 'ALL'
      : selectedSymbol;

  const visibleTrades = useMemo(() => {
    const list =
      effectiveFilter === 'ALL'
        ? trades
        : trades.filter((t) => t.symbol === effectiveFilter);
    return list.slice(0, 250);
  }, [trades, effectiveFilter]);

  return (
    <div className={cn('rounded-xl border border-white/10 bg-background/80 overflow-hidden', className)}>
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-white/10 bg-white/[0.03] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-primary shrink-0" />
          <span className="text-xs font-bold text-foreground">{title}</span>
          <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-code font-bold tabular-nums text-foreground">
            {trades.length}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[11px] font-code tabular-nums text-muted-foreground">
            {effectiveFilter === 'ALL' ? 'Combined Net:' : `${effectiveFilter} Net:`}{' '}
            <span
              className={cn(
                'font-bold',
                activeStats.netPnl > 0
                  ? 'text-green-400'
                  : activeStats.netPnl < 0
                  ? 'text-red-400'
                  : 'text-foreground'
              )}
            >
              {activeStats.netPnl > 0 ? '+' : ''}${activeStats.netPnl.toFixed(2)}
            </span>
          </span>
          {onClear && trades.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClear}
              className="h-7 px-2 text-[10px] font-semibold text-muted-foreground hover:text-red-400"
            >
              <Trash2 className="w-3 h-3 mr-1" />
              Clear
            </Button>
          )}
        </div>
      </div>

      {/* Per-volatility profit filter chips */}
      {allStats.perMarket.length > 0 && (
        <div className="px-3 py-2 border-b border-white/10 bg-card/40 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedSymbol('ALL')}
            className={cn(
              'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-colors whitespace-nowrap',
              effectiveFilter === 'ALL'
                ? 'border-primary/50 bg-primary/15 text-foreground'
                : 'border-white/10 bg-background/60 text-muted-foreground hover:text-foreground hover:bg-white/5'
            )}
          >
            <span>All Markets ({allStats.perMarket.length})</span>
            <span
              className={cn(
                'font-code text-[10px] font-bold tabular-nums',
                allStats.netPnl > 0
                  ? 'text-green-400'
                  : allStats.netPnl < 0
                  ? 'text-red-400'
                  : 'text-muted-foreground'
              )}
            >
              {allStats.netPnl > 0 ? '+' : ''}${allStats.netPnl.toFixed(2)}
            </span>
          </button>

          {allStats.perMarket.map((m) => {
            const isSelected = effectiveFilter === m.symbol;
            return (
              <button
                key={m.symbol}
                type="button"
                onClick={() => setSelectedSymbol(m.symbol)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap',
                  isSelected
                    ? 'border-primary/50 bg-primary/15 text-foreground'
                    : 'border-white/10 bg-background/60 text-muted-foreground hover:text-foreground hover:bg-white/5'
                )}
                title={`${m.marketName} (${m.symbol}) · ${m.wins}W / ${m.losses}L (${m.winRate.toFixed(1)}%)`}
              >
                <span className="truncate max-w-[140px]">{m.marketName}</span>
                <span className="font-code text-[10px] opacity-70 tabular-nums">
                  {m.wins}/{m.losses}
                </span>
                <span
                  className={cn(
                    'font-code text-[10px] font-bold tabular-nums',
                    m.netPnl > 0
                      ? 'text-green-400'
                      : m.netPnl < 0
                      ? 'text-red-400'
                      : 'text-muted-foreground'
                  )}
                >
                  {m.netPnl > 0 ? '+' : ''}${m.netPnl.toFixed(2)}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Selected view KPI strip */}
      <div className="grid grid-cols-3 sm:grid-cols-6 divide-x divide-white/5 border-b border-white/10 bg-background/60">
        <div className="px-2.5 py-1.5 text-center">
          <span className="text-[9px] uppercase tracking-wider text-muted-foreground block">Won</span>
          <span className="text-xs font-code font-bold tabular-nums text-green-400">
            {activeStats.wins}
          </span>
        </div>
        <div className="px-2.5 py-1.5 text-center">
          <span className="text-[9px] uppercase tracking-wider text-muted-foreground block">Lost</span>
          <span className="text-xs font-code font-bold tabular-nums text-red-400">
            {activeStats.losses}
          </span>
        </div>
        <div className="px-2.5 py-1.5 text-center">
          <span className="text-[9px] uppercase tracking-wider text-muted-foreground block">Win Rate</span>
          <span className="text-xs font-code font-bold tabular-nums text-foreground">
            {activeStats.winRate.toFixed(1)}%
          </span>
        </div>
        <div className="px-2.5 py-1.5 text-center">
          <span className="text-[9px] uppercase tracking-wider text-muted-foreground block">Net PnL</span>
          <span
            className={cn(
              'text-xs font-code font-bold tabular-nums',
              activeStats.netPnl > 0
                ? 'text-green-400'
                : activeStats.netPnl < 0
                ? 'text-red-400'
                : 'text-muted-foreground'
            )}
          >
            {activeStats.netPnl > 0 ? '+' : ''}${activeStats.netPnl.toFixed(2)}
          </span>
        </div>
        <div className="px-2.5 py-1.5 text-center">
          <span className="text-[9px] uppercase tracking-wider text-muted-foreground block">Max Stake</span>
          <span className="text-xs font-code font-bold tabular-nums text-amber-400">
            ${activeStats.maxStake.toFixed(2)}
          </span>
        </div>
        <div className="px-2.5 py-1.5 text-center">
          <span className="text-[9px] uppercase tracking-wider text-muted-foreground block">Max Consec.</span>
          <span className="text-xs font-code font-bold tabular-nums text-red-400">
            {activeStats.maxConsecutiveLosses}
          </span>
        </div>
      </div>

      {/* Trade table */}
      <ScrollArea className={cn('w-full overflow-y-auto', maxHeightClass)}>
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
            {visibleTrades.length === 0 ? (
              <TableRow className="border-none hover:bg-transparent">
                <TableCell colSpan={6} className="text-center py-10 text-xs text-muted-foreground">
                  {emptyText}
                </TableCell>
              </TableRow>
            ) : (
              visibleTrades.map((t) => (
                <TableRow key={t.id} className="border-white/5 hover:bg-white/[0.03] h-9">
                  <TableCell className="px-2.5 py-1.5 font-code text-[11px] text-muted-foreground tabular-nums whitespace-nowrap">
                    {formatTime(t.timestamp, t.exitEpoch ?? t.entryEpoch)}
                  </TableCell>
                  <TableCell className="px-2.5 py-1.5 text-[11px] whitespace-nowrap">
                    <span className="font-semibold text-foreground">{t.marketName}</span>{' '}
                    <span className="text-[10px] font-code text-muted-foreground">{t.symbol}</span>
                  </TableCell>
                  <TableCell className="px-2.5 py-1.5 text-[11px] whitespace-nowrap">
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
                      <span className="ml-1.5 px-1 py-0.5 rounded bg-orange-500/20 text-orange-300 text-[9px] font-bold">
                        VIRT
                      </span>
                    )}
                    {t.isHunter && !t.isVirtual && (
                      <span className="ml-1.5 px-1 py-0.5 rounded bg-purple-500/20 text-purple-300 text-[9px] font-bold">
                        HUNT
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="px-2.5 py-1.5 text-center font-code text-[11px] text-muted-foreground tabular-nums whitespace-nowrap">
                    {t.entryDigit}
                    {t.exitDigit !== undefined ? ` → ${t.exitDigit}` : ' → …'}
                  </TableCell>
                  <TableCell className="px-2.5 py-1.5 text-right font-code text-[11px] text-foreground tabular-nums whitespace-nowrap">
                    ${t.stake.toFixed(2)}
                  </TableCell>
                  <TableCell className="px-2.5 py-1.5 text-right font-code text-[11px] font-bold tabular-nums whitespace-nowrap">
                    {t.status === 'open' ? (
                      <span className="text-primary animate-pulse">OPEN</span>
                    ) : (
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
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </ScrollArea>
    </div>
  );
}
