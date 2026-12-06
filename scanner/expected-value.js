const DEFAULTS = { bandwidth: 0.15, minimumSamples: 100, minimumEffectiveSamples: 50, wilsonZ: 1.645 };

function validPrice(value) {
  return Number.isFinite(value) && value > 0 && value < 1;
}

function wilsonLowerBound(successes, total, z) {
  if (!(total > 0)) return null;
  const p = successes / total;
  const z2 = z * z;
  const denominator = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) / total) + z2 / (4 * total * total));
  return Math.max(0, (center - margin) / denominator);
}

/**
 * Estimates the outcome rate of previously recorded consensus signals at
 * similar entry prices in the same category. This is a conditional historical
 * calibration, not a general-purpose fair-value model. Only signals recorded
 * before their resolution are eligible; current market price and trader win
 * rate are never used as outcome labels.
 */
export function estimateConsensusCalibration(signal, history, options = {}) {
  const { bandwidth, minimumSamples, minimumEffectiveSamples, wilsonZ } = { ...DEFAULTS, ...options };
  const price = Number(signal?.marketPrice);
  const category = String(signal?.category ?? "").toLowerCase();
  if (!validPrice(price) || !category) {
    return { status: "unavailable", reason: "A valid signal price and category are required.", sampleCount: 0 };
  }
  const rows = Array.isArray(history?.signals) ? history.signals : [];
  const samples = rows.filter(row =>
    String(row?.category ?? "").toLowerCase() === category &&
    (row?.status === "resolved") &&
    (row?.result === "win" || row?.result === "loss") &&
    validPrice(Number(row?.firstObservedPrice)) &&
    Math.abs(Number(row.firstObservedPrice) - price) <= bandwidth
  );
  if (samples.length < minimumSamples) {
    return {
      status: "insufficient_history",
      reason: "Not enough previously resolved consensus signals near this price to calibrate a probability.",
      sampleCount: samples.length,
      requiredSamples: minimumSamples,
      probability: null,
      conservativeProbability: null,
    };
  }
  let weightedWins = 0, weightTotal = 0, squaredWeightTotal = 0;
  for (const row of samples) {
    const distance = Math.abs(Number(row.firstObservedPrice) - price);
    const weight = Math.max(0, 1 - distance / bandwidth);
    if (weight <= 0) continue;
    weightTotal += weight;
    squaredWeightTotal += weight * weight;
    if (row.result === "win") weightedWins += weight;
  }
  const effectiveSampleCount = squaredWeightTotal > 0 ? weightTotal * weightTotal / squaredWeightTotal : 0;
  if (effectiveSampleCount < minimumEffectiveSamples || weightTotal <= 0) {
    return {
      status: "insufficient_history",
      reason: "The nearby resolved sample is too small after price-distance weighting.",
      sampleCount: samples.length,
      effectiveSampleCount,
      requiredEffectiveSamples: minimumEffectiveSamples,
      probability: null,
      conservativeProbability: null,
    };
  }
  const probability = weightedWins / weightTotal;
  const conservativeProbability = wilsonLowerBound(weightedWins, effectiveSampleCount, wilsonZ);
  return {
    status: "calibrated_gross_only",
    method: "same-category historical consensus outcomes; triangular price-distance weighting; 90% Wilson lower bound",
    source: "consensus-history.json resolved outcomes recorded before resolution",
    category,
    referencePrice: price,
    probability,
    conservativeProbability,
    sampleCount: samples.length,
    effectiveSampleCount: Number(effectiveSampleCount.toFixed(2)),
    wins: samples.filter(row => row.result === "win").length,
    losses: samples.filter(row => row.result === "loss").length,
    grossEdgePct: Number.isFinite(signal?.executionQuality?.buy?.vwap)
      ? (conservativeProbability - signal.executionQuality.buy.vwap) * 100
      : null,
    netExpectedValue: null,
    note: "Research estimate only. Market-specific taker fees and complete net execution costs are not yet verified; this cannot approve a trade.",
  };
}
