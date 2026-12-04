import test from "node:test";
import assert from "node:assert/strict";
import { analyzeOrderBook, attachExecutionQuality } from "./execution-quality.js";

test("passes a tight, deep two-sided order book", () => {
  const result = analyzeOrderBook({
    bids: [{price:"0.49",size:"1000"}],
    asks: [{price:"0.51",size:"1000"}],
  });
  assert.equal(result.status, "pass");
  assert.equal(result.bestBid, 0.49);
  assert.equal(result.bestAsk, 0.51);
  assert.ok(result.buy.complete);
  assert.ok(result.spreadPct < 3);
});

test("fails a wide spread and thin book", () => {
  const result = analyzeOrderBook({
    bids: [{price:"0.40",size:"10"}],
    asks: [{price:"0.60",size:"20"}],
  });
  assert.equal(result.status, "fail");
  assert.ok(result.reason.includes("Spread"));
  assert.equal(result.buy.complete, false);
});

test("marks missing sides unavailable rather than inventing liquidity", () => {
  const result = analyzeOrderBook({ bids: [], asks: [{price:"0.5",size:"500"}] });
  assert.equal(result.status, "unavailable");
  assert.equal(result.buy.vwap, null);
});

test("attaches independent book quality to every signal", async () => {
  const signals = [{tokenId:"a"}, {tokenId:"b"}];
  await attachExecutionQuality(signals, {fetchImpl: async url => ({
    ok:true, json:async()=>({bids:[{price:"0.49",size:"1000"}],asks:[{price:"0.51",size:"1000"}]})
  })});
  assert.equal(signals.length, 2);
  assert.equal(signals[0].executionQuality.status, "pass");
  assert.equal(signals[1].executionQuality.status, "pass");
});
