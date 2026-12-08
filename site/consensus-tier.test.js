import test from "node:test";
import assert from "node:assert/strict";
import { consensusQualityTier } from "../site/consensus-tier.js";

const make = (sizes, traders = sizes.length, sameSideConsensus = true) => ({
  qualifiedWalletCount: traders,
  sameSideConsensus,
  wallets: sizes.map((currentValueUsd) => ({ currentValueUsd })),
});

test("classifies broad, balanced five-plus trader agreement as strong independently of trade gate", () => {
  assert.equal(consensusQualityTier(make([100,100,100,100,100])), "strong");
});
test("classifies three-plus trader agreement with no holder above 75% as good", () => {
  assert.equal(consensusQualityTier(make([60,20,20])), "good");
});
test("keeps two-trader and concentrated markets on the watchlist", () => {
  assert.equal(consensusQualityTier(make([50,50])), "watchlist");
  assert.equal(consensusQualityTier(make([90,5,5])), "watchlist");
});
test("does not classify mixed-side or incomplete position evidence", () => {
  assert.equal(consensusQualityTier(make([50,50,50], 3, false)), "watchlist");
  assert.equal(consensusQualityTier({qualifiedWalletCount:3,sameSideConsensus:true,wallets:[{currentValueUsd:50},{},{currentValueUsd:50}]}), "watchlist");
});
