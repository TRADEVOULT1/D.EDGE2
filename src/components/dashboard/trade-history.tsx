
"use client";

import React, { useEffect, useMemo, useState } from 'react';
import { useDeriv } from '@/components/deriv-provider';
import { useMultiMarketLive } from '@/components/multi-market-live-provider';
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { 
  BarChart3,
  ChevronDown,
  ChevronUp,
  History, 
  RefreshCw,
  Timer,
  Trash2
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface TradeHistoryProps {
  className?: string;
}

export function TradeHistory({ className }: TradeHistoryProps) {
  const { history, clearHistory, tradeTimer, isTradingActive, markets } = useDeriv();
  const { combinedTrades, clearCombinedTrades, runningCount, multiTradeTimer } = useMultiMarketLive();
  const [now, setNow] = useState<number>(() => Date.now());
  const [showPnlByMarket, setShowPnlByMarket] = useState(false);
  const [isScanningPnl, setIsScanningPnl] = useState(false);
  const [scanTick, setScanTick] = useState(0);

  const isAnyTradingActive = isTradingActive || runningCount > 0;
  const isAnyTimerRunning = tradeTimer.startedAt !== null || multiTradeTimer.startedAt !== null;

  useEffect(() => {
    if (!isAnyTimerRunning) return;
    setNow(Date.now());
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 500);
    return () => clearInterval(interval);
  }, [isAnyTimerRunning]);

  const singleElapsedMs =
    tradeTimer.accumulatedMs + (tradeTimer.startedAt !== null ? Math.max(0, now - tradeTimer.startedAt) : 0);
  const multiElapsedMs =
    multiTradeTimer.accumulatedMs +
    (multiTradeTimer.startedAt !== null ? Math.max(0, now - multiTradeTimer.startedAt) : 0);
  const elapsedMs = Math.max(singleElapsedMs, multiElapsedMs);

  const formatDuration = (ms: number) => {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const hms = [hours, minutes, seconds].map((n) => String(n).padStart(2, '0')).join(':');
    if (days > 0) {
      return `${days} ${days === 1 ? 'day' : 'days'} ${hms}`;
    }
    return hms;
  };

  // Merge single-market Audit Stream with Multi-Market live trades into one unified chronological history
  const unifiedHistory = useMemo(() => {
    const singleItems = (history || []).filter(Boolean);
    if (!combinedTrades || combinedTrades.length === 0) return singleItems;
    const mappedMulti = combinedTrades.map((mt) => ({
      id: `mm-${mt.id}`,
      symbol: mt.symbol,
      type: mt.type,
      contract_type: `DIGIT${mt.type.toUpperCase()}`,
      entry_tick: mt.entryDigit,
      exit_tick: mt.exitDigit,
      profit: mt.profit,
      stake: mt.stake,
      status: mt.status,
      timestamp: mt.timestamp,
      entry_epoch: mt.entryEpoch,
      barrier: mt.barrier,
      martingale_level: mt.martingaleLevel,
      is_virtual_trade: mt.isVirtual,
      contract_id: mt.contractId,
      payoutRatioUsed: mt.payoutRatioUsed,
    }));
    return [...mappedMulti, ...singleItems].sort((a, b) => {
      const ta = (a.timestamp || a.entry_epoch * 1000 || 0);
      const tb = (b.timestamp || b.entry_epoch * 1000 || 0);
      return tb - ta;
    });
  }, [history, combinedTrades]);

  const marketNameBySymbol = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of markets || []) {
      map.set(m.symbol, m.display_name || m.symbol);
    }
    for (const mt of combinedTrades || []) {
      if (mt.symbol && mt.marketName && !map.has(mt.symbol)) {
        map.set(mt.symbol, mt.marketName);
      }
    }
    return map;
  }, [markets, combinedTrades]);

  const marketSummaries = useMemo(() => {
    // Re-evaluates cleanly whenever unifiedHistory changes or user clicks refresh/scan
    void scanTick;
    const map = new Map<
      string,
      { symbol: string; name: string; net: number; wins: number; losses: number; count: number }
    >();
    for (const t of unifiedHistory) {
      if (!t || t.is_virtual_trade || t.status === 'nil') continue;
      if (!t.symbol) continue;
      const existing = map.get(t.symbol) || {
        symbol: t.symbol,
        name: marketNameBySymbol.get(t.symbol) || t.symbol,
        net: 0,
        wins: 0,
        losses: 0,
        count: 0,
      };
      if (t.status === 'won') {
        existing.net += Number(t.profit) || 0;
        existing.wins += 1;
        existing.count += 1;
      } else if (t.status === 'lost') {
        existing.net += Number(t.profit) || 0;
        existing.losses += 1;
        existing.count += 1;
      }
      map.set(t.symbol, existing);
    }
    return Array.from(map.values()).sort((a, b) => b.net - a.net);
  }, [unifiedHistory, marketNameBySymbol, scanTick]);

  const triggerPnlScan = () => {
    setIsScanningPnl(true);
    setScanTick((n) => n + 1);
    window.setTimeout(() => setIsScanningPnl(false), 350);
  };

  const handleTogglePnlDropdown = () => {
    const next = !showPnlByMarket;
    setShowPnlByMarket(next);
    if (next) {
      triggerPnlScan();
    }
  };

  const handleClearAll = () => {
    clearHistory();
    if (combinedTrades.length > 0 || multiElapsedMs > 0) {
      clearCombinedTrades();
    }
    setShowPnlByMarket(false);
  };

  const realHistory = unifiedHistory.filter(t => t && !t.is_virtual_trade && t.status !== 'nil');
  const wins = realHistory.filter(t => t.status === 'won').length;
  const losses = realHistory.filter(t => t.status === 'lost').length;
  
  const netProfit = Number(realHistory.reduce((acc, t) => acc + (Number(t.profit) || 0), 0));

  const maxStake = realHistory.reduce((max, t) => {
    const stakeVal = Number(t.stake) || 0;
    return stakeVal > max ? stakeVal : max;
  }, 0);

  let currentLossStreak = 0;
  let currentStreakLossAmount = 0;
  let maxConsecutiveLosses = 0;
  let maxConsecutiveLossAmount = 0;
  for (let i = realHistory.length - 1; i >= 0; i--) {
    const t = realHistory[i];
    if (t.status === 'lost') {
      const lossVal =
        t.profit !== undefined
          ? Math.abs(Math.min(0, Number(t.profit))) || Math.abs(Number(t.stake) || 0)
          : Math.abs(Number(t.stake) || 0);
      currentLossStreak += 1;
      currentStreakLossAmount += lossVal;
      if (currentLossStreak > maxConsecutiveLosses) {
        maxConsecutiveLosses = currentLossStreak;
        maxConsecutiveLossAmount = currentStreakLossAmount;
      } else if (currentLossStreak === maxConsecutiveLosses) {
        maxConsecutiveLossAmount = Math.max(maxConsecutiveLossAmount, currentStreakLossAmount);
      }
    } else if (t.status === 'won') {
      currentLossStreak = 0;
      currentStreakLossAmount = 0;
    }
  }

  const formatContractType = (type: string) => {
    if (!type) return 'STRK';
    const clean = String(type).toUpperCase()
      .replace('DIGIT', '')
      .replace('MATCH', '')
      .replace('DIFF', '');
    
    if (clean.includes('EVEN')) return 'EVEN';
    if (clean.includes('ODD')) return 'ODD';
    if (clean.includes('OVER')) return 'OVER';
    if (clean.includes('UNDER')) return 'UNDER';
    
    return clean;
  };

  const formatMarket = (symbol: string) => {
    if (!symbol) return '-';
    const oneSecMatch = symbol.match(/^1HZ(\d+)V$/i);
    if (oneSecMatch) return `${oneSecMatch[1]}(1s)`;
    return symbol.replace('R_', '').replace('VOL', '').trim();
  };

  const resolveTradeMs = (timestamp?: number, entryEpoch?: number): number | null => {
    const raw =
      Number.isFinite(timestamp) && (timestamp as number) > 0
        ? Number(timestamp)
        : Number.isFinite(entryEpoch) && (entryEpoch as number) > 0
          ? Number(entryEpoch)
          : 0;
    if (raw <= 0) return null;
    return raw < 1e12 ? raw * 1000 : raw;
  };

  const formatTradeTime = (timestamp?: number, entryEpoch?: number): string => {
    const ms = resolveTradeMs(timestamp, entryEpoch);
    if (ms === null) return '--:--:--';
    const d = new Date(ms);
    return [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
  };

  const formatFullTradeTimestamp = (timestamp?: number, entryEpoch?: number): string | undefined => {
    const ms = resolveTradeMs(timestamp, entryEpoch);
    if (ms === null) return undefined;
    return new Date(ms).toLocaleString();
  };

  return (
    <div className={cn("bg-card border border-white/5 rounded-xl overflow-hidden shadow-sm h-full flex flex-col", className)}>
      <div className="px-3 py-2 border-b border-white/5 flex items-center justify-between bg-white/5">
        <h3 className="font-bold flex items-center gap-1.5 text-[9px] text-primary uppercase tracking-tight">
          <History className="w-3 h-3" />
          Audit Stream
        </h3>
        <div className="flex items-center gap-2">
          <Badge variant="secondary" className="text-[7px] font-black uppercase tracking-tighter bg-white/10 text-foreground px-1 h-4">
            {unifiedHistory.length}
          </Badge>
          <Button 
            variant="ghost" 
            size="sm" 
            onClick={handleClearAll}
            aria-label="Clear Trade History"
            title="Clear Trade History"
            className="h-5 px-1 text-[7px] font-black uppercase tracking-widest text-muted-foreground hover:text-red-500 transition-colors"
          >
            <Trash2 className="w-2 h-2 mr-1" />
            Clear
          </Button>
        </div>
      </div>

      {/* Profit by Volatility Dropdown Toggle */}
      <div className="px-2.5 py-1.5 border-b border-white/5 bg-background/40">
        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={handleTogglePnlDropdown}
            className={cn(
              'flex-1 flex items-center justify-between gap-1.5 px-2 py-1 rounded-md border text-[9px] font-bold transition-colors',
              showPnlByMarket
                ? 'border-primary/50 bg-primary/15 text-foreground'
                : 'border-white/10 bg-white/[0.03] text-muted-foreground hover:text-foreground hover:bg-white/[0.06]'
            )}
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <BarChart3 className="w-3 h-3 text-primary shrink-0" />
              <span>Profit by Volatility</span>
              {marketSummaries.length > 0 && (
                <span className="px-1 py-0.5 rounded bg-white/10 text-[8px] font-code tabular-nums text-foreground">
                  {marketSummaries.length}
                </span>
              )}
            </span>
            {showPnlByMarket ? (
              <ChevronUp className="w-3 h-3 shrink-0" />
            ) : (
              <ChevronDown className="w-3 h-3 shrink-0" />
            )}
          </button>
          {showPnlByMarket && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={triggerPnlScan}
              title="Refresh & Scan Volatility P&L"
              aria-label="Refresh Volatility P&L"
              className="h-6 w-6 p-0 text-muted-foreground hover:text-primary shrink-0"
            >
              <RefreshCw className={cn('w-3 h-3', isScanningPnl && 'animate-spin')} />
            </Button>
          )}
        </div>

        {showPnlByMarket && (
          <div className="mt-2 rounded-lg border border-white/10 bg-background/80 divide-y divide-white/5 overflow-hidden">
            {marketSummaries.length === 0 ? (
              <div className="px-2.5 py-3 text-center text-[9px] text-muted-foreground">
                No settled real trades yet.
              </div>
            ) : (
              marketSummaries.map((m) => {
                const winRate = m.count > 0 ? (m.wins / m.count) * 100 : 0;
                return (
                  <div
                    key={m.symbol}
                    className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[10px]"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-foreground truncate leading-tight">
                        {m.name}
                      </div>
                      <div className="text-[8px] font-code text-muted-foreground tabular-nums">
                        {m.wins}W / {m.losses}L · {winRate.toFixed(0)}%
                      </div>
                    </div>
                    <span
                      className={cn(
                        'font-code text-[11px] font-black tabular-nums whitespace-nowrap shrink-0',
                        m.net > 0
                          ? 'text-green-400'
                          : m.net < 0
                          ? 'text-red-400'
                          : 'text-muted-foreground'
                      )}
                    >
                      {m.net > 0 ? '+' : ''}${m.net.toFixed(2)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 divide-x divide-white/5 border-b border-white/5 bg-background/50">
        <div className="p-1 flex flex-col items-center justify-center">
          <span className="text-[6px] font-black uppercase text-green-500 tracking-tighter leading-none mb-0.5">Won</span>
          <span className="text-[10px] font-black text-green-500">{wins}</span>
        </div>
        <div className="p-1 flex flex-col items-center justify-center">
          <span className="text-[6px] font-black uppercase text-red-500 tracking-tighter leading-none mb-0.5">Lost</span>
          <span className="text-[10px] font-black text-red-500">{losses}</span>
        </div>
        <div className="p-1 flex flex-col items-center justify-center bg-white/5">
          <span className="text-[6px] font-black uppercase text-primary tracking-tighter leading-none mb-0.5">Net</span>
          <span className={cn(
            "text-[10px] font-black tabular-nums",
            netProfit > 0 ? "text-green-500" : netProfit < 0 ? "text-red-500" : "text-muted-foreground"
          )}>
            {netProfit > 0 ? '+' : ''}{Number(netProfit).toFixed(2)}
          </span>
        </div>
      </div>

      <div className="px-3 py-1.5 border-b border-white/5 flex items-center justify-between bg-white/[0.03]">
        <div className="flex items-center gap-1.5">
          <Timer className={cn("w-3 h-3", isAnyTradingActive ? "text-green-400" : "text-muted-foreground")} />
          <span className="text-[7px] font-black uppercase tracking-wider text-muted-foreground">
            Trade Timer
          </span>
          {isAnyTradingActive && (
            <span className="w-1.5 h-1.5 rounded-full bg-green-400 animate-pulse" />
          )}
        </div>
        <span
          className={cn(
            "text-[11px] font-code font-black tabular-nums tracking-wider",
            isAnyTradingActive ? "text-green-400" : elapsedMs > 0 ? "text-foreground" : "text-muted-foreground"
          )}
        >
          {formatDuration(elapsedMs)}
        </span>
      </div>

      {realHistory.length > 0 && (
        <div className="grid grid-cols-3 divide-x divide-white/5 border-b border-white/5 bg-white/[0.02]">
          <div className="px-1.5 py-1.5 flex flex-col items-center justify-center text-center">
            <span className="text-[6px] font-black uppercase text-amber-400 tracking-tighter leading-none mb-0.5">Max Stake</span>
            <span className="text-[10px] font-code font-black tabular-nums text-foreground">
              {maxStake.toFixed(2)}
            </span>
          </div>
          <div className="px-1.5 py-1.5 flex flex-col items-center justify-center text-center">
            <span className="text-[6px] font-black uppercase text-red-400 tracking-tighter leading-none mb-0.5">Max Consec. Loss</span>
            <span className="text-[10px] font-code font-black tabular-nums text-red-400">
              {maxConsecutiveLosses}
            </span>
          </div>
          <div className="px-1.5 py-1.5 flex flex-col items-center justify-center text-center">
            <span className="text-[6px] font-black uppercase text-red-400 tracking-tighter leading-none mb-0.5">Consec. Loss Amt</span>
            <span className="text-[10px] font-code font-black tabular-nums text-red-400">
              {maxConsecutiveLossAmount > 0 ? `-${maxConsecutiveLossAmount.toFixed(2)}` : '0.00'}
            </span>
          </div>
        </div>
      )}

      <ScrollArea className="flex-1 w-full overflow-hidden">
        <Table className="w-full table-fixed">
          <TableHeader className="bg-background/90 sticky top-0 z-10 backdrop-blur-md border-b border-white/5">
            <TableRow className="hover:bg-transparent border-white/5 h-7">
              <TableHead className="text-[8px] font-black uppercase tracking-tighter h-7 text-muted-foreground px-1 w-[22%]">Time</TableHead>
              <TableHead className="text-[8px] font-black uppercase tracking-tighter h-7 text-muted-foreground px-1 w-[14%]">Mkt</TableHead>
              <TableHead className="text-[8px] font-black uppercase tracking-tighter h-7 text-muted-foreground px-1 w-[20%]">Type</TableHead>
              <TableHead className="text-[8px] font-black uppercase tracking-tighter h-7 text-muted-foreground px-1 w-[19%] text-center">Stake</TableHead>
              <TableHead className="text-[8px] font-black uppercase tracking-tighter text-right h-7 text-muted-foreground px-1 w-[25%]">P/L</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {unifiedHistory.length === 0 ? (
              <TableRow className="border-none">
                <TableCell colSpan={5} className="text-center py-16 text-muted-foreground text-[8px] font-black uppercase italic opacity-40">
                  Awaiting...
                </TableCell>
              </TableRow>
            ) : (
              unifiedHistory.map((trade) => (
                <TableRow key={trade.id} className="hover:bg-white/5 transition-colors border-white/5 last:border-0 h-9">
                  <TableCell className="py-1 px-1">
                    <span
                      className="font-code text-[8px] sm:text-[9px] font-semibold text-muted-foreground tabular-nums whitespace-nowrap leading-none"
                      title={formatFullTradeTimestamp(trade.timestamp, trade.entry_epoch)}
                    >
                      {formatTradeTime(trade.timestamp, trade.entry_epoch)}
                    </span>
                  </TableCell>
                  <TableCell className="py-1 px-1">
                    <span className="font-black text-[9px] uppercase text-foreground leading-none">
                      {formatMarket(trade.symbol)}
                    </span>
                  </TableCell>
                  <TableCell className="py-1 px-1">
                    <div className="flex flex-col">
                      <span className={cn(
                        "text-[9px] font-black uppercase leading-none",
                        trade.type.match(/even|over/) ? "text-green-500/90" : "text-red-500/90"
                      )}>
                        {formatContractType(trade.type)}
                      </span>
                      {trade.is_virtual_trade && (
                        <span className="text-[5px] font-black bg-orange-500/20 text-orange-400 px-0.5 rounded w-fit mt-0.5">VIRT</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="py-1 px-1 text-center">
                    <span className="font-code text-[9px] font-bold text-foreground tabular-nums">
                      {Number(trade.stake).toFixed(2)}
                    </span>
                  </TableCell>
                  <TableCell className="text-right py-1 px-1">
                    {trade.status === 'nil' || trade.status === 'open' ? (
                       <div className="flex items-center justify-end gap-1">
                          <div className="w-1 h-1 rounded-full bg-primary animate-pulse" />
                          <span className="text-[7px] font-black text-primary uppercase">OPN</span>
                       </div>
                    ) : (
                      <span className={cn(
                        "font-code text-[10px] font-black tabular-nums",
                        trade.status === 'won' ? (trade.is_virtual_trade ? "text-green-500/40" : "text-green-500") : 
                        trade.status === 'lost' ? (trade.is_virtual_trade ? "text-red-500/40" : "text-red-500") : 
                        'text-muted-foreground'
                      )}>
                        {trade.profit !== undefined ? (Number(trade.profit) > 0 ? '+' : '') + Number(trade.profit).toFixed(2) : '0.00'}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </ScrollArea>
      <div className="p-1 bg-white/5 border-t border-white/5 flex justify-center items-center text-[7px] font-black text-primary/60 uppercase tracking-[0.2em]">
         Parity Secured
      </div>
    </div>
  );
}
