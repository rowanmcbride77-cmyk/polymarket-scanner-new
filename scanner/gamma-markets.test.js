import test from "node:test";
import assert from "node:assert/strict";
import { fetchGammaMarkets } from "./gamma-markets.js";

test("fetches Gamma markets in batches and indexes by condition ID", async () => {
  const ids = Array.from({length:101},(_,i)=>`0x${i}`);
  const calls = [];
  const result = await fetchGammaMarkets(ids, {
    fetchImpl: async (url) => {
      calls.push(new URL(url).searchParams.getAll("condition_ids"));
      return new Response(JSON.stringify(calls.at(-1).map(conditionId => ({
        conditionId, question:"Question", active:true, closed:false,
        endDate:"2026-11-19T12:00:00Z", category:"Sports",
      }))), {status:200,headers:{"content-type":"application/json"}});
    },
  });
  assert.equal(calls.length,2);
  assert.equal(result.size,101);
  assert.equal(result.get("0x1").active,true);
});

test("retries Gamma 429 using Retry-After", async () => {
  let attempts = 0;
  const delays = [];
  const result = await fetchGammaMarkets(["0x1"], {
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return new Response("",{status:429,headers:{"retry-after":"0.25"}});
      return new Response(JSON.stringify([{conditionId:"0x1",active:true,closed:false}]),{status:200});
    },
    sleep: async (ms) => delays.push(ms),
  });
  assert.equal(attempts,2);
  assert.deepEqual(delays,[250]);
  assert.equal(result.size,1);
});

test("malformed Gamma rows fail closed", async () => {
  await assert.rejects(fetchGammaMarkets(["0x1"], {
    fetchImpl: async () => new Response(JSON.stringify([{question:"missing condition"}]),{status:200}),
  }), /missing conditionId/);
});


test("falls back to CLOB token IDs when condition ID lookup returns no markets", async () => {
  const calls = [];
  const result = await fetchGammaMarkets(["0xcondition"], {
    tokenIds: ["123456789"],
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      calls.push({ conditions: parsed.searchParams.getAll("condition_ids"), tokens: parsed.searchParams.getAll("clob_token_ids") });
      const rows = calls.at(-1).tokens.length
        ? [{ conditionId: "0xcondition", question: "NBA market", active: true, closed: false }]
        : [];
      return new Response(JSON.stringify(rows), { status: 200 });
    },
  });
  assert.equal(result.size, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].tokens, ["123456789"]);
});

test("falls back by token IDs when condition lookup is only partially successful", async () => {
  const calls = [];
  const result = await fetchGammaMarkets(["0xknown", "0xmissing"], {
    tokenIds: ["token-known", "token-missing"],
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      const conditions = parsed.searchParams.getAll("condition_ids");
      const tokens = parsed.searchParams.getAll("clob_token_ids");
      calls.push({ conditions, tokens });
      const rows = conditions.length
        ? [{ conditionId: "0xknown", question: "Known market", active: true, closed: false }]
        : [{ conditionId: "0xknown", question: "Known market", active: true, closed: false },
           { conditionId: "0xmissing", question: "Recovered market", active: true, closed: false }];
      return new Response(JSON.stringify(rows), { status: 200 });
    },
  });
  assert.equal(result.size, 2);
  assert.equal(result.get("0xmissing").title, "Recovered market");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].tokens, ["token-known", "token-missing"]);
});

test("fails instead of reporting successful zero-metadata consensus", async () => {
  await assert.rejects(fetchGammaMarkets(["0xcondition"], {
    fetchImpl: async () => new Response("[]", { status: 200 }),
  }), /zero market metadata/);
});

test("ID lookups explicitly include inactive and closed markets for outcome resolution", async () => {
  let captured;
  const result = await fetchGammaMarkets(["0xresolved"], {
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      captured = {
        active: parsed.searchParams.get("active"),
        closed: parsed.searchParams.get("closed"),
        ids: parsed.searchParams.getAll("condition_ids"),
      };
      return new Response(JSON.stringify([{
        conditionId: "0xresolved", active: false, closed: true,
        clobTokenIds: ["yes-token", "no-token"],
        outcomes: ["Yes", "No"], outcomePrices: ["1", "0"],
      }]), { status: 200 });
    },
  });
  assert.deepEqual(captured, { active: "any", closed: "any", ids: ["0xresolved"] });
  assert.equal(result.get("0xresolved").closed, true);
});

test("retains official Gamma resolution fields for historical verification", async () => {
  const result = await fetchGammaMarkets(["0xresolved"], {
    fetchImpl: async () => new Response(JSON.stringify([{
      conditionId: "0xresolved", active: false, closed: true,
      resolutionStatus: "resolved", umaResolutionStatus: "settled",
      resolutionMechanism: "oracle", resolutionSource: "official-source",
      resolvedBy: "0xresolver", closedTime: "2026-12-01T00:45:00Z",
      clobTokenIds: ["yes", "no"], outcomes: ["Yes", "No"], outcomePrices: ["1", "0"],
    }]), { status: 200 }),
  });
  const market = result.get("0xresolved");
  assert.equal(market.resolutionStatus, "resolved");
  assert.equal(market.umaResolutionStatus, "settled");
  assert.equal(market.resolutionMechanism, "oracle");
  assert.equal(market.resolvedBy, "0xresolver");
  assert.equal(market.closedTime, "2026-12-01T00:45:00Z");
});

test("splits long Gamma ID query strings before the gateway returns HTTP 414", async () => {
  const ids = Array.from({ length: 101 }, (_, i) => "0x" + i.toString(16).padStart(64, "0"));
  const lengths = [];
  const result = await fetchGammaMarkets(ids, {
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      lengths.push(url.toString().length);
      if (url.toString().length > 3500) return new Response("", { status: 414 });
      const rows = parsed.searchParams.getAll("condition_ids").map(conditionId => ({
        conditionId, question: "Long ID market", active: true, closed: false,
      }));
      return new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(result.size, 101);
  assert.ok(lengths.length > 2);
  assert.ok(lengths.every(length => length <= 3500));
});
