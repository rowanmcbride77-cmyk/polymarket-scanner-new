import test from "node:test";
import assert from "node:assert/strict";
import { evaluateTradeGate, applyTradeGate } from "./trade-gate.js";

const nowMs = Date.parse("2026-12-04T21:00:00.000Z");
function signal(overrides = {}) {
  const observedAt = new Date(nowMs - 30_000).toISOString();
  return {
    sameSideConsensus: true,
    qualifiedWalletCount: 3,
    minutesToResolution: 120,
    marketPrice: 0.55,
    marketPriceSource: "gamma_outcome_price_snapshot",
    marketPriceObservedAt: observedAt,
    executionQuality: { status: "pass", observedAt },
    wallets: [
      { currentValueUsd: 100 },
      { currentValueUsd: 80 },
      { currentValueUsd: 60 },
    ],
    ...overrides,
  };
}

test("keeps signals research-only when independent EV is unavailable", () => {
  const result = evaluateTradeGate(signal(), { nowMs });
  assert.equal(result.decision, "research_only");
  assert.equal(result.eligible, false);
  assert.match(result.reviewReasons.join(" "), /historical consensus outcomes/);
});

test("classifies caution and unavailable books as research-only, not rejected", () => {
  for (const status of ["caution", "unavailable"]) {
    const result = evaluateTradeGate(signal({ executionQuality: { status, observedAt: new Date(nowMs).toISOString() } }), { nowMs });
    assert.equal(result.decision, "research_only");
    assert.equal(result.rejectReasons.length, 0);
  }
});

test("rejects measured execution failures", () => {
  const result = evaluateTradeGate(signal({
    executionQuality: { status: "fail", reason: "Spread exceeds 3%", observedAt: new Date(nowMs).toISOString() },
  }), { nowMs });
  assert.equal(result.decision, "rejected");
  assert.match(result.rejectReasons.join(" "), /Spread exceeds 3%/);
});

test("automatically rejects stale order-book evidence", () => {
  const result = evaluateTradeGate(signal({
    executionQuality: { status: "pass", observedAt: new Date(nowMs - 6 * 60_000).toISOString() },
  }), { nowMs });
  assert.equal(result.decision, "rejected");
  assert.match(result.rejectReasons.join(" "), /Order-book evidence is stale/);
});

test("automatically rejects stale market-price evidence", () => {
  const result = evaluateTradeGate(signal({
    marketPriceObservedAt: new Date(nowMs - 6 * 60_000).toISOString(),
  }), { nowMs });
  assert.equal(result.decision, "rejected");
  assert.match(result.rejectReasons.join(" "), /Market-price evidence is stale/);
});

test("warns on single-trader concentration above 90 percent without rejecting by itself", () => {
  const result = evaluateTradeGate(signal({
    wallets: [{ currentValueUsd: 950 }, { currentValueUsd: 30 }, { currentValueUsd: 20 }],
  }), { nowMs });
  assert.equal(result.decision, "research_only");
  assert.match(result.reviewReasons.join(" "), /Concentration warning/);
  assert.equal(result.rejectReasons.length, 0);
});

test("keeps genuinely missing evidence research-only, not falsely rejected", () => {
  const result = evaluateTradeGate(signal({
    marketPrice: null,
    marketPriceSource: null,
    marketPriceObservedAt: null,
    executionQuality: { status: "unavailable" },
  }), { nowMs });
  assert.equal(result.decision, "research_only");
  assert.equal(result.rejectReasons.length, 0);
});

test("only approves positive EV when separately sourced and all checks pass", () => {
  const result = evaluateTradeGate(signal({
    expectedValue: { status: "validated", source: "historical-consensus-calibration-v1", edgePct: 2.5 },
  }), { nowMs });
  assert.equal(result.decision, "approved");
  assert.equal(result.eligible, true);
});

test("rejects zero, negative, and positive-but-too-thin independently estimated EV", () => {
  for (const edgePct of [0, -1.2, 0.49]) {
    const result = evaluateTradeGate(signal({
      expectedValue: { status: "validated", source: "historical-consensus-calibration-v1", edgePct },
    }), { nowMs });
    assert.equal(result.decision, "rejected");
    assert.match(result.rejectReasons.join(" "), edgePct <= 0 ? /non-positive/ : /below the 0.5/);
  }
});

test("still rejects structurally invalid consensus and too few traders", () => {
  assert.equal(evaluateTradeGate(signal({ sameSideConsensus: false }), { nowMs }).decision, "rejected");
  assert.equal(evaluateTradeGate(signal({ qualifiedWalletCount: 1 }), { nowMs }).decision, "rejected");
});

test("applyTradeGate annotates each signal without hiding the audit trail", () => {
  const rows = [signal(), signal({ qualifiedWalletCount: 1 })];
  assert.equal(applyTradeGate(rows, { nowMs }), rows);
  assert.equal(rows[0].tradeGate.decision, "research_only");
  assert.equal(rows[1].tradeGate.decision, "rejected");
});
