"use client";

import React from 'react';
import { CalculationDexControls } from './calculation-dex-controls';
import { AnalysisResults } from './analysis-results';
import { TradeHistory } from '@/components/dashboard/trade-history';

export function CalculationDexView() {
  return (
    <div className="space-y-4">
      {/* Top 3 Targets Horizontal Cards on Top */}
      <AnalysisResults />

      {/* Discovery Controls */}
      <CalculationDexControls />

      {/* Trade History below */}
      <TradeHistory className="w-full" />
    </div>
  );
}
