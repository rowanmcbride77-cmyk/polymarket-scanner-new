const DEFAULTS = {
  maxEvidenceAgeMs: 5 *  60 * 1000,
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
 * Fail-closed pre-trade gate. Signals remain visible for auditability, but only
 * a fully measured signal with positive independently sourced EV can be approved.
 * A market-implied price is never treated as an independent fair probability.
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

  if (execution.status !== "pass") {
    rejectReasons.push("Execution quality is not a PASS; caution, fail, and unavailable books are not approved.");
  }
  const executionAge = evidenceAgeMs(execution.observedAt, nowMs);
  if (executionAge === null || executionAge > maxEvidenceAgeMs) {
    rejectReasons.push("Order-book evidence is missing, future-dated, or older than five minutes.");
  }

  if (!validPrice(Number(signal?.marketPrice)) ||
      signal?.marketPriceSource !== "gamma_outcome_price_snapshot") {
    rejectReasons.push("A valid market-price snapshot is unavailable.");
  }
  const priceAge = evidenceAgeMs(signal?.marketPriceObservedAt, nowMs);
  if (priceAge === null || priceAge > maxEvidenceAgeMs) {
    rejectReasons.push("Market-price evidence is missing, future-dated, or older than five minutes.");
  }

  const minutesToResolution = Number(signal?.minutesToResolution);
  if (!Number.isFinite(minutesToResolution) || minutesToResolution <= 0 || minutesToResolution > 24 * 60) {
    rejectReasons.push("Market is outside the verified 24-hour resolution window.");
  }

  const values = wallets.map(row => Number(row?.currentValueUsd ?? row?.usdSize))
    .filter(value => Number.isFinite(value) && value > 0);
  const totalValue = values.reduce((sum, value) => sum + value, 0);
  const largestShare = totalValue > 0 ? Math.max(...values) / totalValue : 1;
  if (values.length !== wallets.length || totalValue <= 0) {
    rejectReasons.push("Trader position values are incomplete or invalid.");
  } else if (largestShare > maxTraderConcentration) {
    rejectReasons.push("One trader represents more than 75% of the consensus position value.");
  }

  // Only a separately calibrated, explicitly sourced estimate can establish EV.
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
    },
  };
}

export function applyTradeGate(signals, options) {
  for (const signal of signals) signal.tradeGate = evaluateTradeGate(signal, options);
  return signals;
}
