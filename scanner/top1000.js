import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createDataApiClient } from "./data-api.js";

// Source pool: official daily, weekly, monthly, and all-time overall PNL leaderboards.
const WALLET_RE = /^0x[a-f0-9]{40}$/i;

export async function fetchTop20000(period, { client = createDataApiClient() } = {}) {
  if (!["day", "week", "month", "all"].includes(period)) throw new TypeError("period must be day, week, month, or all");
  const unique = new Map();
  let cursor;
  const seenCursors = new Set();
  let pagesFetched = 0;
  for (let pageNumber = 0; pageNumber < 20 && unique.size < 20000; pageNumber += 1) {
    pagesFetched += 1;
    const page = await client.getPage("/v2/leaderboard", {
      category: "overall", time_period: period, sort_by: "PNL", limit: 1000,
    }, cursor);
    for (const row of page.rows) {
      const wallet = String(row.user_id ?? row.proxy_wallet ?? row.proxyWallet ?? "").toLowerCase();
      const pnl = Number(row.pnl);
      if (!WALLET_RE.test(wallet) || !Number.isFinite(pnl)) continue;
      if (!unique.has(wallet)) unique.set(wallet, {
        wallet, username: row.user_name ?? row.username ?? null,
        verified: row.verified === true, appearances: [],
      });
      unique.get(wallet).appearances.push({
        category: "overall", timePeriod: period,
        rank: Number.isInteger(row.rank) && row.rank > 0 ? row.rank : unique.size,
        pnl, volumeShares: Number(row.volume ?? 0),
      });
    }
    if (!page.hasMore || unique.size >= 20000) break;
    if (!page.nextCursor || seenCursors.has(page.nextCursor)) {
      throw new Error(`Leaderboard ${period} pagination is incomplete or repeated a cursor`);
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  if (pagesFetched === 20 && unique.size < 20000) {
    console.warn(`Leaderboard ${period} reached the 20-page safety cap (1,000 rows per page) with ${unique.size} unique wallets; keeping this bounded official snapshot rather than failing the entire refresh.`);
  }
  const traders = [...unique.values()].sort((a, b) =>
    a.appearances[0].rank - b.appearances[0].rank).slice(0, 20000);
  if (traders.length === 0) {
    throw new Error(`Polymarket returned only ${traders.length} valid unique ${period} leaderboard wallets; refusing an empty leaderboard result`);
  }
  return traders;
}

export function buildTop1000AuditUniverse(weekly, monthly) {
  if (!Array.isArray(weekly) || !Array.isArray(monthly) || weekly.length === 0 || monthly.length === 0 || weekly.length > 40000 || monthly.length > 40000) {
    throw new Error("Combined source groups must each contain 1 to 40,000 trader rows");
  }
  const byWallet = new Map();
  for (const trader of [...weekly, ...monthly]) {
    const wallet = String(trader?.wallet ?? "").toLowerCase();
    if (!WALLET_RE.test(wallet) || !Array.isArray(trader.appearances) || trader.appearances.length === 0) {
      throw new Error("Leaderboard source contains an invalid trader row");
    }
    const current = byWallet.get(wallet) ?? {
      wallet, username: trader.username, verified: trader.verified === true, appearances: [],
    };
    current.appearances.push(...trader.appearances);
    byWallet.set(wallet, current);
  }
  const candidates = [...byWallet.values()].map((row) => {
    const ranks = row.appearances.map((a) => a.rank);
    return { ...row, bestRank: Math.min(...ranks), averageRank: ranks.reduce((a, b) => a + b, 0) / ranks.length };
  }).sort((a, b) => a.bestRank - b.bestRank || a.averageRank - b.averageRank)
    .slice(0, 20000).map(({ bestRank, averageRank, ...row }) => row);
  if (candidates.length === 0 || new Set(candidates.map((x) => x.wallet)).size !== candidates.length) {
    throw new Error(`Expected a non-empty unique combined leaderboard wallet set; got ${candidates.length}`);
  }
  return candidates;
}

async function writeJson(path, value) {
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(value, null, 2) + "\n", "utf8");
}

export async function runTop20000() {
  const startedAt = new Date().toISOString();
  const [daily, weekly, monthly, allTime] = await Promise.all([
    fetchTop20000("day"), fetchTop20000("week"), fetchTop20000("month"), fetchTop20000("all"),
  ]);
  const candidates = buildTop1000AuditUniverse([...daily, ...weekly], [...monthly, ...allTime]);
  const generatedAt = new Date().toISOString();
  await writeJson("data/audit-universe.json", {
    schemaVersion: 2, generatedAt, source: "Polymarket official overall PNL leaderboard v2",
    selection: "daily, weekly, monthly, and all-time official overall PNL leaderboards; up to 20,000 unique wallets from the first 20,000 rows per period (20-page safety cap at 1,000 rows per page), deduplicated and ranked by best period rank then average rank",
    validation: { passed: true, complete: true, candidateCount: candidates.length, dailySourceCount: daily.length, weeklySourceCount: weekly.length, monthlySourceCount: monthly.length, allTimeSourceCount: allTime.length, uniqueWallets: true },
    candidates,
  });
  await writeJson("site/data/audit-universe-status.json", {
    schemaVersion: 2, state: "success", generatedAt, startedAt, candidateCount: candidates.length,
    dailySourceCount: daily.length, weeklySourceCount: weekly.length, monthlySourceCount: monthly.length, allTimeSourceCount: allTime.length,
    uniqueWallets: candidates.length, validation: { passed: true, complete: true },
  });
  process.stdout.write(`Prepared ${candidates.length} unique Polymarket leaderboard wallets from four official periods.\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runTop20000().catch((error) => {
    process.stderr.write(`Top 20,000 refresh failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}

// Backward-compatible export name used by the leaderboard tests.
export const fetchTop5000 = fetchTop20000;
