export interface RatioRecoveryState {
  mode: number; // 0 = Default Counting Stage, 1 = Step Recovery Stage
  consecutiveLossesInMode: number; // Mode 0: cumulative (non-consecutive) base losses toward Count to Switch. Mode >= 1: recovery losses counter.
  defaultStageLoss: number; // Accumulated base-stake losses in Mode 0
  modePoolTarget: number; // Remaining cumulative loss pool to recover in Step Recovery
  stepTargetProfit: number; // Per-step profit target (= modePoolTarget / steps)
  modeLossesAccumulator: number; // Cumulative losses incurred inside Step Recovery
  subLossPool: number; // Retained as 0 for backward-compatible snapshots
  awaitingBaseWin?: boolean; // True after a Step Recovery loss: drops back to baseStake until a win recalculates steps
}

export const RATIO_MIN_STAKE = 0.35;

export const DEFAULT_RATIO_RECOVERY_STATE: RatioRecoveryState = {
  mode: 0,
  consecutiveLossesInMode: 0,
  defaultStageLoss: 0,
  modePoolTarget: 0,
  stepTargetProfit: 0,
  modeLossesAccumulator: 0,
  subLossPool: 0,
  awaitingBaseWin: false,
};

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function round4(val: number): number {
  return Math.round((val + Number.EPSILON) * 10000) / 10000;
}

/**
 * Normalizes a trade type (`over`, `under`, `even`, `odd`, `match`, `diff`) + optional barrier
 * into a canonical Deriv contract yield key (e.g. `DIGITOVER_3`, `DIGITEVEN`).
 */
export function getContractYieldKey(type: string, barrier?: number | string): string {
  const clean = String(type || '').toUpperCase().replace(/^DIGIT/, '');
  const contractType = clean.startsWith('DIGIT') ? clean : `DIGIT${clean}`;
  const needsBarrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(contractType);
  if (needsBarrier && barrier !== undefined && barrier !== '') {
    const bNum = parseInt(String(barrier), 10);
    if (!Number.isNaN(bNum)) {
      return `${contractType}_${bNum}`;
    }
  }
  return contractType;
}

/**
 * Calculates the exact stake needed so that winning at `payoutRatio` (e.g. 0.66 for 66%)
 * yields at least `targetProfit`. Uses ceil-to-cent rounding so recovery never falls short.
 */
export function calcRecoveryStake(targetProfit: number, payoutRatio: number): number {
  if (!Number.isFinite(targetProfit) || targetProfit <= 0) {
    return RATIO_MIN_STAKE;
  }
  const safeRatio = Number.isFinite(payoutRatio) && payoutRatio > 0.01 ? payoutRatio : 0.88;
  const rawStake = targetProfit / safeRatio;
  const ceiled = Math.ceil((rawStake - 1e-9) * 100) / 100;
  return Math.max(RATIO_MIN_STAKE, round2(ceiled));
}

/**
 * Sums the consecutive settled real/demo losses from newest trade backward,
 * ignoring virtual, open, and interrupted ('nil') trades and stopping immediately
 * at the first winning trade or once `martingaleLevel` losses are counted.
 */
export function calcAutoMartingaleLoss(
  history: ReadonlyArray<{
    is_virtual_trade?: boolean;
    status: string;
    stake: number;
    profit?: number;
  }>,
  martingaleLevel: number
): number {
  if (!Number.isFinite(martingaleLevel) || martingaleLevel <= 0) {
    return 0;
  }
  const maxCount = Math.floor(martingaleLevel);
  let totalLoss = 0;
  let counted = 0;

  for (const item of history) {
    if (!item || item.is_virtual_trade) continue;
    if (item.status === 'open' || item.status === 'nil') continue;
    if (item.status === 'won') break;
    if (item.status === 'lost') {
      const lossAmt =
        item.profit !== undefined && Number.isFinite(item.profit) && item.profit < 0
          ? Math.abs(item.profit)
          : Math.abs(Number(item.stake) || 0);
      totalLoss += lossAmt;
      counted += 1;
      if (counted >= maxCount) break;
    }
  }

  return round4(totalLoss);
}

/**
 * Computes the maximum consecutive settled real/demo loss streak from a newest-first
 * trade history array, ignoring virtual, open, and interrupted ('nil') trades.
 */
export function calcMaxConsecutiveLosses(
  history: ReadonlyArray<{
    is_virtual_trade?: boolean;
    status: string;
  }>
): number {
  let currentStreak = 0;
  let maxStreak = 0;

  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    if (!item || item.is_virtual_trade) continue;
    if (item.status === 'open' || item.status === 'nil') continue;
    if (item.status === 'lost') {
      currentStreak += 1;
      if (currentStreak > maxStreak) {
        maxStreak = currentStreak;
      }
    } else if (item.status === 'won') {
      currentStreak = 0;
    }
  }

  return maxStreak;
}

/**
 * Computes the maximum consecutive settled real/demo win streak from a newest-first
 * trade history array, ignoring virtual, open, and interrupted ('nil') trades.
 */
export function calcMaxConsecutiveWins(
  history: ReadonlyArray<{
    is_virtual_trade?: boolean;
    status: string;
  }>
): number {
  let currentStreak = 0;
  let maxStreak = 0;

  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    if (!item || item.is_virtual_trade) continue;
    if (item.status === 'open' || item.status === 'nil') continue;
    if (item.status === 'won') {
      currentStreak += 1;
      if (currentStreak > maxStreak) {
        maxStreak = currentStreak;
      }
    } else if (item.status === 'lost') {
      currentStreak = 0;
    }
  }

  return maxStreak;
}

/**
 * Returns the maximum real stake dollar amount placed across trade history,
 * ignoring virtual and interrupted ('nil') trades.
 */
export function calcMaxStake(
  history: ReadonlyArray<{
    is_virtual_trade?: boolean;
    status: string;
    stake: number;
  }>
): number {
  let maxStake = 0;
  for (let i = 0; i < history.length; i++) {
    const item = history[i];
    if (!item || item.is_virtual_trade) continue;
    if (item.status === 'nil') continue;
    const s = Number(item.stake);
    if (Number.isFinite(s) && s > maxStake) {
      maxStake = s;
    }
  }
  return Math.round((maxStake + Number.EPSILON) * 100) / 100;
}

/**
 * Calculates the exact next trade stake for Auto Martingale using the selected
 * contract's payout ratio so that winning recovers 100% of the accumulated loss.
 */
export function getAutoMartingaleNextStake(
  history: ReadonlyArray<{
    is_virtual_trade?: boolean;
    status: string;
    stake: number;
    profit?: number;
  }>,
  martingaleLevel: number,
  baseStake: number,
  payoutRatio: number
): number {
  const safeBase = Math.max(RATIO_MIN_STAKE, round2(baseStake || RATIO_MIN_STAKE));
  const totalLoss = calcAutoMartingaleLoss(history, martingaleLevel);
  if (totalLoss <= 0.005) {
    return safeBase;
  }
  return calcRecoveryStake(totalLoss, payoutRatio);
}

/**
 * Determines the exact next trade stake according to the current Ratio Recovery state:
 * - Mode 0 (Counting Stage): always uses flat `baseStake` (never applies martingale).
 * - Mode >= 1 with `awaitingBaseWin`: resets back to flat `baseStake` after a step loss until a win occurs.
 * - Mode >= 1 (Active Step Recovery): stakes exact amount needed to win `min(stepTargetProfit, modePoolTarget)`.
 */
export function getRatioRecoveryNextStake(
  state: RatioRecoveryState,
  baseStake: number,
  payoutRatio: number
): number {
  const safeBase = Math.max(RATIO_MIN_STAKE, round2(baseStake || RATIO_MIN_STAKE));

  if (state.mode === 0 || state.awaitingBaseWin) {
    return safeBase;
  }

  const targetStep =
    state.modePoolTarget > 0.005
      ? Math.min(
          state.stepTargetProfit > 0 ? state.stepTargetProfit : state.modePoolTarget,
          state.modePoolTarget
        )
      : 0;

  if (targetStep <= 0.005) {
    return safeBase;
  }

  return calcRecoveryStake(targetStep, payoutRatio);
}

/**
 * Advances the Ratio Recovery state machine after a settled real/demo trade:
 * - Mode 0: stays on flat `baseStake` and tracks unrecovered losses and loss count.
 *   - On WIN: subtracts win profit from `defaultStageLoss`. If fully recovered (`<= 0.009`),
 *     resets the switch count and loss pool back to 0.
 *   - Once loss count reaches `Count to switch` with unrecovered losses, it stays on flat
 *     `baseStake` and waits for a winning trade before shifting to Step Recovery.
 *     On that confirming win, if any loss still remains (`defaultStageLoss - winProfit > 0.009`),
 *     it divides the remaining pool by `Step Recovery` and begins Mode 1.
 * - Mode >= 1 (Active Step Recovery):
 *   - On WIN: subtracts profit from remaining pool and repeats step stake; resets to Mode 0 (`baseStake`) once pool <= 0.009.
 *   - On LOSS: adds loss to pool and resets back to `baseStake` (`awaitingBaseWin = true`).
 * - Mode >= 1 (`awaitingBaseWin = true`):
 *   - On LOSS: adds loss to pool and stays at `baseStake`.
 *   - On WIN: updates remaining pool, re-divides by `Step Recovery`, and resumes Step Recovery.
 */
export function stepRatioRecoveryState(
  prev: RatioRecoveryState,
  params: {
    won: boolean;
    stake: number;
    profit: number; // positive on win, negative on loss (e.g. -stake)
    consecutivesToSwitch: number;
    countToSwitch?: number;
    stepRecovery: number;
  }
): RatioRecoveryState {
  const { won, stake, profit } = params;
  const switchThreshold = Math.max(
    1,
    Math.floor((params.countToSwitch ?? params.consecutivesToSwitch) || 3)
  );
  const steps = Math.max(1, Math.floor(params.stepRecovery || 3));
  const tradeStake = Math.max(0, Number(stake) || 0);
  const tradeLoss = won ? 0 : Math.abs(profit < 0 ? profit : tradeStake);
  const tradeWinProfit = won ? Math.max(0, profit) : 0;

  // MODE 0: FLAT BASE-STAKE COUNTING STAGE (resets switch count if losses are recovered)
  if (prev.mode === 0) {
    if (won) {
      const nextDefaultLoss = round4(Math.max(0, prev.defaultStageLoss - tradeWinProfit));

      // Losses fully recovered before (or upon) switching: reset switch count & pool completely
      if (nextDefaultLoss <= 0.009) {
        return { ...DEFAULT_RATIO_RECOVERY_STATE };
      }

      // Only shift into Step Recovery on a WIN once Count to Switch has been reached with unrecovered losses
      if (prev.awaitingBaseWin || prev.consecutiveLossesInMode >= switchThreshold) {
        const stepTarget = round4(nextDefaultLoss / steps);
        return {
          mode: 1,
          consecutiveLossesInMode: 0,
          defaultStageLoss: 0,
          modePoolTarget: nextDefaultLoss,
          stepTargetProfit: stepTarget,
          modeLossesAccumulator: 0,
          subLossPool: 0,
          awaitingBaseWin: false,
        };
      }

      // Threshold not yet reached and loss still unrecovered: keep switch count, update remaining loss pool
      return {
        ...prev,
        defaultStageLoss: nextDefaultLoss,
        subLossPool: 0,
        awaitingBaseWin: false,
      };
    }

    // Loss in Mode 0: keep staking flat baseStake and mark awaitingBaseWin once threshold is met
    const nextLossesCount = prev.consecutiveLossesInMode + 1;
    const nextDefaultLoss = round4(prev.defaultStageLoss + tradeLoss);
    const thresholdReached = nextLossesCount >= switchThreshold;

    return {
      ...prev,
      consecutiveLossesInMode: nextLossesCount,
      defaultStageLoss: nextDefaultLoss,
      subLossPool: 0,
      awaitingBaseWin: thresholdReached,
    };
  }

  // MODE >= 1: BASE-STAKE RESET WAIT AFTER A STEP RECOVERY LOSS
  if (prev.awaitingBaseWin) {
    if (!won) {
      const nextPoolTarget = round4(prev.modePoolTarget + tradeLoss);
      return {
        ...prev,
        consecutiveLossesInMode: prev.consecutiveLossesInMode + 1,
        modePoolTarget: nextPoolTarget,
        modeLossesAccumulator: round4(prev.modeLossesAccumulator + tradeLoss),
        subLossPool: 0,
        awaitingBaseWin: true,
      };
    }

    // Won at base stake: recalculate remaining pool and divide into `steps`
    const nextPoolTarget = round4(Math.max(0, prev.modePoolTarget - tradeWinProfit));
    if (nextPoolTarget <= 0.009) {
      return { ...DEFAULT_RATIO_RECOVERY_STATE };
    }

    const nextStepTarget = round4(nextPoolTarget / steps);
    return {
      ...prev,
      consecutiveLossesInMode: 0,
      modePoolTarget: nextPoolTarget,
      stepTargetProfit: nextStepTarget,
      subLossPool: 0,
      awaitingBaseWin: false,
    };
  }

  // MODE >= 1: ACTIVE STEP RECOVERY
  if (won) {
    const nextPoolTarget = round4(Math.max(0, prev.modePoolTarget - tradeWinProfit));
    if (nextPoolTarget <= 0.009) {
      return { ...DEFAULT_RATIO_RECOVERY_STATE };
    }

    return {
      ...prev,
      consecutiveLossesInMode: 0,
      modePoolTarget: nextPoolTarget,
      subLossPool: 0,
      awaitingBaseWin: false,
    };
  }

  // Loss inside Step Recovery -> add loss to pool and reset back to base stake (no martingale)
  const nextPoolTarget = round4(prev.modePoolTarget + tradeLoss);
  return {
    ...prev,
    consecutiveLossesInMode: prev.consecutiveLossesInMode + 1,
    modePoolTarget: nextPoolTarget,
    modeLossesAccumulator: round4(prev.modeLossesAccumulator + tradeLoss),
    subLossPool: 0,
    awaitingBaseWin: true,
  };
}
