"use client";

import React from 'react';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ShieldAlert } from 'lucide-react';
import { cn } from '@/lib/utils';

interface MaximumLimitControlProps {
  mode: 'consecutive' | 'stake';
  consecutiveValue: string;
  stakeValue: string;
  action: 'reset' | 'stop';
  disabled?: boolean;
  currentLevel?: number;
  className?: string;
  onModeChange: (mode: 'consecutive' | 'stake') => void;
  onConsecutiveChange: (value: string) => void;
  onStakeChange: (value: string) => void;
  onActionChange: (action: 'reset' | 'stop') => void;
}

export function MaximumLimitControl({
  mode,
  consecutiveValue,
  stakeValue,
  action,
  disabled = false,
  currentLevel = 0,
  className,
  onModeChange,
  onConsecutiveChange,
  onStakeChange,
  onActionChange,
}: MaximumLimitControlProps) {
  return (
    <div className={cn('space-y-1', className)}>
      <div className="flex items-center justify-between gap-2">
        <Label className="text-[9px] font-bold uppercase text-amber-400 flex items-center gap-1">
          <ShieldAlert className="w-3 h-3 shrink-0" />
          Maximum
        </Label>
        {mode === 'consecutive' && currentLevel > 0 && (
          <span className="text-[9px] font-code font-black text-amber-400 tabular-nums">
            {currentLevel}/{consecutiveValue || '∞'}
          </span>
        )}
      </div>

      <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5">
        <Select
          disabled={disabled}
          value={mode}
          onValueChange={(v) => onModeChange(v as 'consecutive' | 'stake')}
        >
          <SelectTrigger className="h-9 flex-1 min-w-[138px] text-[11px] font-semibold bg-background border-amber-500/30">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="consecutive" className="text-xs">
              Max Consecutives
            </SelectItem>
            <SelectItem value="stake" className="text-xs">
              Max Stake ($)
            </SelectItem>
          </SelectContent>
        </Select>

        {mode === 'consecutive' ? (
          <Input
            type="number"
            min="1"
            step="1"
            placeholder="e.g. 5"
            disabled={disabled}
            value={consecutiveValue}
            onChange={(e) => onConsecutiveChange(e.target.value)}
            className="h-9 w-20 shrink-0 font-code text-xs tabular-nums font-bold border-amber-500/30 bg-background"
          />
        ) : (
          <Input
            type="number"
            min="0.35"
            step="0.5"
            placeholder="e.g. 5"
            disabled={disabled}
            value={stakeValue}
            onChange={(e) => onStakeChange(e.target.value)}
            className="h-9 w-20 shrink-0 font-code text-xs tabular-nums font-bold border-amber-500/30 bg-background"
          />
        )}

        <div className="grid grid-cols-2 gap-0.5 h-9 p-0.5 rounded-md border border-amber-500/30 bg-background shrink-0">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onActionChange('reset')}
            className={cn(
              'px-2.5 rounded text-[10px] font-black uppercase tracking-wider transition-colors',
              action === 'reset'
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground hover:bg-white/5',
              disabled && 'opacity-50 cursor-not-allowed'
            )}
          >
            Reset
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onActionChange('stop')}
            className={cn(
              'px-2.5 rounded text-[10px] font-black uppercase tracking-wider transition-colors',
              action === 'stop'
                ? 'bg-red-500 text-white shadow-sm'
                : 'text-muted-foreground hover:text-foreground hover:bg-white/5',
              disabled && 'opacity-50 cursor-not-allowed'
            )}
          >
            Stop
          </button>
        </div>
      </div>
    </div>
  );
}
