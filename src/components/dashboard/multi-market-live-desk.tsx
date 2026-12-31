"use client";

import React, { useCallback, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useDeriv } from '@/components/deriv-provider';
import { useMultiMarketLive } from '@/components/multi-market-live-provider';
import {
  SlotSettingsEditor,
  buildDefaultSlotConfigFromLive,
} from '@/components/dashboard/slot-settings-editor';
import { groupDerivedMarkets } from '@/lib/deriv-markets';
import type { MultiMarketSlotStatus } from '@/lib/multi-market-engine';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronUp,
  Layers,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';

function getStatusPill(status: MultiMarketSlotStatus): { label: string; dot: string; cls: string } {
  switch (status) {
    case 'running':
      return { label: 'LIVE', dot: 'bg-emerald-400 animate-pulse', cls: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15' };
    case 'warming':
      return { label: 'WAIT', dot: 'bg-amber-400 animate-pulse', cls: 'text-amber-300 border-amber-500/40 bg-amber-500/15' };
    case 'paused':
      return { label: 'PAUSED', dot: 'bg-zinc-400', cls: 'text-muted-foreground border-white/15 bg-white/5' };
    case 'stopped_tp':
      return { label: 'TP', dot: 'bg-green-400', cls: 'text-green-300 border-green-500/40 bg-green-500/15' };
    case 'stopped_sl':
      return { label: 'SL', dot: 'bg-red-400', cls: 'text-red-300 border-red-500/40 bg-red-500/15' };
    case 'stopped_max_mtg':
      return { label: 'MAX', dot: 'bg-red-400', cls: 'text-red-300 border-red-500/40 bg-red-500/15' };
    case 'stopped_hunter':
      return { label: 'HUNT', dot: 'bg-purple-400', cls: 'text-purple-300 border-purple-500/40 bg-purple-500/15' };
    case 'error':
      return { label: 'ERR', dot: 'bg-red-500', cls: 'text-red-300 border-red-500/50 bg-red-500/20' };
    default:
      return { label: 'IDLE', dot: 'bg-primary', cls: 'text-primary border-primary/30 bg-primary/10' };
  }
}


export function MultiMarketLiveDesk() {
  const {
    markets,
    activeRobotId,
    strategyParams,
    executionSettings,
    isHunterEnabled,
  } = useDeriv();

  const {
    slots,
    portfolioStats,
    runningCount,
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
    reconnectStream,
  } = useMultiMarketLive();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [marketSearch, setMarketSearch] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const existingSymbols = useMemo(
    () => new Set(slots.map((s) => s.symbol)),
    [slots]
  );

  const groupedMarkets = useMemo(() => {
    const q = marketSearch.trim().toLowerCase();
    const filtered = q
      ? markets.filter(
          (m) =>
            m.symbol.toLowerCase().includes(q) ||
            (m.display_name || '').toLowerCase().includes(q)
        )
      : markets;
    return groupDerivedMarkets(filtered);
  }, [markets, marketSearch]);

  const buildDefaultConfigFromLive = useCallback(
    () =>
      buildDefaultSlotConfigFromLive({
        activeRobotId,
        strategyParams,
        executionSettings,
        isHunterEnabled,
      }),
    [activeRobotId, strategyParams, executionSettings, isHunterEnabled]
  );

  const handleSelectMarket = useCallback(
    (symbol: string, displayName: string) => {
      if (existingSymbols.has(symbol)) {
        const found = slots.find((s) => s.symbol === symbol);
        if (found) removeSlot(found.id);
        return;
      }
      addSlots(
        [
          {
            symbol,
            marketName: displayName || symbol,
            config: buildDefaultConfigFromLive(),
            sourceLabel: 'Manual',
            autoStart: false,
          },
        ],
        { openDesk: true }
      );
    },
    [existingSymbols, slots, removeSlot, addSlots, buildDefaultConfigFromLive]
  );

  const toggleExpanded = useCallback((slotId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(slotId)) next.delete(slotId);
      else next.add(slotId);
      return next;
    });
  }, []);

  const allExpanded = slots.length > 0 && slots.every((s) => expandedIds.has(s.id));
  const toggleAllExpanded = () => {
    if (allExpanded) {
      setExpandedIds(new Set());
    } else {
      setExpandedIds(new Set(slots.map((s) => s.id)));
    }
  };

  return (
    <>
      <div className="rounded-xl border border-white/10 bg-card shadow-sm overflow-hidden">
        {/* Sleek Compact Header */}
        <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 bg-white/[0.03]">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setIsDeskOpen(!isDeskOpen)}
              className="flex items-center gap-2 min-w-0 text-left"
            >
              <Layers className="w-4 h-4 text-primary shrink-0" />
              <span className="text-xs font-black uppercase tracking-tight text-foreground whitespace-nowrap">
                Multi-Live
              </span>
              <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-code font-bold tabular-nums text-foreground">
                {slots.length}
              </span>
              {runningCount > 0 && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 text-[10px] font-code font-bold text-emerald-300">
                  <Activity className="w-3 h-3 animate-pulse" />
                  {runningCount}
                </span>
              )}
              {slots.length > 0 && (
                <span
                  className={cn(
                    'text-xs font-code font-bold tabular-nums whitespace-nowrap',
                    portfolioStats.netPnl > 0
                      ? 'text-green-400'
                      : portfolioStats.netPnl < 0
                      ? 'text-red-400'
                      : 'text-muted-foreground'
                  )}
                >
                  {portfolioStats.netPnl > 0 ? '+' : ''}${portfolioStats.netPnl.toFixed(2)}
                </span>
              )}
            </button>
            {slots.length > 0 && (
              <button
                type="button"
                onClick={reconnectStream}
                title={isWsConnected ? 'Live feed connected (click to refresh)' : 'Disconnected — click to reconnect'}
                className={cn(
                  'inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-code font-bold transition-colors shrink-0',
                  isWsConnected
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20'
                    : 'border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                )}
              >
                {isWsConnected ? (
                  <>
                    <Wifi className="w-3 h-3" />
                    <span className="hidden sm:inline">LIVE</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="w-3 h-3" />
                    <span className="hidden sm:inline">RETRY</span>
                  </>
                )}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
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

            {slots.length > 0 && (
              <>
                {runningCount < slots.length && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={startAllSlots}
                    className="h-7 px-2.5 text-[11px] font-semibold bg-emerald-500 text-black hover:bg-emerald-400"
                  >
                    <Play className="w-3 h-3 sm:mr-1" />
                    <span className="hidden sm:inline">Start All</span>
                  </Button>
                )}
                {runningCount > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={pauseAllSlots}
                    className="h-7 px-2.5 text-[11px] font-semibold"
                  >
                    <Pause className="w-3 h-3 sm:mr-1" />
                    <span className="hidden sm:inline">Pause All</span>
                  </Button>
                )}
              </>
            )}

            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setIsDeskOpen(!isDeskOpen)}
              className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
              aria-label={isDeskOpen ? 'Minimize Desk' : 'Expand Desk'}
            >
              {isDeskOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </Button>
          </div>
        </div>

        {/* Expanded Body */}
        {isDeskOpen && (
          <div className="p-3 border-t border-white/10 space-y-3">
            {slots.length === 0 ? (
              <div className="py-5 text-center space-y-2">
                <p className="text-xs text-muted-foreground">No markets added.</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setPickerOpen(true)}
                  className="h-7 px-3 text-[11px] font-semibold border-primary/40 text-primary hover:bg-primary/10"
                >
                  <Plus className="w-3.5 h-3.5 mr-1" />
                  Add Markets
                </Button>
              </div>
            ) : (
              <>
                {/* Compact Controls Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2 font-code tabular-nums text-muted-foreground">
                    <span>
                      W/L: <span className="text-green-400 font-bold">{portfolioStats.wins}</span>/
                      <span className="text-red-400 font-bold">{portfolioStats.losses}</span>
                    </span>
                    <span>·</span>
                    <span>
                      Max Stake: <span className="text-amber-400 font-bold">${portfolioStats.maxStake.toFixed(2)}</span>
                    </span>
                  </div>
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
                      onClick={resetAllSlots}
                      className="h-6 px-2 text-[10px] font-semibold text-muted-foreground hover:text-foreground"
                    >
                      <RotateCcw className="w-3 h-3 mr-1" />
                      Reset All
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

                {/* Independent Market Slot Rows (Minimized compact bars by default; Maximize opens full settings) */}
                <div className="space-y-2">
                  {slots.map((slot) => {
                    const pill = getStatusPill(slot.status);
                    const isLive = slot.status === 'running' || slot.status === 'warming';
                    const isExpanded = expandedIds.has(slot.id);
                    return (
                      <div
                        key={slot.id}
                        className={cn(
                          'rounded-lg border overflow-hidden transition-colors bg-background/85',
                          isLive
                            ? 'border-emerald-500/40'
                            : slot.status === 'stopped_tp'
                            ? 'border-green-500/35'
                            : slot.status === 'stopped_sl' || slot.status === 'error'
                            ? 'border-red-500/35'
                            : 'border-white/10'
                        )}
                      >
                        {/* Minimized Compact Strip */}
                        <div className="px-2.5 py-2 flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => toggleExpanded(slot.id)}
                            className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1 text-left"
                            title={isExpanded ? 'Minimize settings' : 'Maximize settings'}
                          >
                            <span
                              className={cn(
                                'w-2 h-2 rounded-full shrink-0',
                                !isWsConnected && isLive ? 'bg-amber-400 animate-pulse' : pill.dot
                              )}
                            />
                            <span className="text-xs font-bold text-foreground truncate">
                              {slot.marketName}
                            </span>
                            <span
                              className={cn(
                                'hidden sm:inline-flex px-1.5 py-0.5 rounded border text-[9px] font-code font-bold shrink-0 whitespace-nowrap',
                                !isWsConnected && isLive
                                  ? 'text-amber-300 border-amber-500/40 bg-amber-500/15'
                                  : slot.hasOpenTrade || slot.inFlight
                                  ? 'text-primary border-primary/40 bg-primary/15'
                                  : pill.cls
                              )}
                            >
                              {!isWsConnected && isLive
                                ? 'OFFLINE'
                                : slot.hasOpenTrade || slot.inFlight
                                ? 'OPEN'
                                : slot.status === 'warming'
                                ? `${Math.min(slot.warmupTicks, 20)}/20`
                                : pill.label}
                            </span>
                            {slot.isVirtualMode && isLive && (
                              <span className="px-1 py-0.5 rounded bg-orange-500/20 text-orange-300 text-[9px] font-bold shrink-0">
                                V
                              </span>
                            )}
                            {slot.status === 'running' && isWsConnected && !slot.hasOpenTrade && !slot.inFlight && (
                              <span className="hidden md:inline-flex items-center gap-1 text-[9px] font-code text-emerald-300/80 shrink-0 tabular-nums">
                                <span className="w-1 h-1 rounded-full bg-emerald-400 animate-ping" />
                                {slot.warmupTicks}t
                              </span>
                            )}
                          </button>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {/* Live Last 5 Streaming Digits */}
                            <div
                              className="flex items-center gap-0.5"
                              title={
                                slot.lastQuote !== null
                                  ? `Last quote: ${slot.lastQuote} (${slot.warmupTicks} ticks)`
                                  : 'Waiting for live ticks...'
                              }
                            >
                              {slot.recentDigits && slot.recentDigits.length > 0 ? (
                                slot.recentDigits.slice(-5).map((d, idx, arr) => {
                                  const isNewest = idx === arr.length - 1;
                                  const isEven = d % 2 === 0;
                                  return (
                                    <span
                                      key={`${slot.id}-${slot.lastEpoch ?? 0}-${idx}`}
                                      className={cn(
                                        'inline-flex items-center justify-center rounded font-code font-bold tabular-nums border transition-all',
                                        isNewest
                                          ? 'w-5 h-5 sm:w-6 sm:h-6 text-[11px] bg-primary/15 border-primary/50 text-foreground shadow-[0_0_8px_rgba(var(--primary),0.25)]'
                                          : 'hidden sm:inline-flex w-5 h-5 text-[10px] bg-white/[0.03] border-white/10',
                                        isNewest
                                          ? isEven
                                            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                                            : 'border-rose-500/50 bg-rose-500/15 text-rose-300'
                                          : isEven
                                          ? 'text-emerald-400/70'
                                          : 'text-rose-400/70'
                                      )}
                                    >
                                      {d}
                                    </span>
                                  );
                                })
                              ) : (
                                <span className="inline-flex items-center justify-center w-5 h-5 sm:w-6 sm:h-6 rounded bg-white/5 border border-white/10 font-code text-[10px] sm:text-[11px] font-bold text-muted-foreground tabular-nums">
                                  -
                                </span>
                              )}
                            </div>

                            <span
                              className={cn(
                                'font-code text-xs font-bold tabular-nums min-w-[52px] text-right',
                                slot.netPnl > 0
                                  ? 'text-green-400'
                                  : slot.netPnl < 0
                                  ? 'text-red-400'
                                  : 'text-muted-foreground'
                              )}
                            >
                              {slot.netPnl > 0 ? '+' : ''}${slot.netPnl.toFixed(2)}
                            </span>

                            {isLive ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                onClick={() => pauseSlot(slot.id)}
                                className="h-7 w-7 p-0"
                                title="Pause"
                              >
                                <Pause className="w-3.5 h-3.5" />
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => startSlot(slot.id)}
                                className="h-7 w-7 p-0 bg-emerald-500 text-black hover:bg-emerald-400"
                                title="Start"
                              >
                                <Play className="w-3.5 h-3.5" />
                              </Button>
                            )}

                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => toggleExpanded(slot.id)}
                              className="h-7 w-7 p-0 border-white/15"
                              title={isExpanded ? 'Minimize' : 'Maximize'}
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

                        {/* Maximized Full Settings Editor */}
                        {isExpanded && (
                          <SlotSettingsEditor
                            config={slot.config}
                            stats={{
                              wins: slot.wins,
                              losses: slot.losses,
                              currentStakeEstimate: slot.currentStakeEstimate,
                              maxStake: slot.maxStake,
                              maxConsecutiveLosses: slot.maxConsecutiveLosses,
                              resetCount: slot.resetCount,
                              lastQuote: slot.lastQuote,
                            }}
                            statusMessage={slot.statusMessage}
                            onPatch={(patch) => updateSlotConfig(slot.id, patch)}
                            onReset={() => resetSlot(slot.id)}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Add Market Popup Dialog */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="max-w-lg max-h-[82vh] flex flex-col bg-card border-white/15 p-0 overflow-hidden">
          <DialogHeader className="px-4 py-3 border-b border-white/10">
            <DialogTitle className="text-sm font-bold flex items-center justify-between gap-2 pr-6">
              <span className="flex items-center gap-2">
                <Plus className="w-4 h-4 text-primary" />
                Add Markets
              </span>
              <span className="text-[11px] font-code text-muted-foreground">
                {slots.length} added
              </span>
            </DialogTitle>
            <div className="relative mt-2">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                value={marketSearch}
                onChange={(e) => setMarketSearch(e.target.value)}
                placeholder="Search volatility, step, jump..."
                className="h-8 pl-8 text-xs bg-background border-white/10"
              />
            </div>
          </DialogHeader>

          <ScrollArea className="flex-1 overflow-y-auto px-4 py-3">
            <div className="space-y-4">
              {groupedMarkets.length === 0 ? (
                <div className="py-8 text-center text-xs text-muted-foreground">
                  No markets match &ldquo;{marketSearch}&rdquo;.
                </div>
              ) : (
                groupedMarkets.map((group) => (
                  <div key={group.key} className="space-y-1.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      {group.label}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {group.markets.map((m) => {
                        const added = existingSymbols.has(m.symbol);
                        return (
                          <button
                            key={m.symbol}
                            type="button"
                            onClick={() => handleSelectMarket(m.symbol, m.display_name || m.symbol)}
                            className={cn(
                              'flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left transition-colors',
                              added
                                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                                : 'border-white/10 bg-background/70 hover:bg-white/5 text-foreground'
                            )}
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold truncate">
                                {m.display_name || m.symbol}
                              </div>
                              <div className="text-[10px] font-code text-muted-foreground">
                                {m.symbol}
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
                  </div>
                ))
              )}
            </div>
          </ScrollArea>

          <div className="px-4 py-2.5 border-t border-white/10 flex justify-end bg-background/50">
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
    </>
  );
}
