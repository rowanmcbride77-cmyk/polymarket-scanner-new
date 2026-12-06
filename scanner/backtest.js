function validProbability(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * Event-time historical benchmark for consensus signals.
 * The first observed Gamma price is an indicative market probability, not a
 * tradable fill. This reports calibration/probability scores only; it never
 * invents ROI or execution-adjusted returns.
 */
export function summarizeConsensusBacktest(signals) {
  const resolved = (Array.isArray(signals) ? signals : []).filter(row =>
    row?.status === "resolved" &&
    (row?.result === "win" || row?.result === "loss") &&
    row?.firstObservedPrice !== null && row?.firstObservedPrice !== undefined &&
    validProbability(Number(row.firstObservedPrice)) &&
    Number.isFinite(Date.parse(row?.firstSeenAt ?? "")) &&
    Number.isFinite(Date.parse(row?.resolvedAt ?? "")) &&
    Date.parse(row.firstSeenAt) < Date.parse(row.resolvedAt)
  );
  if (!resolved.length) {
    return {
      status: "insufficient_data",
      eligibleSignals: 0,
      reason: "No resolved signals have a valid first-observed market probability and pre-resolution timestamp.",
      marketBenchmark: null,
    };
  }

  let brierTotal = 0;
  let logLossTotal = 0;
  let impliedWins = 0;
  let actualWins = 0;
  let correctAtMajority = 0;
  const bins = Array.from({ length: 5 }, (_, index) => ({
    lower: index * 0.2,
    upper: (index + 1) * 0.2,
    signals: 0,
    impliedProbabilityTotal: 0,
    wins: 0,
  }));

  for (const row of resolved) {
    const probability = Number(row.firstObservedPrice);
    const outcome = row.result === "win" ? 1 : 0;
    const clipped = Math.min(1 - 1e-12, Math.max(1e-12, probability));
    brierTotal += (probability - outcome) ** 2;
    logLossTotal += -(outcome * Math.log(clipped) + (1 - outcome) * Math.log(1 - clipped));
    impliedWins += probability;
    actualWins += outcome;
    if ((probability >= 0.5) === (outcome === 1)) correctAtMajority += 1;
    const binIndex = Math.min(4, Math.floor(probability * 5));
    bins[binIndex].signals += 1;
    bins[binIndex].impliedProbabilityTotal += probability;
    bins[binIndex].wins += outcome;
  }

  const count = resolved.length;
  return {
    status: "measured",
    eligibleSignals: count,
    resolvedWins: actualWins,
    resolvedLosses: count - actualWins,
    observedWinRate: actualWins / count,
    averageMarketImpliedProbability: impliedWins / count,
    observedMinusImpliedPercentagePoints: ((actualWins - impliedWins) / count) * 100,
    marketBrierScore: brierTotal / count,
    marketLogLoss: logLossTotal / count,
    majorityPriceAccuracy: correctAtMajority / count,
    calibrationBins: bins.filter(bin => bin.signals > 0).map(bin => ({
      lower: bin.lower,
      upper: bin.upper,
      signals: bin.signals,
      averageImpliedProbability: bin.impliedProbabilityTotal / bin.signals,
      observedWinRate: bin.wins / bin.signals,
    })),
    benchmark: "First-observed Gamma outcome-price probability; lower Brier/log-loss is better.",
    limitations: [
      "First-observed Gamma prices are indicative snapshots, not executable fills.",
      "This is a probability-calibration benchmark, not ROI or a tradable backtest.",
      "No fees, spread, slippage, stake sizing, or market impact are modeled.",
      "Signals are counted once per market-side identity; overlapping signals may not be independent.",
      "No model probability is trained and scored on the same sample.",
    ],
  };
}

/** Fixed-stake forward simulation using first-observed passing VWAP and token fee. Modeled, not an actual fill. */
export function summarizeExecutionBacktest(signals, stakeUsd = 100) {
  const eligible = (Array.isArray(signals) ? signals : []).filter(row => {
    const e = row?.firstObservedExecution;
    return row?.status === "resolved" && (row?.result === "win" || row?.result === "loss") &&
      e?.usableForSimulation === true && Number.isFinite(e.vwap) && e.vwap > 0 && e.vwap <= 1 &&
      Number.isInteger(e.feeRateBps) && e.feeRateBps >= 0 && e.feeRateBps <= 10000 &&
      Number.isFinite(e.targetUsd) && e.targetUsd >= stakeUsd;
  });
  if (!eligible.length) return { status: "collecting_forward_sample", eligibleSignals: 0, stakeUsd,
    reason: "Waiting for resolved signals with a complete passing first-observed VWAP and token-specific fee rate." };
  let totalPnl = 0, totalRoi = 0, wins = 0, losses = 0;
  const returns = eligible.map(row => {
    const e = row.firstObservedExecution, fee = (e.feeRateBps / 10000) * e.vwap * (1 - e.vwap);
    const shares = stakeUsd / (e.vwap + fee);
    const pnl = (row.result === "win" ? shares : 0) - stakeUsd;
    totalPnl += pnl; totalRoi += pnl / stakeUsd;
    if (row.result === "win") wins++; else losses++;
    return pnl / stakeUsd;
  });
  const compoundedModeledRoi = returns.reduce((capital, roi) => capital * (1 + roi), 1) - 1;
  return { status: "measured", eligibleSignals: eligible.length, wins, losses, stakeUsd,
    totalModeledPnlUsd: totalPnl, averageModeledRoi: totalRoi / eligible.length, compoundedModeledRoi,
    methodology: "Equal fixed all-in stake per signal; first-observed passing buy VWAP plus token-specific fee; binary $1/$0 settlement payout.",
    limitations: ["Point-in-time order-book VWAP is not an actual submitted or filled order.",
      "Assumes captured VWAP remains executable for the modeled stake.",
      "Excludes gas, external costs, latency, and market impact beyond the captured book.",
      "Only complete passing execution evidence with a valid token-specific fee rate is included."] };
}
