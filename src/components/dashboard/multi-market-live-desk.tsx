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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useDeriv } from '@/components/deriv-provider';
import { useMultiMarketLive } from '@/components/multi-market-live-provider';
import { groupDerivedMarkets } from '@/lib/deriv-markets';
import {
  BACKTEST_STRATEGIES,
  type BacktestConfig,
  type BacktestRecoveryMode,
  type BacktestStrategyId,
} from '@/lib/backtest-engine';
import type { MultiMarketSlotSnapshot, MultiMarketSlotStatus } from '@/lib/multi-market-engine';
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

interface SlotEditorProps {
  slot: MultiMarketSlotSnapshot;
  onPatch: (patch: Partial<BacktestConfig>) => void;
  onReset: () => void;
}

function SlotSettingsEditor({ slot, onPatch, onReset }: SlotEditorProps) {
  const c = slot.config;
  const numVal = (raw: string, fallback: number, min = 0) => {
    const parsed = parseFloat(raw);
    return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
  };
  const intVal = (raw: string, fallback: number, min = 0) => {
    const parsed = parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
  };

  return (
    <div className="px-3 pb-3 pt-2.5 border-t border-white/10 bg-card/50 space-y-2.5">
      {/* Compact Stats Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-code tabular-nums text-muted-foreground pb-2 border-b border-white/5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            W/L: <span className="text-green-400 font-bold">{slot.wins}</span>/
            <span className="text-red-400 font-bold">{slot.losses}</span>
          </span>
          <span>
            Next: <span className="text-amber-400 font-bold">${slot.currentStakeEstimate.toFixed(2)}</span>
          </span>
          <span>
            Max Stake: <span className="text-foreground font-bold">${slot.maxStake.toFixed(2)}</span>
          </span>
          <span>
            Max C.: <span className="text-red-400 font-bold">{slot.maxConsecutiveLosses}</span>
          </span>
          <span>
            Resets: <span className="text-foreground font-bold">{slot.resetCount}</span>
          </span>
          <span>
            Tick: <span className="text-foreground">{slot.lastQuote ?? '—'}</span>
          </span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={onReset}
          className="h-6 px-2 text-[10px] text-muted-foreground hover:text-foreground"
        >
          <RotateCcw className="w-3 h-3 mr-1" />
          Reset
        </Button>
      </div>

      {/* Strategy & Base Risk */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
        <div className="col-span-2 space-y-1">
          <Label className="text-[10px] text-muted-foreground">Strategy</Label>
          <Select
            value={c.strategy}
            onValueChange={(v) => onPatch({ strategy: v as BacktestStrategyId })}
          >
            <SelectTrigger className="h-8 text-[11px] bg-background border-white/10">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BACKTEST_STRATEGIES.map((s) => (
                <SelectItem key={s.id} value={s.id} className="text-xs">
                  {s.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label className="text-[10px] text-muted-foreground">Stake ($)</Label>
          <Input
            type="number"
            min={0.35}
            step={0.1}
            value={c.stake}
            onChange={(e) => onPatch({ stake: numVal(e.target.value, 0.35, 0.35) })}
            className="h-8 text-[11px] font-code bg-background border-white/10"
          />
        </div>

        <div className="space-y-1">
          <Label className="text-[10px] text-muted-foreground">TP ($)</Label>
          <Input
            type="number"
            min={0}
            step={1}
            value={c.takeProfit}
            onChange={(e) => onPatch({ takeProfit: numVal(e.target.value, 0, 0) })}
            className="h-8 text-[11px] font-code bg-background border-white/10"
          />
        </div>

        <div className="space-y-1">
          <Label className="text-[10px] text-muted-foreground">SL ($)</Label>
          <Input
            type="number"
            min={0}
            step={1}
            value={c.stopLoss}
            onChange={(e) => onPatch({ stopLoss: numVal(e.target.value, 0, 0) })}
            className="h-8 text-[11px] font-code bg-background border-white/10"
          />
        </div>

        <div className="space-y-1">
          <Label className="text-[10px] text-muted-foreground">Balance ($)</Label>
          <Input
            type="number"
            min={1}
            step={10}
            value={c.initialBalance}
            onChange={(e) => onPatch({ initialBalance: numVal(e.target.value, 100, 1) })}
            className="h-8 text-[11px] font-code bg-background border-white/10"
          />
        </div>
      </div>

      {/* Strategy-Specific Params */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
        {(c.strategy === 'dex_even_odd' || c.strategy === 'dex_over_under') && (
          <>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Window</Label>
              <Input
                type="number"
                min={20}
                value={c.dexTickCount}
                onChange={(e) => onPatch({ dexTickCount: intVal(e.target.value, 100, 20) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Pat Min</Label>
              <Input
                type="number"
                min={2}
                max={6}
                value={c.dexPatternMinLen}
                onChange={(e) => onPatch({ dexPatternMinLen: intVal(e.target.value, 2, 2) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Pat Max</Label>
              <Input
                type="number"
                min={2}
                max={8}
                value={c.dexPatternMaxLen}
                onChange={(e) => onPatch({ dexPatternMaxLen: intVal(e.target.value, 4, 2) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Streak</Label>
              <Input
                type="number"
                min={1}
                value={c.streakTarget}
                onChange={(e) => onPatch({ streakTarget: intVal(e.target.value, 3, 1) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
            {c.strategy === 'dex_over_under' && (
              <div className="space-y-1">
                <Label className="text-[10px] text-muted-foreground">Barrier</Label>
                <Input
                  type="number"
                  min={0}
                  max={9}
                  value={c.barrier}
                  onChange={(e) => onPatch({ barrier: Math.min(9, intVal(e.target.value, 4, 0)) })}
                  className="h-8 text-[11px] font-code bg-background border-white/10"
                />
              </div>
            )}
          </>
        )}

        {c.strategy === 'continuity' && (
          <div className="space-y-1">
            <Label className="text-[10px] text-muted-foreground">Streak</Label>
            <Input
              type="number"
              min={1}
              value={c.streakTarget}
              onChange={(e) => onPatch({ streakTarget: intVal(e.target.value, 3, 1) })}
              className="h-8 text-[11px] font-code bg-background border-white/10"
            />
          </div>
        )}

        {c.strategy === 'ai_trade' && (
          <>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Mode</Label>
              <Select
                value={c.aiScannerMode}
                onValueChange={(v) => onPatch({ aiScannerMode: v as 'over_under' | 'even_odd' })}
              >
                <SelectTrigger className="h-8 text-[11px] bg-background border-white/10">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="even_odd" className="text-xs">Even / Odd</SelectItem>
                  <SelectItem value="over_under" className="text-xs">Over / Under</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Ticks</Label>
              <Input
                type="number"
                min={5}
                value={c.aiTickSample}
                onChange={(e) => onPatch({ aiTickSample: intVal(e.target.value, 20, 5) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Missing</Label>
              <Input
                type="number"
                min={1}
                max={9}
                value={c.aiMissingDigitsCount}
                onChange={(e) => onPatch({ aiMissingDigitsCount: Math.min(9, intVal(e.target.value, 2, 1)) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
          </>
        )}

        {c.strategy === 'over_under_dominance' && (
          <>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Over B.</Label>
              <Input
                type="number"
                min={0}
                max={8}
                value={c.barrier}
                onChange={(e) => onPatch({ barrier: Math.min(8, intVal(e.target.value, 4, 0)) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Under B.</Label>
              <Input
                type="number"
                min={1}
                max={9}
                value={c.underBarrier}
                onChange={(e) => onPatch({ underBarrier: Math.min(9, intVal(e.target.value, 5, 1)) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Streak</Label>
              <Input
                type="number"
                min={1}
                value={c.streakTarget}
                onChange={(e) => onPatch({ streakTarget: intVal(e.target.value, 2, 1) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
          </>
        )}

        {c.strategy === 'digit_match' && (
          <>
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Mode</Label>
              <Select
                value={c.matchStrategy ?? 'scanner'}
                onValueChange={(v) => onPatch({ matchStrategy: v as 'scanner' | 'input' })}
              >
                <SelectTrigger className="h-8 text-[11px] bg-background border-white/10">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="scanner" className="text-xs">Scanner</SelectItem>
                  <SelectItem value="input" className="text-xs">Target Digit</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {(c.matchStrategy ?? 'scanner') === 'input' ? (
              <div className="space-y-1">
                <Label className="text-[10px] text-muted-foreground">Digit</Label>
                <Input
                  type="number"
                  min={0}
                  max={9}
                  value={c.matchDigit}
                  onChange={(e) => onPatch({ matchDigit: Math.min(9, intVal(e.target.value, 0, 0)) })}
                  className="h-8 text-[11px] font-code bg-background border-white/10"
                />
              </div>
            ) : (
              <>
                <div className="space-y-1">
                  <Label className="text-[10px] text-muted-foreground">Digits</Label>
                  <Input
                    type="number"
                    min={1}
                    max={5}
                    value={c.matchDigitsToAnalyze ?? 1}
                    onChange={(e) => onPatch({ matchDigitsToAnalyze: Math.min(5, intVal(e.target.value, 1, 1)) })}
                    className="h-8 text-[11px] font-code bg-background border-white/10"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[10px] text-muted-foreground">Sample</Label>
                  <Input
                    type="number"
                    min={10}
                    value={c.matchTickSample ?? 30}
                    onChange={(e) => onPatch({ matchTickSample: intVal(e.target.value, 30, 10) })}
                    className="h-8 text-[11px] font-code bg-background border-white/10"
                  />
                </div>
              </>
            )}
          </>
        )}
      </div>

      {/* Recovery & Limits */}
      {c.strategy !== 'digit_match' && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
          <div className="space-y-1">
            <Label className="text-[10px] text-muted-foreground">Recovery</Label>
            <Select
              value={c.recoveryMode}
              onValueChange={(v) => onPatch({ recoveryMode: v as BacktestRecoveryMode })}
            >
              <SelectTrigger className="h-8 text-[11px] bg-background border-white/10">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="standard" className="text-xs">Standard MTG</SelectItem>
                <SelectItem value="auto_martingale" className="text-xs">Auto MTG</SelectItem>
                <SelectItem value="ratio_recovery" className="text-xs">Ratio Recovery</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {c.recoveryMode === 'standard' && (
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Mult (x)</Label>
              <Input
                type="number"
                min={1}
                step={0.1}
                value={c.martingaleMultiplier}
                onChange={(e) => onPatch({ martingaleMultiplier: numVal(e.target.value, 2.1, 1) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
          )}

          {c.recoveryMode === 'ratio_recovery' && (
            <>
              <div className="space-y-1">
                <Label className="text-[10px] text-muted-foreground">Ratio Sw.</Label>
                <Input
                  type="number"
                  min={1}
                  value={c.ratioConsecutivesToSwitch}
                  onChange={(e) => onPatch({ ratioConsecutivesToSwitch: intVal(e.target.value, 2, 1) })}
                  className="h-8 text-[11px] font-code bg-background border-white/10"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[10px] text-muted-foreground">Ratio Step</Label>
                <Input
                  type="number"
                  min={0.5}
                  step={0.1}
                  value={c.ratioStepRecovery}
                  onChange={(e) => onPatch({ ratioStepRecovery: numVal(e.target.value, 1.5, 0.5) })}
                  className="h-8 text-[11px] font-code bg-background border-white/10"
                />
              </div>
            </>
          )}

          <div className="space-y-1">
            <Label className="text-[10px] text-muted-foreground">Max Mode</Label>
            <Select
              value={c.maxLimitMode ?? 'consecutive'}
              onValueChange={(v) => onPatch({ maxLimitMode: v as 'consecutive' | 'stake' })}
            >
              <SelectTrigger className="h-8 text-[11px] bg-background border-white/10">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="consecutive" className="text-xs">Consec. Loss</SelectItem>
                <SelectItem value="stake" className="text-xs">Max Stake ($)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {(c.maxLimitMode ?? 'consecutive') === 'stake' ? (
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Max Stake</Label>
              <Input
                type="number"
                min={0}
                step={1}
                value={c.maxStakeLimit ?? 0}
                onChange={(e) => onPatch({ maxStakeLimit: numVal(e.target.value, 0, 0) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
          ) : (
            <div className="space-y-1">
              <Label className="text-[10px] text-muted-foreground">Max Consec.</Label>
              <Input
                type="number"
                min={0}
                value={c.maxMartingale}
                onChange={(e) => onPatch({ maxMartingale: intVal(e.target.value, 0, 0) })}
                className="h-8 text-[11px] font-code bg-background border-white/10"
              />
            </div>
          )}

          <div className="space-y-1">
            <Label className="text-[10px] text-muted-foreground">On Max</Label>
            <Select
              value={c.maxMartingaleAction}
              onValueChange={(v) => onPatch({ maxMartingaleAction: v as 'reset' | 'stop' })}
            >
              <SelectTrigger className="h-8 text-[11px] bg-background border-white/10">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="reset" className="text-xs">Reset</SelectItem>
                <SelectItem value="stop" className="text-xs">Stop</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {/* Protections Row */}
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <div className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-white/10 bg-background/60">
          <Switch
            checked={c.isLossHookEnabled}
            onCheckedChange={(v) =>
              onPatch({ isLossHookEnabled: v, ...(v ? { isVirtualShiftsEnabled: false } : {}) })
            }
          />
          <span className="text-[10px] font-semibold text-foreground">Hook</span>
          {c.isLossHookEnabled && (
            <Input
              type="number"
              min={1}
              value={c.lossHookThreshold}
              onChange={(e) => onPatch({ lossHookThreshold: intVal(e.target.value, 2, 1) })}
              className="h-6 w-12 text-[10px] font-code px-1.5 bg-card border-white/10"
            />
          )}
        </div>

        <div className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-white/10 bg-background/60">
          <Switch
            checked={c.isVirtualShiftsEnabled}
            onCheckedChange={(v) =>
              onPatch({ isVirtualShiftsEnabled: v, ...(v ? { isLossHookEnabled: false } : {}) })
            }
          />
          <span className="text-[10px] font-semibold text-foreground">Shifts</span>
          {c.isVirtualShiftsEnabled && (
            <Input
              type="number"
              min={1}
              value={c.virtualShiftsThreshold}
              onChange={(e) => onPatch({ virtualShiftsThreshold: intVal(e.target.value, 2, 1) })}
              className="h-6 w-12 text-[10px] font-code px-1.5 bg-card border-white/10"
            />
          )}
        </div>

        <div className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-white/10 bg-background/60">
          <Switch
            checked={c.isHunterEnabled}
            onCheckedChange={(v) => onPatch({ isHunterEnabled: v })}
          />
          <span className="text-[10px] font-semibold text-foreground">Hunter</span>
          {c.isHunterEnabled && (
            <Input
              type="number"
              min={1}
              value={c.hunterCountLimit}
              onChange={(e) =>
                onPatch({
                  isHunterCountEnabled: true,
                  hunterCountLimit: intVal(e.target.value, 3, 1),
                })
              }
              className="h-6 w-12 text-[10px] font-code px-1.5 bg-card border-white/10"
            />
          )}
        </div>
      </div>

      {slot.statusMessage && (
        <div className="text-[10px] font-medium text-amber-300">{slot.statusMessage}</div>
      )}
    </div>
  );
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

  const buildDefaultConfigFromLive = useCallback((): BacktestConfig => {
    const strategyMap: Record<string, BacktestStrategyId> = {
      calculation_dex: strategyParams.dexAnalysisMode === 'over_under' ? 'dex_over_under' : 'dex_even_odd',
      continuity: 'continuity',
      ai_trade: 'ai_trade',
      over_under_magic: 'over_under_dominance',
      digit_match: 'digit_match',
    };
    const strategy: BacktestStrategyId = strategyMap[activeRobotId] ?? 'continuity';
    const recoveryMode: BacktestRecoveryMode = executionSettings.isRatioRecoveryEnabled
      ? 'ratio_recovery'
      : executionSettings.isAutoMartingaleEnabled
      ? 'auto_martingale'
      : 'standard';

    return {
      strategy,
      speedLimit: 50,
      initialBalance: 100,
      stake: Math.max(0.35, parseFloat(executionSettings.stake) || 1),
      takeProfit: Math.max(0, parseFloat(executionSettings.takeProfit) || 0),
      stopLoss: Math.max(0, parseFloat(executionSettings.stopLoss) || 0),
      recoveryMode,
      martingaleMultiplier: Math.max(1, parseFloat(executionSettings.martingale) || 2.1),
      maxMartingale: Math.max(0, parseInt(executionSettings.maxMartingale, 10) || 0),
      maxMartingaleAction: executionSettings.maxMartingaleAction === 'stop' ? 'stop' : 'reset',
      maxLimitMode: executionSettings.maxLimitMode === 'stake' ? 'stake' : 'consecutive',
      maxStakeLimit: Math.max(0, parseFloat(executionSettings.maxStakeLimit || '0') || 0),
      isHunterEnabled: Boolean(isHunterEnabled),
      isHunterCountEnabled: Boolean(executionSettings.isHunterCountEnabled),
      hunterCountLimit: Math.max(1, parseInt(executionSettings.hunterCount, 10) || 3),
      isVirtualShiftsEnabled: Boolean(executionSettings.isVirtualShiftsEnabled && !executionSettings.isLossHookEnabled),
      virtualShiftsThreshold: Math.max(1, parseInt(executionSettings.virtualShifts, 10) || 2),
      isLossHookEnabled: Boolean(executionSettings.isLossHookEnabled),
      lossHookThreshold: Math.max(1, parseInt(executionSettings.lossHook, 10) || 2),
      barrier:
        strategy === 'dex_over_under'
          ? parseInt(strategyParams.dexBarrier, 10) || 4
          : parseInt(strategyParams.overBarrier, 10) || 4,
      underBarrier: parseInt(strategyParams.underBarrier, 10) || 5,
      matchDigit: parseInt(strategyParams.matchDigit, 10) || 0,
      matchStrategy: strategyParams.matchStrategy === 'input' ? 'input' : 'scanner',
      matchDigitsToAnalyze: Math.max(1, parseInt(executionSettings.digitsToAnalyze, 10) || 1),
      matchTickSample: Math.max(10, parseInt(executionSettings.tickSample, 10) || 30),
      dexTickCount: Math.max(20, parseInt(strategyParams.dexTickCount, 10) || 100),
      dexPatternMinLen: Math.max(2, parseInt(strategyParams.dexPatternMinLen, 10) || 2),
      dexPatternMaxLen: Math.max(2, parseInt(strategyParams.dexPatternMaxLen, 10) || 4),
      streakTarget: Math.max(
        1,
        parseInt(
          strategy === 'dex_even_odd' || strategy === 'dex_over_under'
            ? strategyParams.dexTargetStreak
            : executionSettings.consecutiveCount,
          10
        ) || 3
      ),
      aiScannerMode: strategyParams.aiScannerMode === 'even_odd' ? 'even_odd' : 'over_under',
      aiTickSample: Math.max(10, parseInt(executionSettings.tickSample, 10) || 20),
      aiMissingDigitsCount: Math.max(1, parseInt(strategyParams.aiMissingDigitsCount, 10) || 2),
      ratioConsecutivesToSwitch: Math.max(1, parseInt(executionSettings.ratioConsecutivesToSwitch, 10) || 2),
      ratioStepRecovery: Math.max(0.5, parseFloat(executionSettings.ratioStepRecovery) || 1.5),
    };
  }, [activeRobotId, strategyParams, executionSettings, isHunterEnabled]);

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
                            slot={slot}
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
