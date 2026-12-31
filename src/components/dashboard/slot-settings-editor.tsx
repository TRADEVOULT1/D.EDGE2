"use client";

import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  BACKTEST_STRATEGIES,
  type BacktestConfig,
  type BacktestRecoveryMode,
  type BacktestStrategyId,
} from '@/lib/backtest-engine';
import { RotateCcw } from 'lucide-react';

export interface SlotEditorStats {
  wins: number;
  losses: number;
  currentStakeEstimate: number;
  maxStake: number;
  maxConsecutiveLosses: number;
  resetCount: number;
  lastQuote?: number | null;
}

export interface SlotSettingsEditorProps {
  config: BacktestConfig;
  onPatch: (patch: Partial<BacktestConfig>) => void;
  stats?: SlotEditorStats;
  onReset?: () => void;
  statusMessage?: string | null;
  hidePerSlotBalance?: boolean;
}

export function buildDefaultSlotConfigFromLive(params: {
  activeRobotId: string;
  strategyParams: Record<string, any>;
  executionSettings: Record<string, any>;
  isHunterEnabled: boolean;
  defaultBalance?: number;
}): BacktestConfig {
  const { activeRobotId, strategyParams, executionSettings, isHunterEnabled, defaultBalance = 100 } = params;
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
    initialBalance: Math.max(1, defaultBalance),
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
}

export function SlotSettingsEditor({
  config: c,
  onPatch,
  stats,
  onReset,
  statusMessage,
  hidePerSlotBalance = false,
}: SlotSettingsEditorProps) {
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
      {/* Compact Stats Bar (Live only) */}
      {stats && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-code tabular-nums text-muted-foreground pb-2 border-b border-white/5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              W/L: <span className="text-green-400 font-bold">{stats.wins}</span>/
              <span className="text-red-400 font-bold">{stats.losses}</span>
            </span>
            <span>
              Next: <span className="text-amber-400 font-bold">${stats.currentStakeEstimate.toFixed(2)}</span>
            </span>
            <span>
              Max Stake: <span className="text-foreground font-bold">${stats.maxStake.toFixed(2)}</span>
            </span>
            <span>
              Max C.: <span className="text-red-400 font-bold">{stats.maxConsecutiveLosses}</span>
            </span>
            <span>
              Resets: <span className="text-foreground font-bold">{stats.resetCount}</span>
            </span>
            <span>
              Tick: <span className="text-foreground">{stats.lastQuote ?? '—'}</span>
            </span>
          </div>
          {onReset && (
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
          )}
        </div>
      )}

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

        {!hidePerSlotBalance && (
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
        )}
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

      {statusMessage && (
        <div className="text-[10px] font-medium text-amber-300">{statusMessage}</div>
      )}
    </div>
  );
}
