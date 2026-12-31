/**
 * @fileOverview Multi-account live Copy Trade engine.
 * Supports both modern Deriv Options REST/OTP tokens (api.derivws.com) and
 * classic Deriv WebSocket API tokens (ws.derivws.com / ws.binaryws.com).
 * Zero server-side storage: tokens stay exclusively in the user's browser.
 */

import { DEFAULT_DERIV_APP_ID, fetchDerivAccounts } from '@/lib/deriv-client';

export type CopierAuthMode = 'rest_otp' | 'legacy_ws';

export interface CopyAccountInfo {
  account_id: string;
  account_type: string;
  currency: string;
  balance: number;
  is_virtual: boolean;
  displayName: string;
  email?: string;
}

export interface CopierAccountConfig {
  id: string;
  label: string;
  token: string;
  authMode: CopierAuthMode;
  accounts: CopyAccountInfo[];
  activeAccountId: string;
  enabled: boolean;
  createdAt: number;
}

export interface CopierTradeRecord {
  id: string;
  copierId: string;
  copierLabel: string;
  accountId: string;
  isVirtualAccount: boolean;
  contractId?: string | number;
  masterTradeId: string;
  symbol: string;
  contractType: string;
  type: string;
  barrier?: number | string;
  stake: number;
  payout?: number;
  profit: number;
  status: 'open' | 'won' | 'lost' | 'error';
  error?: string;
  timestamp: number;
  settledAt?: number;
  currency: string;
  source: 'single' | 'multi';
}

export interface CopyTradeSignal {
  masterTradeId: string;
  symbol: string;
  contractType: string;
  type: string;
  barrier?: number | string;
  stake: number;
  currency: string;
  duration: number;
  durationUnit: string;
  timestamp: number;
  source: 'single' | 'multi';
  isVirtualTrade: false;
  /** Copiers already dispatched atomically inside Master's own bulk-purchase request */
  excludeCopierIds?: string[];
}

export interface AtomicCopierTarget {
  copierId: string;
  copierLabel: string;
  token: string;
  accountId: string;
  currency: string;
  isVirtual: boolean;
}

export interface AtomicCopierResultItem {
  copierId: string;
  accountId: string;
  ok: boolean;
  contractId?: string | number;
  buyPrice?: number;
  payout?: number;
  error?: string;
}

export interface AtomicCopierPendingEvent {
  batchId: string;
  signal: Omit<CopyTradeSignal, 'excludeCopierIds'>;
  targets: AtomicCopierTarget[];
}

export interface AtomicCopierResultEvent {
  batchId: string;
  masterContractId?: string | number;
  results: AtomicCopierResultItem[];
}

export const COPY_ACCOUNTS_STORAGE_KEY = 'dedge_copy_trade_accounts_v1';
export const COPY_HISTORY_STORAGE_KEY = 'dedge_copy_trade_history_v1';
export const MAX_COPY_HISTORY_RECORDS = 1500;

export const LEGACY_WS_ENDPOINTS = [
  `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(DEFAULT_DERIV_APP_ID)}`,
  `wss://ws.binaryws.com/websockets/v3?app_id=74546`,
];

type CopySignalListener = (signal: CopyTradeSignal) => void;
type AtomicCopierProvider = (isVirtual: boolean, masterAccountId?: string) => AtomicCopierTarget[];
type AtomicPendingListener = (event: AtomicCopierPendingEvent) => void;
type AtomicResultListener = (event: AtomicCopierResultEvent) => void;

const signalListeners = new Set<CopySignalListener>();
const atomicPendingListeners = new Set<AtomicPendingListener>();
const atomicResultListeners = new Set<AtomicResultListener>();
let atomicCopierProvider: AtomicCopierProvider | null = null;
const recentMasterIds = new Map<string, number>();

export function registerAtomicCopierProvider(provider: AtomicCopierProvider | null): void {
  atomicCopierProvider = provider;
}

/**
 * Synchronously retrieves active REST/OTP copiers matching the Master account mode (demo/real)
 * so Master can include them directly in the SAME single bulk-purchase request (zero tick delay).
 */
export function getActiveAtomicCopiers(
  isVirtual: boolean,
  masterAccountId?: string
): AtomicCopierTarget[] {
  if (!atomicCopierProvider) return [];
  try {
    return atomicCopierProvider(isVirtual, masterAccountId) || [];
  } catch {
    return [];
  }
}

export function registerAtomicCopierListeners(
  onPending: AtomicPendingListener,
  onResult: AtomicResultListener
): () => void {
  atomicPendingListeners.add(onPending);
  atomicResultListeners.add(onResult);
  return () => {
    atomicPendingListeners.delete(onPending);
    atomicResultListeners.delete(onResult);
  };
}

export function emitAtomicCopierPending(event: AtomicCopierPendingEvent): void {
  atomicPendingListeners.forEach((fn) => {
    try {
      fn(event);
    } catch (err) {
      console.error('Atomic copy pending listener error:', err);
    }
  });
}

export function emitAtomicCopierResults(event: AtomicCopierResultEvent): void {
  atomicResultListeners.forEach((fn) => {
    try {
      fn(event);
    } catch (err) {
      console.error('Atomic copy result listener error:', err);
    }
  });
}

export function registerCopyTradeListener(listener: CopySignalListener): () => void {
  signalListeners.add(listener);
  return () => {
    signalListeners.delete(listener);
  };
}

/**
 * Fire-and-forget live trade broadcast to all active copier accounts not already in Master's atomic batch.
 * Called synchronously BEFORE awaiting Master's HTTP response so copiers fire on the exact same tick.
 */
export function emitLiveTradeToCopiers(signal: CopyTradeSignal): void {
  if (signalListeners.size === 0) return;
  if (!signal.masterTradeId || !(signal.stake > 0) || !signal.symbol) return;

  const now = Date.now();
  if (recentMasterIds.size > 200) {
    for (const [k, ts] of recentMasterIds.entries()) {
      if (now - ts > 30000) recentMasterIds.delete(k);
    }
  }
  if (recentMasterIds.has(signal.masterTradeId)) return;
  recentMasterIds.set(signal.masterTradeId, now);

  signalListeners.forEach((listener) => {
    try {
      listener(signal);
    } catch (err) {
      console.error('Copy trade listener error:', err);
    }
  });
}

export function normalizeContractType(typeOrContract: string): string {
  const upper = String(typeOrContract || '').trim().toUpperCase();
  if (!upper) return 'DIGITOVER';
  if (
    upper.startsWith('DIGIT') ||
    upper === 'CALL' ||
    upper === 'PUT' ||
    upper === 'CALLE' ||
    upper === 'PUTE'
  ) {
    return upper;
  }
  return `DIGIT${upper}`;
}

export function needsBarrierForContract(contractType: string): boolean {
  const upper = contractType.toUpperCase();
  return (
    upper === 'DIGITOVER' ||
    upper === 'DIGITUNDER' ||
    upper === 'DIGITMATCH' ||
    upper === 'DIGITDIFF'
  );
}

export function formatShortContract(contractType: string, barrier?: number | string): string {
  const clean = contractType.toUpperCase().replace(/^DIGIT/, '');
  if (needsBarrierForContract(contractType) && barrier !== undefined && barrier !== '') {
    return `${clean} ${barrier}`;
  }
  return clean;
}

export interface ConnectCopierResult {
  ok: boolean;
  authMode?: CopierAuthMode;
  accounts?: CopyAccountInfo[];
  defaultAccountId?: string;
  error?: string;
}

function authorizeViaLegacyWs(
  endpoint: string,
  token: string,
  timeoutMs = 8000
): Promise<ConnectCopierResult> {
  return new Promise((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;
    const finish = (res: ConnectCopierResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
          }
        } catch {
          // ignore close errors
        }
      }
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: 'Connection timed out while verifying Deriv token.' });
    }, timeoutMs);

    try {
      ws = new WebSocket(endpoint);
    } catch (err: any) {
      finish({ ok: false, error: err?.message || 'Unable to open WebSocket connection.' });
      return;
    }

    ws.onopen = () => {
      try {
        ws?.send(JSON.stringify({ authorize: token }));
      } catch (err: any) {
        finish({ ok: false, error: err?.message || 'Failed to send authorize request.' });
      }
    };

    ws.onmessage = (event) => {
      let data: any = null;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (data?.msg_type !== 'authorize') return;
      if (data.error) {
        finish({ ok: false, error: data.error.message || 'Invalid Deriv API token.' });
        return;
      }
      const auth = data.authorize;
      if (!auth?.loginid) {
        finish({ ok: false, error: 'Deriv did not return an account login ID.' });
        return;
      }

      const activeId = String(auth.loginid);
      const isVirtual = Boolean(auth.is_virtual) || activeId.startsWith('VRTC');
      const activeAccount: CopyAccountInfo = {
        account_id: activeId,
        account_type: isVirtual ? 'demo' : 'real',
        currency: String(auth.currency || 'USD'),
        balance: Number(auth.balance) || 0,
        is_virtual: isVirtual,
        displayName: isVirtual ? 'Demo Account' : `${auth.currency || 'USD'} Real Account`,
        ...(auth.email ? { email: String(auth.email) } : {}),
      };

      finish({
        ok: true,
        authMode: 'legacy_ws',
        accounts: [activeAccount],
        defaultAccountId: activeId,
      });
    };

    ws.onerror = () => {
      finish({ ok: false, error: 'WebSocket connection error while authorizing token.' });
    };

    ws.onclose = () => {
      finish({ ok: false, error: 'WebSocket closed before authorization completed.' });
    };
  });
}

/**
 * Connects and loads account details for a user-supplied Deriv API token.
 * Tries the modern Deriv Options REST API first (supports multi-account Real/Demo switching),
 * then transparently falls back to classic Deriv WebSocket API tokens.
 */
export async function connectAndLoadCopierAccounts(rawToken: string): Promise<ConnectCopierResult> {
  const token = rawToken.trim();
  if (!token) {
    return { ok: false, error: 'Please paste a Deriv API token.' };
  }

  // 1) Try modern Deriv Options REST endpoint (returns both Real & Demo accounts)
  let restError = '';
  try {
    const restRes = await fetchDerivAccounts(token);
    if (restRes.ok && Array.isArray(restRes.data) && restRes.data.length > 0) {
      const accounts: CopyAccountInfo[] = restRes.data.map((a) => ({
        account_id: a.account_id,
        account_type: a.account_type,
        currency: a.currency || 'USD',
        balance: Number(a.balance) || 0,
        is_virtual: Boolean(a.is_virtual),
        displayName: a.displayName || (a.is_virtual ? 'Demo Wallet' : `${a.currency || 'USD'} Wallet`),
        ...(a.email ? { email: a.email } : {}),
      }));
      // Prefer real if present? No, default safely to demo if available, else first account
      const preferred = accounts.find((a) => a.is_virtual) || accounts[0];
      return {
        ok: true,
        authMode: 'rest_otp',
        accounts,
        defaultAccountId: preferred.account_id,
      };
    }
    restError = restRes.error || '';
  } catch (err: any) {
    restError = err?.message || '';
  }

  // 2) Fallback: classic Deriv WebSocket API token
  let lastWsError = '';
  for (const endpoint of LEGACY_WS_ENDPOINTS) {
    const wsRes = await authorizeViaLegacyWs(endpoint, token, 7500);
    if (wsRes.ok) return wsRes;
    lastWsError = wsRes.error || lastWsError;
    // If Deriv explicitly rejected the token, don't waste time trying the backup endpoint
    if (
      lastWsError.toLowerCase().includes('invalid') ||
      lastWsError.toLowerCase().includes('token') ||
      lastWsError.toLowerCase().includes('disabled') ||
      lastWsError.toLowerCase().includes('expired')
    ) {
      break;
    }
  }

  return {
    ok: false,
    error: lastWsError || restError || 'Unable to authorize Deriv API token.',
  };
}

export function loadSavedCopiers(): CopierAccountConfig[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(COPY_ACCOUNTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((c) => c && typeof c.id === 'string')
      .map((c) => ({
        id: c.id,
        label: typeof c.label === 'string' ? c.label : 'Copier',
        token: typeof c.token === 'string' ? c.token : '',
        authMode: c.authMode === 'legacy_ws' ? 'legacy_ws' : 'rest_otp',
        accounts: Array.isArray(c.accounts) ? c.accounts : [],
        activeAccountId: typeof c.activeAccountId === 'string' ? c.activeAccountId : '',
        enabled: Boolean(c.enabled),
        createdAt: Number(c.createdAt) || Date.now(),
      }));
  } catch {
    return [];
  }
}

export function saveCopiers(copiers: CopierAccountConfig[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(COPY_ACCOUNTS_STORAGE_KEY, JSON.stringify(copiers));
  } catch {
    // ignore storage quota errors
  }
}

export function loadSavedCopyHistory(): CopierTradeRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(COPY_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_COPY_HISTORY_RECORDS);
  } catch {
    return [];
  }
}

export function saveCopyHistory(records: CopierTradeRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      COPY_HISTORY_STORAGE_KEY,
      JSON.stringify(records.slice(0, MAX_COPY_HISTORY_RECORDS))
    );
  } catch {
    // ignore storage quota errors
  }
}

export function maskToken(token: string): string {
  const clean = token.trim();
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
