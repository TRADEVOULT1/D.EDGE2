"use client";

import React, { useEffect, useState } from 'react';
import { useDeriv } from '@/components/deriv-provider';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  TrendingUp,
  TrendingDown,
  RotateCcw,
  Layers,
  Wallet,
  Flame,
  DollarSign,
  Timer,
  Play,
} from 'lucide-react';
import { cn } from '@/lib/utils';

const RESET_TIME_OPTIONS = [
  { value: '1', label: '1 min' },
  { value: '5', label: '5 min' },
  { value: '15', label: '15 min' },
  { value: '30', label: '30 min' },
  { value: '60', label: '1 hour' },
  { value: '120', label: '2 hours' },
];

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return [hours, minutes, seconds].map((n) => String(n).padStart(2, '0')).join(':');
  }
  return [minutes, seconds].map((n) => String(n).padStart(2, '0')).join(':');
}

export function TotalPnlBar() {
  const {
    totalPnlState,
    setTotalPnlEnabled,
    updateTotalPnlConfig,
    resetTotalPnl,
    completeTotalPnlResetCooldown,
    authState,
  } = useDeriv();

  const {
    isEnabled,
    totalPnl,
    sessionCount,
    tpHits,
    slHits,
    maxConsecutive,
    maxStake,
    targetAmount,
    resetDurationMinutes,
    resetEndsAt,
  } = totalPnlState;

  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (resetEndsAt === null) return;
    setNow(Date.now());
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 500);
    return () => clearInterval(interval);
  }, [resetEndsAt]);

  const remainingMs = resetEndsAt !== null ? Math.max(0, resetEndsAt - now) : 0;
  const isResetCooldownActive = resetEndsAt !== null && remainingMs > 0;
  const currency = authState.currency || 'USD';
  const hasData = totalPnl !== 0 || sessionCount > 0 || maxConsecutive > 0 || maxStake > 0 || resetEndsAt !== null;

  const isPositive = totalPnl > 0;
  const isNegative = totalPnl < 0;
  const formattedPnl = `${isPositive ? '+' : isNegative ? '-' : ''}$${Math.abs(totalPnl).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

  const parsedTarget = parseFloat(targetAmount || '0');

  return (
    <div
      className={cn(
        "bg-card border rounded-xl px-3 py-2.5 md:px-5 md:py-3 shadow-sm flex flex-col gap-2.5 transition-colors",
        isResetCooldownActive
          ? "border-amber-500/40"
          : isEnabled
            ? "border-primary/25"
            : "border-white/5"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className={cn(
            "flex flex-wrap items-center gap-3 sm:gap-5 min-w-0 transition-opacity",
            !isEnabled && "opacity-50"
          )}
        >
          {/* Total PnL */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={cn(
                "w-8 h-8 md:w-9 md:h-9 rounded-lg border flex items-center justify-center shrink-0",
                isPositive
                  ? "bg-green-500/10 border-green-500/20 text-green-500"
                  : isNegative
                    ? "bg-red-500/10 border-red-500/20 text-red-500"
                    : "bg-white/5 border-white/10 text-muted-foreground"
              )}
            >
              {isPositive ? (
                <TrendingUp className="w-4 h-4" />
              ) : isNegative ? (
                <TrendingDown className="w-4 h-4" />
              ) : (
                <Wallet className="w-4 h-4" />
              )}
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-[9px] font-black uppercase tracking-widest text-muted-foreground leading-none">
                Total PnL
              </span>
              <div className="flex items-baseline gap-1.5 mt-1">
                <span
                  className={cn(
                    "text-base md:text-lg font-code font-black tabular-nums leading-none",
                    isPositive ? "text-green-500" : isNegative ? "text-red-500" : "text-foreground"
                  )}
                >
                  {formattedPnl}
                </span>
                <span className="text-[9px] font-bold uppercase text-muted-foreground leading-none">
                  {currency}
                </span>
              </div>
            </div>
          </div>

          <div className="h-8 w-px bg-white/10 shrink-0" aria-hidden="true" />

          {/* Session Counter */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 md:w-9 md:h-9 rounded-lg bg-primary/10 border border-primary/20 text-primary flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4" />
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-[9px] font-black uppercase tracking-widest text-muted-foreground leading-none">
                Sessions
              </span>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-base md:text-lg font-code font-black tabular-nums leading-none text-foreground">
                  {sessionCount}
                </span>
                {sessionCount > 0 && (
                  <span className="text-[9px] font-code font-bold uppercase leading-none whitespace-nowrap">
                    <span className="text-green-500">{tpHits} TP</span>
                    <span className="text-muted-foreground mx-1">·</span>
                    <span className="text-red-500">{slHits} SL</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="h-8 w-px bg-white/10 shrink-0" aria-hidden="true" />

          {/* Max Consecutive Losses Across Sessions */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={cn(
                "w-8 h-8 md:w-9 md:h-9 rounded-lg border flex items-center justify-center shrink-0",
                maxConsecutive > 0
                  ? "bg-amber-500/10 border-amber-500/25 text-amber-400"
                  : "bg-white/5 border-white/10 text-muted-foreground"
              )}
            >
              <Flame className="w-4 h-4" />
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-[9px] font-black uppercase tracking-widest text-muted-foreground leading-none whitespace-nowrap">
                Max Consecutive
              </span>
              <div className="flex items-baseline gap-1.5 mt-1">
                <span
                  className={cn(
                    "text-base md:text-lg font-code font-black tabular-nums leading-none",
                    maxConsecutive > 0 ? "text-amber-400" : "text-foreground"
                  )}
                >
                  {maxConsecutive}
                </span>
                <span className="text-[9px] font-bold uppercase text-muted-foreground leading-none">
                  LOSSES
                </span>
              </div>
            </div>
          </div>

          <div className="h-8 w-px bg-white/10 shrink-0" aria-hidden="true" />

          {/* Max Stake ($) Across Sessions */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={cn(
                "w-8 h-8 md:w-9 md:h-9 rounded-lg border flex items-center justify-center shrink-0",
                maxStake > 0
                  ? "bg-primary/10 border-primary/25 text-primary"
                  : "bg-white/5 border-white/10 text-muted-foreground"
              )}
            >
              <DollarSign className="w-4 h-4" />
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-[9px] font-black uppercase tracking-widest text-muted-foreground leading-none whitespace-nowrap">
                Max Stake
              </span>
              <div className="flex items-baseline gap-1.5 mt-1">
                <span
                  className={cn(
                    "text-base md:text-lg font-code font-black tabular-nums leading-none",
                    maxStake > 0 ? "text-primary" : "text-foreground"
                  )}
                >
                  ${maxStake.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
                <span className="text-[9px] font-bold uppercase text-muted-foreground leading-none">
                  {currency}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Short Target + Reset Time Column + Toggle + Reset Button */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg border border-white/10 bg-white/[0.03]">
            <div className="flex flex-col">
              <Label
                htmlFor="total-pnl-target-input"
                className="text-[8px] font-black uppercase tracking-wider text-muted-foreground leading-none mb-0.5"
              >
                Target ($)
              </Label>
              <Input
                id="total-pnl-target-input"
                type="number"
                min="0"
                step="1"
                placeholder="500"
                disabled={isResetCooldownActive}
                value={targetAmount}
                onChange={(e) => updateTotalPnlConfig({ targetAmount: e.target.value })}
                aria-label="Total PnL Target"
                className="h-6 w-16 px-1.5 py-0 text-xs font-code font-bold bg-background border-white/10"
              />
            </div>

            <div className="h-7 w-px bg-white/10 mx-0.5" aria-hidden="true" />

            <div className="flex flex-col">
              <Label
                htmlFor="total-pnl-reset-time"
                className="text-[8px] font-black uppercase tracking-wider text-muted-foreground leading-none mb-0.5"
              >
                Reset Time
              </Label>
              <Select
                value={resetDurationMinutes || '5'}
                onValueChange={(val) => updateTotalPnlConfig({ resetDurationMinutes: val })}
                disabled={isResetCooldownActive}
              >
                <SelectTrigger
                  id="total-pnl-reset-time"
                  aria-label="Total PnL Reset Countdown Duration"
                  className="h-6 w-[82px] px-1.5 py-0 text-[11px] font-code font-bold bg-background border-white/10"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RESET_TIME_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value} className="text-xs font-code font-bold">
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex items-center gap-2 px-2.5 h-8 md:h-9 rounded-lg border border-white/10 bg-white/5">
            <Label
              htmlFor="total-pnl-toggle"
              className={cn(
                "text-[10px] font-black uppercase tracking-wider cursor-pointer select-none leading-none",
                isEnabled ? "text-primary" : "text-muted-foreground"
              )}
            >
              {isEnabled ? "Enabled" : "Disabled"}
            </Label>
            <Switch
              id="total-pnl-toggle"
              checked={isEnabled}
              onCheckedChange={setTotalPnlEnabled}
              aria-label="Enable or disable Total PnL auto-session tracking"
            />
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={resetTotalPnl}
            disabled={!hasData}
            aria-label="Reset Total PnL"
            className={cn(
              "h-8 md:h-9 px-3 text-[10px] font-black uppercase tracking-wider border-white/10 bg-white/5 hover:bg-red-500/10 hover:text-red-400 hover:border-red-500/30 transition-colors shrink-0",
              !hasData && "opacity-40 cursor-not-allowed hover:bg-white/5 hover:text-foreground hover:border-white/10"
            )}
          >
            <RotateCcw className="w-3 h-3 mr-1.5" />
            Reset Total PnL
          </Button>
        </div>
      </div>

      {isResetCooldownActive && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Timer className="w-4 h-4 text-amber-400 shrink-0 animate-pulse" />
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="font-black uppercase tracking-wider text-amber-400">
                Reset Mode Active
              </span>
              {Number.isFinite(parsedTarget) && parsedTarget > 0 && (
                <span className="text-amber-200/80 font-medium">
                  Target ${parsedTarget.toFixed(2)} reached — resets Total PnL &amp; resumes trading automatically
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <span className="text-sm font-code font-black tabular-nums text-amber-300 bg-black/30 px-2.5 py-0.5 rounded border border-amber-500/30">
              {formatCountdown(remainingMs)}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => completeTotalPnlResetCooldown(true)}
              className="h-7 px-2.5 text-[10px] font-black uppercase tracking-wider border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
            >
              <Play className="w-3 h-3 mr-1" />
              Resume Now
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
