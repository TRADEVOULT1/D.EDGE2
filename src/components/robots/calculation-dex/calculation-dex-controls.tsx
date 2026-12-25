"use client";

import React, { useState } from 'react';
import { useDeriv } from '@/components/deriv-provider';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Calculator,
  Play,
  Loader2,
  Layers,
  Target as HunterIcon,
  Microscope,
  Hash,
  TrendingUp,
  Square,
  Zap,
  History,
  ShieldAlert,
  Ghost,
  ArrowLeftRight,
  Percent,
  Crosshair,
  FlaskConical,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { RatioRecoveryControl } from '@/components/dashboard/ratio-recovery-control';
import { calcAutoMartingaleLoss, calcRecoveryStake, getAutoMartingaleNextStake, getContractYieldKey } from '@/lib/ratio-recovery';
import { BacktestPackPanel } from './backtest-pack-panel';

export function CalculationDexControls() {
  const {
    strategyParams,
    setStrategyParams,
    isAnalyzingDex,
    fetchHistoricalData,
    selectedSymbol,
    isMonitoringDex,
    setIsMonitoringDex,
    historicalAnalysis,
    executionSettings,
    setExecutionSettings,
    protocolStatus,
    history,
    currentMartingaleLevel,
    contractYields,
    payoutChecklist,
    getContractYield,
    isHunterEnabled,
    isHunterActive,
    setIsHunterEnabled,
    dexHunterCount,
    backtestPack,
    backtestSyncProgress,
  } = useDeriv();
  const [isBacktestOpen, setIsBacktestOpen] = useState(false);

  const handleRunDiscovery = () => {
    const count = parseInt(strategyParams.dexTickCount || '1000');
    fetchHistoricalData(count);
  };

  const hasPatterns = historicalAnalysis && historicalAnalysis.discoveredPatterns.length > 0;
  const parsedBarrier = parseInt(strategyParams.dexBarrier ?? '4', 10);
  const dexOverBarrier = Number.isNaN(parsedBarrier) ? 4 : Math.max(0, Math.min(8, parsedBarrier));
  const dexUnderBarrier = 9 - dexOverBarrier;
  const baseStakeVal = Math.max(0.35, parseFloat(executionSettings.stake || '0.35') || 0.35);

  const dexContracts: Array<{ label: string; type: 'even' | 'odd' | 'over' | 'under'; barrier?: number }> =
    strategyParams.dexAnalysisMode === 'over_under'
      ? [
          { label: `OVER ${dexOverBarrier}`, type: 'over', barrier: dexOverBarrier },
          { label: `UNDER ${dexUnderBarrier}`, type: 'under', barrier: dexUnderBarrier },
        ]
      : [
          { label: 'EVEN', type: 'even' },
          { label: 'ODD', type: 'odd' },
        ];

  const bestOutcome = historicalAnalysis?.discoveredPatterns?.[0]?.bestOutcome || '';
  const activeContract = (() => {
    if (strategyParams.dexAnalysisMode === 'over_under') {
      if (bestOutcome.startsWith('UNDER')) return dexContracts[1];
      return dexContracts[0];
    }
    if (bestOutcome === 'ODD') return dexContracts[1];
    return dexContracts[0];
  })();

  const activePayoutRatio = getContractYield(activeContract.type, activeContract.barrier);
  const activeAccumLoss = calcAutoMartingaleLoss(history, currentMartingaleLevel);
  const nextAutoMtgStake = getAutoMartingaleNextStake(history, currentMartingaleLevel, baseStakeVal, activePayoutRatio);
  const firstRecoveryStake = calcRecoveryStake(baseStakeVal, activePayoutRatio);

  return (
    <>
      <Card className="shadow-md h-full border-primary/20 bg-card overflow-hidden flex flex-col">
        <CardHeader className="p-3 md:px-5 md:py-3.5 border-b border-white/5 bg-background">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <CardTitle className="text-sm md:text-base font-bold flex items-center gap-2 text-foreground uppercase tracking-tight">
              <Calculator className="w-4 h-4 text-primary" />
              Neural Discovery Engine
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsBacktestOpen(true)}
                className="h-8 px-3 text-xs font-semibold border-primary/30 bg-primary/10 hover:bg-primary/20 text-foreground whitespace-nowrap shrink-0"
              >
                {backtestSyncProgress.isSyncing ? (
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin text-primary" />
                ) : (
                  <FlaskConical className="w-3.5 h-3.5 mr-1.5 text-primary" />
                )}
                <span>Backtest</span>
                {backtestSyncProgress.isSyncing ? (
                  <span className="ml-1.5 font-code tabular-nums text-[10px] text-primary">
                    {backtestSyncProgress.percent}%
                  </span>
                ) : backtestPack ? (
                  <span className="ml-1.5 font-code tabular-nums text-[10px] text-green-400">
                    {(backtestPack.tickCount / 1000).toFixed(1)}k
                  </span>
                ) : null}
              </Button>

              <div
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1 rounded-lg border shadow-sm",
                  isHunterEnabled && isHunterActive
                    ? "bg-amber-500/15 border-amber-500/40"
                    : "bg-white/5 border-white/10"
                )}
                title="Waits for signal; activates only on loss and pauses immediately on win"
              >
                <HunterIcon
                  className={cn(
                    "w-3 h-3",
                    isHunterActive
                      ? "text-amber-400"
                      : isHunterEnabled
                        ? "text-primary"
                        : "text-muted-foreground"
                  )}
                />
                <span className="text-[10px] font-bold uppercase text-foreground/85 whitespace-nowrap">
                  {isHunterEnabled && isHunterActive ? 'Hunter Live' : 'Hunter'}
                </span>
                <Switch
                  checked={isHunterEnabled}
                  onCheckedChange={setIsHunterEnabled}
                  disabled={isMonitoringDex}
                  className="h-4 w-8"
                />
              </div>

              <span className="text-[10px] font-black uppercase text-primary tracking-wider px-2">
                {selectedSymbol.replace('R_', 'VOL ')}
              </span>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-3 md:p-5 space-y-4 flex-1 flex flex-col">
          {/* Core Financial Parameters */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="space-y-1">
              <Label className="text-[9px] font-bold uppercase text-muted-foreground">Stake ($)</Label>
              <Input
                type="number"
                step="0.01"
                className="h-9 font-code tabular-nums font-bold bg-background border-white/10"
                value={executionSettings.stake}
                onChange={(e) => setExecutionSettings({ stake: e.target.value })}
                disabled={isMonitoringDex}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[9px] font-bold uppercase text-muted-foreground">Martingale</Label>
              <Input
                type="number"
                step="0.1"
                className="h-9 font-code tabular-nums font-bold bg-background border-white/10"
                value={executionSettings.martingale}
                onChange={(e) => setExecutionSettings({ martingale: e.target.value })}
                disabled={isMonitoringDex || executionSettings.isAutoMartingaleEnabled || executionSettings.isRatioRecoveryEnabled}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[9px] font-bold uppercase text-green-500">Take Profit</Label>
              <Input
                type="number"
                className="h-9 font-code tabular-nums font-bold border-green-500/30 bg-background"
                value={executionSettings.takeProfit}
                onChange={(e) => setExecutionSettings({ takeProfit: e.target.value })}
                disabled={isMonitoringDex}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[9px] font-bold uppercase text-red-500">Stop Loss</Label>
              <Input
                type="number"
                className="h-9 font-code tabular-nums font-bold border-red-500/30 bg-background"
                value={executionSettings.stopLoss}
                onChange={(e) => setExecutionSettings({ stopLoss: e.target.value })}
                disabled={isMonitoringDex}
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1">
                <Label className="text-[9px] font-bold uppercase text-amber-400">Max Mtg</Label>
                {currentMartingaleLevel > 0 && (
                  <span className="text-[9px] font-code font-black text-amber-400 tabular-nums">
                    {currentMartingaleLevel}/{executionSettings.maxMartingale || '∞'}
                  </span>
                )}
              </div>
              <Input
                type="number"
                min="1"
                step="1"
                placeholder="e.g. 10"
                className="h-9 font-code tabular-nums font-bold border-amber-500/30 bg-background"
                value={executionSettings.maxMartingale ?? ''}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === '') {
                    setExecutionSettings({ maxMartingale: '' });
                    return;
                  }
                  const num = parseInt(raw, 10);
                  if (!Number.isNaN(num)) {
                    setExecutionSettings({ maxMartingale: String(Math.max(1, num)) });
                  }
                }}
                disabled={isMonitoringDex}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[9px] font-bold uppercase text-amber-400">Max Mtg Action</Label>
              <div className="grid grid-cols-2 gap-1 h-9 p-1 rounded-md border border-amber-500/30 bg-background">
                <button
                  type="button"
                  disabled={isMonitoringDex}
                  onClick={() => setExecutionSettings({ maxMartingaleAction: 'reset' })}
                  className={cn(
                    "rounded text-[10px] font-black uppercase tracking-wider transition-colors",
                    (executionSettings.maxMartingaleAction ?? 'reset') === 'reset'
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground hover:bg-white/5",
                    isMonitoringDex && "opacity-50 cursor-not-allowed"
                  )}
                >
                  Reset
                </button>
                <button
                  type="button"
                  disabled={isMonitoringDex}
                  onClick={() => setExecutionSettings({ maxMartingaleAction: 'stop' })}
                  className={cn(
                    "rounded text-[10px] font-black uppercase tracking-wider transition-colors",
                    executionSettings.maxMartingaleAction === 'stop'
                      ? "bg-red-500 text-white shadow-sm"
                      : "text-muted-foreground hover:text-foreground hover:bg-white/5",
                    isMonitoringDex && "opacity-50 cursor-not-allowed"
                  )}
                >
                  Stop
                </button>
              </div>
            </div>
          </div>

          {/* Discovery Settings Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 border-t border-white/5 pt-3">
            <div className="space-y-1">
              <Label className="text-[9px] font-black uppercase text-primary flex items-center gap-1 tracking-wider">
                <Layers className="w-3 h-3" /> Discovery Protocol
              </Label>
              <Select
                value={strategyParams.dexAnalysisMode}
                onValueChange={(val: any) => setStrategyParams({ dexAnalysisMode: val })}
                disabled={isAnalyzingDex || isMonitoringDex}
              >
                <SelectTrigger className="h-9 bg-background border-white/10 text-xs font-bold">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="even_odd">
                    <div className="flex items-center gap-2">
                      <Hash className="w-3.5 h-3.5 text-primary" /> EVEN / ODD GAPS
                    </div>
                  </SelectItem>
                  <SelectItem value="over_under">
                    <div className="flex items-center gap-2">
                      <TrendingUp className="w-3.5 h-3.5 text-accent" /> OVER / UNDER GAPS
                    </div>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label className="text-[9px] font-black uppercase text-accent flex items-center gap-1 tracking-wider">
                <History className="w-3 h-3" /> Historical Window
              </Label>
              <Input
                type="number"
                min="100"
                max="10000"
                className="h-9 font-code tabular-nums font-bold bg-background border-white/10"
                value={strategyParams.dexTickCount || '1000'}
                onChange={(e) => setStrategyParams({ dexTickCount: e.target.value })}
                disabled={isAnalyzingDex || isMonitoringDex}
              />
            </div>

            <div className="space-y-1">
              <Label className="text-[9px] font-black uppercase text-primary flex items-center gap-1 tracking-wider">
                <Microscope className="w-3 h-3" /> Pattern Depth (Min / Max)
              </Label>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="number"
                  min="2"
                  max="7"
                  aria-label="Minimum pattern length"
                  className="h-9 font-code tabular-nums font-bold bg-background border-white/10"
                  value={strategyParams.dexPatternMinLen || '2'}
                  onChange={(e) => setStrategyParams({ dexPatternMinLen: e.target.value })}
                  disabled={isMonitoringDex}
                />
                <Input
                  type="number"
                  min="3"
                  max="8"
                  aria-label="Maximum pattern length"
                  className="h-9 font-code tabular-nums font-bold bg-background border-white/10"
                  value={strategyParams.dexPatternMaxLen || '4'}
                  onChange={(e) => setStrategyParams({ dexPatternMaxLen: e.target.value })}
                  disabled={isMonitoringDex}
                />
              </div>
            </div>

            {strategyParams.dexAnalysisMode === 'over_under' && (() => {
              const parsedDexBarrier = parseInt(strategyParams.dexBarrier ?? '4', 10);
              const overBarrierVal = Number.isNaN(parsedDexBarrier) ? 4 : Math.max(0, Math.min(8, parsedDexBarrier));
              const underBarrierVal = 9 - overBarrierVal;
              return (
                <div className="space-y-1">
                  <Label className="text-[9px] font-black uppercase text-accent flex items-center gap-1 tracking-wider">
                    <HunterIcon className="w-3 h-3" /> Target Barrier ({overBarrierVal}/{underBarrierVal})
                  </Label>
                  <Input
                    type="number"
                    min="0"
                    max="8"
                    className="h-9 font-code tabular-nums font-bold bg-background border-accent/20"
                    value={strategyParams.dexBarrier ?? '4'}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === '') {
                        setStrategyParams({ dexBarrier: '' });
                        return;
                      }
                      const num = parseInt(raw, 10);
                      if (!Number.isNaN(num)) {
                        setStrategyParams({ dexBarrier: String(Math.max(0, Math.min(8, num))) });
                      }
                    }}
                    disabled={isAnalyzingDex || isMonitoringDex}
                  />
                </div>
              );
            })()}
          </div>

          {/* Recovery & Protection Protocols */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 border-t border-white/5 pt-3">
            {/* Auto Martingale Protocol */}
            <div className="p-3 bg-white/[0.03] rounded-xl border border-white/10 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <Label className="text-[10px] font-black uppercase text-accent flex items-center gap-1.5 tracking-wider">
                  <ShieldAlert className="w-3.5 h-3.5" /> Auto Martingale
                </Label>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {dexContracts.map((item) => {
                    const key = `${selectedSymbol}_${getContractYieldKey(item.type, item.barrier)}`;
                    const checklistEntry = payoutChecklist[key];
                    const isVerified = Boolean(checklistEntry?.verified);
                    const isLive = isVerified || contractYields[key] !== undefined;
                    const ratio = getContractYield(item.type, item.barrier);
                    return (
                      <span
                        key={item.label}
                        className="text-[9px] font-code tabular-nums font-bold text-green-400 flex items-center gap-0.5"
                        title={
                          isVerified && checklistEntry
                            ? `Verified Deriv settlement: $${checklistEntry.lastStake.toFixed(2)} -> +$${checklistEntry.lastSettlementProfit.toFixed(2)}`
                            : isLive
                              ? 'Live Deriv contract quote'
                              : 'Calibrated standard contract payout'
                        }
                      >
                        <Percent className="w-2.5 h-2.5" />
                        {item.label}: {(ratio * 100).toFixed(1)}%
                      </span>
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[10px] font-bold uppercase text-foreground">Dynamic Payout Recovery</span>
                  <span className="text-[9px] text-muted-foreground">
                    Calculates exact recovery stake from contract payout
                  </span>
                </div>
                <Switch
                  checked={executionSettings.isAutoMartingaleEnabled}
                  onCheckedChange={(val) =>
                    setExecutionSettings({
                      isAutoMartingaleEnabled: val,
                      ...(val ? { isRatioRecoveryEnabled: false } : {}),
                    })
                  }
                  disabled={isMonitoringDex}
                />
              </div>

              {executionSettings.isAutoMartingaleEnabled && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2 rounded-lg bg-background/80 border border-white/5 text-[9px] font-code tabular-nums">
                  <div>
                    <span className="text-muted-foreground uppercase block">Contract</span>
                    <span className="font-black text-foreground">{activeContract.label}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground uppercase block">Payout</span>
                    <span className="font-black text-green-400">{(activePayoutRatio * 100).toFixed(1)}%</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground uppercase block">Accum. Loss</span>
                    <span className={cn("font-black", activeAccumLoss > 0 ? "text-red-400" : "text-muted-foreground")}>
                      ${activeAccumLoss.toFixed(2)}{currentMartingaleLevel > 0 ? ` (${currentMartingaleLevel}L)` : ''}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground uppercase block">
                      {activeAccumLoss > 0 ? 'Recovery' : 'Next Stake'}
                    </span>
                    <span className="font-black text-primary">${nextAutoMtgStake.toFixed(2)}</span>
                    {activeAccumLoss === 0 && (
                      <span className="text-[8px] text-muted-foreground block leading-tight">
                        1L: ${firstRecoveryStake.toFixed(2)}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Hunter Protocol */}
            <div className="p-3 bg-white/[0.03] rounded-xl border border-white/10 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <Label className="text-[10px] font-black uppercase text-primary flex items-center gap-1.5 tracking-wider">
                  <HunterIcon className="w-3.5 h-3.5" /> Hunter Protocol
                </Label>
                {isHunterEnabled && isMonitoringDex && (
                  <span
                    className={cn(
                      "text-[9px] font-code font-black tabular-nums",
                      isHunterActive ? "text-amber-400" : "text-primary"
                    )}
                  >
                    {isHunterActive ? 'ACTIVE ON LOSS' : 'ARMED'}
                    {executionSettings.isHunterCountEnabled
                      ? ` · ${dexHunterCount}/${Math.max(1, parseInt(executionSettings.hunterCount || '3', 10) || 3)}`
                      : ''}
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[10px] font-bold uppercase text-foreground">Hunter Recovery</span>
                  <span className="text-[9px] text-muted-foreground">
                    Triggers on loss and pauses on win
                  </span>
                </div>
                <Switch
                  checked={isHunterEnabled}
                  onCheckedChange={setIsHunterEnabled}
                  disabled={isMonitoringDex}
                />
              </div>
              {isHunterEnabled && (
                <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/5">
                  <div className="flex items-center gap-2">
                    <Crosshair className="w-3 h-3 text-accent shrink-0" />
                    <span className="text-[10px] font-bold uppercase text-foreground">Strike Limit</span>
                    <Switch
                      checked={executionSettings.isHunterCountEnabled || false}
                      onCheckedChange={(val) => setExecutionSettings({ isHunterCountEnabled: val })}
                      disabled={isMonitoringDex}
                      className="h-4 w-8"
                    />
                  </div>
                  {executionSettings.isHunterCountEnabled && (
                    <Input
                      type="number"
                      min="1"
                      step="1"
                      className="h-8 w-20 font-code tabular-nums font-bold text-xs bg-background border-primary/20"
                      value={executionSettings.hunterCount ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === '') {
                          setExecutionSettings({ hunterCount: '' });
                          return;
                        }
                        const num = parseInt(raw, 10);
                        if (!Number.isNaN(num)) {
                          setExecutionSettings({ hunterCount: String(Math.max(1, num)) });
                        }
                      }}
                      disabled={isMonitoringDex}
                      placeholder="3"
                    />
                  )}
                </div>
              )}
            </div>

            {/* Virtual Hook Protocol */}
            <div className="p-3 bg-white/[0.03] rounded-xl border border-white/10 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <Label className="text-[10px] font-black uppercase text-accent flex items-center gap-1.5 tracking-wider">
                    <Ghost className="w-3.5 h-3.5" /> Virtual Hook
                  </Label>
                  <span className="text-[9px] text-muted-foreground mt-0.5">
                    Wait for virtual losses before trading real
                  </span>
                </div>
                <Switch
                  checked={executionSettings.isLossHookEnabled}
                  onCheckedChange={(val) =>
                    setExecutionSettings({
                      isLossHookEnabled: val,
                      ...(val ? { isVirtualShiftsEnabled: false } : {}),
                    })
                  }
                  disabled={isMonitoringDex}
                />
              </div>

              {executionSettings.isLossHookEnabled && (
                <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/5">
                  <Label className="text-[9px] font-bold uppercase text-muted-foreground">
                    Consecutive Virtual Losses
                  </Label>
                  <Input
                    type="number"
                    min="1"
                    className="h-8 w-20 font-code tabular-nums font-bold text-xs bg-background border-primary/20"
                    value={executionSettings.lossHook}
                    onChange={(e) => setExecutionSettings({ lossHook: e.target.value })}
                    disabled={isMonitoringDex}
                    placeholder="3"
                  />
                </div>
              )}
            </div>

            {/* Virtual Shifts Protocol */}
            <div className="p-3 bg-white/[0.03] rounded-xl border border-white/10 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <Label className="text-[10px] font-black uppercase text-primary flex items-center gap-1.5 tracking-wider">
                    <ArrowLeftRight className="w-3.5 h-3.5" /> Virtual Shifts
                  </Label>
                  <span className="text-[9px] text-muted-foreground mt-0.5">
                    Shift to virtual on real losses; return on win
                  </span>
                </div>
                <Switch
                  checked={executionSettings.isVirtualShiftsEnabled ?? false}
                  onCheckedChange={(val) =>
                    setExecutionSettings({
                      isVirtualShiftsEnabled: val,
                      ...(val ? { isLossHookEnabled: false } : {}),
                    })
                  }
                  disabled={isMonitoringDex}
                />
              </div>

              {executionSettings.isVirtualShiftsEnabled && (
                <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/5">
                  <Label className="text-[9px] font-bold uppercase text-muted-foreground">
                    Consecutive Real Losses
                  </Label>
                  <Input
                    type="number"
                    min="1"
                    className="h-8 w-20 font-code tabular-nums font-bold text-xs bg-background border-primary/20"
                    value={executionSettings.virtualShifts ?? '2'}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === '') {
                        setExecutionSettings({ virtualShifts: '' });
                        return;
                      }
                      const num = parseInt(raw, 10);
                      if (!Number.isNaN(num)) {
                        setExecutionSettings({ virtualShifts: String(Math.max(1, num)) });
                      }
                    }}
                    disabled={isMonitoringDex}
                    placeholder="2"
                  />
                </div>
              )}
            </div>
          </div>

          <RatioRecoveryControl disabled={isMonitoringDex} contractMode="dex" />

          {/* Actions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <Button
              className={cn(
                "w-full h-12 text-sm font-black uppercase tracking-[0.08em] transition-all bg-secondary hover:bg-secondary/80 border border-white/5",
                isAnalyzingDex && "opacity-50 cursor-not-allowed"
              )}
              onClick={handleRunDiscovery}
              disabled={isAnalyzingDex || isMonitoringDex}
            >
              {isAnalyzingDex ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" /> DISCOVERING...
                </>
              ) : (
                <>
                  <Microscope className="w-4 h-4 mr-2" /> ANALYZE PATTERNS
                </>
              )}
            </Button>

            <Button
              className={cn(
                "w-full h-12 text-sm font-black uppercase tracking-[0.08em] transition-all",
                isMonitoringDex
                  ? "bg-red-500 hover:bg-red-600 shadow-lg shadow-red-900/20"
                  : "bg-primary hover:bg-primary/90 shadow-lg shadow-primary/20",
                !hasPatterns && !isMonitoringDex && "opacity-50 grayscale cursor-not-allowed"
              )}
              onClick={() => setIsMonitoringDex(!isMonitoringDex)}
              disabled={!hasPatterns && !isMonitoringDex}
            >
              {isMonitoringDex ? (
                <>
                  <Square className="w-4 h-4 mr-2" /> STOP AUTO-TRADE
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 mr-2" /> START AUTO-TRADE
                </>
              )}
            </Button>
          </div>

          {/* Neural Monitoring Status */}
          {isMonitoringDex && (
            <div className="p-3 rounded-xl border border-primary/25 bg-background flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-primary" />
                <span className="text-[10px] font-black text-primary uppercase">Neural Cycle Watch</span>
                <span className="text-muted-foreground/50" aria-hidden="true">·</span>
                <span
                  className={cn(
                    "text-[10px] font-bold",
                    protocolStatus.message?.includes('VIRTUAL') ? "text-orange-400" : "text-green-400"
                  )}
                >
                  {protocolStatus.message}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[9px] font-black text-muted-foreground uppercase">Hunting:</span>
                {isHunterEnabled && isHunterActive ? (
                  <span className="text-xs font-code tabular-nums font-black text-amber-400 tracking-wider uppercase">
                    CONTINUOUS LOSS RECOVERY
                    {executionSettings.isHunterCountEnabled
                      ? ` · ${dexHunterCount}/${Math.max(1, parseInt(executionSettings.hunterCount || '3', 10) || 3)} STRIKES`
                      : ''}
                  </span>
                ) : (
                  <span className="text-xs font-code font-black text-primary tracking-[0.15em]">
                    &ldquo;{historicalAnalysis?.discoveredPatterns[0]?.sequence}&rdquo;
                    {isHunterEnabled ? ' (HUNTER ARMED)' : ''}
                  </span>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      <BacktestPackPanel open={isBacktestOpen} onOpenChange={setIsBacktestOpen} />
    </>
  );
}
