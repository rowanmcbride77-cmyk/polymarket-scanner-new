function parseArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}

function marketPriceForToken(market, tokenId) {
  if (!market) return null;
  const tokenIds = parseArray(market.clobTokenIds).map(String);
  const prices = parseArray(market.outcomePrices).map(Number);
  const index = tokenIds.indexOf(String(tokenId));
  const price = index >= 0 ? prices[index] : NaN;
  return Number.isFinite(price) && price >= 0 && price <= 1 ? price : null;
}

function resolvedResult(market, tokenId) {
  if (market?.closed !== true) return null;
  const tokenIds = parseArray(market.clobTokenIds).map(String);
  const prices = parseArray(market.outcomePrices).map(Number);
  const index = tokenIds.indexOf(String(tokenId));
  if (index < 0 || prices.length !== tokenIds.length || prices.some(p => !Number.isFinite(p))) return null;
  const winners = prices.filter(p => p >= 0.99).length;
  const losers = prices.filter(p => p <= 0.01).length;
  if (winners !== 1 || winners + losers !== prices.length) return null;
  return prices[index] >= 0.99 ? "win" : "loss";
}

export function updateConsensusHistory(previous, signals, marketFacts, generatedAt) {
  const rows = Array.isArray(previous?.signals) ? previous.signals : [];
  const byId = new Map();
  for (const row of rows) {
    if (row && typeof row.signalId === "string" && row.signalId) byId.set(row.signalId, row);
  }
  const observedAt = generatedAt;
  for (const signal of signals) {
    const signalId = String(signal.conditionId).toLowerCase() + ":" + String(signal.tokenId);
    const market = marketFacts.get(String(signal.conditionId).toLowerCase());
    const price = marketPriceForToken(market, signal.tokenId);
    const existing = byId.get(signalId);
    if (!existing) {
      byId.set(signalId, {
        signalId, conditionId: String(signal.conditionId).toLowerCase(),
        tokenId: String(signal.tokenId), outcome: signal.outcome,
        marketTitle: signal.marketTitle, marketSlug: signal.marketSlug ?? "",
        category: signal.category, endDate: signal.endDate,
        firstSeenAt: observedAt, lastSeenAt: observedAt,
        firstObservedPrice: price, latestObservedPrice: price,
        firstObservedTraderCount: signal.qualifiedWalletCount,
        latestObservedTraderCount: signal.qualifiedWalletCount,
        firstObservedMarkedValueUsd: signal.totalUsd,
        latestObservedMarkedValueUsd: signal.totalUsd,
        observations: 1, status: "tracking", result: null, resolvedAt: null,
        priceSource: "Gamma outcomePrices snapshot; indicative, not executable",
      });
    } else {
      existing.lastSeenAt = observedAt;
      existing.latestObservedPrice = price;
      existing.latestObservedTraderCount = signal.qualifiedWalletCount;
      existing.latestObservedMarkedValueUsd = signal.totalUsd;
      existing.observations = Number(existing.observations || 0) + 1;
      existing.marketTitle = signal.marketTitle || existing.marketTitle;
      existing.endDate = signal.endDate || existing.endDate;
    }
  }
  for (const row of byId.values()) {
    const market = marketFacts.get(String(row.conditionId).toLowerCase());
    if (!market) continue;
    const price = marketPriceForToken(market, row.tokenId);
    if (price !== null) row.latestObservedPrice = price;
    const result = resolvedResult(market, row.tokenId);
    if (result && row.status !== "resolved") {
      row.status = "resolved";
      row.result = result;
      row.resolvedAt = observedAt;
    }
  }
  const signalsOut = [...byId.values()].sort((a,b) => Date.parse(b.firstSeenAt)-Date.parse(a.firstSeenAt));
  const resolved = signalsOut.filter(row => row.status === "resolved" && (row.result === "win" || row.result === "loss"));
  const wins = resolved.filter(row => row.result === "win").length;
  const losses = resolved.length - wins;
  return {
    schemaVersion: 1, generatedAt: observedAt,
    methodology: {
      identity: "conditionId + outcome tokenId; each distinct market-side opportunity counted once",
      entry: "First observed Gamma outcomePrices snapshot at the first successful scanner observation",
      entryPriceWarning: "Indicative outcome-price snapshot, not a bid/ask quote or guaranteed executable fill; no fees, spread, slippage, or ROI are inferred",
      resolution: "Counted only when Gamma marks market closed and exactly one outcome price is >=0.99 while all others are <=0.01",
      strategy: "Equal-weight signal outcome tracking; no hypothetical position size or return calculation",
    },
    summary: {
      totalSignals: signalsOut.length, tracking: signalsOut.filter(row => row.status === "tracking").length,
      resolved: resolved.length, wins, losses,
      winRate: resolved.length ? wins / resolved.length : null,
    },
    signals: signalsOut,
  };
}

export function historyConditionIds(history) {
  return [...new Set((history?.signals ?? []).filter(row => row?.status !== "resolved")
    .map(row => String(row.conditionId ?? "").toLowerCase()).filter(Boolean))];
}
