import test from "node:test";
import assert from "node:assert/strict";
import { RELIABILITY_CONFIDENCE_LEVEL, reliabilityScore } from "../site/reliability.js";

test("uses a 90% one-sided Wilson lower confidence bound", () => {
  assert.equal(RELIABILITY_CONFIDENCE_LEVEL, 0.9);
  const score = reliabilityScore(9, 1);
  const z = 1.2815515655446004;
  const n = 10;
  const p = 0.9;
  const z2 = z * z;
  const expected = (p + z2 / (2 * n) -
    z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) /
    (1 + z2 / n) * 100;
  assert.ok(Math.abs(score - expected) < 1e-10);
});

test("penalizes small samples even when every resolved market was a win", () => {
  assert.ok(reliabilityScore(5, 0) < reliabilityScore(50, 0));
  assert.ok(reliabilityScore(50, 0) < reliabilityScore(500, 0));
});

test("reliability score increases with a better win rate at the same sample size", () => {
  assert.ok(reliabilityScore(9, 1) > reliabilityScore(8, 2));
});

test("returns null for empty or invalid win-loss records", () => {
  assert.equal(reliabilityScore(0, 0), null);
  assert.equal(reliabilityScore(-1, 2), null);
  assert.equal(reliabilityScore(1.5, 2), null);
  assert.equal(reliabilityScore(1, NaN), null);
});

test("keeps scores bounded between zero and one hundred", () => {
  for (const [wins, losses] of [[0, 100], [100, 0], [1, 99], [99, 1]]) {
    const score = reliabilityScore(wins, losses);
    assert.ok(score >= 0 && score <= 100);
  }
});
