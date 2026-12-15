const DEFAULTS = {
  maxEvidenceAgeMs: 5 * 60 * 1000,
  maxTraderConcentration: 0.90,
  minimumTraders: 2,
  minimumNetEdgePct: 0.5,
};

function validPrice(value) {
  return Number.isFinite(value) && value > 0 && value < 1;
}

function evidenceAgeMs(value, nowMs) {
  const timestamp = Date.parse(value ?? "");
  if (!Number.isFinite(timestamp)) return null;
  const age = nowMs - timestamp;
  return age >= 0 ? age : null;
}

/**
 * Separates confirmed disqualifiers from missing/cautionary evidence.
 * Missing data never becomes an automatic approval, but it is not mislabeled
 * as proof that a consensus signal is bad. Concentration is now cautionary;
 * it does not independently disqualify an otherwise valid same-side group.
 */
export function evaluateTradeGate(signal, {
  nowMs = Date.now(),
  maxEvidenceAgeMs = DEFAULTS.maxEvidenceAgeMs,
  maxTraderConcentration = DEFAULTS.maxTraderConcentration,
  minimumTraders = DEFAULTS.minimumTraders,
  minimumNetEdgePct = DEFAULTS.minimumNetEdgePct,
} = {}) {
  const rejectReasons = [];
  const reviewReasons = [];
  const execution = signal?.executionQuality ?? {};
  const wallets = Array.isArray(signal?.wallets) ? signal.wallets : [];

  if (signal?.sameSideConsensus !== true) rejectReasons.push("Same-side consensus was not explicitly validated.");
  if (!Number.isInteger(signal?.qualifiedWalletCount) || signal.qualifiedWalletCount < minimumTraders ||
      wallets.length < minimumTraders) rejectReasons.push("Too few qualified traders for the minimum consensus threshold.");

  if (execution.status === "fail") {
    rejectReasons.push("Measured order-book conditions fail the execution limits: " + String(execution.reason || "execution quality failed"));
  } else if (execution.status !== "pass") {
    reviewReasons.push(execution.status === "caution"
      ? "Order-book conditions are cautionary; review spread, depth, and slippage before trading."
      : "Order-book evidence is unavailable; execution quality has not been established.");
  }
  const executionAge = evidenceAgeMs(execution.observedAt, nowMs);
  if (execution.observedAt && executionAge === null) {
    rejectReasons.push("Order-book evidence is future-dated or invalid.");
  } else if (executionAge !== null && executionAge > maxEvidenceAgeMs) {
    rejectReasons.push("Order-book evidence is stale (older than five minutes); the measured quote is not safe to rely on.");
  } else if (executionAge === null) {
    reviewReasons.push("Order-book evidence is unavailable; execution quality has not been established.");
  }

  const hasMarketPrice = signal?.marketPrice !== null && signal?.marketPrice !== undefined;
  const marketPriceValid = validPrice(Number(signal?.marketPrice)) &&
    signal?.marketPriceSource === "gamma_outcome_price_snapshot";
  if (hasMarketPrice && !marketPriceValid) {
    rejectReasons.push("The available market-price snapshot is invalid or outside the supported price range.");
  } else if (!hasMarketPrice || signal?.marketPriceSource !== "gamma_outcome_price_snapshot") {
    reviewReasons.push("A valid market-price snapshot is unavailable.");
  }
  const priceAge = evidenceAgeMs(signal?.marketPriceObservedAt, nowMs);
  if (signal?.marketPriceObservedAt && priceAge === null) {
    rejectReasons.push("Market-price evidence is future-dated or invalid.");
  } else if (priceAge !== null && priceAge > maxEvidenceAgeMs) {
    rejectReasons.push("Market-price evidence is stale (older than five minutes).");
  } else if (priceAge === null) {
    reviewReasons.push("Market-price evidence is missing.");
  }

  const minutesToResolution = Number(signal?.minutesToResolution);
  const resolutionWindowHours = Number.isFinite(Number(signal?.resolutionWindowHours))
    ? Number(signal.resolutionWindowHours) : 24;
  if (!Number.isFinite(minutesToResolution)) {
    reviewReasons.push("Verified time to resolution is unavailable.");
  } else if (minutesToResolution <= 0 || minutesToResolution > resolutionWindowHours * 60) {
    rejectReasons.push("Market is outside the verified " + resolutionWindowHours + "-hour resolution window.");
  }

  const values = wallets.map(row => Number(row?.currentValueUsd ?? row?.usdSize))
    .filter(value => Number.isFinite(value) && value > 0);
  const totalValue = values.reduce((sum, value) => sum + value, 0);
  const largestShare = totalValue > 0 ? Math.max(...values) / totalValue : null;
  if (values.length !== wallets.length || totalValue <= 0) {
    reviewReasons.push("Trader position values are incomplete or invalid; concentration cannot be assessed.");
  } else if (largestShare > maxTraderConcentration) {
    reviewReasons.push("Concentration warning: one trader represents more than " + (maxTraderConcentration * 100) +
      "% of the consensus position value. Check whether the other traders independently support the signal.");
  }

  const ev = signal?.expectedValue;
  const evValidated = ev?.status === "validated" &&
    typeof ev.source === "string" && ev.source.trim().length > 0 &&
    Number.isFinite(ev.edgePct);
  if (!evValidated) {
    reviewReasons.push("A validated net expected-value estimate from historical consensus outcomes is unavailable; market price alone is not an edge estimate.");
  } else if (ev.edgePct < minimumNetEdgePct) {
    rejectReasons.push(ev.edgePct <= 0
      ? "Historical consensus calibration estimates non-positive net expected value."
      : "Net expected edge is below the 0.5 percentage-point minimum after modeled execution costs.");
  }

  const decision = rejectReasons.length ? "rejected" : reviewReasons.length ? "research_only" : "approved";
  return {
    decision,
    eligible: decision === "approved",
    rejectReasons,
    reviewReasons,
    largestTraderShare: Number.isFinite(largestShare) ? largestShare : null,
    checkedAt: new Date(nowMs).toISOString(),
    policy: {
      maxEvidenceAgeMs,
      maxTraderConcentration,
      minimumTraders,
      minimumNetEdgePct,
      requiresExecutionPass: true,
      requiresIndependentPositiveExpectedValue: true,
      staleOrInvalidEvidenceIsRejected: true,
      excessiveConcentrationIsRejected: false,
      concentrationAboveThresholdIsWarning: true,
      missingOrCautionaryEvidenceIsResearchOnly: true,
    },
  };
}

export function applyTradeGate(signals, options) {
  for (const signal of signals) signal.tradeGate = evaluateTradeGate(signal, options);
  return signals;
}
