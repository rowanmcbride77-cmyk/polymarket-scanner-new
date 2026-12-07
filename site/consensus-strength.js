const COMPONENT_WEIGHTS = Object.freeze({
  reliability: 0.50,
  participation: 0.20,
  distribution: 0.15,
  freshness: 0.15,
});
const FRESHNESS_HALF_LIFE_MS = 6 * 60 * 60 * 1000;

export function calculateConsensusStrength(signal, {
  qualifiedTraderStats = new Map(),
  nowMs = Date.now(),
} = {}) {
  if (signal?.sameSideConsensus === false) return null;
  const wallets = Array.isArray(signal?.wallets) ? signal.wallets : [];
  const traders = wallets.map(wallet => {
    const stats = qualifiedTraderStats.get(String(wallet.wallet ?? "").toLowerCase());
    const size = Number(wallet.currentValueUsd ?? wallet.usdSize);
    const lastBuyAt = Number(wallet.lastBuyAt ?? 0);
    return {
      stats,
      size: Number.isFinite(size) && size > 0 ? size : null,
      lastBuyAt: Number.isFinite(lastBuyAt) && lastBuyAt > 0 ? lastBuyAt : null,
    };
  }).filter(trader => trader.stats && Number.isFinite(trader.stats.reliabilityScore));
  if (!traders.length) return null;

  const reliabilityWeights = traders.map(trader => Math.sqrt(Math.max(10, trader.size ?? 10)));
  const reliabilityWeightTotal = reliabilityWeights.reduce((sum, value) => sum + value, 0);
  const reliability = traders.reduce((sum, trader, index) =>
    sum + trader.stats.reliabilityScore * reliabilityWeights[index], 0) / reliabilityWeightTotal;

  const participation = 100 * (1 - Math.exp(-traders.length / 5));

  // Effective participant count is 1 / HHI; normalized to the number with known sizes.
  const sizedTraders = traders.filter(trader => trader.size !== null);
  let distribution = 50;
  if (sizedTraders.length) {
    const totalSize = sizedTraders.reduce((sum, trader) => sum + trader.size, 0);
    const hhi = sizedTraders.reduce((sum, trader) => {
      const share = trader.size / totalSize;
      return sum + share * share;
    }, 0);
    distribution = 100 * (1 / hhi) / sizedTraders.length;
  }

  const knownTimes = traders.filter(trader => trader.lastBuyAt !== null);
  const freshnessValues = knownTimes.map(trader => {
    const ageMs = Math.max(0, nowMs - trader.lastBuyAt * 1000);
    return 100 * Math.pow(0.5, ageMs / FRESHNESS_HALF_LIFE_MS);
  });
  const freshness = freshnessValues.length
    ? freshnessValues.reduce((sum, value) => sum + value, 0) / freshnessValues.length
    : 50;

  const contributions = {
    reliability: reliability * COMPONENT_WEIGHTS.reliability,
    participation: participation * COMPONENT_WEIGHTS.participation,
    distribution: distribution * COMPONENT_WEIGHTS.distribution,
    freshness: freshness * COMPONENT_WEIGHTS.freshness,
  };
  const score = Math.max(0, Math.min(100,
    contributions.reliability + contributions.participation +
    contributions.distribution + contributions.freshness));

  return {
    score, reliability, participation, distribution, freshness, contributions,
    weights: COMPONENT_WEIGHTS,
    knownFreshness: freshnessValues.length,
    knownPositionSizes: sizedTraders.length,
    eligible: traders.length,
    signalTraderCount: wallets.length,
  };
}
