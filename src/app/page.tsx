"use client";

import React from 'react';
import { useDeriv, DerivProvider } from '@/components/deriv-provider';
import { LoginView } from '@/components/auth/login-view';
import { Header } from '@/components/dashboard/header';
import { TickTape } from '@/components/dashboard/tick-tape';
import { TotalPnlBar } from '@/components/dashboard/total-pnl-bar';
import { OverUnderBar } from '@/components/dashboard/over-under-bar';
import { MultiMarketLiveDesk } from '@/components/dashboard/multi-market-live-desk';
import { MultiMarketLiveProvider } from '@/components/multi-market-live-provider';
import { CopyTradeProvider } from '@/components/copy-trade-provider';
import { CopyTradeWindow } from '@/components/dashboard/copy-trade-window';
import { AdminView } from '@/components/admin/admin-view';
import { Loader2, PartyPopper, ShieldAlert, WifiOff, RefreshCw } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

// Isolated Robot Views
import { AIAnalyzerView } from '@/components/robots/ai-analyzer/ai-analyzer-view';
import { AITradeView } from '@/components/robots/ai-trade/ai-trade-view';
import { OverUnderMagicView } from '@/components/robots/over-under-magic/over-under-magic-view';
import { DigitMatchView } from '@/components/robots/digit-match/digit-match-view';
import { ContinuityView } from '@/components/robots/continuity/continuity-view';
import { MagicBoxView } from '@/components/robots/magic-box/magic-box-view';
import { CalculationDexView } from '@/components/robots/calculation-dex/calculation-dex-view';

function RobotView() {
  const { activeRobotId } = useDeriv();

  switch (activeRobotId) {
    case 'ai_analyzer':
      return <AIAnalyzerView />;
    case 'ai_trade':
      return <AITradeView />;
    case 'over_under_magic':
      return <OverUnderMagicView />;
    case 'digit_match':
      return <DigitMatchView />;
    case 'continuity':
      return <ContinuityView />;
    case 'magic_box':
      return <MagicBoxView />;
    case 'calculation_dex':
      return <CalculationDexView />;
    default:
      return (
        <div className="flex flex-col items-center justify-center p-20 border-2 border-dashed border-white/5 rounded-3xl bg-white/5 opacity-60">
          <Loader2 className="w-8 h-8 text-primary animate-spin mb-4" />
          <h3 className="text-xl font-black uppercase italic tracking-tighter text-foreground">
            Initializing Protocol...
          </h3>
        </div>
      );
  }
}

function AppContent() {
  const {
    authState,
    isInitializing,
    isAuthorizing,
    terminalMessage,
    acknowledgeTerminalMessage,
    isConnected,
    refreshCountdown,
  } = useDeriv();

  if (isInitializing || isAuthorizing) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4">
        <Loader2 className="w-10 h-10 text-primary animate-spin" />
        <p className="text-sm font-bold uppercase tracking-widest text-muted-foreground">
          {isAuthorizing ? 'Authenticating Protocol...' : 'Synchronizing Protocol...'}
        </p>
      </div>
    );
  }

  if (!authState.isLoggedIn) return <LoginView />;
  if (authState.isAdmin) return <AdminView />;

  return (
    <div className="flex flex-col min-h-screen w-full bg-background overflow-x-hidden">
      <Header />
      {!isConnected && (
        <div
          role="status"
          aria-live="polite"
          className="w-full border-b border-red-500/30 bg-red-500/10 px-3 md:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-red-400"
        >
          <div className="flex items-center gap-2 min-w-0">
            <WifiOff className="w-4 h-4 shrink-0 animate-pulse" />
            <div className="flex flex-col sm:flex-row sm:items-center sm:gap-2 min-w-0">
              <span className="text-[11px] font-black uppercase tracking-wider whitespace-nowrap">
                WebSocket Disconnected
              </span>
              <span className="text-[10px] font-medium opacity-85 truncate">
                {refreshCountdown !== null
                  ? 'Network ceased — background auto-refresh active and will resume trading once restored.'
                  : 'Persistent WebSocket mode — reconnecting stream without refreshing...'}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-[10px] font-code font-bold uppercase tracking-wider shrink-0">
            <RefreshCw className="w-3 h-3 animate-spin" />
            <span>
              {refreshCountdown === 0
                ? 'Checking network...'
                : refreshCountdown !== null
                  ? `Auto-refresh check in ${refreshCountdown}s`
                  : 'Reconnecting WebSocket...'}
            </span>
          </div>
        </div>
      )}

      <main className="flex-1 p-3 md:p-6 lg:p-8 max-w-7xl mx-auto w-full space-y-4 md:space-y-5">
        <section><TickTape /></section>
        <section><TotalPnlBar /></section>
        <section><MultiMarketLiveDesk /></section>
        <section><OverUnderBar /></section>
        <RobotView />
      </main>

      <footer className="border-t border-white/5 bg-card py-5 mt-auto">
        <div className="max-w-7xl mx-auto px-6 flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 bg-white/5 rounded flex items-center justify-center text-primary font-bold text-[10px]">DE</div>
            <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-bold">
              D.EDGE Intelligence &copy; 2026
            </p>
          </div>
        </div>
      </footer>

      <AlertDialog open={terminalMessage !== null} onOpenChange={(open) => !open && acknowledgeTerminalMessage()}>
        <AlertDialogContent className="border-2 border-primary/20 shadow-2xl bg-[#0B0D17] text-white max-w-[500px] p-0 overflow-hidden">
          <div className="p-8">
            <AlertDialogHeader className="space-y-4">
              <AlertDialogTitle className="flex items-start gap-4 text-2xl font-black italic tracking-tighter text-left">
                {terminalMessage?.type === 'tp' ? (
                  <PartyPopper className="w-10 h-10 text-green-500 shrink-0" />
                ) : (
                  <ShieldAlert className="w-10 h-10 text-red-500 shrink-0" />
                )}
                <span>{terminalMessage?.title}</span>
              </AlertDialogTitle>
              <AlertDialogDescription className="text-md font-medium leading-relaxed pt-2 text-slate-400 text-left">
                {terminalMessage?.description}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="pt-8">
              <AlertDialogAction
                onClick={acknowledgeTerminalMessage}
                className="w-full h-14 font-black uppercase tracking-widest bg-primary hover:bg-primary/90 text-white text-lg rounded-xl"
              >
                OKAY
              </AlertDialogAction>
            </AlertDialogFooter>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      <CopyTradeWindow />
    </div>
  );
}

export default function Home() {
  return (
    <DerivProvider>
      <MultiMarketLiveProvider>
        <CopyTradeProvider>
          <AppContent />
        </CopyTradeProvider>
      </MultiMarketLiveProvider>
    </DerivProvider>
  );
}
