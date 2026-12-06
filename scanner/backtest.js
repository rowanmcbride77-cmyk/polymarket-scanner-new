function validProbability(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}
function verifiedResolved(row) {
  return row?.status === "resolved" && row?.resolutionEvidence?.verified === true &&
    (row?.result === "win" || row?.result === "loss") &&
    row?.firstObservedPrice !== null && row?.firstObservedPrice !== undefined &&
    validProbability(Number(row.firstObservedPrice)) &&
    Number.isFinite(Date.parse(row?.firstSeenAt ?? "")) &&
    Number.isFinite(Date.parse(row?.resolvedAt ?? "")) &&
    Date.parse(row.firstSeenAt) < Date.parse(row.resolvedAt);
}
function priceBand(price) {
  if (price < 0.5) return "<50%";
  if (price < 0.8) return "50–79.9%";
  if (price < 0.95) return "80–94.9%";
  if (price < 0.99) return "95–98.9%";
  return "99%+";
}
function summarizeCalibrationGroup(rows) {
  const count = rows.length;
  if (!count) return null;
  const wins = rows.filter(row => row.result === "win").length;
  const implied = rows.reduce((sum, row) => sum + Number(row.firstObservedPrice), 0) / count;
  const brier = rows.reduce((sum, row) => sum + (Number(row.firstObservedPrice) - (row.result === "win" ? 1 : 0)) ** 2, 0) / count;
  return { signals: count, wins, losses: count - wins, observedWinRate: wins / count,
    averageMarketImpliedProbability: implied, observedMinusImpliedPercentagePoints: (wins / count - implied) * 100,
    marketBrierScore: brier };
}

/** Calibration and descriptive accuracy only; this is not a profitability claim. */
export function summarizeConsensusBacktest(signals) {
  const resolved = (Array.isArray(signals) ? signals : []).filter(verifiedResolved);
  if (!resolved.length) return {
    status: "insufficient_data", eligibleSignals: 0,
    reason: "No independently status-confirmed resolved signals have valid first-observed prices and timestamps.",
    marketBenchmark: null, categoryBreakdown: [], priceRangeBreakdown: [],
  };

  let brierTotal = 0, logLossTotal = 0, impliedWins = 0, actualWins = 0, correctAtMajority = 0;
  const bins = Array.from({ length: 5 }, (_, index) => ({
    lower: index * 0.2, upper: (index + 1) * 0.2, signals: 0, impliedProbabilityTotal: 0, wins: 0,
  }));
  for (const row of resolved) {
    const probability = Number(row.firstObservedPrice);
    const outcome = row.result === "win" ? 1 : 0;
    const clipped = Math.min(1 - 1e-12, Math.max(1e-12, probability));
    brierTotal += (probability - outcome) ** 2;
    logLossTotal += -(outcome * Math.log(clipped) + (1 - outcome) * Math.log(1 - clipped));
    impliedWins += probability;
    actualWins += outcome;
    if ((probability >= 0.5) === (outcome === 1)) correctAtMajority++;
    const index = Math.min(4, Math.floor(probability * 5));
    bins[index].signals++;
    bins[index].impliedProbabilityTotal += probability;
    bins[index].wins += outcome;
  }
  const groupBy = keyFn => {
    const groups = new Map();
    for (const row of resolved) {
      const key = keyFn(row);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return [...groups.entries()].sort((a,b) => b[1].length - a[1].length)
      .map(([key, rows]) => ({ group: key, ...summarizeCalibrationGroup(rows) }));
  };
  const count = resolved.length;
  return {
    status: "measured", eligibleSignals: count, resolvedWins: actualWins, resolvedLosses: count - actualWins,
    observedWinRate: actualWins / count, averageMarketImpliedProbability: impliedWins / count,
    observedMinusImpliedPercentagePoints: ((actualWins - impliedWins) / count) * 100,
    marketBrierScore: brierTotal / count, marketLogLoss: logLossTotal / count,
    majorityPriceAccuracy: correctAtMajority / count,
    calibrationBins: bins.filter(bin => bin.signals > 0).map(bin => ({
      lower: bin.lower, upper: bin.upper, signals: bin.signals,
      averageImpliedProbability: bin.impliedProbabilityTotal / bin.signals, observedWinRate: bin.wins / bin.signals,
    })),
    categoryBreakdown: groupBy(row => String(row.category || "uncategorized").toLowerCase()),
    priceRangeBreakdown: groupBy(row => priceBand(Number(row.firstObservedPrice))),
    benchmark: "First-observed Gamma outcome-price probability; lower Brier/log-loss is better.",
    limitations: [
      "Only outcomes with an explicit Polymarket Gamma resolved/settled lifecycle state are included.",
      "Gamma confirmation is official provider metadata, not an independent Polygon contract audit.",
      "First-observed Gamma prices are indicative snapshots, not executable fills.",
      "This is a probability-calibration benchmark, not ROI or a tradable backtest.",
      "No fees, spread, slippage, stake sizing, or market impact are modeled in the calibration statistics.",
      "Signals are counted once per market-side identity; overlapping signals may not be independent.",
    ],
  };
}

function roiGroup(rows, stakeUsd) {
  if (!rows.length) return null;
  let totalPnl = 0;
  let totalRoi = 0;
  let wins = 0;
  for (const row of rows) {
    const execution = row.firstObservedExecution;
    const feePerShare = (execution.feeRateBps / 10000) * execution.vwap * (1 - execution.vwap);
    const shares = stakeUsd / (execution.vwap + feePerShare);
    const pnl = (row.result === "win" ? shares : 0) - stakeUsd;
    totalPnl += pnl;
    totalRoi += pnl / stakeUsd;
    if (row.result === "win") wins++;
  }
  return { signals: rows.length, wins, losses: rows.length - wins, stakeUsd,
    totalModeledPnlUsd: totalPnl, averageModeledRoi: totalRoi / rows.length };
}

/** Fixed-stake forward simulation from first-observed passing VWAP and token fee. Not an actual fill. */
export function summarizeExecutionBacktest(signals, stakeUsd = 100) {
  const eligible = (Array.isArray(signals) ? signals : []).filter(row => {
    const execution = row?.firstObservedExecution;
    return verifiedResolved(row) && execution?.usableForSimulation === true &&
      Number.isFinite(execution.vwap) && execution.vwap > 0 && execution.vwap <= 1 &&
      Number.isInteger(execution.feeRateBps) && execution.feeRateBps >= 0 && execution.feeRateBps <= 10000 &&
      Number.isFinite(execution.targetUsd) && execution.targetUsd >= stakeUsd;
  });
  if (!eligible.length) return {
    status: "collecting_forward_sample", eligibleSignals: 0, stakeUsd,
    reason: "No verified resolved signals yet have a complete passing first-observed VWAP and token-specific fee rate. ROI remains unmeasured.",
    categoryBreakdown: [], priceRangeBreakdown: [],
  };
  const overall = roiGroup(eligible, stakeUsd);
  const groupBy = keyFn => {
    const groups = new Map();
    for (const row of eligible) {
      const key = keyFn(row);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return [...groups.entries()].sort((a,b) => b[1].length-a[1].length)
      .map(([group, rows]) => ({ group, ...roiGroup(rows, stakeUsd) }));
  };
  const returns = eligible.map(row => {
    const execution = row.firstObservedExecution;
    const fee = (execution.feeRateBps / 10000) * execution.vwap * (1 - execution.vwap);
    const shares = stakeUsd / (execution.vwap + fee);
    return ((row.result === "win" ? shares : 0) - stakeUsd) / stakeUsd;
  });
  return {
    status: "measured", eligibleSignals: eligible.length, ...overall,
    compoundedModeledRoi: returns.reduce((capital, roi) => capital * (1 + roi), 1) - 1,
    categoryBreakdown: groupBy(row => String(row.category || "uncategorized").toLowerCase()),
    priceRangeBreakdown: groupBy(row => priceBand(Number(row.firstObservedPrice))),
    methodology: "Equal fixed all-in stake per signal; first-observed passing buy VWAP plus token-specific fee; binary $1/$0 settlement payout.",
    limitations: [
      "Point-in-time order-book VWAP is not an actual submitted or filled order.",
      "Assumes captured VWAP remains executable for the modeled stake.",
      "Excludes gas, external costs, latency, and market impact beyond the captured book.",
      "Only complete passing execution evidence with a valid token-specific fee rate is included.",
      "Historical signals without contemporaneous order-book evidence are excluded, not assigned an invented fill.",
    ],
  };
}
