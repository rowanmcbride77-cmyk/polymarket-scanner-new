/** Classifies agreement strength independently of trade eligibility. */
export function consensusQualityTier(signal) {
  const traders = Number(signal?.qualifiedWalletCount) || 0;
  const wallets = Array.isArray(signal?.wallets) ? signal.wallets : [];
  if (signal?.sameSideConsensus !== true || traders < 2 || wallets.length < 2) return "watchlist";
  const values = wallets.map(row => Number(row?.currentValueUsd ?? row?.usdSize));
  if (values.some(value => !Number.isFinite(value) || value <= 0)) return "watchlist";
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return "watchlist";
  const concentration = Math.max(...values) / total;
  if (traders >= 5 && concentration <= 0.5) return "strong";
  if (traders >= 3 && concentration <= 0.75) return "good";
  return "watchlist";
}
