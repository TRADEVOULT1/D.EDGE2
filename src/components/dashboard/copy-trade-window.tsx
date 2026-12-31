"use client";

import React, { useMemo, useState } from 'react';
import {
  useCopyTrade,
  CopierViewModel,
} from '@/components/copy-trade-provider';
import { formatShortContract, maskToken, round2 } from '@/lib/copy-trade-engine';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Copy,
  Plus,
  Minus,
  Maximize2,
  Minimize2,
  X,
  KeyRound,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  Trash2,
  ChevronDown,
  ChevronRight,
  History,
  Unlink,
  AlertCircle,
  CheckCircle2,
  Pause,
  Play,
  Wallet,
} from 'lucide-react';
import { cn } from '@/lib/utils';

function formatMoney(value: number, currency = 'USD', signed = false): string {
  const num = Number.isFinite(value) ? value : 0;
  const abs = Math.abs(num).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const prefix = signed ? (num > 0 ? '+' : num < 0 ? '-' : '') : num < 0 ? '-' : '';
  return `${prefix}${currency === 'USD' ? '$' : ''}${abs}${currency !== 'USD' ? ` ${currency}` : ''}`;
}

function formatMarket(symbol: string): string {
  if (!symbol) return '-';
  const oneSecMatch = symbol.match(/^1HZ(\d+)V$/i);
  if (oneSecMatch) return `${oneSecMatch[1]}(1s)`;
  return symbol.replace('R_', '').replace('VOL', '').trim();
}

function formatTradeTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

interface CopierRowCardProps {
  copier: CopierViewModel;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onViewHistory: () => void;
}

function CopierRowCard({
  copier,
  isExpanded,
  onToggleExpand,
  onViewHistory,
}: CopierRowCardProps) {
  const {
    authorizeCopier,
    disconnectCopierToken,
    switchCopierAccount,
    setCopierEnabled,
    updateCopierLabel,
    refreshCopierBalance,
    removeCopier,
  } = useCopyTrade();

  const [tokenInput, setTokenInput] = useState(copier.token || '');
  const [showToken, setShowToken] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const hasToken = Boolean(copier.token && copier.activeAccount);
  const demoAccounts = copier.accounts.filter((a) => a.is_virtual);
  const realAccounts = copier.accounts.filter((a) => !a.is_virtual);
  const hasMultipleAccounts = copier.accounts.length > 1;
  const activeIsVirtual = copier.activeAccount?.is_virtual ?? false;

  const handleConnect = async () => {
    const clean = tokenInput.trim();
    if (!clean) {
      setLocalError('Paste a Deriv API token first.');
      return;
    }
    setLocalError(null);
    setIsConnecting(true);
    const res = await authorizeCopier(copier.id, clean, copier.label);
    setIsConnecting(false);
    if (!res.ok) {
      setLocalError(res.error || 'Could not authorize token.');
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await refreshCopierBalance(copier.id);
    setIsRefreshing(false);
  };

  const handleDisconnect = () => {
    disconnectCopierToken(copier.id);
    setTokenInput('');
    setLocalError(null);
  };

  const handleSwitchType = (targetVirtual: boolean) => {
    const candidates = targetVirtual ? demoAccounts : realAccounts;
    if (candidates.length === 0) return;
    switchCopierAccount(copier.id, candidates[0].account_id);
  };

  const statusDotClass =
    copier.connectionStatus === 'connected'
      ? 'bg-emerald-400'
      : copier.connectionStatus === 'connecting' || copier.connectionStatus === 'reconnecting'
        ? 'bg-amber-400 animate-pulse'
        : copier.connectionStatus === 'error'
          ? 'bg-red-500'
          : 'bg-slate-500';

  const displayError = localError || copier.connectionError;

  return (
    <div
      className={cn(
        'rounded-xl border transition-colors bg-[#0F1322]/90',
        copier.enabled && hasToken
          ? 'border-primary/30'
          : 'border-white/10 opacity-90'
      )}
    >
      {/* Compact Row Header */}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <button
          type="button"
          onClick={onToggleExpand}
          className="flex items-center gap-2 min-w-0 flex-1 text-left"
          aria-expanded={isExpanded}
        >
          {isExpanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
          )}
          <span className={cn('w-2 h-2 rounded-full shrink-0', statusDotClass)} />
          <span className="text-xs font-bold text-foreground truncate max-w-[110px]">
            {copier.label}
          </span>
          {copier.activeAccount ? (
            <>
              <Badge
                variant="outline"
                className={cn(
                  'text-[9px] font-black uppercase px-1.5 py-0 h-4 shrink-0',
                  activeIsVirtual
                    ? 'border-orange-400/40 text-orange-400 bg-orange-400/10'
                    : 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10'
                )}
              >
                {activeIsVirtual ? 'DEMO' : 'REAL'}
              </Badge>
              <span className="hidden sm:inline font-code text-[10px] text-muted-foreground shrink-0">
                {copier.activeAccount.account_id}
              </span>
              <span className="font-code tabular-nums text-[11px] font-bold text-foreground shrink-0">
                {formatMoney(copier.activeAccount.balance, copier.activeAccount.currency)}
              </span>
            </>
          ) : (
            <span className="text-[10px] font-medium text-muted-foreground italic truncate">
              No token connected
            </span>
          )}
        </button>

        {/* Right Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          {hasToken && (
            <button
              type="button"
              onClick={onViewHistory}
              title="Filter trade history to this copier"
              className={cn(
                'font-code tabular-nums text-[11px] font-black px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/10 transition-colors',
                copier.stats.netPnl > 0
                  ? 'text-emerald-400'
                  : copier.stats.netPnl < 0
                    ? 'text-red-400'
                    : 'text-muted-foreground'
              )}
            >
              {formatMoney(copier.stats.netPnl, copier.activeAccount?.currency || 'USD', true)}
            </button>
          )}
          <Switch
            checked={copier.enabled && hasToken}
            onCheckedChange={(checked) => setCopierEnabled(copier.id, checked)}
            disabled={!hasToken}
            aria-label={`Toggle copy trading for ${copier.label}`}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => removeCopier(copier.id)}
            title="Remove copier"
            aria-label={`Remove ${copier.label}`}
            className="h-6 w-6 text-muted-foreground hover:text-red-400 hover:bg-red-500/10"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      {/* Expanded Body */}
      {isExpanded && (
        <div className="border-t border-white/5 px-3 py-3 space-y-3 bg-black/20">
          {/* Label + Stats Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <span className="text-[10px] font-bold uppercase text-muted-foreground shrink-0">
                Name
              </span>
              <Input
                value={copier.label}
                onChange={(e) => updateCopierLabel(copier.id, e.target.value)}
                placeholder="Copier name"
                className="h-7 text-xs bg-background/80 border-white/10 max-w-[160px]"
              />
            </div>
            {hasToken && (
              <div className="flex items-center gap-3 text-[10px] font-code tabular-nums">
                <span className="text-muted-foreground">
                  Trades: <strong className="text-foreground">{copier.stats.total}</strong>
                </span>
                <span className="text-emerald-400">
                  W: <strong>{copier.stats.won}</strong>
                </span>
                <span className="text-red-400">
                  L: <strong>{copier.stats.lost}</strong>
                </span>
                {copier.stats.errors > 0 && (
                  <span className="text-amber-400">
                    Err: <strong>{copier.stats.errors}</strong>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* API Token Input */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                <KeyRound className="w-3 h-3 text-primary" /> Deriv API Token
              </label>
              {hasToken && (
                <span className="text-[10px] font-code text-muted-foreground">
                  Saved: {maskToken(copier.token)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Input
                  type={showToken ? 'text' : 'password'}
                  value={tokenInput}
                  onChange={(e) => {
                    setTokenInput(e.target.value);
                    if (localError) setLocalError(null);
                  }}
                  placeholder="Paste Deriv API token..."
                  className="h-8 text-xs font-code bg-background/90 border-white/10 pr-8"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleConnect();
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  aria-label={showToken ? 'Hide token' : 'Show token'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => void handleConnect()}
                disabled={isConnecting || !tokenInput.trim()}
                className="h-8 px-3 text-xs font-bold bg-primary hover:bg-primary/90 shrink-0"
              >
                {isConnecting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                    Loading
                  </>
                ) : hasToken ? (
                  'Update'
                ) : (
                  'Connect'
                )}
              </Button>
            </div>
          </div>

          {/* Connected Account Details & Real / Demo Switch */}
          {hasToken && copier.activeAccount && (
            <div className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Wallet
                    className={cn(
                      'w-4 h-4 shrink-0',
                      activeIsVirtual ? 'text-orange-400' : 'text-emerald-400'
                    )}
                  />
                  <div className="flex flex-col leading-tight min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-black uppercase text-foreground">
                        {activeIsVirtual ? 'Demo Account' : 'Real Account'}
                      </span>
                      <span className="text-[10px] font-code text-muted-foreground truncate">
                        {copier.activeAccount.account_id}
                      </span>
                    </div>
                    <span className="text-xs font-code tabular-nums font-black text-emerald-400">
                      {formatMoney(copier.activeAccount.balance, copier.activeAccount.currency)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleRefresh()}
                    disabled={isRefreshing}
                    title="Refresh balance"
                    className="h-7 px-2 text-[10px] font-bold border-white/10 bg-white/5 hover:bg-white/10"
                  >
                    <RefreshCw className={cn('w-3 h-3 mr-1', isRefreshing && 'animate-spin')} />
                    Sync
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleDisconnect}
                    title="Disconnect token"
                    className="h-7 px-2 text-[10px] font-bold text-muted-foreground hover:text-red-400 hover:bg-red-500/10"
                  >
                    <Unlink className="w-3 h-3 mr-1" />
                    Unlink
                  </Button>
                </div>
              </div>

              {/* Real <-> Demo Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-white/5">
                {demoAccounts.length > 0 && realAccounts.length > 0 ? (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-bold uppercase text-muted-foreground mr-1">
                      Mode
                    </span>
                    <button
                      type="button"
                      onClick={() => handleSwitchType(true)}
                      className={cn(
                        'px-2.5 py-1 rounded text-[10px] font-black uppercase tracking-wider border transition-colors',
                        activeIsVirtual
                          ? 'bg-orange-400/20 border-orange-400/50 text-orange-300'
                          : 'bg-white/5 border-white/10 text-muted-foreground hover:text-foreground'
                      )}
                    >
                      Demo
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSwitchType(false)}
                      className={cn(
                        'px-2.5 py-1 rounded text-[10px] font-black uppercase tracking-wider border transition-colors',
                        !activeIsVirtual
                          ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                          : 'bg-white/5 border-white/10 text-muted-foreground hover:text-foreground'
                      )}
                    >
                      Real
                    </button>
                  </div>
                ) : (
                  <span className="text-[10px] text-muted-foreground">
                    Token bound to {activeIsVirtual ? 'Demo' : 'Real'} account. Paste a{' '}
                    {activeIsVirtual ? 'Real' : 'Demo'} token to switch.
                  </span>
                )}

                {hasMultipleAccounts && (
                  <select
                    value={copier.activeAccount.account_id}
                    onChange={(e) => switchCopierAccount(copier.id, e.target.value)}
                    aria-label="Select copier wallet"
                    className="h-7 rounded border border-white/10 bg-background px-2 text-[10px] font-code text-foreground"
                  >
                    {copier.accounts.map((acc) => (
                      <option key={acc.account_id} value={acc.account_id}>
                        {acc.is_virtual ? 'DEMO' : 'REAL'} · {acc.account_id} ({acc.balance.toFixed(2)} {acc.currency})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Connection status pill */}
              <div className="flex items-center justify-between text-[10px]">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  {copier.connectionStatus === 'connected' ? (
                    <>
                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                      <span className="text-emerald-400 font-bold">Live stream connected</span>
                    </>
                  ) : copier.connectionStatus === 'connecting' ||
                    copier.connectionStatus === 'reconnecting' ? (
                    <>
                      <Loader2 className="w-3 h-3 text-amber-400 animate-spin" />
                      <span className="text-amber-400 font-bold capitalize">
                        {copier.connectionStatus}...
                      </span>
                    </>
                  ) : copier.connectionStatus === 'error' ? (
                    <>
                      <AlertCircle className="w-3 h-3 text-red-400" />
                      <span className="text-red-400 font-bold">Disconnected</span>
                    </>
                  ) : (
                    <span>Idle</span>
                  )}
                </span>
                <span className="text-muted-foreground uppercase text-[9px] font-bold">
                  {copier.authMode === 'rest_otp' ? 'API v1 / OTP' : 'Classic WS'}
                </span>
              </div>
            </div>
          )}

          {displayError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[11px] text-red-300">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-400" />
              <span className="break-words">{displayError}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function CopyTradeWindow() {
  const {
    isOpen,
    isMinimized,
    closeCopyTrade,
    toggleMinimize,
    copiers,
    history,
    combinedStats,
    connectedCount,
    enabledCount,
    selectedHistoryCopierId,
    setSelectedHistoryCopierId,
    addCopierSlot,
    setAllCopiersEnabled,
    clearCopierHistory,
  } = useCopyTrade();

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [isFullscreen, setIsFullscreen] = useState(false);

  const filteredHistory = useMemo(() => {
    if (selectedHistoryCopierId === 'all') return history;
    return history.filter((r) => r.copierId === selectedHistoryCopierId);
  }, [history, selectedHistoryCopierId]);

  const activeStats = useMemo(() => {
    if (selectedHistoryCopierId === 'all') return combinedStats;
    const copier = copiers.find((c) => c.id === selectedHistoryCopierId);
    return (
      copier?.stats || {
        total: 0,
        open: 0,
        won: 0,
        lost: 0,
        errors: 0,
        netPnl: 0,
        winRate: 0,
      }
    );
  }, [combinedStats, copiers, selectedHistoryCopierId]);

  const handleAddCopier = () => {
    const newId = addCopierSlot();
    setExpandedIds((prev) => ({ ...prev, [newId]: true }));
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const hasConnectedCopier = copiers.some((c) => c.token && c.activeAccountId);

  if (!isOpen) return null;

  // Minimized floating dock bar
  if (isMinimized) {
    return (
      <div
        role="region"
        aria-label="Copy Trade minimized bar"
        className="fixed bottom-4 right-4 z-[60] flex items-center gap-3 rounded-xl border border-primary/40 bg-[#0B0D17]/95 backdrop-blur-md shadow-2xl shadow-black/60 px-3.5 py-2.5 text-foreground"
      >
        <button
          type="button"
          onClick={toggleMinimize}
          className="flex items-center gap-2.5 text-left"
        >
          <div className="w-7 h-7 rounded-lg bg-primary/20 border border-primary/30 flex items-center justify-center text-primary shrink-0">
            <Copy className="w-3.5 h-3.5" />
          </div>
          <div className="flex flex-col leading-tight">
            <span className="text-[11px] font-black uppercase tracking-wider text-foreground flex items-center gap-1.5">
              Copy Trade
              <span
                className={cn(
                  'w-1.5 h-1.5 rounded-full',
                  enabledCount > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'
                )}
              />
            </span>
            <span className="text-[10px] font-code tabular-nums text-muted-foreground">
              {enabledCount}/{copiers.length} active ·{' '}
              <span
                className={cn(
                  'font-bold',
                  combinedStats.netPnl > 0
                    ? 'text-emerald-400'
                    : combinedStats.netPnl < 0
                      ? 'text-red-400'
                      : 'text-foreground'
                )}
              >
                {formatMoney(combinedStats.netPnl, 'USD', true)}
              </span>
            </span>
          </div>
        </button>
        <div className="flex items-center gap-1 pl-1 border-l border-white/10">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={toggleMinimize}
            title="Maximize Copy Trade"
            aria-label="Maximize Copy Trade"
            className="h-7 w-7 hover:bg-white/10"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={closeCopyTrade}
            title="Close Copy Trade window"
            aria-label="Close Copy Trade window"
            className="h-7 w-7 hover:bg-red-500/15 hover:text-red-400"
          >
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-label="Copy Trade"
      className={cn(
        'fixed z-[60] flex flex-col rounded-2xl border border-primary/35 bg-[#0B0D17]/98 backdrop-blur-xl shadow-2xl shadow-black/80 overflow-hidden',
        isFullscreen
          ? 'inset-2 md:inset-6'
          : 'inset-x-2 bottom-2 top-16 sm:top-auto sm:left-auto sm:right-4 sm:bottom-4 sm:w-[560px] md:w-[640px] sm:max-h-[82vh]'
      )}
    >
      {/* Window Header */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-white/10 bg-[#101426] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-primary/20 border border-primary/30 flex items-center justify-center text-primary shrink-0">
            <Copy className="w-3.5 h-3.5" />
          </div>
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-xs sm:text-sm font-black uppercase italic tracking-tight text-foreground whitespace-nowrap">
              Copy Trade
            </h2>
            <Badge
              variant="outline"
              className={cn(
                'text-[9px] font-black uppercase px-1.5 py-0 h-4 shrink-0',
                connectedCount > 0
                  ? 'border-emerald-500/40 text-emerald-400 bg-emerald-500/10'
                  : 'border-white/15 text-muted-foreground'
              )}
            >
              {connectedCount} Live
            </Badge>
            <span
              className={cn(
                'hidden sm:inline font-code tabular-nums text-[11px] font-black',
                combinedStats.netPnl > 0
                  ? 'text-emerald-400'
                  : combinedStats.netPnl < 0
                    ? 'text-red-400'
                    : 'text-muted-foreground'
              )}
            >
              {formatMoney(combinedStats.netPnl, 'USD', true)}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {hasConnectedCopier && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setAllCopiersEnabled(enabledCount === 0)}
              className={cn(
                'h-7 px-2 text-[10px] font-bold gap-1',
                enabledCount > 0
                  ? 'text-amber-400 hover:bg-amber-500/10'
                  : 'text-emerald-400 hover:bg-emerald-500/10'
              )}
            >
              {enabledCount > 0 ? (
                <>
                  <Pause className="w-3 h-3" /> Pause
                </>
              ) : (
                <>
                  <Play className="w-3 h-3" /> Resume
                </>
              )}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={toggleMinimize}
            title="Minimize"
            aria-label="Minimize Copy Trade"
            className="h-7 w-7 hover:bg-white/10"
          >
            <Minus className="w-3.5 h-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? 'Restore size' : 'Expand window'}
            aria-label={isFullscreen ? 'Restore Copy Trade size' : 'Expand Copy Trade window'}
            className="h-7 w-7 hover:bg-white/10"
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={closeCopyTrade}
            title="Close"
            aria-label="Close Copy Trade"
            className="h-7 w-7 hover:bg-red-500/15 hover:text-red-400"
          >
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-4">
        {/* Copiers Section */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-black uppercase tracking-wider text-muted-foreground">
                Copier Accounts ({copiers.length})
              </span>
              <span className="text-[10px] text-emerald-400 font-bold">
                {enabledCount} active
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={handleAddCopier}
              className="h-7 px-2.5 text-[11px] font-bold bg-primary hover:bg-primary/90 gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Add Copier
            </Button>
          </div>

          {copiers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-6 text-center space-y-3">
              <KeyRound className="w-7 h-7 text-primary/70 mx-auto" />
              <div className="space-y-1">
                <p className="text-xs font-bold text-foreground">
                  No copier accounts yet
                </p>
                <p className="text-[11px] text-muted-foreground max-w-[320px] mx-auto">
                  Add one or more Deriv API tokens. Every live trade on your main account copies immediately to all active copiers.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={handleAddCopier}
                className="h-8 px-4 text-xs font-bold bg-primary hover:bg-primary/90 gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> Add First Copier
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              {copiers.map((copier) => (
                <CopierRowCard
                  key={copier.id}
                  copier={copier}
                  isExpanded={
                    expandedIds[copier.id] ?? (!copier.token || copiers.length === 1)
                  }
                  onToggleExpand={() => toggleExpand(copier.id)}
                  onViewHistory={() => setSelectedHistoryCopierId(copier.id)}
                />
              ))}
            </div>
          )}
        </section>

        {/* Copier Trade History Section */}
        <section className="rounded-xl border border-white/10 bg-[#0F1322]/90 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-white/5 bg-white/[0.02]">
            <div className="flex items-center gap-2 min-w-0">
              <History className="w-3.5 h-3.5 text-primary shrink-0" />
              <span className="text-[11px] font-black uppercase tracking-wider text-foreground whitespace-nowrap">
                Copy Trade History
              </span>
              <span className="text-[10px] font-code text-muted-foreground">
                ({filteredHistory.length})
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <select
                value={selectedHistoryCopierId}
                onChange={(e) => setSelectedHistoryCopierId(e.target.value)}
                aria-label="Filter copy trade history by copier"
                className="h-7 rounded border border-white/10 bg-background px-2 text-[10px] font-bold text-foreground max-w-[150px]"
              >
                <option value="all">All Copiers ({history.length})</option>
                {copiers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label} ({c.stats.total})
                  </option>
                ))}
              </select>
              {filteredHistory.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => clearCopierHistory(selectedHistoryCopierId)}
                  className="h-7 px-2 text-[10px] font-bold text-muted-foreground hover:text-red-400 hover:bg-red-500/10"
                >
                  Clear
                </Button>
              )}
            </div>
          </div>

          {/* KPI Strip */}
          <div className="grid grid-cols-5 gap-px bg-white/5 border-b border-white/5 text-center">
            {[
              { label: 'TRADES', value: String(activeStats.total), cls: 'text-foreground' },
              { label: 'WON', value: String(activeStats.won), cls: 'text-emerald-400' },
              { label: 'LOST', value: String(activeStats.lost), cls: 'text-red-400' },
              { label: 'WIN %', value: `${round2(activeStats.winRate)}%`, cls: 'text-foreground' },
              {
                label: 'NET PNL',
                value: formatMoney(activeStats.netPnl, 'USD', true),
                cls:
                  activeStats.netPnl > 0
                    ? 'text-emerald-400'
                    : activeStats.netPnl < 0
                      ? 'text-red-400'
                      : 'text-muted-foreground',
              },
            ].map((item) => (
              <div key={item.label} className="bg-[#0B0D17] py-1.5 px-1">
                <div className="text-[8px] font-black uppercase tracking-wider text-muted-foreground">
                  {item.label}
                </div>
                <div className={cn('text-[11px] font-code tabular-nums font-black', item.cls)}>
                  {item.value}
                </div>
              </div>
            ))}
          </div>

          {/* Table */}
          <div className="max-h-[260px] overflow-auto">
            {filteredHistory.length === 0 ? (
              <div className="py-8 text-center text-[11px] text-muted-foreground">
                No copied trades yet. Live trades on the main account will appear here instantly.
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-[#101426] text-[9px] font-black uppercase tracking-wider text-muted-foreground border-b border-white/5">
                  <tr>
                    <th className="py-1.5 px-2">Time</th>
                    <th className="py-1.5 px-2">Copier</th>
                    <th className="py-1.5 px-2">Mkt</th>
                    <th className="py-1.5 px-2">Contract</th>
                    <th className="py-1.5 px-2 text-right">Stake</th>
                    <th className="py-1.5 px-2 text-center">Status</th>
                    <th className="py-1.5 px-2 text-right">P/L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-[11px] font-code tabular-nums">
                  {filteredHistory.map((row) => (
                    <tr
                      key={row.id}
                      title={row.error || undefined}
                      className="hover:bg-white/[0.03] transition-colors"
                    >
                      <td className="py-1.5 px-2 text-muted-foreground whitespace-nowrap">
                        {formatTradeTime(row.timestamp)}
                      </td>
                      <td className="py-1.5 px-2 font-sans font-bold text-foreground whitespace-nowrap max-w-[100px] truncate">
                        {row.copierLabel}
                      </td>
                      <td className="py-1.5 px-2 text-foreground whitespace-nowrap">
                        {formatMarket(row.symbol)}
                      </td>
                      <td className="py-1.5 px-2 text-primary font-bold whitespace-nowrap">
                        {formatShortContract(row.contractType, row.barrier)}
                      </td>
                      <td className="py-1.5 px-2 text-right text-foreground whitespace-nowrap">
                        {row.stake.toFixed(2)}
                      </td>
                      <td className="py-1.5 px-2 text-center whitespace-nowrap">
                        {row.status === 'open' ? (
                          <span className="text-[9px] font-black uppercase text-amber-400">
                            OPEN
                          </span>
                        ) : row.status === 'won' ? (
                          <span className="text-[9px] font-black uppercase text-emerald-400">
                            WON
                          </span>
                        ) : row.status === 'lost' ? (
                          <span className="text-[9px] font-black uppercase text-red-400">
                            LOST
                          </span>
                        ) : (
                          <span
                            className="text-[9px] font-black uppercase text-amber-400 cursor-help"
                            title={row.error || 'Execution error'}
                          >
                            ERR
                          </span>
                        )}
                      </td>
                      <td
                        className={cn(
                          'py-1.5 px-2 text-right font-black whitespace-nowrap',
                          row.status === 'won'
                            ? 'text-emerald-400'
                            : row.status === 'lost'
                              ? 'text-red-400'
                              : 'text-muted-foreground'
                        )}
                      >
                        {row.status === 'open'
                          ? '...'
                          : row.status === 'error'
                            ? '—'
                            : formatMoney(row.profit, row.currency, true)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
