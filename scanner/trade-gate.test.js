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

test("fails closed as research-only when independent EV is unavailable", () => {
  const result = evaluateTradeGate(signal(), { nowMs });
  assert.equal(result.decision, "research_only");
  assert.equal(result.eligible, false);
  assert.match(result.reviewReasons[0], /Independent fair probability/);
});

test("rejects execution caution, failure, and unavailable books", () => {
  for (const status of ["caution", "fail", "unavailable"]) {
    const result = evaluateTradeGate(signal({ executionQuality: { status, observedAt: new Date(nowMs).toISOString() } }), { nowMs });
    assert.equal(result.decision, "rejected");
    assert.match(result.rejectReasons.join(" "), /Execution quality is not a PASS/);
  }
});

test("rejects stale order-book evidence", () => {
  const result = evaluateTradeGate(signal({
    executionQuality: { status: "pass", observedAt: new Date(nowMs - 6 * 60_000).toISOString() },
  }), { nowMs });
  assert.equal(result.decision, "rejected");
  assert.match(result.rejectReasons.join(" "), /older than five minutes/);
});

test("rejects excessive single-trader concentration", () => {
  const result = evaluateTradeGate(signal({
    wallets: [{ currentValueUsd: 900 }, { currentValueUsd: 100 }, { currentValueUsd: 50 }],
  }), { nowMs });
  assert.equal(result.decision, "rejected");
  assert.match(result.rejectReasons.join(" "), /more than 75%/);
});

test("only approves positive EV when separately sourced and all checks pass", () => {
  const result = evaluateTradeGate(signal({
    expectedValue: { status: "validated", source: "independent-calibrated-model-v1", edgePct: 2.5 },
  }), { nowMs });
  assert.equal(result.decision, "approved");
  assert.equal(result.eligible, true);
});

test("rejects zero or negative independently estimated EV", () => {
  for (const edgePct of [0, -1.2]) {
    const result = evaluateTradeGate(signal({
      expectedValue: { status: "validated", source: "independent-calibrated-model-v1", edgePct },
    }), { nowMs });
    assert.equal(result.decision, "rejected");
    assert.match(result.rejectReasons.join(" "), /not positive/);
  }
});

test("applyTradeGate annotates each signal without hiding the audit trail", () => {
  const rows = [signal(), signal({ qualifiedWalletCount: 1 })];
  assert.equal(applyTradeGate(rows, { nowMs }), rows);
  assert.equal(rows[0].tradeGate.decision, "research_only");
  assert.equal(rows[1].tradeGate.decision, "rejected");
});
