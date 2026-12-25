/**
 * @fileOverview Browser-only persistent payout checklist store backed by localStorage.
 * Replaces the Node.js fs/cookie store so the app works natively on GitHub Pages.
 */

import type { PayoutChecklistEntry, PayoutChecklistSource } from './deriv-types';
import { calcPayoutRatioFromSettlement, formatContractLabel } from './simulation-engine';
import { getContractYieldKey } from './ratio-recovery';

export const PAYOUT_CHECKLIST_STORAGE_KEY = 'deriv_payout_checklist';

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function round4(val: number): number {
  return Math.round((val + Number.EPSILON) * 10000) / 10000;
}

function getSourceRank(source: PayoutChecklistSource): number {
  switch (source) {
    case 'manual':
      return 4;
    case 'deriv_settlement':
      return 3;
    case 'deriv_contract':
    case 'deriv_balance':
      return 2;
    case 'deriv_proposal':
    default:
      return 1;
  }
}

export function normalizeContractType(type: string): string {
  const clean = String(type || '').toUpperCase().replace(/^DIGIT/, '');
  return clean.startsWith('DIGIT') ? clean : `DIGIT${clean}`;
}

export function buildChecklistKey(
  symbol: string,
  contractType: string,
  barrier?: number | string
): string {
  const normalized = normalizeContractType(contractType);
  return `${String(symbol || 'R_10').toUpperCase()}_${getContractYieldKey(normalized, barrier)}`;
}

export function loadClientPayoutChecklist(): Record<string, PayoutChecklistEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(PAYOUT_CHECKLIST_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Record<string, PayoutChecklistEntry> = {};
    for (const [key, item] of Object.entries(parsed)) {
      const entry = item as PayoutChecklistEntry;
      if (entry && Number.isFinite(Number(entry.payoutRatio)) && Number(entry.payoutRatio) > 0.01) {
        result[key] = entry;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveClientPayoutChecklist(map: Record<string, PayoutChecklistEntry>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PAYOUT_CHECKLIST_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Non-fatal if storage quota is full or blocked
  }
}

export interface RecordClientSettlementInput {
  symbol: string;
  contractType: string;
  barrier?: number;
  stake: number;
  profit?: number;
  totalPayout?: number;
  appProfit?: number;
  contractId?: string | number;
  source?: PayoutChecklistSource;
}

export function recordClientPayoutSettlement(
  input: RecordClientSettlementInput,
  currentMap?: Record<string, PayoutChecklistEntry>
): {
  entry: PayoutChecklistEntry | null;
  checklist: Record<string, PayoutChecklistEntry>;
  parityMatched: boolean;
  correctedProfit: number | null;
} {
  const checklist = currentMap ? { ...currentMap } : loadClientPayoutChecklist();
  const symbol = String(input.symbol || 'R_10').toUpperCase();
  const contractType = normalizeContractType(input.contractType);
  const barrier =
    input.barrier !== undefined && input.barrier !== null && !Number.isNaN(Number(input.barrier))
      ? Math.floor(Number(input.barrier))
      : undefined;
  const stake = Number(input.stake);
  if (!Number.isFinite(stake) || stake <= 0 || !contractType) {
    return { entry: null, checklist, parityMatched: true, correctedProfit: null };
  }

  const key = buildChecklistKey(symbol, contractType, barrier);
  const existing = checklist[key];
  const source: PayoutChecklistSource = input.source || 'deriv_settlement';

  const wonProfit = input.profit !== undefined && Number(input.profit) > 0 ? Number(input.profit) : undefined;
  const computedRatio = calcPayoutRatioFromSettlement(stake, wonProfit, input.totalPayout);

  const correctedProfit =
    input.profit !== undefined && Number.isFinite(Number(input.profit))
      ? round2(Number(input.profit))
      : null;

  const parityMatched =
    input.appProfit !== undefined && correctedProfit !== null
      ? Math.abs(Number(input.appProfit) - correctedProfit) <= 0.02
      : true;

  if (!computedRatio) {
    if (existing && input.appProfit !== undefined && correctedProfit !== null) {
      const updatedExisting: PayoutChecklistEntry = {
        ...existing,
        lastAppProfit: round2(Number(input.appProfit)),
        settlementSynced: parityMatched,
        lastContractId: input.contractId ?? existing.lastContractId,
        updatedAt: Date.now(),
      };
      const nextMap = { ...checklist, [key]: updatedExisting };
      saveClientPayoutChecklist(nextMap);
      return { entry: updatedExisting, checklist: nextMap, parityMatched, correctedProfit };
    }
    return { entry: existing || null, checklist, parityMatched, correctedProfit };
  }

  const ratio = round4(computedRatio);
  const existingRank = existing ? getSourceRank(existing.source) : 0;
  const incomingRank = getSourceRank(source);

  if (
    existing &&
    existing.verified &&
    (existing.verifiedTradesCount || 0) >= 2 &&
    Number.isFinite(existing.payoutRatio) &&
    existing.payoutRatio > 0.01 &&
    source !== 'manual'
  ) {
    return {
      entry: existing,
      checklist,
      parityMatched,
      correctedProfit,
    };
  }

  if (existing && incomingRank < existingRank) {
    return {
      entry: existing,
      checklist,
      parityMatched:
        input.appProfit !== undefined && wonProfit !== undefined
          ? Math.abs(Number(input.appProfit) - wonProfit) <= 0.02
          : parityMatched,
      correctedProfit,
    };
  }

  const expectedNet = round2(stake * ratio);
  const netProfitToStore = wonProfit !== undefined ? round2(wonProfit) : expectedNet;
  const totalPayoutToStore =
    input.totalPayout !== undefined && Number(input.totalPayout) > stake
      ? round2(Number(input.totalPayout))
      : round2(stake + netProfitToStore);

  const isVerifiedSource = source !== 'deriv_proposal';
  const isNewContract =
    isVerifiedSource &&
    input.contractId !== undefined &&
    String(input.contractId) !== String(existing?.lastContractId || '');

  const prevCount = existing?.verifiedTradesCount || 0;
  const nextCount = isVerifiedSource
    ? (existing ? (isNewContract ? prevCount + 1 : Math.max(1, prevCount)) : 1)
    : prevCount;

  const entry: PayoutChecklistEntry = {
    key,
    symbol,
    contractType,
    barrier,
    label: formatContractLabel(contractType, barrier),
    lastStake: round2(stake),
    lastSettlementProfit: netProfitToStore,
    lastSettlementPayout: totalPayoutToStore,
    payoutRatio: ratio,
    payoutPercent: round2(ratio * 100),
    source,
    verified: isVerifiedSource || Boolean(existing?.verified),
    verifiedTradesCount: nextCount,
    lastContractId: input.contractId ?? existing?.lastContractId,
    lastAppProfit: input.appProfit !== undefined ? round2(Number(input.appProfit)) : existing?.lastAppProfit,
    settlementSynced: parityMatched,
    updatedAt: Date.now(),
  };

  const nextMap = { ...checklist, [key]: entry };
  saveClientPayoutChecklist(nextMap);
  return { entry, checklist: nextMap, parityMatched, correctedProfit };
}
