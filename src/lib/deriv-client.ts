/**
 * @fileOverview Browser-native Deriv API client for static hosting (GitHub Pages).
 * Communicates directly with Deriv's CORS-enabled REST and OAuth endpoints.
 */

export const DEFAULT_DERIV_APP_ID =
  process.env.NEXT_PUBLIC_DERIV_APP_ID || '33IM5dIMuFaBupAhk042L';

export const BASE_PATH = (() => {
  const raw = process.env.NEXT_PUBLIC_BASE_PATH || '';
  if (!raw || raw === '/') return '';
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`;
  return withLeading.replace(/\/+$/, '');
})();

export function getAppUrl(path: string = '/'): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${BASE_PATH}${cleanPath}`;
}

export interface DerivAccountInfo {
  account_id: string;
  account_type: string;
  currency: string;
  balance: number;
  is_virtual: boolean;
  displayName: string;
  email?: string;
}

export interface DerivApiResult<T = unknown> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
  code?: string;
  details?: unknown;
}

export async function fetchDerivAccounts(
  token: string,
  signal?: AbortSignal
): Promise<DerivApiResult<DerivAccountInfo[]>> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    return { ok: false, status: 400, error: 'Missing Deriv token.' };
  }

  const response = await fetch('https://api.derivws.com/trading/v1/options/accounts', {
    method: 'GET',
    cache: 'no-store',
    signal,
    headers: {
      Authorization: `Bearer ${cleanToken}`,
      'Deriv-App-ID': DEFAULT_DERIV_APP_ID,
      Accept: 'application/json',
    },
  });

  const rawText = await response.text();
  let json: any = null;
  if (rawText && rawText.trim()) {
    try {
      json = JSON.parse(rawText);
    } catch {
      json = null;
    }
  }

  if (!response.ok) {
    const errorMsg =
      json?.error?.message ||
      json?.errors?.[0]?.message ||
      json?.message ||
      response.statusText ||
      'Identity Verification Failed';
    return { ok: false, status: response.status, error: errorMsg, details: json };
  }

  const accounts: DerivAccountInfo[] = (json?.data || []).map((a: any) => {
    const isVirtual = a.account_type === 'demo' || String(a.account_id || '').startsWith('VRTC');
    return {
      account_id: a.account_id,
      account_type: a.account_type || (isVirtual ? 'demo' : 'real'),
      currency: a.currency || 'USD',
      balance: parseFloat(a.balance || 0),
      is_virtual: isVirtual,
      displayName: a.account_type === 'demo' ? 'Demo Wallet' : `${a.currency || 'USD'} Wallet`,
      ...(a.email ? { email: String(a.email) } : {}),
    };
  });

  return { ok: true, status: response.status, data: accounts };
}

export async function requestDerivWsOtp(
  accountId: string,
  token: string,
  signal?: AbortSignal
): Promise<DerivApiResult<{ ws_url: string }>> {
  if (!token) {
    return { ok: false, status: 401, error: 'Neural Session Expired' };
  }

  const response = await fetch(
    `https://api.derivws.com/trading/v1/options/accounts/${encodeURIComponent(accountId)}/otp`,
    {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        'Deriv-App-ID': DEFAULT_DERIV_APP_ID,
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    }
  );

  const rawText = await response.text();
  let json: any = null;
  if (rawText && rawText.trim()) {
    try {
      json = JSON.parse(rawText);
    } catch {
      json = null;
    }
  }

  if (!response.ok) {
    const errorMsg =
      json?.error?.message ||
      json?.errors?.[0]?.message ||
      json?.message ||
      response.statusText ||
      'OTP generation failed';
    return { ok: false, status: response.status, error: errorMsg, details: json };
  }

  const wsUrl = json?.data?.url;
  if (!wsUrl) {
    return { ok: false, status: 502, error: 'Deriv did not return a WebSocket URL.' };
  }

  return { ok: true, status: response.status, data: { ws_url: wsUrl } };
}

export interface DerivTradeRequest {
  account_id: string;
  is_virtual: boolean;
  contract_type: string;
  symbol: string;
  stake: number | string;
  barrier?: number | string;
  currency?: string;
  duration?: number;
  duration_unit?: string;
}

export interface DerivTradeResponseData {
  contract_id: string | number;
  transaction_id?: string | number;
  buy_price: number | string;
  payout?: number;
}

export async function executeDerivTrade(
  params: DerivTradeRequest,
  token: string,
  signal?: AbortSignal
): Promise<DerivApiResult<DerivTradeResponseData>> {
  if (!token) {
    return { ok: false, status: 401, error: 'Neural Session Expired' };
  }

  const stakeNum = parseFloat(String(params.stake));
  if (!params.account_id || !params.contract_type || !params.symbol || !(stakeNum > 0)) {
    return { ok: false, status: 400, error: 'Missing or invalid trade parameters' };
  }

  const endpoint = params.is_virtual
    ? 'https://api.derivws.com/trading/v1/options/contracts/bulk-purchase/demo'
    : 'https://api.derivws.com/trading/v1/options/contracts/bulk-purchase/real';

  const barrierRequiredTypes = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'];
  const needsBarrier = barrierRequiredTypes.includes(params.contract_type);

  const response = await fetch(endpoint, {
    method: 'POST',
    cache: 'no-store',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Deriv-App-ID': DEFAULT_DERIV_APP_ID,
    },
    body: JSON.stringify({
      contract_parameters: {
        contract_type: params.contract_type,
        underlying_symbol: params.symbol,
        currency: params.currency || 'USD',
        amount: stakeNum,
        basis: 'stake',
        duration: params.duration ?? 1,
        duration_unit: params.duration_unit || 't',
        ...(needsBarrier && params.barrier !== undefined && params.barrier !== ''
          ? { barrier: String(params.barrier) }
          : {}),
      },
      accounts: [
        {
          token,
          account_id: params.account_id,
        },
      ],
    }),
  });

  const rawText = await response.text();
  let json: any = null;
  if (rawText && rawText.trim()) {
    try {
      json = JSON.parse(rawText);
    } catch {
      json = null;
    }
  }

  if (!response.ok) {
    const errorMsg =
      json?.error?.message ||
      json?.errors?.[0]?.message ||
      json?.message ||
      `Broker error (HTTP ${response.status})`;
    return { ok: false, status: response.status, error: errorMsg, details: json };
  }

  if (!json || typeof json !== 'object') {
    return {
      ok: false,
      status: 502,
      error: 'Broker returned an invalid non-JSON response',
    };
  }

  const tx = json.data?.transactions?.[0];
  if (!tx) {
    return {
      ok: false,
      status: 502,
      error: 'Broker Audit Failure: No transaction found',
      details: json,
    };
  }

  if (tx.error) {
    return {
      ok: false,
      status: 400,
      error: tx.error.message || 'Trade Authorization Denied',
      code: tx.error.code,
      details: tx,
    };
  }

  const txPayoutNum = Number(tx.payout);
  return {
    ok: true,
    status: response.status,
    data: {
      contract_id: tx.contract_id,
      transaction_id: tx.transaction_id,
      buy_price: tx.buy_price,
      ...(Number.isFinite(txPayoutNum) && txPayoutNum > 0 ? { payout: txPayoutNum } : {}),
    },
  };
}

export interface DerivBulkAccountEntry {
  token: string;
  account_id: string;
}

export interface DerivBulkAccountResult {
  account_id: string;
  ok: boolean;
  data?: DerivTradeResponseData;
  error?: string;
  code?: string;
}

export async function executeDerivBulkTrade(
  params: Omit<DerivTradeRequest, 'account_id'> & { is_virtual: boolean },
  accounts: DerivBulkAccountEntry[],
  signal?: AbortSignal
): Promise<DerivApiResult<DerivBulkAccountResult[]>> {
  const stakeNum = parseFloat(String(params.stake));
  const validAccounts = accounts.filter((a) => a.token && a.account_id);
  if (validAccounts.length === 0 || !params.contract_type || !params.symbol || !(stakeNum > 0)) {
    return { ok: false, status: 400, error: 'Missing or invalid bulk trade parameters' };
  }

  const endpoint = params.is_virtual
    ? 'https://api.derivws.com/trading/v1/options/contracts/bulk-purchase/demo'
    : 'https://api.derivws.com/trading/v1/options/contracts/bulk-purchase/real';

  const barrierRequiredTypes = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'];
  const needsBarrier = barrierRequiredTypes.includes(params.contract_type);

  const response = await fetch(endpoint, {
    method: 'POST',
    cache: 'no-store',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Deriv-App-ID': DEFAULT_DERIV_APP_ID,
    },
    body: JSON.stringify({
      contract_parameters: {
        contract_type: params.contract_type,
        underlying_symbol: params.symbol,
        currency: params.currency || 'USD',
        amount: stakeNum,
        basis: 'stake',
        duration: params.duration ?? 1,
        duration_unit: params.duration_unit || 't',
        ...(needsBarrier && params.barrier !== undefined && params.barrier !== ''
          ? { barrier: String(params.barrier) }
          : {}),
      },
      accounts: validAccounts.map((a) => ({
        token: a.token,
        account_id: a.account_id,
      })),
    }),
  });

  const rawText = await response.text();
  let json: any = null;
  if (rawText && rawText.trim()) {
    try {
      json = JSON.parse(rawText);
    } catch {
      json = null;
    }
  }

  if (!response.ok) {
    const errorMsg =
      json?.error?.message ||
      json?.errors?.[0]?.message ||
      json?.message ||
      `Broker error (HTTP ${response.status})`;
    return { ok: false, status: response.status, error: errorMsg, details: json };
  }

  const transactions: any[] = Array.isArray(json?.data?.transactions)
    ? json.data.transactions
    : [];
  if (transactions.length === 0) {
    return {
      ok: false,
      status: 502,
      error: 'Broker Audit Failure: No transactions returned',
      details: json,
    };
  }

  // Match each transaction back to its account_id (prefer explicit account_id, fallback to index)
  const byAccountId = new Map<string, any>();
  for (const tx of transactions) {
    if (tx && tx.account_id) {
      byAccountId.set(String(tx.account_id), tx);
    }
  }

  const results: DerivBulkAccountResult[] = validAccounts.map((acc, idx) => {
    const tx = byAccountId.get(acc.account_id) ?? transactions[idx];
    if (!tx) {
      return {
        account_id: acc.account_id,
        ok: false,
        error: 'No transaction returned for account',
      };
    }
    if (tx.error) {
      return {
        account_id: acc.account_id,
        ok: false,
        error: tx.error.message || 'Trade Authorization Denied',
        code: tx.error.code,
      };
    }
    const txPayoutNum = Number(tx.payout);
    return {
      account_id: acc.account_id,
      ok: true,
      data: {
        contract_id: tx.contract_id,
        transaction_id: tx.transaction_id,
        buy_price: tx.buy_price,
        ...(Number.isFinite(txPayoutNum) && txPayoutNum > 0 ? { payout: txPayoutNum } : {}),
      },
    };
  });

  return { ok: true, status: response.status, data: results };
}

export async function exchangeDerivOAuthToken(params: {
  code: string;
  code_verifier: string;
  redirect_uri: string;
}): Promise<{ access_token?: string; account_list?: Array<{ loginid?: string }>; error?: string }> {
  const response = await fetch('https://auth.deriv.com/oauth2/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: DEFAULT_DERIV_APP_ID,
      code: params.code,
      code_verifier: params.code_verifier,
      redirect_uri: params.redirect_uri,
    }),
  });

  const data = await response
    .json()
    .catch(() => ({ error: 'Invalid response from Deriv OAuth server' }));

  if (!response.ok || data.error) {
    return { error: data.error_description || data.error || 'OAuth token exchange failed' };
  }

  return data;
}
