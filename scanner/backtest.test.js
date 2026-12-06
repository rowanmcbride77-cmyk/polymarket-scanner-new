import test from "node:test";
import assert from "node:assert/strict";
import { summarizeConsensusBacktest } from "./backtest.js";

const row = (id, price, result, firstSeenAt = "2026-12-01T00:00:00.000Z", resolvedAt = "2026-12-01T01:00:00.000Z") => ({
  signalId: id, status: "resolved", firstObservedPrice: price, result, firstSeenAt, resolvedAt,
});

test("scores only resolved, timestamp-valid signals with a valid first-observed probability", () => {
  const result = summarizeConsensusBacktest([
    row("a", 0.8, "win"),
    row("b", 0.2, "loss"),
    row("c", null, "win"),
    row("d", 0.7, "win", "2026-12-02T02:00:00Z", "2026-12-02T01:00:00Z"),
    { ...row("e", 0.9, "win"), status: "tracking" },
  ]);
  assert.equal(result.status, "measured");
  assert.equal(result.eligibleSignals, 2);
  assert.equal(result.observedWinRate, 0.5);
  assert.equal(result.averageMarketImpliedProbability, 0.5);
  assert.equal(result.observedMinusImpliedPercentagePoints, 0);
  assert.ok(Math.abs(result.marketBrierScore - 0.04) < 1e-12);
});

test("reports calibration bins and does not call probability scores ROI", () => {
  const result = summarizeConsensusBacktest([row("a", 0.99, "win"), row("b", 0.01, "loss")]);
  assert.equal(result.calibrationBins.length, 2);
  assert.ok(result.marketLogLoss < 0.02);
  assert.match(result.benchmark, /Gamma outcome-price/);
  assert.ok(result.limitations.some(value => value.includes("not ROI")));
});

test("returns insufficient data when no eligible resolved records exist", () => {
  const result = summarizeConsensusBacktest([{ ...row("a", 0.7, "win"), status: "tracking" }]);
  assert.equal(result.status, "insufficient_data");
  assert.equal(result.eligibleSignals, 0);
  assert.equal(result.marketBenchmark, null);
});
