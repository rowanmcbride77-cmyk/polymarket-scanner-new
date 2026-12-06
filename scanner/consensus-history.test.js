import test from "node:test";
import assert from "node:assert/strict";
import { updateConsensusHistory, historyConditionIds } from "./consensus-history.js";

const signal = {
  conditionId: "0xabc",
  tokenId: "yes-token",
  outcome: "Yes",
  marketTitle: "Test market",
  marketSlug: "test-market",
  category: "sports",
  endDate: "2026-12-01T00:00:00.000Z",
  qualifiedWalletCount: 4,
  totalUsd: 250,
};
const resolvedMarket = {
  conditionId: "0xabc",
  closed: true,
  clobTokenIds: '["yes-token","no-token"]',
  outcomes: '["Yes","No"]',
  outcomePrices: '["1","0"]',
};

test("tracks a signal once and resolves it only from a closed, unambiguous Gamma outcome", () => {
  const first = updateConsensusHistory({ signals: [] }, [signal], new Map([["0xabc", {
    ...resolvedMarket, closed: false, outcomePrices: '["0.7","0.3"]',
  }]]), "2026-12-01T00:00:00.000Z");
  assert.equal(first.summary.tracking, 1);
  assert.equal(first.summary.resolved, 0);
  const second = updateConsensusHistory(first, [], new Map([["0xabc", resolvedMarket]]), "2026-12-01T01:00:00.000Z");
  assert.equal(second.summary.resolved, 1);
  assert.equal(second.summary.wins, 1);
  assert.equal(second.signals[0].result, "win");
  assert.equal(second.signals[0].firstSeenAt, "2026-12-01T00:00:00.000Z");
  assert.equal(second.signals[0].resolvedAt, "2026-12-01T01:00:00.000Z");
});

test("does not label an ambiguous or still-open market as resolved", () => {
  const previous = updateConsensusHistory({ signals: [] }, [signal], new Map([["0xabc", {
    ...resolvedMarket, closed: false, outcomePrices: '["1","0"]',
  }]]), "2026-12-01T00:00:00.000Z");
  const ambiguous = updateConsensusHistory(previous, [], new Map([["0xabc", {
    ...resolvedMarket, outcomePrices: '["1","0.5"]',
  }]]), "2026-12-01T01:00:00.000Z");
  assert.equal(ambiguous.summary.resolved, 0);
  assert.equal(ambiguous.signals[0].status, "tracking");
});

test("returns only unresolved condition IDs for continued outcome polling", () => {
  const history = {
    signals: [
      { conditionId: "0xopen", status: "tracking" },
      { conditionId: "0xdone", status: "resolved" },
      { conditionId: "0xopen", status: "tracking" },
    ],
  };
  assert.deepEqual(historyConditionIds(history), ["0xopen"]);
});
