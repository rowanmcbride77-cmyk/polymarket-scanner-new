const DEFAULTS = {
  maxEvidenceAgeMs: 5 * 60 * 1000,
  maxTraderConcentration: 0.75,
  minimumTraders: 2,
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
 * as proof that a consensus signal is bad.
 */
export function evaluateTradeGate(signal, {
  nowMs = Date.now(),
  maxEvidenceAgeMs = DEFAULTS.maxEvidenceAgeMs,
  maxTraderConcentration = DEFAULTS.maxTraderConcentration,
  minimumTraders = DEFAULTS.minimumTraders,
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
  if (executionAge === null || executionAge > maxEvidenceAgeMs) {
    reviewReasons.push("Order-book evidence is missing, future-dated, or older than five minutes.");
  }

  if (!validPrice(Number(signal?.marketPrice)) ||
      signal?.marketPriceSource !== "gamma_outcome_price_snapshot") {
    reviewReasons.push("A valid market-price snapshot is unavailable.");
  }
  const priceAge = evidenceAgeMs(signal?.marketPriceObservedAt, nowMs);
  if (priceAge === null || priceAge > maxEvidenceAgeMs) {
    reviewReasons.push("Market-price evidence is missing, future-dated, or older than five minutes.");
  }

  const minutesToResolution = Number(signal?.minutesToResolution);
  if (!Number.isFinite(minutesToResolution)) {
    reviewReasons.push("Verified time to resolution is unavailable.");
  } else if (minutesToResolution <= 0 || minutesToResolution > 24 * 60) {
    rejectReasons.push("Market is outside the verified 24-hour resolution window.");
  }

  const values = wallets.map(row => Number(row?.currentValueUsd ?? row?.usdSize))
    .filter(value => Number.isFinite(value) && value > 0);
  const totalValue = values.reduce((sum, value) => sum + value, 0);
  const largestShare = totalValue > 0 ? Math.max(...values) / totalValue : null;
  if (values.length !== wallets.length || totalValue <= 0) {
    reviewReasons.push("Trader position values are incomplete or invalid; concentration cannot be assessed.");
  } else if (largestShare > maxTraderConcentration) {
    reviewReasons.push("One trader represents more than " + (maxTraderConcentration * 100) +
      "% of the consensus position value; review concentration risk.");
  }

  const ev = signal?.expectedValue;
  const evValidated = ev?.status === "validated" &&
    typeof ev.source === "string" && ev.source.trim().length > 0 &&
    Number.isFinite(ev.edgePct);
  if (!evValidated) {
    reviewReasons.push("Independent fair probability / expected value is unavailable; implied market price is not an edge estimate.");
  } else if (ev.edgePct <= 0) {
    rejectReasons.push("Independently estimated expected value is not positive.");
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
      requiresExecutionPass: true,
      requiresIndependentPositiveExpectedValue: true,
      missingOrCautionaryEvidenceIsResearchOnly: true,
    },
  };
}

export function applyTradeGate(signals, options) {
  for (const signal of signals) signal.tradeGate = evaluateTradeGate(signal, options);
  return signals;
}
