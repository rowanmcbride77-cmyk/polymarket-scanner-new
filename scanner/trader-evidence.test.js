import test from "node:test";
import assert from "node:assert/strict";
import { buildTraderEvidenceReport } from "../site/trader-evidence.js";

test("builds anonymized trader evidence with reliability, entry, size and timing", () => {
  const stats = new Map([["0xabc", { reliabilityScore: 88.5, winRate: 0.94, resolvedMarkets: 20, wins: 19, losses: 1 }]]);
  const result = buildTraderEvidenceReport([{
    wallet: "0xAbC", username: "must-not-leak", currentValueUsd: 125,
    retainedCostUsd: 80, netShares: 100, lastBuyAt: 1796677406, buyCount: 3, sellCount: 1,
  }], stats);
  assert.equal(result.rows[0].label, "Trader #1");
  assert.equal(result.rows[0].reliability.score, 88.5);
  assert.equal(result.rows[0].averageEntry, 0.8);
  assert.equal(result.rows[0].currentValueUsd, 125);
  assert.equal(result.rows[0].buyCount, 3);
  assert.equal(result.coverage.qualifiedReliability, 1);
  assert.equal(JSON.stringify(result).includes("must-not-leak"), false);
  assert.equal(JSON.stringify(result).includes("0xAbC"), false);
});

test("reports missing evidence explicitly rather than inferring it", () => {
  const result = buildTraderEvidenceReport([{ wallet: "0xmissing", currentValueUsd: 0, netShares: 0 }]);
  assert.equal(result.rows[0].reliability, null);
  assert.equal(result.rows[0].averageEntry, null);
  assert.equal(result.rows[0].currentValueUsd, null);
  assert.equal(result.rows[0].lastBuyAt, null);
  assert.equal(result.coverage.positionValues, 0);
  assert.equal(result.coverage.entryCosts, 0);
  assert.equal(result.coverage.buyTimes, 0);
});

test("handles absent and malformed trader collections", () => {
  assert.deepEqual(buildTraderEvidenceReport(null).coverage, {
    traders: 0, qualifiedReliability: 0, positionValues: 0, entryCosts: 0, buyTimes: 0,
  });
});
