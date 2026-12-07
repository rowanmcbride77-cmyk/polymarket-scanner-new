import test from "node:test";
import assert from "node:assert/strict";
import { estimateConsensusCalibration } from "./expected-value.js";

const signal = { category: "sports", marketPrice: 0.6, executionQuality: { buy: { vwap: 0.61 } } };
const rows = (wins, losses, price = 0.6) => [
  ...Array.from({ length: wins }, (_, i) => ({ category: "sports", status: "resolved", resolutionEvidence: { verified: true }, result: "win", firstObservedPrice: price, firstSeenAt: "2026-12-01T00:00:00.000Z", resolvedAt: "2026-12-01T01:00:00.000Z", signalId: "w" + i })),
  ...Array.from({ length: losses }, (_, i) => ({ category: "sports", status: "resolved", resolutionEvidence: { verified: true }, result: "loss", firstObservedPrice: price, firstSeenAt: "2026-12-01T00:00:00.000Z", resolvedAt: "2026-12-01T01:00:00.000Z", signalId: "l" + i })),
];

test("uses the 90% one-sided Wilson lower-bound constant", () => {
  const history = { signals: rows(90, 10) };
  const result = estimateConsensusCalibration(signal, history);
  assert.ok(Math.abs(result.conservativeProbability - 0.8548581395450464) < 1e-12);
});

test("withholds calibration when historical resolved consensus sample is too small", () => {
  const result = estimateConsensusCalibration(signal, { signals: rows(40, 40) });
  assert.equal(result.status, "insufficient_history");
  assert.equal(result.probability, null);
});

test("calibrates only from resolved same-category signals and reports conservative gross edge", () => {
  const history = { signals: [...rows(80, 20), ...rows(100, 0, 0.2), ...rows(100, 0).map(row => ({ ...row, category: "crypto" }))] };
  const result = estimateConsensusCalibration(signal, history);
  assert.equal(result.status, "calibrated_gross_only");
  assert.equal(result.sampleCount, 100);
  assert.ok(result.probability > 0.7);
  assert.ok(result.conservativeProbability < result.probability);
  assert.ok(result.grossEdgePct > 0);
  assert.equal(result.netExpectedValuePerShare, null);
});

test("does not use unresolved signals or a different category", () => {
  const history = { signals: [
    ...rows(80, 20).map(row => ({ ...row, status: "tracking" })),
    ...rows(100, 0).map(row => ({ ...row, category: "crypto" })),
  ] };
  const result = estimateConsensusCalibration(signal, history);
  assert.equal(result.status, "insufficient_history");
  assert.equal(result.sampleCount, 0);
});

test("only validates net edge when the token-specific fee rate and executable VWAP exist", () => {
  const history = { signals: rows(90, 10) };
  const missingFee = estimateConsensusCalibration(signal, history);
  assert.equal(missingFee.status, "calibrated_gross_only");
  const measured = estimateConsensusCalibration({ ...signal, feeRateBps: 500 }, history);
  assert.equal(measured.status, "validated");
  assert.ok(Number.isFinite(measured.edgePct));
  assert.ok(measured.estimatedFeePerShare > 0);
  assert.ok(measured.edgePct < measured.grossEdgePct);
});

test("calculates negative edge when the only executable ask is exactly $1.00", () => {
  const nearCertainSignal = {
    category: "sports",
    marketPrice: 0.9995,
    executionQuality: { buy: { vwap: 1 } },
    feeRateBps: 1000,
  };
  const result = estimateConsensusCalibration(nearCertainSignal, { signals: rows(100, 0, 0.9995) });
  assert.equal(result.status, "validated");
  assert.equal(result.executionPrice, 1);
  assert.ok(result.grossEdgePct < 0);
  assert.ok(result.edgePct < 0);
  assert.equal(result.netExpectedValuePerShare < 0, true);
});

test("rejects outcome rows without valid pre-resolution timestamps and deduplicates IDs", () => {
  const valid = rows(100, 0);
  const invalid = [
    { ...valid[0], signalId: "missing-times", firstSeenAt: null, resolvedAt: null },
    { ...valid[1], signalId: "resolved-before-signal", firstSeenAt: "2026-12-02T02:00:00Z", resolvedAt: "2026-12-02T01:00:00Z" },
    { ...valid[2], signalId: valid[3].signalId },
  ];
  const result = estimateConsensusCalibration(signal, { signals: [...valid, ...invalid] });
  assert.equal(result.status, "calibrated_gross_only");
  assert.equal(result.sampleCount, 100);
});
