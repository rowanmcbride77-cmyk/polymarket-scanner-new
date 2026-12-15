import test from "node:test";
import assert from "node:assert/strict";
import { consensusQualityTier } from "../site/consensus-tier.js";

const make = (sizes, traders = sizes.length, sameSideConsensus = true, decision = "approved", edgePct = 2) => ({
  qualifiedWalletCount: traders,
  sameSideConsensus,
  wallets: sizes.map((currentValueUsd) => ({ currentValueUsd })),
  tradeGate: { decision, eligible: decision === "approved" },
  executionQuality: { status: decision === "approved" ? "pass" : "caution" },
  expectedValue: { status: "validated", edgePct },
});

test("classifies three-plus traders as strong only when every copy check passes", () => {
  assert.equal(consensusQualityTier(make([100,100,100,100,100],5,true,"approved",2)), "strong");
});
test("classifies two-plus traders with positive edge and a caution as good", () => {
  assert.equal(consensusQualityTier(make([60,20,20],3,true,"research_only",1)), "good");
});
test("keeps two-trader and concentrated markets on the watchlist", () => {
  assert.equal(consensusQualityTier(make([50,50],2,true,"research_only",null)), "watchlist");
  assert.equal(consensusQualityTier(make([90,5,5],3,true,"rejected",null)), "watchlist");
});
test("does not classify mixed-side or incomplete position evidence", () => {
  assert.equal(consensusQualityTier(make([50,50,50], 3, false)), "watchlist");
  assert.equal(consensusQualityTier({qualifiedWalletCount:3,sameSideConsensus:true,wallets:[{currentValueUsd:50},{},{currentValueUsd:50}]}), "watchlist");
});
