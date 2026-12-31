
import type { RatioRecoveryState } from './ratio-recovery';

export type MarketSymbol = {
  display_name: string;
  symbol: string;
  market_display_name: string;
  submarket_display_name: string;
  market?: string;
  pip?: number;
};

export type Tick = {
  quote: number;
  epoch: number;
  id: string;
};

export type TradeHistoryItem = {
  id: string;
  symbol: string;
  type: string;
  contract_type: string;
  entry_tick: number;
  exit_tick?: number;
  profit?: number;
  stake: number;
  status: 'open' | 'won' | 'lost' | 'nil';
  timestamp: number;
  entry_epoch: number;
  barrier?: number;
  martingale_level: number;
  dynamic_payout?: number;
  is_simulated?: boolean;
  is_virtual_trade?: boolean;
  contract_id?: string | number;
  derivSynced?: boolean;
  derivProfit?: number;
  payoutRatioUsed?: number;
};

export type PayoutChecklistSource =
  | 'deriv_settlement'
  | 'deriv_contract'
  | 'deriv_balance'
  | 'deriv_proposal'
  | 'manual';

export interface PayoutChecklistEntry {
  key: string;
  symbol: string;
  contractType: string;
  barrier?: number;
  label: string;
  lastStake: number;
  lastSettlementProfit: number;
  lastSettlementPayout: number;
  payoutRatio: number;
  payoutPercent: number;
  source: PayoutChecklistSource;
  verified: boolean;
  verifiedTradesCount: number;
  lastContractId?: string | number;
  lastAppProfit?: number;
  settlementSynced?: boolean;
  updatedAt: number;
}

export type DerivAccount = {
  account_id: string;
  account_type: string;
  currency: string;
  balance: number;
  is_virtual: boolean;
  token?: string;
};

export type AuthState = {
  isLoggedIn: boolean;
  isAdmin: boolean;
  accounts: DerivAccount[];
  activeAccountIndex: number;
  balance?: number;
  currency?: string;
  email?: string;
  crNumber?: string;
  isSimulated?: boolean;
  isVirtual?: boolean;
  token?: string;
  mode?: 'pat' | 'api';
};

export type StrategyType = 'even_odd' | 'over_under' | 'digit_match';

export type RobotId = 'ai_analyzer' | 'ai_trade' | 'over_under_magic' | 'digit_match' | 'continuity' | 'magic_box' | 'calculation_dex';

export type DiscoveredPattern = {
  sequence: string;
  occurrences: number;
  evenProb: number;
  oddProb: number;
  overProb: number;
  underProb: number;
  bestOutcome: string;
  confidence: number;
};

export type StrategyParams = {
  overBarrier: string;
  underBarrier: string;
  matchDigit: string;
  differDigit: string;
  differStrategy: 'static' | 'last_digit';
  differDigitsToTrade: string;
  differEntryTriggers: string;
  continuityContract: 'even_odd' | 'over_under';
  continuityStrategy: 'continuous' | 'pattern';
  continuityPattern1: string;
  continuityDirection1: string;
  continuityPattern2: string;
  continuityDirection2: string;
  matchStrategy: 'scanner' | 'input' | 'exit_digit';
  matchDigitsToTrade: string;
  matchEntryDigits: string;
  matchEntryCount: string;
  aiMissingDigitsCount: string;
  aiScannerMode: 'over_under' | 'even_odd';
  aiGreaterCount: string;
  aiLesserCount: string;
  magicMultiMarketEnabled: boolean;
  magicSelectedMarkets: string[];
  magicDominanceDiffThreshold: string;
  magicMinAccuracy?: string;
  isN3MasterEnabled: boolean;
  dexTickCount: string;
  dexAnalysisMode: 'even_odd' | 'over_under';
  dexPatternMinLen: string;
  dexPatternMaxLen: string;
  dexTargetStreak: string;
  dexMatchDigit: string;
  dexDirection: 'even' | 'odd' | 'over' | 'under';
  dexBarrier: string;
  dexMatchPeakDigits: string;
};

export type ExecutionSettings = {
  stake: string;
  ticks: string;
  martingale: string;
  takeProfit: string;
  stopLoss: string;
  maxMartingale: string;
  maxMartingaleAction?: 'reset' | 'stop';
  maxLimitMode?: 'consecutive' | 'stake';
  maxStakeLimit?: string;
  virtualHook: string;
  lossHook: string;
  isVirtualHookEnabled: boolean;
  isLossHookEnabled: boolean;
  isVirtualShiftsEnabled: boolean;
  virtualShifts: string;
  tradeOver: boolean;
  tradeUnder: boolean;
  consecutiveCount: string;
  delayTicks: string;
  virtualLoss: string;
  tickSample: string;
  digitsToAnalyze: string;
  singleMartingale: boolean;
  doubleMartingale?: boolean;
  isHedgeAdd_upEnabled: boolean;
  isHedgeAddUpEnabled?: boolean;
  isAddUpEnabled: boolean;
  isAddUpBothEnabled: boolean;
  isPartialAddUpEnabled: boolean;
  addUpSteps: string;
  addUpPercentage: string;
  isDivideMartingaleEnabled: boolean;
  isStepMartingaleEnabled: boolean;
  divideMartingaleSteps: string;
  entryDigits: string;
  continuityDiffThreshold: string;
  isAutoMartingaleEnabled: boolean;
  isHunterCountEnabled: boolean;
  hunterCount: string;
  isRecoveryDigitEnabled: boolean;
  overRecoveryBarrier: string;
  underRecoveryBarrier: string;
  isRecoveryBarrierEnabled: boolean;
  recoveryBarrierDirection: 'over' | 'under';
  recoveryBarrierValue: string;
  isRatioRecoveryEnabled: boolean;
  ratioConsecutivesToSwitch: string;
  ratioStepRecovery: string;
};

export type BalanceOverride = {
  id: string;
  emailOrCr: string;
  balance: number;
  isSimulated: boolean;
};

export interface SessionProtocolSettings {
  isSaveSettingsEnabled: boolean;
  isAutoRefreshEnabled: boolean;
  refreshInterval: string;
  refreshUnit: 'min' | 'hour';
  cumulativeProfit: number;
  cumulativeLoss: number;
  sessionCount: number;
  isDailyTargetEnabled: boolean;
  dailyTargetAmount: string;
}

export interface TotalPnlState {
  isEnabled: boolean;
  totalPnl: number;
  sessionCount: number;
  tpHits: number;
  slHits: number;
  maxConsecutive: number;
  maxStake: number;
  targetAmount: string;
  resetDurationMinutes: string;
  resetEndsAt: number | null;
  resumeMonitoring: boolean;
  resumeMonitoringDex: boolean;
}

export interface HistoricalAnalysisResult {
  totalSamples: number;
  discoveredPatterns: DiscoveredPattern[];
  lastDiscoveryEpoch: number;
}

export interface BacktestTickPack {
  symbol: string;
  marketName: string;
  daysRequested: number;
  intervalSeconds: number;
  ticksPerDay: number;
  tickCount: number;
  startEpoch: number;
  endEpoch: number;
  syncedAt: number;
  epochs: number[];
  quotes: number[];
  mode?: 'days' | 'count' | 'date';
  requestedCount?: number;
  requestedDate?: string; // YYYY-MM-DD for single calendar day packs
  liveAddedTicks?: number;
}

export interface BacktestPackMeta {
  symbol: string;
  marketName: string;
  daysRequested: number;
  intervalSeconds: number;
  ticksPerDay: number;
  tickCount: number;
  startEpoch: number;
  endEpoch: number;
  syncedAt: number;
  mode?: 'days' | 'count' | 'date';
  requestedCount?: number;
  requestedDate?: string;
}

export interface BacktestSyncOptions {
  saveAsActive?: boolean;
  silent?: boolean;
}

export interface BacktestSyncProgress {
  isSyncing: boolean;
  symbol: string;
  daysRequested: number;
  batchesCompleted: number;
  estimatedTotalBatches: number;
  ticksCollected: number;
  estimatedTotalTicks: number;
  percent: number;
  statusMessage: string;
  error?: string | null;
}

export type SavedToken = {
  label: string;
  token: string;
  mode: 'pat' | 'api';
};

export interface DerivContextType {
  authState: AuthState;
  markets: MarketSymbol[];
  currentTicks: Tick[];
  history: TradeHistoryItem[];
  selectedSymbol: string;
  setSelectedSymbol: (symbol: string) => void;
  strategyType: StrategyType;
  setStrategyType: (type: StrategyType) => void;
  strategyParams: StrategyParams;
  setStrategyParams: (params: Partial<StrategyParams>) => void;
  executionSettings: ExecutionSettings;
  setExecutionSettings: (settings: Partial<ExecutionSettings>) => void;
  sessionProtocol: SessionProtocolSettings;
  setSessionProtocol: (settings: Partial<SessionProtocolSettings>) => void;
  setSaveSettingsEnabled: (enabled: boolean) => void;
  login: (token: string, mode: 'pat' | 'api', remember?: boolean) => Promise<void>;
  adminLogin: (email: string, pass: string) => boolean;
  logout: () => void;
  placeTrade: (params: any) => Promise<void>;
  clearHistory: () => void;
  isAutoTrading: boolean;
  isBotEnabled: boolean;
  setIsBotEnabled: (enabled: boolean) => void;
  isHunterEnabled: boolean;
  isHunterActive: boolean;
  setIsHunterEnabled: (enabled: boolean) => void;
  isMonitoring: boolean;
  setIsMonitoring: (enabled: boolean) => void;
  stopBotSession: () => void;
  switchAccount: (index: number) => void;
  isInitializing: boolean;
  isAuthorizing: boolean;
  overrides: BalanceOverride[];
  updateOverride: (override: BalanceOverride) => void;
  deleteOverride: (id: string) => void;
  dynamicPayout: number | null;
  dynamicOverPayout: number | null;
  dynamicUnderPayout: number | null;
  dynamicOverPayouts: Record<number, number>;
  dynamicUnderPayouts: Record<number, number>;
  fetchProposal: (type: string, barrier?: number) => void;
  terminalMessage: any;
  setTerminalMessage: (msg: any) => void;
  acknowledgeTerminalMessage: () => void;
  sessionStartingBalance: null;
  sessionStartTime: null;
  currentMartingaleLevel: number;
  isWaitingForSignal: boolean;
  activeRobotId: RobotId;
  setActiveRobotId: (id: RobotId) => void;
  matchedDigits: number[];
  protocolStatus: { message?: string; splitProgress?: string };
  isConnected: boolean;
  isReconnecting: boolean;
  networkGlitch: boolean;
  networkStrength: number;
  networkLatencyMs: number | null;
  networkQuality: 'excellent' | 'good' | 'fair' | 'poor' | 'offline';
  aiGaps: { over: number[]; under: number[] };
  refreshCountdown: number | null;
  fetchHistoricalData: (count: number) => void;
  historicalAnalysis: HistoricalAnalysisResult | null;
  isAnalyzingDex: boolean;
  isMonitoringDex: boolean;
  setIsMonitoringDex: (val: boolean) => void;
  dexHunterCount: number;
  highestPeakValue: number;
  resetDexPeak: () => void;
  addUpStep: number;
  magicSignal: { type: string; text: string; confidence?: number; barrier?: number } | null;
  savedTokens: SavedToken[];
  removeSavedToken: (token: string) => void;
  tradeTimer: { accumulatedMs: number; startedAt: number | null };
  isTradingActive: boolean;
  contractYields: Record<string, number>;
  getContractYield: (type: string, barrier?: number | string) => number;
  ratioRecoveryState: RatioRecoveryState;
  totalPnlState: TotalPnlState;
  setTotalPnlEnabled: (enabled: boolean) => void;
  updateTotalPnlConfig: (config: Partial<Pick<TotalPnlState, 'targetAmount' | 'resetDurationMinutes'>>) => void;
  resetTotalPnl: () => void;
  completeTotalPnlResetCooldown: (resumeTrading?: boolean) => void;
  payoutChecklist: Record<string, PayoutChecklistEntry>;
  syncDerivSettlements: () => void;
  backtestPack: BacktestTickPack | null;
  savedBacktestPackMetas: BacktestPackMeta[];
  backtestSyncProgress: BacktestSyncProgress;
  backtestAppendLive: boolean;
  setBacktestAppendLive: (enabled: boolean) => void;
  syncBacktestPack: (days: number, symbolOverride?: string, options?: BacktestSyncOptions) => Promise<BacktestTickPack | null>;
  syncBacktestPackByCount: (count: number, symbolOverride?: string, options?: BacktestSyncOptions) => Promise<BacktestTickPack | null>;
  syncBacktestPackByDate: (dateIso: string, symbolOverride?: string, options?: BacktestSyncOptions) => Promise<BacktestTickPack | null>;
  syncMultipleBacktestPacks: (params: {
    symbols: string[];
    mode: 'days' | 'count' | 'date';
    days?: number;
    count?: number;
    dateIso?: string;
    onMarketProgress?: (info: {
      index: number;
      total: number;
      symbol: string;
      status: 'downloading' | 'done' | 'error';
      tickCount?: number;
      error?: string;
    }) => void;
  }) => Promise<BacktestTickPack[]>;
  loadSavedBacktestPack: (symbol: string) => Promise<BacktestTickPack | null>;
  deleteSavedBacktestPack: (symbol: string) => Promise<void>;
  clearAllSavedBacktestPacks: () => Promise<void>;
  cancelBacktestSync: () => void;
  clearBacktestPack: () => Promise<void>;
  applyBacktestPatternsToDex: (patterns: DiscoveredPattern[], totalSamples: number) => void;
  registerMultiMarketStreamListener: (
    listener: (
      event:
        | { type: 'tick'; symbol: string; quote: number; epoch: number }
        | { type: 'history'; symbol: string; times: number[]; prices: number[] }
    ) => void
  ) => () => void;
  syncMultiMarketSubscriptions: (symbols: string[], options?: { forceRefresh?: boolean }) => void;
}
