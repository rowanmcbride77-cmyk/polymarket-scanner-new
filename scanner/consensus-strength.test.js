import test from "node:test";
import assert from "node:assert/strict";
import { calculateConsensusStrength } from "../site/consensus-strength.js";

const stats = score => ({ reliabilityScore: score });
const makeSignal = wallets => ({ sameSideConsensus: true, wallets });
const trader = (id, score = 80, size = 100, lastBuyAt = 1_800_000_000) => ({
  wallet: id, currentValueUsd: size, lastBuyAt,
});

test("applies the agreed 50/20/15/15 weights and exposes each contribution", () => {
  const map = new Map([["a",stats(80)],["b",stats(80)],["c",stats(80)]]);
  const result = calculateConsensusStrength(makeSignal([trader("a"),trader("b"),trader("c")]), {
    qualifiedTraderStats:map,nowMs:1_800_000_000_000
  });
  assert.deepEqual(result.weights,{reliability:0.5,participation:0.2,distribution:0.15,freshness:0.15});
  assert.ok(Math.abs(result.score-Object.values(result.contributions).reduce((a,b)=>a+b,0))<1e-10);
});

test("rewards balanced positions and penalizes a single-wallet concentration", () => {
  const map = new Map(["a","b","c","d"].map(id=>[id,stats(80)]));
  const balanced = ["a","b","c","d"].map(id=>trader(id,80,100));
  const concentrated = [trader("a",80,970),trader("b",80,10),trader("c",80,10),trader("d",80,10)];
  const options={qualifiedTraderStats:map,nowMs:1_800_000_000_000};
  assert.equal(calculateConsensusStrength(makeSignal(balanced),options).distribution,100);
  assert.ok(calculateConsensusStrength(makeSignal(concentrated),options).distribution<30);
});

test("rewards more same-side qualified participants with diminishing returns", () => {
  const ids=Array.from({length:20},(_,i)=>String(i));
  const map=new Map(ids.map(id=>[id,stats(80)]));
  const score=n=>calculateConsensusStrength(makeSignal(ids.slice(0,n).map(id=>trader(id))),{
    qualifiedTraderStats:map,nowMs:1_800_000_000_000
  }).participation;
  assert.ok(score(5)>score(2));
  assert.ok(score(10)>score(5));
  assert.ok(score(20)>score(10));
});

test("fresh buy activity scores higher than stale activity", () => {
  const map=new Map([["a",stats(80)],["b",stats(80)]]);
  const nowMs=1_800_000_000_000;
  const fresh=calculateConsensusStrength(makeSignal([trader("a",80,100,1_800_000_000),trader("b",80,100,1_800_000_000)]),{qualifiedTraderStats:map,nowMs});
  const stale=calculateConsensusStrength(makeSignal([trader("a",80,100,1_799_900_000),trader("b",80,100,1_799_900_000)]),{qualifiedTraderStats:map,nowMs});
  assert.ok(fresh.freshness>stale.freshness);
});

test("reports missing position sizes and timestamps instead of inventing evidence", () => {
  const map=new Map([["a",stats(80)],["b",stats(80)]]);
  const result=calculateConsensusStrength(makeSignal([{wallet:"a"},{wallet:"b"}]),{
    qualifiedTraderStats:map,nowMs:1_800_000_000_000
  });
  assert.equal(result.knownPositionSizes,0);
  assert.equal(result.knownFreshness,0);
  assert.equal(result.distribution,50);
  assert.equal(result.freshness,50);
});

test("does not score mixed-side signals or unmatched traders", () => {
  const map=new Map([["a",stats(80)]]);
  assert.equal(calculateConsensusStrength({sameSideConsensus:false,wallets:[trader("a")]},{qualifiedTraderStats:map}),null);
  assert.equal(calculateConsensusStrength(makeSignal([trader("b")]),{qualifiedTraderStats:map}),null);
});
