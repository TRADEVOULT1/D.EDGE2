"use client";

import React, { useState } from 'react';
import { useDeriv } from '@/components/deriv-provider';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { BarChart3, Binary, Target, Clock, Minimize2, Maximize2, Zap } from 'lucide-react';
import { cn } from '@/lib/utils';
import { format } from 'date-fns';

export function AnalysisResults() {
  const { historicalAnalysis, isMonitoringDex, isHunterEnabled, isHunterActive } = useDeriv();
  const [isMinimized, setIsMinimized] = useState(false);

  if (!historicalAnalysis) {
    return (
      <Card
        className={cn(
          "bg-card border-white/5 flex flex-col overflow-hidden transition-all duration-200 w-full",
          isMinimized ? "h-auto" : "h-auto"
        )}
      >
        <CardHeader className="p-3 bg-background border-b border-white/5">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-[11px] font-black uppercase text-primary tracking-[0.12em] flex items-center gap-2">
              <BarChart3 className="w-3.5 h-3.5" /> Top 3 Targets (Horizontal)
            </CardTitle>
            <button
              type="button"
              onClick={() => setIsMinimized((prev) => !prev)}
              aria-label={isMinimized ? "Maximize Top 3 Targets" : "Minimize Top 3 Targets"}
              aria-expanded={!isMinimized}
              title={isMinimized ? "Maximize" : "Minimize"}
              className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-white/10 transition-colors shrink-0"
            >
              {isMinimized ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
            </button>
          </div>
        </CardHeader>
        {!isMinimized && (
          <div className="flex flex-col items-center justify-center p-6 text-center opacity-60">
            <Binary className="w-8 h-8 text-primary/25 mb-2" />
            <h3 className="text-xs font-black uppercase text-muted-foreground tracking-widest">
              Awaiting Discovery
            </h3>
            <p className="text-[10px] text-muted-foreground/70 mt-1">
              Run pattern analysis to map the top 3 horizontal target cards
            </p>
          </div>
        )}
      </Card>
    );
  }

  const { discoveredPatterns, totalSamples, lastDiscoveryEpoch } = historicalAnalysis;
  const bestPattern = discoveredPatterns[0];
  const top3Patterns = discoveredPatterns.slice(0, 3);

  return (
    <Card
      className={cn(
        "bg-card border-primary/20 shadow-md flex flex-col overflow-hidden animate-in fade-in duration-300 w-full",
        isMinimized ? "h-auto" : "h-auto"
      )}
    >
      <CardHeader className="p-3 bg-background border-b border-white/5">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-[11px] font-black uppercase text-primary tracking-[0.12em] flex items-center gap-2">
              <BarChart3 className="w-3.5 h-3.5" /> Top 3 Targets
            </CardTitle>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-[9px] font-code font-bold border-primary/20 text-primary tabular-nums">
                Samples: {totalSamples}
              </Badge>
              <div className="hidden sm:flex items-center gap-1.5 text-[9px] font-semibold text-muted-foreground">
                <Clock className="w-2.5 h-2.5" />
                {format(lastDiscoveryEpoch, 'HH:mm:ss')}
              </div>
              <button
                type="button"
                onClick={() => setIsMinimized((prev) => !prev)}
                aria-label={isMinimized ? "Maximize Top 3 Targets" : "Minimize Top 3 Targets"}
                aria-expanded={!isMinimized}
                title={isMinimized ? "Maximize" : "Minimize"}
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-white/10 transition-colors shrink-0"
              >
                {isMinimized ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        </div>
      </CardHeader>

      {!isMinimized && (
        <div className="p-3 space-y-3 bg-background/50">
          {isMonitoringDex && bestPattern && (
            <div className="p-2.5 bg-primary/10 border border-primary/25 rounded-lg flex items-center justify-between gap-3">
              <span className="text-[9px] font-black text-primary uppercase flex items-center gap-1 tracking-widest shrink-0">
                <Target className="w-3 h-3" />{' '}
                {isHunterEnabled
                  ? isHunterActive
                    ? 'Hunter Active · Loss Recovery'
                    : 'Hunter Armed · Waiting Signal'
                  : 'Hunt Active'}
              </span>
              <div className="flex items-center gap-3">
                <span className="text-[10px] font-code font-black text-foreground tracking-[0.15em]">
                  Seq: {bestPattern.sequence}
                </span>
                <span
                  className={cn(
                    "text-[10px] font-black uppercase",
                    bestPattern.bestOutcome.match(/EVEN|OVER/) ? "text-green-400" : "text-red-400"
                  )}
                >
                  {bestPattern.bestOutcome}
                </span>
              </div>
            </div>
          )}

          {/* Horizontal Line of Top 3 Targets (1, 2, 3) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {top3Patterns.length === 0 ? (
              <div className="col-span-3 text-center py-6 text-muted-foreground italic text-xs">
                No high-strength patterns found
              </div>
            ) : (
              top3Patterns.map((p, idx) => {
                const isPrimaryActive = isMonitoringDex && ((isHunterEnabled && isHunterActive) || idx === 0);
                return (
                  <div
                    key={idx}
                    className={cn(
                      "p-3 rounded-xl border transition-all flex flex-col justify-between gap-2 relative bg-card",
                      isPrimaryActive
                        ? "border-primary/50 bg-primary/10 shadow-sm"
                        : "border-white/10 hover:border-white/20"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="w-5 h-5 rounded-full bg-white/5 border border-white/10 flex items-center justify-center font-code text-[10px] font-bold text-primary">
                          #{idx + 1}
                        </span>
                        <span
                          className={cn(
                            "text-[10px] font-black uppercase px-2 py-0.5 rounded border",
                            p.bestOutcome.match(/EVEN|OVER/)
                              ? "bg-green-500/10 border-green-500/30 text-green-400"
                              : "bg-red-500/10 border-red-500/30 text-red-400"
                          )}
                        >
                          {p.bestOutcome}
                        </span>
                      </div>
                      <span className="font-code tabular-nums font-black text-xs text-green-400">
                        {p.confidence.toFixed(1)}%
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/5">
                      <span className="font-code font-black text-base tracking-widest text-foreground">
                        {p.sequence}
                      </span>
                      <span className="font-code text-[10px] font-semibold text-muted-foreground">
                        {Math.floor(p.occurrences)}x hits
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
