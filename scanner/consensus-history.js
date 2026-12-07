import { summarizeConsensusBacktest, summarizeExecutionBacktest } from "./backtest.js";

function arr(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}
function validTime(value) { return Number.isFinite(Date.parse(value ?? "")); }
function priceFor(market, tokenId) {
  if (!market) return null;
  const ids = arr(market.clobTokenIds).map(String);
  const prices = arr(market.outcomePrices).map(Number);
  const index = ids.indexOf(String(tokenId));
  return index >= 0 && Number.isFinite(prices[index]) && prices[index] >= 0 && prices[index] <= 1
    ? prices[index] : null;
}

/**
 * A final 99/1 price is not proof of settlement. Require Polymarket's explicit
 * market-resolution lifecycle state as well as an unambiguous final payout.
 * Gamma is the official market metadata source; this is provider-confirmed,
 * not a claim of an independent Polygon/on-chain audit.
 */
export function officialResolutionFor(market, tokenId) {
  if (market?.closed !== true) return null;
  const resolutionStatus = String(market.resolutionStatus ?? "").toLowerCase();
  const umaResolutionStatus = String(market.umaResolutionStatus ?? "").toLowerCase();
  const officialResolved = resolutionStatus === "resolved" ||
    umaResolutionStatus === "resolved" || umaResolutionStatus === "settled";
  if (!officialResolved) return null;

  const ids = arr(market.clobTokenIds).map(String);
  const outcomes = arr(market.outcomes).map(String);
  const prices = arr(market.outcomePrices).map(Number);
  const selectedIndex = ids.indexOf(String(tokenId));
  if (selectedIndex < 0 || prices.length !== ids.length || prices.length < 2 ||
      prices.some(price => !Number.isFinite(price) || price < 0 || price > 1)) return null;

  const winnerIndexes = prices.map((price, index) => price >= 0.999 ? index : -1).filter(index => index >= 0);
  const loserIndexes = prices.map((price, index) => price <= 0.001 ? index : -1).filter(index => index >= 0);
  if (winnerIndexes.length !== 1 || winnerIndexes.length + loserIndexes.length !== prices.length) return null;

  const winnerIndex = winnerIndexes[0];
  const closedAt = market.closedTime ?? null;
  return {
    result: selectedIndex === winnerIndex ? "win" : "loss",
    winningTokenId: ids[winnerIndex],
    winningOutcome: outcomes[winnerIndex] ?? null,
    resolutionEvidence: {
      verified: true,
      verificationLevel: "polymarket_official_metadata",
      verificationMethod: "Gamma market is closed, reports an explicit resolved/settled lifecycle state, and exposes a single binary payout winner",
      source: "Polymarket Gamma Markets API",
      resolutionStatus: resolutionStatus || null,
      umaResolutionStatus: umaResolutionStatus || null,
      resolutionMechanism: market.resolutionMechanism ?? null,
      resolutionSource: market.resolutionSource ?? null,
      resolvedBy: market.resolvedBy ?? null,
      marketClosedAt: validTime(closedAt) ? new Date(closedAt).toISOString() : null,
      confirmedAt: null,
      winningTokenId: ids[winnerIndex],
      winningOutcome: outcomes[winnerIndex] ?? null,
      outcomePayouts: prices,
    },
  };
}

function firstExecutionSnapshot(signal) {
  const quality = signal.executionQuality;
  const buy = quality?.buy;
  const feeRateBps = signal.feeRateBps;
  const targetUsd = Number(quality?.targetUsd);
  const filledUsd = Number(buy?.filledUsd);
  const vwap = Number(buy?.vwap);
  const complete = buy?.complete === true && Number.isFinite(filledUsd) &&
    Number.isFinite(targetUsd) && filledUsd >= targetUsd;
  const usable = quality?.status === "pass" && complete &&
    Number.isFinite(vwap) && vwap > 0 && vwap <= 1 &&
    Number.isInteger(feeRateBps) && feeRateBps >= 0 && feeRateBps <= 10000;
  return {
    status: quality?.status ?? "unavailable",
    observedAt: quality?.observedAt ?? null,
    targetUsd: Number.isFinite(targetUsd) ? targetUsd : null,
    buyComplete: complete,
    filledUsd: Number.isFinite(filledUsd) ? filledUsd : null,
    vwap: Number.isFinite(vwap) && vwap > 0 && vwap <= 1 ? vwap : null,
    slippagePct: Number.isFinite(buy?.slippagePct) ? buy.slippagePct : null,
    feeRateBps: Number.isInteger(feeRateBps) ? feeRateBps : null,
    usableForSimulation: usable,
  };
}

export function updateConsensusHistory(previous, signals, marketFacts, generatedAt) {
  const map = new Map((Array.isArray(previous?.signals) ? previous.signals : [])
    .filter(row => row?.signalId).map(row => [row.signalId, row]));

  // Older archives used only a 99/1 price threshold. Preserve those labels for
  // audit comparison, but remove them from verified performance until Gamma's
  // explicit resolution lifecycle can be checked.
  for (const row of map.values()) {
    if (row.status === "resolved" && row.resolutionEvidence?.verified !== true) {
      row.legacyResult = row.result ?? null;
      row.legacyResolvedAt = row.resolvedAt ?? null;
      row.status = "tracking";
      row.result = null;
      row.resolvedAt = null;
      row.resolutionVerificationStatus = "pending_official_confirmation";
    }
  }

  for (const signal of signals) {
    const conditionId = String(signal.conditionId).toLowerCase();
    const tokenId = String(signal.tokenId);
    const signalId = conditionId + ":" + tokenId;
    const market = marketFacts.get(conditionId);
    const existing = map.get(signalId);
    const observedPrice = priceFor(market, tokenId);
    if (!existing) {
      const execution = officialResolutionFor(market, tokenId) ? null : firstExecutionSnapshot(signal);
      map.set(signalId, {
        signalId, conditionId, tokenId,
        outcome: signal.outcome,
        marketTitle: signal.marketTitle,
        marketSlug: signal.marketSlug ?? "",
        category: signal.category,
        endDate: signal.endDate,
        firstSeenAt: generatedAt,
        lastSeenAt: generatedAt,
        firstObservedPrice: observedPrice,
        latestObservedPrice: observedPrice,
        firstObservedTraderCount: signal.qualifiedWalletCount,
        latestObservedTraderCount: signal.qualifiedWalletCount,
        firstObservedMarkedValueUsd: signal.totalUsd,
        latestObservedMarkedValueUsd: signal.totalUsd,
        observations: 1,
        status: "tracking",
        result: null,
        resolvedAt: null,
        resolutionVerificationStatus: "pending_official_confirmation",
        priceSource: "Gamma outcomePrices snapshot; indicative, not executable",
        firstExecutionAttempt: execution,
        firstObservedExecution: execution?.usableForSimulation ? execution : null,
        firstExecutableObservedAt: execution?.usableForSimulation ? execution.observedAt : null,
      });
    } else {
      existing.lastSeenAt = generatedAt;
      existing.latestObservedPrice = observedPrice;
      existing.latestObservedTraderCount = signal.qualifiedWalletCount;
      existing.latestObservedMarkedValueUsd = signal.totalUsd;
      existing.observations = Number(existing.observations || 0) + 1;
      existing.marketTitle = signal.marketTitle || existing.marketTitle;
      existing.endDate = signal.endDate || existing.endDate;
      if (existing.status !== "resolved" && !officialResolutionFor(market, tokenId)) {
        const snapshot = firstExecutionSnapshot(signal);
        if (!existing.firstExecutionAttempt) existing.firstExecutionAttempt = snapshot;
        if (!existing.firstObservedExecution && snapshot.usableForSimulation) {
          existing.firstObservedExecution = snapshot;
          existing.firstExecutableObservedAt = snapshot.observedAt;
        }
      }
    }
  }

  for (const row of map.values()) {
    const market = marketFacts.get(String(row.conditionId).toLowerCase());
    if (!market) continue;
    const observedPrice = priceFor(market, row.tokenId);
    if (observedPrice !== null) row.latestObservedPrice = observedPrice;
    if (row.status === "resolved" && row.resolutionEvidence?.verified === true) continue;

    const official = officialResolutionFor(market, row.tokenId);
    if (!official) continue;
    const firstSeen = Date.parse(row.firstSeenAt ?? "");
    const marketClosedAt = Date.parse(official.resolutionEvidence.marketClosedAt ?? "");
    // A signal can only count if it was first observed before the market closed.
    // If Gamma omits a closure timestamp, retain the record as pending rather
    // than allowing a post-resolution discovery to inflate the historical rate.
    if (!Number.isFinite(firstSeen) || !Number.isFinite(marketClosedAt) || firstSeen >= marketClosedAt) continue;
    // resolvedAt is when this tracker first confirmed official status. Keep
    // the market-reported closure timestamp separately in resolutionEvidence.
    const resolvedAt = generatedAt;
    official.resolutionEvidence.confirmedAt = generatedAt;
    row.status = "resolved";
    row.result = official.result;
    row.resolvedAt = resolvedAt;
    row.resolutionVerificationStatus = "verified";
    row.resolutionEvidence = official.resolutionEvidence;
  }

  const signalsOut = [...map.values()].sort((a, b) => Date.parse(b.firstSeenAt) - Date.parse(a.firstSeenAt));
  const resolved = signalsOut.filter(row => row.status === "resolved" &&
    (row.result === "win" || row.result === "loss") && row.resolutionEvidence?.verified === true);
  const wins = resolved.filter(row => row.result === "win").length;
  const losses = resolved.length - wins;
  const pendingVerification = signalsOut.filter(row => row.resolutionEvidence?.verified !== true).length;

  return {
    schemaVersion: 2,
    generatedAt,
    methodology: {
      identity: "conditionId + outcome tokenId; each distinct market-side opportunity counted once",
      entry: "First observed Gamma outcomePrices snapshot at first successful scanner observation",
      entryPriceWarning: "Indicative snapshot, not bid/ask or guaranteed executable fill; no fees, spread, slippage, or ROI inferred",
      resolution: "Closed Gamma market with explicit resolved/settled lifecycle status and one unambiguous $1/$0 payout winner",
      verification: "Polymarket Gamma official resolution metadata; not an independent Polygon contract audit",
      strategy: "Equal-weight signal outcome tracking; execution ROI is reported separately only where first-observed order-book VWAP and fee evidence exist",
    },
    summary: {
      totalSignals: signalsOut.length,
      tracking: signalsOut.filter(row => row.status === "tracking").length,
      resolved: resolved.length,
      wins,
      losses,
      winRate: resolved.length ? wins / resolved.length : null,
      pendingVerification,
    },
    backtest: summarizeConsensusBacktest(signalsOut),
    executionBacktest: summarizeExecutionBacktest(signalsOut),
    signals: signalsOut,
  };
}

export function historyConditionIds(history) {
  return [...new Set((history?.signals ?? [])
    .filter(row => row?.resolutionEvidence?.verified !== true)
    .map(row => String(row.conditionId ?? "").toLowerCase())
    .filter(Boolean))];
}
