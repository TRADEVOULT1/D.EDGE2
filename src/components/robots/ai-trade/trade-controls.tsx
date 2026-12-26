"use client";

import React from 'react';
import { useDeriv } from '@/components/deriv-provider';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Gavel, TrendingUp, TrendingDown, Wallet, Loader2, ShieldAlert, Binary, Ghost, Zap, Crosshair, ArrowLeftRight } from 'lucide-react';
import { RatioRecoveryControl } from '@/components/dashboard/ratio-recovery-control';
import { MaximumLimitControl } from '@/components/dashboard/maximum-limit-control';
import { cn } from '@/lib/utils';

export function TradeControls() {
  const { 
    placeTrade, authState, strategyType, strategyParams, isAutoTrading, 
    executionSettings, setExecutionSettings, isMonitoring, protocolStatus
  } = useDeriv();
  
  const handleTrade = (type: string) => {
    let barrier: number | undefined;
    if (type === 'over') barrier = parseInt(strategyParams.overBarrier || '4');
    if (type === 'under') barrier = parseInt(strategyParams.underBarrier || '5');
    placeTrade({ type, barrier });
  };

  const getButtonLabels = () => {
    switch (strategyType) {
      case 'even_odd':
        return { up: 'even', down: 'odd', upLabel: 'BUY EVEN', downLabel: 'BUY ODD' };
      case 'over_under':
        return { up: 'over', down: 'under', upLabel: `BUY OVER ${strategyParams.overBarrier || '4'}`, downLabel: `BUY UNDER ${strategyParams.underBarrier || '5'}` };
      default:
        return { up: 'rise', down: 'fall', upLabel: 'BUY / RISE', downLabel: 'SELL / FALL' };
    }
  };

  const labels = getButtonLabels();

  return (
    <Card className="shadow-md h-full border-primary/20 bg-card overflow-hidden flex flex-col">
      <CardHeader className="p-3 border-b border-white/5 bg-background rounded-t-xl">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm md:text-base font-bold flex items-center gap-2 text-foreground">
            <Gavel className="w-4 h-4 text-primary" />
            Console
          </CardTitle>
          <div className="flex items-center gap-2 px-3 py-1 bg-white/5 rounded-full border border-white/10 shadow-sm">
            <Wallet className="w-3 h-3 text-primary" />
            <span className="text-[10px] md:text-[11px] font-bold font-code tabular-nums text-foreground">
              {authState.balance?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) || '0.00'}
            </span>
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-3 md:p-4 space-y-4 flex-1 flex flex-col">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="space-y-1">
            <Label className="text-[9px] font-bold uppercase text-muted-foreground">Stake ($)</Label>
            <Input type="number" className="h-9 text-xs md:text-sm font-code tabular-nums font-bold bg-background border-white/10" value={executionSettings.stake || ''} onChange={(e) => setExecutionSettings({ stake: e.target.value })} disabled={isAutoTrading} />
          </div>
          <div className="space-y-1">
            <Label className="text-[9px] font-bold uppercase text-muted-foreground">Matica</Label>
            <Input type="number" step="0.1" className="h-9 text-xs md:text-sm font-code tabular-nums font-bold bg-background border-white/10" value={executionSettings.martingale || ''} onChange={(e) => setExecutionSettings({ martingale: e.target.value })} disabled={isAutoTrading || executionSettings.isAutoMartingaleEnabled || executionSettings.isRatioRecoveryEnabled} />
          </div>
          <div className="space-y-1">
            <Label className="text-[9px] font-bold uppercase text-green-500">TP</Label>
            <Input type="number" className="h-9 text-xs md:text-sm border-green-500/30 font-code tabular-nums font-bold bg-background" value={executionSettings.takeProfit || ''} onChange={(e) => setExecutionSettings({ takeProfit: e.target.value })} disabled={isAutoTrading} />
          </div>
          <div className="space-y-1">
            <Label className="text-[9px] font-bold uppercase text-red-500">SL</Label>
            <Input type="number" className="h-9 text-xs md:text-sm border-red-500/30 font-code tabular-nums font-bold bg-background" value={executionSettings.stopLoss || ''} onChange={(e) => setExecutionSettings({ stopLoss: e.target.value })} disabled={isAutoTrading} />
          </div>
        </div>

        <MaximumLimitControl
          mode={executionSettings.maxLimitMode ?? 'consecutive'}
          consecutiveValue={executionSettings.maxMartingale || ''}
          stakeValue={executionSettings.maxStakeLimit || ''}
          action={executionSettings.maxMartingaleAction ?? 'reset'}
          disabled={isAutoTrading}
          onModeChange={(maxLimitMode) => setExecutionSettings({ maxLimitMode })}
          onConsecutiveChange={(maxMartingale) => setExecutionSettings({ maxMartingale })}
          onStakeChange={(maxStakeLimit) => setExecutionSettings({ maxStakeLimit })}
          onActionChange={(maxMartingaleAction) => setExecutionSettings({ maxMartingaleAction })}
        />

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 border-t border-white/5 pt-3">
          <div className="space-y-2 p-2.5 bg-white/[0.03] rounded-lg border border-white/10">
            <Label className="text-[9px] font-black uppercase text-accent flex items-center gap-1.5 tracking-wider">
              <Zap className="w-3 h-3 shrink-0" /> Auto Martingale
            </Label>
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <div className="flex flex-col">
                <span className="text-[10px] font-bold uppercase leading-tight">Auto Recovery</span>
                <span className="text-[8px] text-muted-foreground leading-tight mt-0.5">Solves stake for 100%</span>
              </div>
              <Switch
                checked={executionSettings.isAutoMartingaleEnabled || false}
                onCheckedChange={(val) => setExecutionSettings({ isAutoMartingaleEnabled: val })}
                disabled={isMonitoring}
              />
            </div>
          </div>

          <div className="space-y-2 p-2.5 bg-white/[0.03] rounded-lg border border-white/10">
            <div className="flex items-center justify-between gap-1.5">
              <Label className="text-[9px] font-black uppercase text-accent flex items-center gap-1.5 tracking-wider">
                <Crosshair className="w-3 h-3 shrink-0" /> Hunter Count
              </Label>
              <Switch
                checked={executionSettings.isHunterCountEnabled || false}
                onCheckedChange={(val) => setExecutionSettings({ isHunterCountEnabled: val })}
                disabled={isMonitoring}
                className="h-4 w-8"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[8px] font-bold uppercase text-muted-foreground">Strike Limit</Label>
              <Input
                type="number"
                min="1"
                className="h-8 text-xs font-code tabular-nums font-bold bg-background border-white/10"
                value={executionSettings.hunterCount || ''}
                onChange={(e) => setExecutionSettings({ hunterCount: e.target.value })}
                disabled={isMonitoring}
              />
            </div>
          </div>

          <div className="space-y-2 p-2.5 bg-white/[0.03] rounded-lg border border-white/10">
            <div className="flex items-center justify-between gap-1.5">
              <Label className="text-[9px] font-black uppercase text-accent flex items-center gap-1.5 tracking-wider">
                <Ghost className="w-3 h-3 shrink-0" /> Virtual Loss Hook
              </Label>
              <Switch
                checked={executionSettings.isLossHookEnabled || false}
                onCheckedChange={(val) =>
                  setExecutionSettings({
                    isLossHookEnabled: val,
                    ...(val ? { isVirtualShiftsEnabled: false } : {}),
                  })
                }
                disabled={isMonitoring}
                className="h-4 w-8"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[8px] font-bold uppercase text-muted-foreground">Required Losses</Label>
              <Input
                type="number"
                min="1"
                className="h-8 text-xs font-code tabular-nums font-bold bg-background border-white/10"
                value={executionSettings.lossHook || ''}
                onChange={(e) => setExecutionSettings({ lossHook: e.target.value })}
                disabled={isMonitoring}
              />
            </div>
          </div>

          <div className="col-span-full space-y-2 p-2.5 bg-white/[0.03] rounded-lg border border-white/10">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex flex-col">
                <Label className="text-[9px] font-black uppercase text-primary flex items-center gap-1.5 tracking-wider">
                  <ArrowLeftRight className="w-3 h-3 shrink-0" /> Virtual Shifts
                </Label>
                <span className="text-[8px] text-muted-foreground mt-0.5">
                  Shift to virtual after real losses; return on virtual win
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
                disabled={isMonitoring}
                className="h-4 w-8"
              />
            </div>
            {executionSettings.isVirtualShiftsEnabled && (
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-white/5">
                <Label className="text-[8px] font-bold uppercase text-muted-foreground">
                  Consecutive Real Losses
                </Label>
                <Input
                  type="number"
                  min="1"
                  className="h-7 w-20 text-xs font-code tabular-nums font-bold bg-background border-primary/20"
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
                  disabled={isMonitoring}
                  placeholder="2"
                />
              </div>
            )}
          </div>
        </div>

        <RatioRecoveryControl disabled={isMonitoring || isAutoTrading} />

        {isMonitoring && protocolStatus.message && (
          <div className="p-2.5 rounded-lg bg-primary/10 border border-primary/30 animate-in fade-in slide-in-from-top-2 duration-300">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[9px] font-black uppercase text-primary flex items-center gap-1.5 tracking-widest">
                <Binary className="w-3 h-3" /> Cycle Status
              </span>
            </div>
            <p className="text-[10px] font-bold text-foreground/90 uppercase italic">
              {protocolStatus.message}
            </p>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 pt-1 mt-auto">
          <Button variant="default" className="bg-green-600 hover:bg-green-700 h-10 text-xs md:text-sm font-bold shadow-lg shadow-green-900/20" onClick={() => handleTrade(labels.up)} disabled={isAutoTrading}>
            {isAutoTrading ? <Loader2 className="w-4 h-4 animate-spin" /> : <TrendingUp className="w-4 h-4 mr-1.5" />}
            {labels.upLabel}
          </Button>
          <Button variant="destructive" className="bg-red-600 hover:bg-red-700 h-10 text-xs md:text-sm font-bold shadow-lg shadow-red-900/20" onClick={() => handleTrade(labels.down)} disabled={isAutoTrading}>
            {isAutoTrading ? <Loader2 className="w-4 h-4 animate-spin" /> : <TrendingDown className="w-4 h-4 mr-1.5" />}
            {labels.downLabel}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
