/** Tiers summarize agreement and evidence; they do not replace the copy gate. */
export function consensusQualityTier(signal) {
  const traders = Number(signal?.qualifiedWalletCount) || 0;
  const wallets = Array.isArray(signal?.wallets) ? signal.wallets : [];
  if (signal?.sameSideConsensus !== true || traders < 2 || wallets.length < 2) return "watchlist";
  const gate = signal?.tradeGate ?? {};
  const edge = Number(signal?.expectedValue?.edgePct);
  const edgePositive = signal?.expectedValue?.status === "validated" && Number.isFinite(edge) && edge > 0;
  const executionPass = signal?.executionQuality?.status === "pass";
  if (traders >= 3 && gate.decision === "approved" && gate.eligible === true && executionPass && edgePositive) return "strong";
  if (traders >= 2 && edgePositive && gate.decision !== "rejected") return "good";
  return "watchlist";
}
