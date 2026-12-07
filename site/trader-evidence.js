/**
 * Build anonymized, per-trader evidence rows for the expandable signal report.
 * Missing source fields remain null and are surfaced as unavailable in the UI.
 */
export function buildTraderEvidenceReport(wallets, qualifiedTraderStats = new Map()) {
  const rows = (Array.isArray(wallets) ? wallets : []).map((trader, index) => {
    const wallet = String(trader?.wallet || "").toLowerCase();
    const stats = qualifiedTraderStats.get(wallet) || null;
    const shares = Number(trader?.netShares);
    const cost = Number(trader?.retainedCostUsd);
    const value = Number(trader?.currentValueUsd ?? trader?.usdSize);
    const lastBuyAt = Number(trader?.lastBuyAt);
    const buyCount = Number(trader?.buyCount);
    const sellCount = Number(trader?.sellCount);
    const validShares = Number.isFinite(shares) && shares > 0;
    const validCost = Number.isFinite(cost) && cost >= 0;
    const validValue = Number.isFinite(value) && value > 0;
    return {
      label: "Trader #" + (index + 1),
      reliability: stats && Number.isFinite(stats.reliabilityScore) ? {
        winRate: (Number(stats.winRate) * 100).toFixed(1) + "%",
        score: stats.reliabilityScore,
        resolvedMarkets: stats.resolvedMarkets,
        wins: stats.wins,
        losses: stats.losses,
      } : null,
      currentValueUsd: validValue ? value : null,
      averageEntry: validShares && validCost ? cost / shares : null,
      netSharesLabel: validShares ? shares.toLocaleString("en-US", { maximumFractionDigits: 2 }) + " net shares" : "net shares unavailable",
      lastBuyAt: Number.isFinite(lastBuyAt) && lastBuyAt > 0 ? lastBuyAt : null,
      buyCount: Number.isInteger(buyCount) && buyCount >= 0 ? buyCount : null,
      sellCount: Number.isInteger(sellCount) && sellCount >= 0 ? sellCount : null,
    };
  });
  return {
    rows,
    coverage: {
      traders: rows.length,
      qualifiedReliability: rows.filter(row => row.reliability).length,
      positionValues: rows.filter(row => row.currentValueUsd !== null).length,
      entryCosts: rows.filter(row => row.averageEntry !== null).length,
      buyTimes: rows.filter(row => row.lastBuyAt !== null).length,
    },
  };
}
