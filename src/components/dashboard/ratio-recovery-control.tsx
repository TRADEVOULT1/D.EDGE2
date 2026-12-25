"use client";

import React, { useEffect } from 'react';
import { useDeriv } from '@/components/deriv-provider';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Scale, Percent } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getContractYieldKey, getRatioRecoveryNextStake } from '@/lib/ratio-recovery';

interface RatioRecoveryControlProps {
  disabled?: boolean;
  contractMode?: 'even_odd' | 'over_under' | 'match' | 'diff' | 'dex' | 'auto';
}

export function RatioRecoveryControl({ disabled = false, contractMode = 'auto' }: RatioRecoveryControlProps) {
  const {
    executionSettings,
    setExecutionSettings,
    strategyParams,
    strategyType,
    activeRobotId,
    selectedSymbol,
    contractYields,
    getContractYield,
    ratioRecoveryState,
    fetchProposal,
    isConnected,
  } = useDeriv();

  const isEnabled = Boolean(executionSettings.isRatioRecoveryEnabled);
  const switchLimit = Math.max(1, parseInt(executionSettings.ratioConsecutivesToSwitch || '3', 10) || 3);
  const stepCount = Math.max(1, parseInt(executionSettings.ratioStepRecovery || '3', 10) || 3);
  const baseStake = Math.max(0.35, parseFloat(executionSettings.stake || '0.35') || 0.35);

  const resolvedMode: 'even_odd' | 'over_under' | 'match' | 'diff' | 'dex' = (() => {
    if (contractMode !== 'auto') return contractMode;
    if (activeRobotId === 'calculation_dex') return 'dex';
    if (activeRobotId === 'digit_match') return 'match';
    if (activeRobotId === 'over_under_magic') return 'over_under';
    if (activeRobotId === 'continuity') {
      return strategyParams.continuityContract === 'over_under' ? 'over_under' : 'even_odd';
    }
    if (activeRobotId === 'ai_trade') {
      return strategyParams.aiScannerMode === 'even_odd' ? 'even_odd' : 'over_under';
    }
    if (strategyType === 'digit_match') return 'match';
    if (strategyType === 'over_under') return 'over_under';
    return 'even_odd';
  })();

  const overBarrierRaw = (strategyParams.overBarrier || '4').split(',')[0].trim();
  const underBarrierRaw = (strategyParams.underBarrier || '5').split(',')[0].trim();
  const overB = Number.isNaN(parseInt(overBarrierRaw, 10)) ? 4 : Math.max(0, Math.min(8, parseInt(overBarrierRaw, 10)));
  const underB = Number.isNaN(parseInt(underBarrierRaw, 10)) ? 5 : Math.max(1, Math.min(9, parseInt(underBarrierRaw, 10)));
  const dexOverB = Number.isNaN(parseInt(strategyParams.dexBarrier ?? '4', 10)) ? 4 : Math.max(0, Math.min(8, parseInt(strategyParams.dexBarrier ?? '4', 10)));
  const dexUnderB = 9 - dexOverB;
  const matchD = Number.isNaN(parseInt(strategyParams.matchDigit || '0', 10)) ? 0 : Math.max(0, Math.min(9, parseInt(strategyParams.matchDigit || '0', 10)));
  const differD = Number.isNaN(parseInt(strategyParams.differDigit || '0', 10)) ? 0 : Math.max(0, Math.min(9, parseInt(strategyParams.differDigit || '0', 10)));

  useEffect(() => {
    if (!isConnected) return;
    if (resolvedMode === 'over_under') {
      fetchProposal('OVER', overB);
      fetchProposal('UNDER', underB);
    } else if (resolvedMode === 'dex') {
      if (strategyParams.dexAnalysisMode === 'even_odd') {
        fetchProposal('EVEN');
        fetchProposal('ODD');
      } else {
        fetchProposal('OVER', dexOverB);
        fetchProposal('UNDER', dexUnderB);
      }
    } else if (resolvedMode === 'match') {
      fetchProposal('MATCH', matchD);
    } else if (resolvedMode === 'diff') {
      fetchProposal('DIFF', differD);
    } else {
      fetchProposal('EVEN');
      fetchProposal('ODD');
    }
  }, [isConnected, resolvedMode, overB, underB, dexOverB, dexUnderB, matchD, differD, strategyParams.dexAnalysisMode, fetchProposal]);

  const payoutItems = (() => {
    if (resolvedMode === 'over_under') {
      return [
        { label: `OVER ${overB}`, type: 'over', barrier: overB },
        { label: `UNDER ${underB}`, type: 'under', barrier: underB },
      ];
    }
    if (resolvedMode === 'dex') {
      if (strategyParams.dexAnalysisMode === 'even_odd') {
        return [
          { label: 'EVEN', type: 'even' as const, barrier: undefined },
          { label: 'ODD', type: 'odd' as const, barrier: undefined },
        ];
      }
      return [
        { label: `OVER ${dexOverB}`, type: 'over', barrier: dexOverB },
        { label: `UNDER ${dexUnderB}`, type: 'under', barrier: dexUnderB },
      ];
    }
    if (resolvedMode === 'match') {
      return [{ label: `MATCH ${matchD}`, type: 'match', barrier: matchD }];
    }
    if (resolvedMode === 'diff') {
      return [{ label: `DIFFER ${differD}`, type: 'diff', barrier: differD }];
    }
    return [
      { label: 'EVEN', type: 'even', barrier: undefined },
      { label: 'ODD', type: 'odd', barrier: undefined },
    ];
  })();

  const primaryYield = getContractYield(payoutItems[0].type, payoutItems[0].barrier);
  const nextPreviewStake = getRatioRecoveryNextStake(ratioRecoveryState, baseStake, primaryYield);

  return (
    <div className="space-y-4 border-t border-white/5 pt-4">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-[10px] font-black uppercase text-primary flex items-center gap-1.5 tracking-wider">
          <Scale className="w-3.5 h-3.5" /> Ratio Recovery
        </Label>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          {payoutItems.map((item) => {
            const key = `${selectedSymbol}_${getContractYieldKey(item.type, item.barrier)}`;
            const isLive = contractYields[key] !== undefined;
            const ratio = getContractYield(item.type, item.barrier);
            return (
              <span
                key={item.label}
                className="text-[9px] font-code font-bold px-2 py-0.5 rounded bg-white/5 border border-white/10 text-green-400 flex items-center gap-1"
                title={isLive ? 'Live Deriv contract payout' : 'Standard contract payout'}
              >
                <Percent className="w-2.5 h-2.5" />
                {item.label}: {(ratio * 100).toFixed(1)}%
              </span>
            );
          })}
        </div>
      </div>

      <div className="p-4 bg-white/5 rounded-2xl border border-white/10 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex flex-col">
            <span className="text-[10px] font-bold uppercase text-foreground">Enable Ratio Recovery</span>
            <p className="text-[8px] text-muted-foreground uppercase italic leading-none mt-1">
              Flat stake until loss count hits switch + 1 win · Divides losses into Step Recovery · Resets to base stake on step loss
            </p>
          </div>
          <Switch
            checked={isEnabled}
            onCheckedChange={(val) =>
              setExecutionSettings({
                isRatioRecoveryEnabled: val,
                ...(val
                  ? {
                      isAutoMartingaleEnabled: false,
                      isDivideMartingaleEnabled: false,
                    }
                  : {}),
              })
            }
            disabled={disabled}
          />
        </div>

        {isEnabled && (
          <div className="space-y-4 animate-in slide-in-from-top-2 duration-200">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label className="text-[9px] font-bold uppercase text-muted-foreground">
                  Count to switch
                </Label>
                <Input
                  type="number"
                  min="1"
                  className="h-10 font-code font-black text-base bg-background border-primary/20"
                  value={executionSettings.ratioConsecutivesToSwitch ?? '3'}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (raw === '') {
                      setExecutionSettings({ ratioConsecutivesToSwitch: '' });
                      return;
                    }
                    const num = parseInt(raw, 10);
                    if (!Number.isNaN(num)) {
                      setExecutionSettings({ ratioConsecutivesToSwitch: String(Math.max(1, num)) });
                    }
                  }}
                  disabled={disabled}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-[9px] font-bold uppercase text-muted-foreground">
                  Step recovery
                </Label>
                <Input
                  type="number"
                  min="1"
                  className="h-10 font-code font-black text-base bg-background border-primary/20"
                  value={executionSettings.ratioStepRecovery ?? '3'}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (raw === '') {
                      setExecutionSettings({ ratioStepRecovery: '' });
                      return;
                    }
                    const num = parseInt(raw, 10);
                    if (!Number.isNaN(num)) {
                      setExecutionSettings({ ratioStepRecovery: String(Math.max(1, num)) });
                    }
                  }}
                  disabled={disabled}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 rounded-xl bg-background/80 border border-white/5 text-[9px] font-code">
              <div>
                <span className="text-muted-foreground uppercase block">Stage</span>
                <span
                  className={cn(
                    "font-black uppercase",
                    ratioRecoveryState.awaitingBaseWin
                      ? "text-orange-400"
                      : ratioRecoveryState.mode > 0
                        ? "text-amber-400"
                        : "text-primary"
                  )}
                >
                  {ratioRecoveryState.mode === 0
                    ? ratioRecoveryState.awaitingBaseWin ||
                      ratioRecoveryState.consecutiveLossesInMode >= switchLimit
                      ? 'Wait Win'
                      : 'Counting Stage'
                    : ratioRecoveryState.awaitingBaseWin
                      ? 'Base Wait'
                      : 'Step Recovery'}
                </span>
              </div>
              <div>
                <span className="text-muted-foreground uppercase block">
                  {ratioRecoveryState.mode === 0 ? 'Loss Count' : 'Step Fails'}
                </span>
                <span className="font-black text-foreground">
                  {ratioRecoveryState.mode === 0
                    ? `${ratioRecoveryState.consecutiveLossesInMode}/${switchLimit}`
                    : ratioRecoveryState.consecutiveLossesInMode}
                </span>
              </div>
              <div>
                <span className="text-muted-foreground uppercase block">
                  {ratioRecoveryState.mode === 0
                    ? 'Loss Pool'
                    : ratioRecoveryState.awaitingBaseWin
                      ? 'Pending Pool'
                      : `Step Pool (/${stepCount})`}
                </span>
                <span className="font-black text-red-400">
                  $
                  {(ratioRecoveryState.mode === 0
                    ? ratioRecoveryState.defaultStageLoss
                    : ratioRecoveryState.modePoolTarget
                  ).toFixed(2)}
                </span>
              </div>
              <div>
                <span className="text-muted-foreground uppercase block">Next Stake Est.</span>
                <span className="font-black text-green-400">${nextPreviewStake.toFixed(2)}</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
