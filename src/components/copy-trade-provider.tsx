"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { executeDerivBulkTrade, fetchDerivAccounts, requestDerivWsOtp } from '@/lib/deriv-client';
import {
  AtomicCopierTarget,
  connectAndLoadCopierAccounts,
  CopyAccountInfo,
  CopierAccountConfig,
  CopierTradeRecord,
  CopyTradeSignal,
  LEGACY_WS_ENDPOINTS,
  loadSavedCopyHistory,
  loadSavedCopiers,
  MAX_COPY_HISTORY_RECORDS,
  needsBarrierForContract,
  normalizeContractType,
  registerAtomicCopierListeners,
  registerAtomicCopierProvider,
  registerCopyTradeListener,
  round2,
  saveCopyHistory,
  saveCopiers,
} from '@/lib/copy-trade-engine';
import { toast } from '@/hooks/use-toast';

export type CopierConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export interface CopierStats {
  total: number;
  open: number;
  won: number;
  lost: number;
  errors: number;
  netPnl: number;
  winRate: number;
}

export interface CopierViewModel extends CopierAccountConfig {
  connectionStatus: CopierConnectionStatus;
  connectionError: string | null;
  activeAccount: CopyAccountInfo | null;
  stats: CopierStats;
}

interface CopierSocketRuntime {
  ws: WebSocket | null;
  pingTimer: ReturnType<typeof setInterval> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempts: number;
  endpointIndex: number;
  accountId: string;
  token: string;
  authMode: 'rest_otp' | 'legacy_ws';
  closingIntentionally: boolean;
  isAuthorized: boolean;
  pendingBuys: Map<string, { recordId: string; timer: ReturnType<typeof setTimeout> }>;
  pendingContracts: Set<string>;
}

interface CopyTradeContextValue {
  isOpen: boolean;
  isMinimized: boolean;
  openCopyTrade: () => void;
  closeCopyTrade: () => void;
  toggleMinimize: () => void;
  setIsMinimized: (value: boolean) => void;
  copiers: CopierViewModel[];
  history: CopierTradeRecord[];
  combinedStats: CopierStats;
  connectedCount: number;
  enabledCount: number;
  selectedHistoryCopierId: string; // 'all' or copier.id
  setSelectedHistoryCopierId: (id: string) => void;
  addCopierSlot: () => string;
  removeCopier: (id: string) => void;
  authorizeCopier: (
    id: string,
    token: string,
    label?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  disconnectCopierToken: (id: string) => void;
  switchCopierAccount: (id: string, accountId: string) => void;
  setCopierEnabled: (id: string, enabled: boolean) => void;
  setAllCopiersEnabled: (enabled: boolean) => void;
  updateCopierLabel: (id: string, label: string) => void;
  refreshCopierBalance: (id: string) => Promise<void>;
  clearCopierHistory: (copierId?: string) => void;
}

const CopyTradeContext = createContext<CopyTradeContextValue | null>(null);

function computeStats(records: CopierTradeRecord[]): CopierStats {
  let open = 0;
  let won = 0;
  let lost = 0;
  let errors = 0;
  let netPnl = 0;
  for (const r of records) {
    if (r.status === 'open') open += 1;
    else if (r.status === 'won') {
      won += 1;
      netPnl += r.profit;
    } else if (r.status === 'lost') {
      lost += 1;
      netPnl += r.profit;
    } else if (r.status === 'error') {
      errors += 1;
    }
  }
  const settled = won + lost;
  return {
    total: records.length,
    open,
    won,
    lost,
    errors,
    netPnl: round2(netPnl),
    winRate: settled > 0 ? round2((won / settled) * 100) : 0,
  };
}

function makeRecordId(copierId: string): string {
  return `copy-${copierId.slice(-6)}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export function CopyTradeProvider({ children }: { children: React.ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [configs, setConfigs] = useState<CopierAccountConfig[]>([]);
  const [history, setHistory] = useState<CopierTradeRecord[]>([]);
  const [statuses, setStatuses] = useState<
    Record<string, { status: CopierConnectionStatus; error: string | null }>
  >({});
  const [selectedHistoryCopierId, setSelectedHistoryCopierId] = useState<string>('all');
  const [hydrated, setHydrated] = useState(false);

  const mountedRef = useRef(true);
  const configsRef = useRef<CopierAccountConfig[]>([]);
  const historyRef = useRef<CopierTradeRecord[]>([]);
  const socketsRef = useRef<Map<string, CopierSocketRuntime>>(new Map());
  const contractToRecordRef = useRef<Map<string, { copierId: string; recordId: string }>>(
    new Map()
  );
  const atomicBatchRecordsRef = useRef<Map<string, Map<string, string>>>(new Map());

  // Keep refs in sync
  useEffect(() => {
    configsRef.current = configs;
  }, [configs]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  // Hydrate persisted copiers & history once on client mount
  useEffect(() => {
    const savedConfigs = loadSavedCopiers();
    const savedHistory = loadSavedCopyHistory();
    configsRef.current = savedConfigs;
    historyRef.current = savedHistory;
    setConfigs(savedConfigs);
    setHistory(savedHistory);
    setHydrated(true);
  }, []);

  // Persist changes after hydration
  useEffect(() => {
    if (!hydrated) return;
    saveCopiers(configs);
  }, [configs, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    saveCopyHistory(history);
  }, [history, hydrated]);

  const setCopierStatus = useCallback(
    (copierId: string, status: CopierConnectionStatus, error: string | null = null) => {
      if (!mountedRef.current) return;
      setStatuses((prev) => {
        const cur = prev[copierId];
        if (cur && cur.status === status && cur.error === error) return prev;
        return { ...prev, [copierId]: { status, error } };
      });
    },
    []
  );

  const updateCopierAccountBalance = useCallback(
    (copierId: string, accountId: string, balance: number, currency?: string) => {
      if (!mountedRef.current || !Number.isFinite(balance)) return;
      setConfigs((prev) =>
        prev.map((c) => {
          if (c.id !== copierId) return c;
          const nextAccounts = c.accounts.map((a) =>
            a.account_id === accountId
              ? { ...a, balance, ...(currency ? { currency } : {}) }
              : a
          );
          return { ...c, accounts: nextAccounts };
        })
      );
    },
    []
  );

  const appendTradeRecord = useCallback((record: CopierTradeRecord) => {
    if (!mountedRef.current) return;
    setHistory((prev) => [record, ...prev].slice(0, MAX_COPY_HISTORY_RECORDS));
  }, []);

  const patchTradeRecord = useCallback(
    (recordId: string, patch: Partial<CopierTradeRecord>) => {
      if (!mountedRef.current) return;
      setHistory((prev) =>
        prev.map((r) => (r.id === recordId ? { ...r, ...patch } : r))
      );
    },
    []
  );

  const teardownSocket = useCallback((copierId: string) => {
    const rt = socketsRef.current.get(copierId);
    if (!rt) return;
    rt.closingIntentionally = true;
    if (rt.pingTimer) {
      clearInterval(rt.pingTimer);
      rt.pingTimer = null;
    }
    if (rt.reconnectTimer) {
      clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = null;
    }
    rt.pendingBuys.forEach(({ timer }) => clearTimeout(timer));
    rt.pendingBuys.clear();
    if (rt.ws) {
      try {
        rt.ws.onopen = null;
        rt.ws.onmessage = null;
        rt.ws.onerror = null;
        rt.ws.onclose = null;
        if (rt.ws.readyState === WebSocket.OPEN || rt.ws.readyState === WebSocket.CONNECTING) {
          rt.ws.close();
        }
      } catch {
        // ignore close errors
      }
      rt.ws = null;
    }
    socketsRef.current.delete(copierId);
  }, []);

  const subscribeContractOnRuntime = useCallback(
    (copierId: string, contractId: string | number, recordId: string) => {
      const cidStr = String(contractId);
      contractToRecordRef.current.set(cidStr, { copierId, recordId });
      const rt = socketsRef.current.get(copierId);
      if (!rt) return;
      rt.pendingContracts.add(cidStr);
      if (rt.ws && rt.ws.readyState === WebSocket.OPEN && rt.isAuthorized) {
        try {
          rt.ws.send(
            JSON.stringify({
              proposal_open_contract: 1,
              contract_id: /^\d+$/.test(cidStr) ? Number(cidStr) : cidStr,
              subscribe: 1,
            })
          );
        } catch {
          // ignore send errors; will resubscribe on reconnect
        }
      }
    },
    []
  );

  const ensureSocketConnected = useCallback(
    (copier: CopierAccountConfig) => {
      if (!mountedRef.current) return;
      if (!copier.token || !copier.activeAccountId) {
        teardownSocket(copier.id);
        setCopierStatus(copier.id, 'idle', null);
        return;
      }

      const existing = socketsRef.current.get(copier.id);
      if (
        existing &&
        existing.token === copier.token &&
        existing.accountId === copier.activeAccountId &&
        existing.authMode === copier.authMode &&
        !existing.closingIntentionally &&
        (existing.ws?.readyState === WebSocket.OPEN ||
          existing.ws?.readyState === WebSocket.CONNECTING ||
          existing.reconnectTimer !== null)
      ) {
        return;
      }

      teardownSocket(copier.id);

      const rt: CopierSocketRuntime = {
        ws: null,
        pingTimer: null,
        reconnectTimer: null,
        reconnectAttempts: 0,
        endpointIndex: 0,
        accountId: copier.activeAccountId,
        token: copier.token,
        authMode: copier.authMode,
        closingIntentionally: false,
        isAuthorized: false,
        pendingBuys: new Map(),
        pendingContracts: new Set(),
      };
      socketsRef.current.set(copier.id, rt);

      // Re-attach any still-open contracts for this copier
      for (const rec of historyRef.current) {
        if (rec.copierId === copier.id && rec.status === 'open' && rec.contractId !== undefined) {
          const cidStr = String(rec.contractId);
          rt.pendingContracts.add(cidStr);
          contractToRecordRef.current.set(cidStr, { copierId: copier.id, recordId: rec.id });
        }
      }

      const scheduleReconnect = (errMsg: string | null) => {
        if (!mountedRef.current || rt.closingIntentionally) return;
        if (socketsRef.current.get(copier.id) !== rt) return;
        rt.isAuthorized = false;
        if (rt.pingTimer) {
          clearInterval(rt.pingTimer);
          rt.pingTimer = null;
        }
        rt.reconnectAttempts += 1;
        const delay = Math.min(15000, 1200 * Math.pow(1.4, Math.min(rt.reconnectAttempts, 6)));
        setCopierStatus(copier.id, 'reconnecting', errMsg);
        rt.reconnectTimer = setTimeout(() => {
          rt.reconnectTimer = null;
          if (!mountedRef.current || rt.closingIntentionally) return;
          if (socketsRef.current.get(copier.id) !== rt) return;
          openSocket();
        }, delay);
      };

      const handleMessage = (event: MessageEvent) => {
        let data: any = null;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!data) return;

        // Authorization reply (legacy_ws)
        if (data.msg_type === 'authorize') {
          if (data.error) {
            setCopierStatus(copier.id, 'error', data.error.message || 'Authorization failed');
            rt.closingIntentionally = true;
            try {
              rt.ws?.close();
            } catch {
              // ignore
            }
            return;
          }
          rt.isAuthorized = true;
          rt.reconnectAttempts = 0;
          setCopierStatus(copier.id, 'connected', null);
          if (data.authorize && Number.isFinite(Number(data.authorize.balance))) {
            updateCopierAccountBalance(
              copier.id,
              rt.accountId,
              Number(data.authorize.balance),
              data.authorize.currency ? String(data.authorize.currency) : undefined
            );
          }
          try {
            rt.ws?.send(JSON.stringify({ balance: 1, subscribe: 1 }));
            // Re-subscribe any open contracts
            rt.pendingContracts.forEach((cidStr) => {
              rt.ws?.send(
                JSON.stringify({
                  proposal_open_contract: 1,
                  contract_id: /^\d+$/.test(cidStr) ? Number(cidStr) : cidStr,
                  subscribe: 1,
                })
              );
            });
          } catch {
            // ignore
          }
          return;
        }

        // Balance updates
        if (data.msg_type === 'balance' && data.balance) {
          const bal = Number(data.balance.balance);
          if (Number.isFinite(bal)) {
            updateCopierAccountBalance(
              copier.id,
              data.balance.loginid ? String(data.balance.loginid) : rt.accountId,
              bal,
              data.balance.currency ? String(data.balance.currency) : undefined
            );
          }
          return;
        }

        // Legacy WS buy response
        if (data.msg_type === 'buy') {
          const recordId = data.passthrough?.copy_record_id || data.echo_req?.passthrough?.copy_record_id;
          if (recordId && rt.pendingBuys.has(recordId)) {
            const pending = rt.pendingBuys.get(recordId)!;
            clearTimeout(pending.timer);
            rt.pendingBuys.delete(recordId);
          }
          if (data.error) {
            if (recordId) {
              patchTradeRecord(recordId, {
                status: 'error',
                error: data.error.message || 'Trade rejected by Deriv',
                profit: 0,
              });
            }
            return;
          }
          if (data.buy && recordId) {
            const cid = data.buy.contract_id;
            const buyPrice = Number(data.buy.buy_price);
            const payout = Number(data.buy.payout);
            patchTradeRecord(recordId, {
              contractId: cid,
              ...(Number.isFinite(buyPrice) && buyPrice > 0 ? { stake: round2(buyPrice) } : {}),
              ...(Number.isFinite(payout) && payout > 0 ? { payout: round2(payout) } : {}),
            });
            if (cid !== undefined && cid !== null) {
              subscribeContractOnRuntime(copier.id, cid, recordId);
            }
          }
          return;
        }

        // Real contract settlement (both rest_otp & legacy_ws)
        if (data.msg_type === 'proposal_open_contract' && data.proposal_open_contract) {
          const poc = data.proposal_open_contract;
          const cidStr = poc.contract_id !== undefined ? String(poc.contract_id) : '';
          if (!cidStr) return;
          const mapped = contractToRecordRef.current.get(cidStr);
          if (!mapped) return;

          if (poc.is_sold === 1 || poc.is_sold === true || poc.status === 'won' || poc.status === 'lost') {
            const profitNum = Number(poc.profit);
            const payoutNum = Number(poc.payout);
            const won =
              poc.status === 'won' ||
              (Number.isFinite(profitNum) && profitNum > 0);
            const finalProfit = Number.isFinite(profitNum)
              ? round2(profitNum)
              : won
                ? round2(Math.max(0, (Number.isFinite(payoutNum) ? payoutNum : 0) - (Number(poc.buy_price) || 0)))
                : -round2(Number(poc.buy_price) || 0);

            patchTradeRecord(mapped.recordId, {
              status: won ? 'won' : 'lost',
              profit: finalProfit,
              ...(Number.isFinite(payoutNum) && payoutNum > 0 ? { payout: round2(payoutNum) } : {}),
              settledAt: Date.now(),
            });
            rt.pendingContracts.delete(cidStr);
            contractToRecordRef.current.delete(cidStr);

            if (data.subscription?.id && rt.ws?.readyState === WebSocket.OPEN) {
              try {
                rt.ws.send(JSON.stringify({ forget: data.subscription.id }));
              } catch {
                // ignore
              }
            }
          }
        }
      };

      const openSocket = async () => {
        if (!mountedRef.current || rt.closingIntentionally) return;
        if (socketsRef.current.get(copier.id) !== rt) return;
        setCopierStatus(
          copier.id,
          rt.reconnectAttempts > 0 ? 'reconnecting' : 'connecting',
          null
        );

        let wsUrl = '';
        if (rt.authMode === 'rest_otp') {
          try {
            const otpRes = await requestDerivWsOtp(rt.accountId, rt.token);
            if (!mountedRef.current || rt.closingIntentionally) return;
            if (socketsRef.current.get(copier.id) !== rt) return;
            if (!otpRes.ok || !otpRes.data?.ws_url) {
              if (otpRes.status === 401 || otpRes.status === 403) {
                setCopierStatus(copier.id, 'error', otpRes.error || 'Token unauthorized.');
                return;
              }
              scheduleReconnect(otpRes.error || 'OTP stream unavailable — retrying...');
              return;
            }
            wsUrl = otpRes.data.ws_url;
          } catch (err: any) {
            scheduleReconnect(err?.message || 'OTP request failed');
            return;
          }
        } else {
          wsUrl = LEGACY_WS_ENDPOINTS[rt.endpointIndex % LEGACY_WS_ENDPOINTS.length];
          rt.endpointIndex += 1;
        }

        let ws: WebSocket;
        try {
          ws = new WebSocket(wsUrl);
        } catch (err: any) {
          scheduleReconnect(err?.message || 'Failed to open WebSocket');
          return;
        }
        rt.ws = ws;

        ws.onopen = () => {
          if (!mountedRef.current || rt.closingIntentionally || rt.ws !== ws) {
            try {
              ws.close();
            } catch {
              // ignore
            }
            return;
          }
          if (rt.pingTimer) clearInterval(rt.pingTimer);
          rt.pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ ping: 1 }));
              } catch {
                // ignore
              }
            }
          }, 25000);

          if (rt.authMode === 'legacy_ws') {
            try {
              ws.send(JSON.stringify({ authorize: rt.token }));
            } catch {
              scheduleReconnect('Failed to send authorize');
            }
          } else {
            // OTP WebSocket is already authenticated for the selected account!
            rt.isAuthorized = true;
            rt.reconnectAttempts = 0;
            setCopierStatus(copier.id, 'connected', null);
            try {
              ws.send(JSON.stringify({ balance: 1, subscribe: 1 }));
              rt.pendingContracts.forEach((cidStr) => {
                ws.send(
                  JSON.stringify({
                    proposal_open_contract: 1,
                    contract_id: /^\d+$/.test(cidStr) ? Number(cidStr) : cidStr,
                    subscribe: 1,
                  })
                );
              });
            } catch {
              // ignore
            }
          }
        };

        ws.onmessage = handleMessage;

        ws.onerror = () => {
          // Wait for onclose to trigger reconnect
        };

        ws.onclose = () => {
          if (rt.ws === ws) rt.ws = null;
          if (!mountedRef.current || rt.closingIntentionally) return;
          scheduleReconnect('Stream disconnected — reconnecting...');
        };
      };

      void openSocket();
    },
    [
      patchTradeRecord,
      setCopierStatus,
      subscribeContractOnRuntime,
      teardownSocket,
      updateCopierAccountBalance,
    ]
  );

  // Sync WebSockets with configured copiers
  useEffect(() => {
    if (!hydrated) return;
    const validIds = new Set<string>();
    for (const copier of configs) {
      validIds.add(copier.id);
      if (copier.token && copier.activeAccountId) {
        ensureSocketConnected(copier);
      } else {
        teardownSocket(copier.id);
        setCopierStatus(copier.id, 'idle', null);
      }
    }
    // Clean up removed copiers
    for (const id of Array.from(socketsRef.current.keys())) {
      if (!validIds.has(id)) {
        teardownSocket(id);
      }
    }
  }, [configs, hydrated, ensureSocketConnected, teardownSocket, setCopierStatus]);

  // StrictMode-safe mount/unmount lifecycle
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const id of Array.from(socketsRef.current.keys())) {
        teardownSocket(id);
      }
    };
  }, [teardownSocket]);

  // Fast settlement fallback poller so 1-tick contracts never linger in OPEN status
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      const openRows = historyRef.current.filter(
        (r) => r.status === 'open' && r.contractId !== undefined && now - r.timestamp >= 2500
      );
      if (openRows.length === 0) return;

      for (const rec of openRows) {
        const cidStr = String(rec.contractId);
        contractToRecordRef.current.set(cidStr, { copierId: rec.copierId, recordId: rec.id });
        const rt = socketsRef.current.get(rec.copierId);
        if (rt?.ws && rt.ws.readyState === WebSocket.OPEN && rt.isAuthorized) {
          rt.pendingContracts.add(cidStr);
          try {
            rt.ws.send(
              JSON.stringify({
                proposal_open_contract: 1,
                contract_id: /^\d+$/.test(cidStr) ? Number(cidStr) : cidStr,
              })
            );
          } catch {
            // ignore transient send errors
          }
        }
      }
    }, 2500);
    return () => clearInterval(timer);
  }, []);

  // Register synchronous provider so Master bundles same-mode REST/OTP copiers into its single bulk-purchase request
  useEffect(() => {
    registerAtomicCopierProvider((isVirtual: boolean, masterAccountId?: string): AtomicCopierTarget[] => {
      const targets: AtomicCopierTarget[] = [];
      for (const c of configsRef.current) {
        if (!c.enabled || !c.token || !c.activeAccountId) continue;
        if (c.authMode !== 'rest_otp') continue;
        const acc = c.accounts.find((a) => a.account_id === c.activeAccountId) || c.accounts[0];
        if (!acc) continue;
        if (Boolean(acc.is_virtual) !== Boolean(isVirtual)) continue;
        if (masterAccountId && acc.account_id === masterAccountId) continue;
        targets.push({
          copierId: c.id,
          copierLabel: c.label,
          token: c.token,
          accountId: acc.account_id,
          currency: acc.currency || 'USD',
          isVirtual: Boolean(acc.is_virtual),
        });
      }
      return targets;
    });
    return () => {
      registerAtomicCopierProvider(null);
    };
  }, []);

  // Listen to atomic batch pending/result events emitted synchronously alongside Master's request
  useEffect(() => {
    return registerAtomicCopierListeners(
      (pending) => {
        const contractType = normalizeContractType(pending.signal.contractType || pending.signal.type);
        const stakeNum = round2(pending.signal.stake);
        const recordMap = new Map<string, string>();
        const newRecords: CopierTradeRecord[] = [];
        for (const t of pending.targets) {
          const recordId = makeRecordId(t.copierId);
          recordMap.set(t.copierId, recordId);
          newRecords.push({
            id: recordId,
            copierId: t.copierId,
            copierLabel: t.copierLabel,
            accountId: t.accountId,
            isVirtualAccount: t.isVirtual,
            masterTradeId: pending.signal.masterTradeId,
            symbol: pending.signal.symbol,
            contractType,
            type: pending.signal.type,
            ...(needsBarrierForContract(contractType) && pending.signal.barrier !== undefined
              ? { barrier: pending.signal.barrier }
              : {}),
            stake: stakeNum,
            profit: 0,
            status: 'open',
            timestamp: Date.now(),
            currency: t.currency || pending.signal.currency || 'USD',
            source: pending.signal.source,
          });
        }
        atomicBatchRecordsRef.current.set(pending.batchId, recordMap);
        if (newRecords.length > 0 && mountedRef.current) {
          setHistory((prev) => [...newRecords, ...prev].slice(0, MAX_COPY_HISTORY_RECORDS));
        }
      },
      (event) => {
        const recordMap = atomicBatchRecordsRef.current.get(event.batchId);
        atomicBatchRecordsRef.current.delete(event.batchId);
        if (!recordMap) return;
        for (const r of event.results) {
          const recordId = recordMap.get(r.copierId);
          if (!recordId) continue;
          if (!r.ok) {
            patchTradeRecord(recordId, {
              status: 'error',
              error: r.error || 'Trade rejected by Deriv.',
            });
            continue;
          }
          patchTradeRecord(recordId, {
            contractId: r.contractId,
            ...(event.masterContractId !== undefined
              ? { masterTradeId: String(event.masterContractId) }
              : {}),
            ...(r.buyPrice !== undefined && r.buyPrice > 0 ? { stake: round2(r.buyPrice) } : {}),
            ...(r.payout !== undefined && r.payout > 0 ? { payout: round2(r.payout) } : {}),
          });
          if (r.contractId !== undefined && r.contractId !== null) {
            subscribeContractOnRuntime(r.copierId, r.contractId, recordId);
          }
        }
      }
    );
  }, [patchTradeRecord, subscribeContractOnRuntime]);

  // Execute a copy trade on ONE legacy WS copier synchronously (zero await delay)
  const executeOnLegacyWsCopier = useCallback(
    (copier: CopierAccountConfig, signal: CopyTradeSignal) => {
      const account =
        copier.accounts.find((a) => a.account_id === copier.activeAccountId) ||
        copier.accounts[0];
      if (!account || !copier.token) return;

      const contractType = normalizeContractType(signal.contractType || signal.type);
      const stakeNum = round2(signal.stake);
      if (!(stakeNum > 0)) return;

      const recordId = makeRecordId(copier.id);
      const currency = account.currency || signal.currency || 'USD';

      appendTradeRecord({
        id: recordId,
        copierId: copier.id,
        copierLabel: copier.label,
        accountId: account.account_id,
        isVirtualAccount: account.is_virtual,
        masterTradeId: signal.masterTradeId,
        symbol: signal.symbol,
        contractType,
        type: signal.type,
        ...(needsBarrierForContract(contractType) && signal.barrier !== undefined
          ? { barrier: signal.barrier }
          : {}),
        stake: stakeNum,
        profit: 0,
        status: 'open',
        timestamp: Date.now(),
        currency,
        source: signal.source,
      });

      const rt = socketsRef.current.get(copier.id);
      if (!rt || !rt.ws || rt.ws.readyState !== WebSocket.OPEN || !rt.isAuthorized) {
        patchTradeRecord(recordId, {
          status: 'error',
          error: 'Copier WebSocket offline — trade skipped.',
        });
        return;
      }
      const params: Record<string, any> = {
        amount: stakeNum,
        basis: 'stake',
        contract_type: contractType,
        currency,
        duration: signal.duration || 1,
        duration_unit: signal.durationUnit || 't',
        symbol: signal.symbol,
        ...(needsBarrierForContract(contractType) && signal.barrier !== undefined && signal.barrier !== ''
          ? { barrier: String(signal.barrier) }
          : {}),
      };
      const timer = setTimeout(() => {
        rt.pendingBuys.delete(recordId);
        patchTradeRecord(recordId, {
          status: 'error',
          error: 'Buy confirmation timed out.',
        });
      }, 12000);
      rt.pendingBuys.set(recordId, { recordId, timer });
      try {
        rt.ws.send(
          JSON.stringify({
            buy: 1,
            price: stakeNum,
            parameters: params,
            passthrough: { copy_record_id: recordId },
          })
        );
      } catch (err: any) {
        clearTimeout(timer);
        rt.pendingBuys.delete(recordId);
        patchTradeRecord(recordId, {
          status: 'error',
          error: err?.message || 'Failed to send buy request.',
        });
      }
    },
    [appendTradeRecord, patchTradeRecord]
  );

  // Batch-execute REST/OTP copiers sharing the same mode (demo/real) in ONE simultaneous bulk-purchase POST
  const executeRestCopierBatch = useCallback(
    async (copiersBatch: CopierAccountConfig[], isVirtual: boolean, signal: CopyTradeSignal) => {
      if (copiersBatch.length === 0) return;
      const contractType = normalizeContractType(signal.contractType || signal.type);
      const stakeNum = round2(signal.stake);
      if (!(stakeNum > 0)) return;

      const entries = copiersBatch
        .map((c) => {
          const acc = c.accounts.find((a) => a.account_id === c.activeAccountId) || c.accounts[0];
          if (!acc || !c.token) return null;
          const recordId = makeRecordId(c.id);
          return { copier: c, account: acc, recordId };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      if (entries.length === 0) return;

      // Immediately stamp OPEN rows at t=0ms
      const newRecords: CopierTradeRecord[] = entries.map(({ copier, account, recordId }) => ({
        id: recordId,
        copierId: copier.id,
        copierLabel: copier.label,
        accountId: account.account_id,
        isVirtualAccount: account.is_virtual,
        masterTradeId: signal.masterTradeId,
        symbol: signal.symbol,
        contractType,
        type: signal.type,
        ...(needsBarrierForContract(contractType) && signal.barrier !== undefined
          ? { barrier: signal.barrier }
          : {}),
        stake: stakeNum,
        profit: 0,
        status: 'open',
        timestamp: Date.now(),
        currency: account.currency || signal.currency || 'USD',
        source: signal.source,
      }));
      if (mountedRef.current) {
        setHistory((prev) => [...newRecords, ...prev].slice(0, MAX_COPY_HISTORY_RECORDS));
      }

      try {
        const res = await executeDerivBulkTrade(
          {
            is_virtual: isVirtual,
            contract_type: contractType,
            symbol: signal.symbol,
            stake: stakeNum.toFixed(2),
            barrier: signal.barrier,
            currency: entries[0].account.currency || signal.currency || 'USD',
            duration: signal.duration || 1,
            duration_unit: signal.durationUnit || 't',
          },
          entries.map((e) => ({ token: e.copier.token, account_id: e.account.account_id }))
        );

        if (!res.ok || !res.data) {
          const errMsg = res.error || 'Bulk trade rejected by Deriv.';
          for (const e of entries) {
            patchTradeRecord(e.recordId, { status: 'error', error: errMsg });
          }
          return;
        }

        res.data.forEach((item, idx) => {
          const entry = entries[idx];
          if (!entry) return;
          if (!item.ok || !item.data) {
            patchTradeRecord(entry.recordId, {
              status: 'error',
              error: item.error || 'Trade rejected by Deriv.',
            });
            return;
          }
          const buyPrice = Number(item.data.buy_price);
          const payout = Number(item.data.payout);
          const cid = item.data.contract_id;
          patchTradeRecord(entry.recordId, {
            contractId: cid,
            ...(Number.isFinite(buyPrice) && buyPrice > 0 ? { stake: round2(buyPrice) } : {}),
            ...(Number.isFinite(payout) && payout > 0 ? { payout: round2(payout) } : {}),
          });
          if (cid !== undefined && cid !== null) {
            subscribeContractOnRuntime(entry.copier.id, cid, entry.recordId);
          }
        });
      } catch (err: any) {
        const errMsg = err?.message || 'Network error executing copy trade.';
        for (const e of entries) {
          patchTradeRecord(e.recordId, { status: 'error', error: errMsg });
        }
      }
    },
    [patchTradeRecord, subscribeContractOnRuntime]
  );

  // Subscribe to ALL live trades broadcast synchronously at t=0ms alongside Master's request
  useEffect(() => {
    return registerCopyTradeListener((signal) => {
      if (signal.isVirtualTrade) return;
      const excluded = new Set(signal.excludeCopierIds || []);
      const remaining = configsRef.current.filter(
        (c) => c.enabled && c.token && c.activeAccountId && !excluded.has(c.id)
      );
      if (remaining.length === 0) return;

      const demoRest: CopierAccountConfig[] = [];
      const realRest: CopierAccountConfig[] = [];
      for (const copier of remaining) {
        if (copier.authMode === 'legacy_ws') {
          executeOnLegacyWsCopier(copier, signal);
        } else {
          const acc =
            copier.accounts.find((a) => a.account_id === copier.activeAccountId) ||
            copier.accounts[0];
          if (acc?.is_virtual) demoRest.push(copier);
          else realRest.push(copier);
        }
      }

      if (demoRest.length > 0) {
        void executeRestCopierBatch(demoRest, true, signal);
      }
      if (realRest.length > 0) {
        void executeRestCopierBatch(realRest, false, signal);
      }
    });
  }, [executeOnLegacyWsCopier, executeRestCopierBatch]);

  // Actions
  const openCopyTrade = useCallback(() => {
    setIsOpen(true);
    setIsMinimized(false);
  }, []);

  const closeCopyTrade = useCallback(() => {
    setIsOpen(false);
  }, []);

  const toggleMinimize = useCallback(() => {
    setIsMinimized((prev) => !prev);
  }, []);

  const addCopierSlot = useCallback(() => {
    const id = `copier-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let nextLabel = 'Copier 1';
    setConfigs((prev) => {
      nextLabel = `Copier ${prev.length + 1}`;
      const newSlot: CopierAccountConfig = {
        id,
        label: nextLabel,
        token: '',
        authMode: 'rest_otp',
        accounts: [],
        activeAccountId: '',
        enabled: true,
        createdAt: Date.now(),
      };
      return [...prev, newSlot];
    });
    return id;
  }, []);

  const removeCopier = useCallback(
    (id: string) => {
      teardownSocket(id);
      setConfigs((prev) => prev.filter((c) => c.id !== id));
      setStatuses((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setSelectedHistoryCopierId((prev) => (prev === id ? 'all' : prev));
    },
    [teardownSocket]
  );

  const authorizeCopier = useCallback(
    async (id: string, rawToken: string, label?: string) => {
      const cleanToken = rawToken.trim();
      if (!cleanToken) {
        return { ok: false, error: 'Please paste a Deriv API token.' };
      }
      setCopierStatus(id, 'connecting', null);
      const res = await connectAndLoadCopierAccounts(cleanToken);
      if (!res.ok || !res.accounts || !res.defaultAccountId || !res.authMode) {
        const errMsg = res.error || 'Failed to authorize Deriv token.';
        setCopierStatus(id, 'error', errMsg);
        return { ok: false, error: errMsg };
      }

      const defaultAcc =
        res.accounts.find((a) => a.account_id === res.defaultAccountId) || res.accounts[0];

      setConfigs((prev) =>
        prev.map((c) =>
          c.id === id
            ? {
                ...c,
                ...(label !== undefined && label.trim() ? { label: label.trim() } : {}),
                token: cleanToken,
                authMode: res.authMode!,
                accounts: res.accounts!,
                activeAccountId: defaultAcc.account_id,
                enabled: true,
              }
            : c
        )
      );

      toast({
        title: 'Copier Connected',
        description: `${defaultAcc.is_virtual ? 'Demo' : 'Real'} ${defaultAcc.account_id} · ${defaultAcc.balance.toFixed(2)} ${defaultAcc.currency}`,
      });
      return { ok: true };
    },
    [setCopierStatus]
  );

  const disconnectCopierToken = useCallback(
    (id: string) => {
      teardownSocket(id);
      setConfigs((prev) =>
        prev.map((c) =>
          c.id === id
            ? { ...c, token: '', accounts: [], activeAccountId: '', enabled: false }
            : c
        )
      );
      setCopierStatus(id, 'idle', null);
    },
    [setCopierStatus, teardownSocket]
  );

  const switchCopierAccount = useCallback((id: string, accountId: string) => {
    setConfigs((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const exists = c.accounts.some((a) => a.account_id === accountId);
        if (!exists) return c;
        return { ...c, activeAccountId: accountId };
      })
    );
  }, []);

  const setCopierEnabled = useCallback((id: string, enabled: boolean) => {
    setConfigs((prev) =>
      prev.map((c) => (c.id === id ? { ...c, enabled } : c))
    );
  }, []);

  const setAllCopiersEnabled = useCallback((enabled: boolean) => {
    setConfigs((prev) =>
      prev.map((c) => (c.token && c.activeAccountId ? { ...c, enabled } : c))
    );
  }, []);

  const updateCopierLabel = useCallback((id: string, label: string) => {
    setConfigs((prev) =>
      prev.map((c) => (c.id === id ? { ...c, label } : c))
    );
  }, []);

  const refreshCopierBalance = useCallback(
    async (id: string) => {
      const copier = configsRef.current.find((c) => c.id === id);
      if (!copier || !copier.token) return;
      if (copier.authMode === 'rest_otp') {
        const res = await fetchDerivAccounts(copier.token);
        if (res.ok && res.data && res.data.length > 0) {
          setConfigs((prev) =>
            prev.map((c) =>
              c.id === id
                ? {
                    ...c,
                    accounts: res.data!.map((a) => ({
                      account_id: a.account_id,
                      account_type: a.account_type,
                      currency: a.currency || 'USD',
                      balance: Number(a.balance) || 0,
                      is_virtual: Boolean(a.is_virtual),
                      displayName: a.displayName,
                      ...(a.email ? { email: a.email } : {}),
                    })),
                  }
                : c
            )
          );
        }
      } else {
        const rt = socketsRef.current.get(id);
        if (rt?.ws && rt.ws.readyState === WebSocket.OPEN && rt.isAuthorized) {
          try {
            rt.ws.send(JSON.stringify({ balance: 1 }));
          } catch {
            // ignore
          }
        } else {
          ensureSocketConnected(copier);
        }
      }
    },
    [ensureSocketConnected]
  );

  const clearCopierHistory = useCallback((copierId?: string) => {
    if (!copierId || copierId === 'all') {
      setHistory([]);
    } else {
      setHistory((prev) => prev.filter((r) => r.copierId !== copierId));
    }
  }, []);

  const copiers = useMemo<CopierViewModel[]>(() => {
    return configs.map((c) => {
      const st = statuses[c.id] || { status: 'idle', error: null };
      const activeAccount =
        c.accounts.find((a) => a.account_id === c.activeAccountId) || c.accounts[0] || null;
      const copierTrades = history.filter((r) => r.copierId === c.id);
      return {
        ...c,
        connectionStatus: st.status,
        connectionError: st.error,
        activeAccount,
        stats: computeStats(copierTrades),
      };
    });
  }, [configs, history, statuses]);

  const combinedStats = useMemo(() => computeStats(history), [history]);
  const connectedCount = useMemo(
    () => copiers.filter((c) => c.connectionStatus === 'connected').length,
    [copiers]
  );
  const enabledCount = useMemo(
    () => copiers.filter((c) => c.enabled && c.token && c.activeAccountId).length,
    [copiers]
  );

  const value = useMemo<CopyTradeContextValue>(
    () => ({
      isOpen,
      isMinimized,
      openCopyTrade,
      closeCopyTrade,
      toggleMinimize,
      setIsMinimized,
      copiers,
      history,
      combinedStats,
      connectedCount,
      enabledCount,
      selectedHistoryCopierId,
      setSelectedHistoryCopierId,
      addCopierSlot,
      removeCopier,
      authorizeCopier,
      disconnectCopierToken,
      switchCopierAccount,
      setCopierEnabled,
      setAllCopiersEnabled,
      updateCopierLabel,
      refreshCopierBalance,
      clearCopierHistory,
    }),
    [
      isOpen,
      isMinimized,
      openCopyTrade,
      closeCopyTrade,
      toggleMinimize,
      copiers,
      history,
      combinedStats,
      connectedCount,
      enabledCount,
      selectedHistoryCopierId,
      addCopierSlot,
      removeCopier,
      authorizeCopier,
      disconnectCopierToken,
      switchCopierAccount,
      setCopierEnabled,
      setAllCopiersEnabled,
      updateCopierLabel,
      refreshCopierBalance,
      clearCopierHistory,
    ]
  );

  return <CopyTradeContext.Provider value={value}>{children}</CopyTradeContext.Provider>;
}

export function useCopyTrade(): CopyTradeContextValue {
  const ctx = useContext(CopyTradeContext);
  if (!ctx) {
    throw new Error('useCopyTrade must be used within CopyTradeProvider');
  }
  return ctx;
}
