import test from "node:test";
import assert from "node:assert/strict";
import { analyzeOrderBook, attachExecutionQuality, fetchFeeRateBps } from "./execution-quality.js";

test("passes a tight, deep two-sided order book", () => {
  const result = analyzeOrderBook({
    bids: [{price:"0.495",size:"1000"}],
    asks: [{price:"0.505",size:"1000"}],
  }, { feeRateBps: 0 });
  assert.equal(result.status, "pass");
  assert.equal(result.modelVersion, 3);
  assert.equal(result.bestBid, 0.495);
  assert.equal(result.bestAsk, 0.505);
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

test("keeps valid 1.00 ask levels instead of treating them as a missing book", () => {
  const result = analyzeOrderBook({
    bids: [{price:"0.99",size:"1000"}],
    asks: [{price:"1.00",size:"1000"}],
  }, { feeRateBps: 0 });
  assert.notEqual(result.status, "unavailable");
  assert.equal(result.bestAsk, 1);
  assert.equal(result.buy.complete, true);
  assert.equal(result.buy.vwap, 1);
});

test("fails when entry liquidity exists but the modeled position cannot be exited", () => {
  const result = analyzeOrderBook({
    bids: [{price:"0.495",size:"10"}],
    asks: [{price:"0.505",size:"1000"}],
  }, { feeRateBps: 0 });
  assert.equal(result.buy.complete, true);
  assert.equal(result.sell.complete, false);
  assert.equal(result.status, "fail");
  assert.match(result.reason, /bid depth|exit/i);
});

test("measures exit liquidity using the exact shares filled by the modeled buy", () => {
  const result = analyzeOrderBook({
    bids: [{price:"0.495",size:"1000"}],
    asks: [{price:"0.505",size:"1000"}],
  });
  assert.equal(result.buy.complete, true);
  assert.equal(result.sell.complete, true);
  assert.ok(Math.abs(result.sell.filledShares-result.buy.shares)<1e-8);
  assert.ok(result.sell.slippagePct >= 0);
});

test("includes token-specific exit fees in net sell proceeds and exit slippage", () => {
  const book = {
    bids: [{price:"0.495",size:"1000"}],
    asks: [{price:"0.505",size:"1000"}],
  };
  const noFee = analyzeOrderBook(book, { feeRateBps: 0 });
  const withFee = analyzeOrderBook(book, { feeRateBps: 1000 });
  assert.equal(withFee.sell.feeRateBps, 1000);
  assert.ok(withFee.sell.feeUsd > 0);
  assert.ok(withFee.sell.netProceedsUsd < withFee.sell.proceeds);
  assert.ok(withFee.sell.effectiveVwap < withFee.sell.vwap);
  assert.ok(withFee.sell.slippagePct > noFee.sell.slippagePct);
});

test("marks missing sides unavailable rather than inventing liquidity", () => {
  const result = analyzeOrderBook({ bids: [], asks: [{price:"0.5",size:"500"}] });
  assert.equal(result.status, "unavailable");
  assert.equal(result.buy.vwap, null);
  assert.match(result.reason, /no valid bids/i);
  assert.deepEqual(result.bookDiagnostics, {
    rawBidLevelCount: 0,
    rawAskLevelCount: 1,
    validBidLevelCount: 0,
    validAskLevelCount: 1,
  });
});

test("attaches independent book quality to every signal", async () => {
  const signals = [{tokenId:"a"}, {tokenId:"b"}];
  await attachExecutionQuality(signals, {fetchImpl: async url => ({
    ok:true, json:async()=>url.pathname === "/fee-rate"
      ? { base_fee: 100 }
      : {bids:[{price:"0.495",size:"1000"}],asks:[{price:"0.505",size:"1000"}]}
  })});
  assert.equal(signals.length, 2);
  assert.equal(signals[0].executionQuality.status, "pass");
  assert.equal(signals[1].executionQuality.status, "pass");
  assert.equal(signals[0].executionQuality.feeRateBps, 100);
  assert.ok(signals[0].executionQuality.buy.feeUsd > 0);
  assert.ok(signals[0].executionQuality.buy.totalCostUsd > 100);
  assert.equal(signals[0].feeRateBps, 100);
});

test("reads token-specific CLOB fee rate in basis points and accepts fee-free markets", async () => {
  const fee = await fetchFeeRateBps("token", { fetchImpl: async () => ({ ok: true, json: async () => ({ base_fee: 0 }) }) });
  assert.equal(fee, 0);
  await assert.rejects(
    fetchFeeRateBps("token", { fetchImpl: async () => ({ ok: true, json: async () => ({}) }) }),
    /valid basis-point rate/,
  );
});

test("downgrades an otherwise liquid book when token-specific fee evidence is missing", () => {
  const result = analyzeOrderBook({
    bids: [{price:"0.495",size:"1000"}],
    asks: [{price:"0.505",size:"1000"}],
  });
  assert.equal(result.status, "caution");
  assert.equal(result.feeRateBps, null);
  assert.match(result.reason, /fee rate unavailable/i);
});

test("includes the token fee in effective entry slippage and can fail an expensive fill", () => {
  const result = analyzeOrderBook({
    bids: [{price:"0.495",size:"1000"}],
    asks: [{price:"0.505",size:"1000"}],
  }, { feeRateBps: 10000, maxBuySlippagePct: 1.5 });
  assert.ok(result.buy.feeUsd > 0);
  assert.ok(result.buy.effectiveVwap > result.buy.vwap);
  assert.ok(result.buy.slippagePct > result.buy.grossSlippagePct);
  assert.equal(result.status, "fail");
});


test("uses the documented CLOB batch-books array payload and maps books by asset_id", async () => {
  const calls = [];
  const signals = [{ tokenId: "token-a" }, { tokenId: "token-b" }];
  const fetchImpl = async (input, init = {}) => {
    const url = input instanceof URL ? input : new URL(input);
    calls.push({ path: url.pathname, method: init.method ?? "GET", body: init.body });
    if (url.pathname === "/books") return {
      ok: true,
      json: async () => [
        { asset_id: "token-a", bids: [{ price: "0.495", size: "1000" }], asks: [{ price: "0.505", size: "1000" }] },
        { asset_id: "token-b", bids: [{ price: "0.495", size: "1000" }], asks: [{ price: "0.505", size: "1000" }] },
      ],
    };
    if (url.pathname === "/fee-rate") return { ok: true, json: async () => ({ base_fee: 0 }) };
    throw new Error("Unexpected endpoint " + url.pathname);
  };
  await attachExecutionQuality(signals, { fetchImpl });
  const batch = calls.find(call => call.path === "/books");
  assert.ok(batch);
  assert.equal(batch.method, "POST");
  assert.deepEqual(JSON.parse(batch.body), [{ token_id: "token-a" }, { token_id: "token-b" }]);
  assert.equal(calls.filter(call => call.path === "/book").length, 0);
  assert.equal(signals[0].executionQuality.source, "clob_batch_orderbook");
  assert.equal(signals[1].executionQuality.source, "clob_batch_orderbook");
  assert.equal(signals[0].executionQuality.status, "pass");
  assert.equal(signals[1].executionQuality.status, "pass");
});


test("retries a one-sided batch book through the single-token endpoint before declaring asks unavailable", async () => {
  const calls = [];
  const signals = [{ tokenId: "token-one-sided" }];
  const fetchImpl = async (input, init = {}) => {
    const url = input instanceof URL ? input : new URL(input);
    calls.push(url.pathname);
    if (url.pathname === "/books") return {
      ok: true,
      json: async () => [{ asset_id: "token-one-sided",
        bids: [{ price: "0.495", size: "1000" }], asks: [] }],
    };
    if (url.pathname === "/book") return {
      ok: true,
      json: async () => ({
        bids: [{ price: "0.495", size: "1000" }],
        asks: [{ price: "0.505", size: "1000" }],
      }),
    };
    if (url.pathname === "/fee-rate") return { ok: true, json: async () => ({ base_fee: 0 }) };
    throw new Error("Unexpected endpoint " + url.pathname);
  };
  await attachExecutionQuality(signals, { fetchImpl });
  assert.ok(calls.includes("/book"));
  assert.equal(signals[0].executionQuality.status, "pass");
  assert.equal(signals[0].executionQuality.source, "clob_single_orderbook_retry");
});
