"use client";

import React, { useState } from 'react';
import { useDeriv } from '@/components/deriv-provider';
import { useCopyTrade } from '@/components/copy-trade-provider';
import { MarketSelector } from './market-selector';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  LogOut,
  Zap,
  ShieldCheck,
  RefreshCw,
  Timer,
  BookmarkCheck,
  BrainCircuit,
  Hash,
  Bot,
  Infinity as InfinityIcon,
  Microscope,
  Sparkles,
  Calculator,
  Layers,
  Copy,
} from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { RobotId } from '@/lib/deriv-types';

const ROBOT_STRATEGIES: {
  id: RobotId;
  name: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'calculation_dex', name: 'Calculation Dex', description: 'Deep Historical Sweep', icon: Calculator },
  { id: 'ai_trade', name: 'AI Trade', description: 'Neural Pattern Analysis', icon: BrainCircuit },
  { id: 'ai_analyzer', name: 'AI Analyzer', description: 'Smart Market Analysis', icon: Microscope },
  { id: 'over_under_magic', name: 'Over Under Magic', description: 'Neural Trigger Protocol', icon: Bot },
  { id: 'digit_match', name: 'Digit Match', description: 'Sequence Synchronizer', icon: Hash },
  { id: 'continuity', name: 'Continuity', description: 'Continuous Flow Protocol', icon: InfinityIcon },
  { id: 'magic_box', name: 'Magic Box', description: 'Price Dynamic Engine', icon: Sparkles },
];

export function Header() {
  const {
    authState,
    logout,
    switchAccount,
    isConnected,
    isReconnecting,
    refreshCountdown,
    sessionProtocol,
    setSaveSettingsEnabled,
    activeRobotId,
    setActiveRobotId,
  } = useDeriv();
  const { openCopyTrade, enabledCount, isOpen: isCopyOpen } = useCopyTrade();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const isSaveSettingsEnabled = sessionProtocol.isSaveSettingsEnabled;

  const handlePageRefresh = () => {
    setIsRefreshing(true);
    window.location.reload();
  };

  const activeAccount = authState.accounts[authState.activeAccountIndex];
  const isVirtualAccount = activeAccount?.is_virtual ?? Boolean(authState.isVirtual);
  const displayBalance = authState.balance ?? activeAccount?.balance ?? 0;
  const displayCurrency = authState.currency || activeAccount?.currency || 'USD';
  const formattedBalance = displayBalance.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const activeStrategy = ROBOT_STRATEGIES.find((s) => s.id === activeRobotId) || ROBOT_STRATEGIES[0];
  const ActiveStrategyIcon = activeStrategy.icon;

  const renderStrategySelect = (triggerClassName: string) => (
    <Select
      value={activeRobotId}
      onValueChange={(val) => setActiveRobotId(val as RobotId)}
    >
      <SelectTrigger
        aria-label="Select trading strategy"
        className={triggerClassName}
      >
        <SelectValue placeholder="Select Strategy">
          <div className="flex items-center gap-2 min-w-0">
            <ActiveStrategyIcon className="w-3.5 h-3.5 text-primary shrink-0" />
            <span className="truncate whitespace-nowrap text-xs font-bold text-foreground">
              {activeStrategy.name}
            </span>
          </div>
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {ROBOT_STRATEGIES.map((strategy) => {
          const Icon = strategy.icon;
          const isSelected = strategy.id === activeRobotId;
          return (
            <SelectItem key={strategy.id} value={strategy.id} className="py-2">
              <div className="flex items-center gap-2.5 min-w-[200px]">
                <Icon className={cn("w-4 h-4 shrink-0", isSelected ? "text-primary" : "text-muted-foreground")} />
                <div className="flex flex-col items-start min-w-0">
                  <span className="text-xs font-bold text-foreground whitespace-nowrap leading-tight">
                    {strategy.name}
                  </span>
                  <span className="text-[10px] text-muted-foreground leading-tight">
                    {strategy.description}
                  </span>
                </div>
              </div>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );

  const renderAccountSelect = (triggerClassName: string) => (
    <Select
      value={authState.activeAccountIndex.toString()}
      onValueChange={(val) => switchAccount(parseInt(val, 10))}
    >
      <SelectTrigger
        aria-label="Switch trading account"
        className={triggerClassName}
      >
        <SelectValue placeholder="Account">
          {activeAccount ? (
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={cn(
                  "w-2 h-2 rounded-full shrink-0",
                  activeAccount.is_virtual ? "bg-orange-400" : "bg-green-500"
                )}
              />
              <span className="text-[10px] font-black uppercase tracking-wider opacity-75 shrink-0">
                {activeAccount.is_virtual ? 'Demo' : 'Real'}
              </span>
              <span className="text-muted-foreground/50 shrink-0" aria-hidden="true">·</span>
              <span className="font-code text-xs font-bold truncate">
                {activeAccount.account_id}
              </span>
            </div>
          ) : null}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {authState.accounts.map((acc, idx) => (
          <SelectItem key={acc.account_id} value={idx.toString()}>
            <div className="flex items-center justify-between gap-4 min-w-[180px]">
              <div className="flex items-center gap-2 min-w-0">
                <div
                  className={cn(
                    "w-2 h-2 rounded-full shrink-0",
                    acc.is_virtual ? "bg-orange-400" : "bg-green-500"
                  )}
                />
                <div className="flex flex-col items-start min-w-0">
                  <span className="text-[9px] font-black uppercase opacity-60 leading-none">
                    {acc.is_virtual ? 'Demo' : 'Real'}
                  </span>
                  <span className="font-code text-xs font-semibold truncate">
                    {acc.account_id}
                  </span>
                </div>
              </div>
              {typeof acc.balance === 'number' && !Number.isNaN(acc.balance) && (
                <span className="font-code tabular-nums text-[11px] font-bold text-muted-foreground shrink-0">
                  {acc.balance.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}{' '}
                  {acc.currency || 'USD'}
                </span>
              )}
            </div>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <header className="w-full border-b bg-card/85 backdrop-blur-md shadow-sm md:sticky md:top-0 z-50">
      {/* Primary Top Row */}
      <div className="h-12 md:h-16 flex items-center justify-between gap-2 px-3 md:px-4 xl:px-6">
        <div className="flex items-center gap-2 md:gap-3 shrink-0">
          <div className="flex items-center gap-2 shrink-0">
            <div className="w-8 h-8 md:w-9 md:h-9 bg-primary rounded-lg md:rounded-xl flex items-center justify-center text-white shadow-lg shadow-primary/20 shrink-0">
              <Zap className="w-4 h-4 md:w-5 md:h-5" />
            </div>
            <div className="flex flex-col">
              <h1 className="text-base lg:text-lg font-black tracking-tight text-primary uppercase italic select-none hidden sm:block leading-none whitespace-nowrap">
                D.EDGE
              </h1>
              {!isConnected && (
                <span className="hidden sm:block text-[8px] font-black text-red-500 uppercase tracking-widest animate-pulse mt-0.5 whitespace-nowrap">
                  WebSocket Disconnected
                </span>
              )}
            </div>
          </div>

          <div className="hidden sm:block h-5 w-px bg-white/10 shrink-0" aria-hidden="true" />

          {/* Desktop/Tablet Strategies Dropdown */}
          <div className="hidden sm:flex items-center gap-1.5 shrink-0">
            <span className="hidden 2xl:flex text-xs font-bold tracking-tight text-muted-foreground items-center gap-1.5 whitespace-nowrap shrink-0">
              <Layers className="w-3.5 h-3.5 text-primary shrink-0" />
              Strategies
            </span>
            {renderStrategySelect(
              "w-[148px] lg:w-[165px] xl:w-[180px] h-9 bg-background border-primary/25 hover:border-primary/50 px-2.5 text-xs shrink-0"
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 md:gap-2 min-w-0 justify-end">
          {!isConnected && refreshCountdown !== null && (
            <Badge variant="destructive" className="hidden xl:flex bg-red-500/20 text-red-400 border-red-500/30 text-[9px] font-black uppercase tracking-widest px-2.5 py-1 items-center gap-1.5 shrink-0">
              <Timer className="w-3 h-3 animate-pulse" />
              {refreshCountdown === 0 ? 'Probing...' : `Auto-Refresh ${refreshCountdown}s`}
            </Badge>
          )}

          {isReconnecting && !isConnected && (
            <Badge variant="outline" className="hidden sm:flex border-primary/20 text-primary text-[9px] font-black uppercase tracking-widest px-3 py-1 items-center gap-2 shrink-0">
              <RefreshCw className="w-3 h-3 animate-spin" />
              Reconnecting...
            </Badge>
          )}

          <MarketSelector />

          {/* Copy Trade Trigger Button */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={openCopyTrade}
            aria-label="Open Copy Trade"
            title="Copy Trade"
            className={cn(
              "h-9 px-2.5 gap-1.5 text-xs font-bold border transition-colors shrink-0",
              isCopyOpen || enabledCount > 0
                ? "bg-primary/15 border-primary/40 text-primary hover:bg-primary/25"
                : "bg-white/5 border-white/10 text-foreground hover:bg-white/10"
            )}
          >
            <Copy className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline whitespace-nowrap">Copy Trade</span>
            {enabledCount > 0 && (
              <span className="px-1.5 py-0 rounded-full text-[9px] font-black bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                {enabledCount}
              </span>
            )}
          </Button>

          {/* Desktop Save Settings Toggle */}
          <div
            className={cn(
              "hidden lg:flex items-center gap-1.5 h-9 px-2 rounded-lg border transition-colors shrink-0",
              isSaveSettingsEnabled
                ? "bg-primary/10 border-primary/40 text-primary"
                : "bg-white/5 border-white/10 text-muted-foreground"
            )}
          >
            <BookmarkCheck
              className={cn(
                "w-3.5 h-3.5 shrink-0",
                isSaveSettingsEnabled ? "text-primary" : "text-muted-foreground"
              )}
            />
            <span className="hidden xl:inline text-[11px] font-bold tracking-tight whitespace-nowrap text-foreground">
              Save Settings
            </span>
            <Switch
              checked={isSaveSettingsEnabled}
              onCheckedChange={setSaveSettingsEnabled}
              aria-label="Save Settings"
            />
          </div>

          {/* Desktop Account Switcher */}
          {authState.accounts.length > 0 && (
            <div className="hidden lg:block shrink-0">
              {renderAccountSelect(
                "w-[140px] xl:w-[155px] h-9 text-xs font-bold bg-white/5 border-white/10 text-foreground px-2"
              )}
            </div>
          )}

          {/* Desktop Balance + Avatar */}
          <div className="hidden md:flex items-center gap-2.5 shrink-0">
            <div className="text-right flex flex-col">
              <div className="flex items-center gap-1 justify-end">
                <ShieldCheck className={cn("w-3 h-3", isVirtualAccount ? "text-orange-400" : "text-green-500")} />
                <span className={cn("text-[9px] font-black uppercase tracking-tighter whitespace-nowrap", isVirtualAccount ? "text-orange-400" : "text-green-500")}>
                  {isVirtualAccount ? 'Demo' : 'Real'} Account
                </span>
              </div>
              <p className="text-sm font-code tabular-nums font-black text-foreground tracking-tight whitespace-nowrap">
                {formattedBalance} <span className="text-[11px] font-bold text-muted-foreground">{displayCurrency}</span>
              </p>
            </div>
            <Avatar className="hidden 2xl:flex w-9 h-9 border-2 border-primary/20 ring-2 ring-background ring-offset-2 ring-offset-primary/20 shrink-0">
              <AvatarFallback className="bg-primary text-white font-bold text-[10px]">
                {isVirtualAccount ? 'DEMO' : 'REAL'}
              </AvatarFallback>
            </Avatar>
          </div>

          {/* Circular Page Refresh Button */}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={handlePageRefresh}
            aria-label="Refresh page"
            title="Refresh page"
            className="h-9 w-9 md:h-10 md:w-10 rounded-full border border-white/10 bg-white/5 hover:bg-white/10 text-foreground transition-all active:scale-95 shrink-0"
          >
            <RefreshCw className={cn("w-4 h-4", isRefreshing && "animate-spin")} />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={logout}
            aria-label="Sign out"
            className="h-9 w-9 md:h-10 md:w-10 hover:bg-red-500/10 hover:text-red-500 transition-all rounded-full shrink-0"
          >
            <LogOut className="w-4 h-4 md:w-5 md:h-5" />
          </Button>
        </div>
      </div>

      {/* Mobile Strategies Dropdown Strip */}
      <div className="flex sm:hidden items-center justify-between gap-2 px-3 py-1.5 border-t border-white/5 bg-background/60">
        <span className="text-xs font-bold tracking-tight text-muted-foreground flex items-center gap-1.5 whitespace-nowrap shrink-0">
          <Layers className="w-3.5 h-3.5 text-primary shrink-0" />
          Strategies
        </span>
        <div className="flex-1 min-w-0 max-w-[230px]">
          {renderStrategySelect(
            "w-full h-9 bg-background border-primary/25 px-2.5 text-xs"
          )}
        </div>
      </div>

      {/* Mobile & Tablet Account Switch & Balance Strip */}
      <div className="flex lg:hidden items-center justify-between gap-3 px-3 py-1.5 border-t border-white/5 bg-background/50">
        {authState.accounts.length > 0 ? (
          <div className="flex-1 min-w-0">
            {renderAccountSelect(
              "w-full h-9 text-xs font-bold bg-white/5 border-white/10 text-foreground px-2.5 rounded-lg"
            )}
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-xs font-bold text-muted-foreground min-w-0">
            <span className={cn("w-2 h-2 rounded-full shrink-0", isVirtualAccount ? "bg-orange-400" : "bg-green-500")} />
            <span className="truncate">{isVirtualAccount ? 'Demo Account' : 'Real Account'}</span>
          </div>
        )}

        <div className="flex md:hidden shrink-0 flex-col items-end justify-center text-right">
          <div className="flex items-center gap-1 justify-end">
            <ShieldCheck className={cn("w-3 h-3 shrink-0", isVirtualAccount ? "text-orange-400" : "text-green-500")} />
            <span className={cn("text-[9px] font-black uppercase tracking-wider leading-none whitespace-nowrap", isVirtualAccount ? "text-orange-400" : "text-green-500")}>
              {isVirtualAccount ? 'Demo' : 'Real'} Balance
            </span>
          </div>
          <p className="text-sm font-code tabular-nums font-black text-foreground tracking-tight leading-tight mt-0.5 whitespace-nowrap">
            {formattedBalance}{' '}
            <span className="text-[10px] font-bold text-muted-foreground">{displayCurrency}</span>
          </p>
        </div>
      </div>

      {/* Save Settings Strip (Tablet & Mobile below lg) */}
      <div className="flex lg:hidden items-center justify-between gap-3 px-3 py-1 border-t border-white/5 bg-card/60">
        <div className="flex items-center gap-2 min-w-0">
          <BookmarkCheck
            className={cn(
              "w-3.5 h-3.5 shrink-0",
              isSaveSettingsEnabled ? "text-primary" : "text-muted-foreground"
            )}
          />
          <span className="text-xs font-bold text-foreground whitespace-nowrap">
            Save Settings
          </span>
          <span className="text-muted-foreground/50 shrink-0" aria-hidden="true">·</span>
          <span
            className={cn(
              "text-[11px] font-semibold truncate",
              isSaveSettingsEnabled ? "text-primary" : "text-muted-foreground"
            )}
          >
            {isSaveSettingsEnabled ? 'Active' : 'Off'}
          </span>
        </div>
        <Switch
          checked={isSaveSettingsEnabled}
          onCheckedChange={setSaveSettingsEnabled}
          aria-label="Save Settings"
        />
      </div>
    </header>
  );
}
