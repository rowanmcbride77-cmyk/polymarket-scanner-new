import test from "node:test";
import assert from "node:assert/strict";
import { buildTop1000AuditUniverse, fetchTop20000 } from "./top1000.js";

function rows(start) {
  return Array.from({ length: 5000 }, (_, index) => ({
    wallet: "0x" + (start + index).toString(16).padStart(40, "0"),
    username: `Trader ${start + index}`,
    verified: false,
    appearances: [{
      category: "overall", timePeriod: start === 0 ? "week" : "month",
      rank: index + 1, pnl: 1000 - index, volumeShares: 10,
    }],
  }));
}

test("combines weekly and monthly leaderboard populations into all 5,500 unique wallets", () => {
  const weekly = rows(0);
  const monthly = rows(500);
  const candidates = buildTop1000AuditUniverse(weekly, monthly);
  assert.equal(candidates.length, 5500);
  assert.equal(new Set(candidates.map((row) => row.wallet)).size, 5500);
  assert.ok(candidates.some((row) => row.appearances.length === 2));
  assert.ok(candidates.every((row) => row.appearances.length >= 1));
});

test("uses the available leaderboard population when fewer than 5,000 are returned", () => {
  const weekly = rows(0).slice(0, 1000);
  const monthly = rows(500).slice(0, 1000);
  const candidates = buildTop1000AuditUniverse(weekly, monthly);
  assert.equal(candidates.length, 1500);
  assert.equal(new Set(candidates.map((row) => row.wallet)).size, 1500);
});

test("refuses an empty source leaderboard", () => {
  assert.throws(() => buildTop1000AuditUniverse([], rows(1000)), /1 to 40,000/);
});


test("leaderboard pagination continues until it collects unique wallets and deduplicates repeated rows", async () => {
  const row = (index, rank) => ({
    user_id: "0x" + index.toString(16).padStart(40, "0"),
    user_name: "Trader " + index,
    pnl: 1000 - index,
    rank,
    volume: 10,
  });
  const pages = [
    { rows: Array.from({ length: 50 }, (_, i) => row(i, i + 1)), hasMore: true, nextCursor: "page-2" },
    { rows: Array.from({ length: 50 }, (_, i) => row(i + 49, i + 50)), hasMore: false, nextCursor: null },
  ];
  let calls = 0;
  const client = {
    async getPage(path, params, cursor) {
      assert.equal(path, "/v2/leaderboard");
      assert.equal(params.category, "overall");
      assert.equal(params.time_period, "week");
      assert.equal(params.limit, 1000);
      assert.equal(cursor, calls === 0 ? undefined : "page-2");
      return pages[calls++];
    },
  };
  const traders = await fetchTop20000("week", { client });
  assert.equal(calls, 2);
  assert.equal(traders.length, 99);
  assert.equal(new Set(traders.map((trader) => trader.wallet)).size, 99);
});

test("supports all four official leaderboard periods for the 20,000-wallet universe", async () => {
  const periods = ["day", "week", "month", "all"];
  for (const period of periods) {
    const client = {
      async getPage(path, params) {
        assert.equal(path, "/v2/leaderboard");
        assert.equal(params.time_period, period);
        return { rows: [ { user_id: "0x" + periods.indexOf(period).toString(16).padStart(40, "0"), pnl: 10, rank: 1 } ], hasMore: false, nextCursor: null };
      },
    };
    const result = await fetchTop20000(period, { client });
    assert.equal(result.length, 1);
  }
});

test("combines four complete 20,000-row periods before deduplicating to 20,000 wallets", () => {
  const make = (start, period) => Array.from({ length: 20000 }, (_, i) => ({
    wallet: "0x" + (start + i).toString(16).padStart(40, "0"),
    username: null, verified: false,
    appearances: [{ category: "overall", timePeriod: period, rank: i + 1, pnl: 1, volumeShares: 0 }],
  }));
  const result = buildTop1000AuditUniverse([...make(1, "day"), ...make(30000, "week")], [...make(60000, "month"), ...make(90000, "all")]);
  assert.equal(result.length, 20000);
  assert.equal(new Set(result.map(x => x.wallet)).size, 20000);
});

test("keeps a bounded official snapshot when 20 pages of 1,000 rows contain repeated wallets", async () => {
  const row = (index) => ({
    user_id: "0x" + index.toString(16).padStart(40, "0"),
    user_name: "Trader " + index, pnl: 1000 - index, rank: index + 1, volume: 10,
  });
  let calls = 0;
  const client = {
    async getPage(path, params, cursor) {
      assert.equal(params.time_period, "month");
      assert.equal(params.limit, 1000);
      assert.equal(cursor, calls === 0 ? undefined : "cursor-" + calls);
      calls += 1;
      return {
        rows: Array.from({ length: 1000 }, (_, i) => row(i)),
        hasMore: true,
        nextCursor: "cursor-" + calls,
      };
    },
  };
  const traders = await fetchTop20000("month", { client });
  assert.equal(calls, 20);
  assert.equal(traders.length, 1000);
});
