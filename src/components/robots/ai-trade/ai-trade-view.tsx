"use client";

import React from 'react';
import { TradeControls } from './trade-controls';
import { AIAnalysisPanel } from './ai-analysis-panel';
import { TradeHistory } from '@/components/dashboard/trade-history';

export function AITradeView() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        <TradeControls />
        <AIAnalysisPanel />
      </div>
      <TradeHistory className="w-full" />
    </div>
  );
}
