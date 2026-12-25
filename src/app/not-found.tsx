"use client";

import React from 'react';
import Link from 'next/link';
import { Zap, ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col items-center justify-center p-6 text-center gap-6">
      <div className="w-14 h-14 bg-primary/15 border border-primary/30 rounded-2xl flex items-center justify-center text-primary">
        <Zap className="w-7 h-7" />
      </div>
      <div className="space-y-2 max-w-md">
        <h1 className="text-4xl font-black italic uppercase tracking-tighter">404</h1>
        <p className="text-sm font-medium text-muted-foreground">
          This route could not be found. Return to the D.EDGE trading terminal.
        </p>
      </div>
      <Button asChild className="font-bold gap-2">
        <Link href="/">
          <ArrowLeft className="w-4 h-4" />
          Back to D.EDGE
        </Link>
      </Button>
    </div>
  );
}
