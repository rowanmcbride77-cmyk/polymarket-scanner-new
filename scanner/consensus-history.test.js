import test from "node:test";
import assert from "node:assert/strict";
import { updateConsensusHistory, historyConditionIds, officialResolutionFor } from "./consensus-history.js";

const signal = {
  conditionId: "0xabc", tokenId: "yes-token", outcome: "Yes",
  marketTitle: "Test market", marketSlug: "test-market", category: "sports",
  endDate: "2026-12-01T00:00:00.000Z", qualifiedWalletCount: 4, totalUsd: 250,
};
const resolvedMarket = {
  conditionId: "0xabc", closed: true, resolutionStatus: "resolved",
  resolutionMechanism: "oracle", resolutionSource: "https://example.com/source",
  resolvedBy: "0xresolver", closedTime: "2026-12-01T00:45:00.000Z",
  clobTokenIds: '["yes-token","no-token"]', outcomes: '["Yes","No"]',
  outcomePrices: '["1","0"]',
};

test("does not resolve from binary prices alone without official resolution lifecycle metadata", () => {
  const result = officialResolutionFor({ ...resolvedMarket, resolutionStatus: null, umaResolutionStatus: null }, "yes-token");
  assert.equal(result, null);
  const first = updateConsensusHistory({ signals: [] }, [signal], new Map([["0xabc", {
    ...resolvedMarket, closed: false, resolutionStatus: null, outcomePrices: '["0.7","0.3"]',
  }]]), "2026-12-01T00:00:00.000Z");
  assert.equal(first.summary.tracking, 1);
  assert.equal(first.summary.resolved, 0);
});

test("resolves only with closed official Gamma status and a single final payout winner", () => {
  const first = updateConsensusHistory({ signals: [] }, [signal], new Map([["0xabc", {
    ...resolvedMarket, closed: false, resolutionStatus: null, outcomePrices: '["0.7","0.3"]',
  }]]), "2026-12-01T00:00:00.000Z");
  const second = updateConsensusHistory(first, [], new Map([["0xabc", resolvedMarket]]), "2026-12-01T01:00:00.000Z");
  assert.equal(second.summary.resolved, 1);
  assert.equal(second.summary.wins, 1);
  assert.equal(second.signals[0].result, "win");
  assert.equal(second.signals[0].resolvedAt, "2026-12-01T01:00:00.000Z");
  assert.equal(second.signals[0].resolutionEvidence.verified, true);
  assert.equal(second.signals[0].resolutionEvidence.resolutionMechanism, "oracle");
  assert.equal(second.signals[0].resolutionEvidence.resolvedBy, "0xresolver");
  assert.equal(second.signals[0].resolutionEvidence.confirmedAt, "2026-12-01T01:00:00.000Z");
});

test("accepts UMA settled status and records it as provider-confirmed", () => {
  const result = officialResolutionFor({ ...resolvedMarket, resolutionStatus: null, umaResolutionStatus: "settled" }, "no-token");
  assert.equal(result.result, "loss");
  assert.equal(result.resolutionEvidence.umaResolutionStatus, "settled");
});

test("does not resolve ambiguous payout prices even when official status says resolved", () => {
  const result = officialResolutionFor({ ...resolvedMarket, outcomePrices: '["1","0.5"]' }, "yes-token");
  assert.equal(result, null);
});

test("reclassifies legacy price-only results as pending until official confirmation", () => {
  const legacy = { schemaVersion: 1, signals: [{
    signalId: "0xabc:yes-token", conditionId: "0xabc", tokenId: "yes-token",
    firstSeenAt: "2026-12-01T00:00:00.000Z", status: "resolved", result: "win",
    resolvedAt: "2026-12-01T00:45:00.000Z", firstObservedPrice: 0.7,
  }] };
  const migrated = updateConsensusHistory(legacy, [], new Map(), "2026-12-01T01:00:00.000Z");
  assert.equal(migrated.summary.resolved, 0);
  assert.equal(migrated.signals[0].status, "tracking");
  assert.equal(migrated.signals[0].result, null);
  assert.equal(migrated.signals[0].legacyResult, "win");
  assert.equal(migrated.signals[0].resolutionVerificationStatus, "pending_official_confirmation");
});

test("polls legacy results and all other records lacking official evidence", () => {
  const history = { signals: [
    { conditionId: "0xopen", status: "tracking" },
    { conditionId: "0xdone", status: "resolved", resolutionEvidence: { verified: true } },
    { conditionId: "0xlegacy", status: "resolved", result: "win" },
  ] };
  assert.deepEqual(historyConditionIds(history), ["0xopen", "0xlegacy"]);
});

test("captures first usable execution evidence without changing the original signal timestamp", () => {
  const openMarket = { ...resolvedMarket, closed: false, resolutionStatus: "active", outcomePrices: '["0.55","0.45"]' };
  const first = updateConsensusHistory({ signals: [] }, [{ ...signal,
    executionQuality: { status: "unavailable", observedAt: "2026-12-01T00:00:00.000Z" },
  }], new Map([["0xabc", openMarket]]), "2026-12-01T00:00:00.000Z");
  const second = updateConsensusHistory(first, [{ ...signal,
    executionQuality: { status: "pass", observedAt: "2026-12-01T00:15:00.000Z", targetUsd: 100,
      buy: { complete: true, filledUsd: 100, vwap: 0.56, slippagePct: 0.5 } },
    feeRateBps: 100,
  }], new Map([["0xabc", openMarket]]), "2026-12-01T00:15:00.000Z");
  assert.equal(second.signals[0].firstSeenAt, "2026-12-01T00:00:00.000Z");
  assert.equal(second.signals[0].firstObservedExecution.usableForSimulation, true);
  assert.equal(second.signals[0].firstObservedExecution.vwap, 0.56);
});

test("does not count a signal first observed after the market already closed", () => {
  const late = updateConsensusHistory({ signals: [] }, [signal],
    new Map([["0xabc", resolvedMarket]]), "2026-12-01T01:00:00.000Z");
  assert.equal(late.summary.resolved, 0);
  assert.equal(late.summary.tracking, 1);
  assert.equal(late.signals[0].result, null);
  assert.equal(late.signals[0].resolutionVerificationStatus, "pending_official_confirmation");
});

test("keeps official result pending when Gamma omits the market closure timestamp", () => {
  const first = updateConsensusHistory({ signals: [] }, [signal],
    new Map([["0xabc", { ...resolvedMarket, closedTime: null }]]), "2026-12-01T00:00:00.000Z");
  const second = updateConsensusHistory(first, [],
    new Map([["0xabc", { ...resolvedMarket, closedTime: null }]]), "2026-12-01T01:00:00.000Z");
  assert.equal(second.summary.resolved, 0);
  assert.equal(second.signals[0].status, "tracking");
});
