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
