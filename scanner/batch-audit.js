import { fetchClosedPositionSnapshot } from "./wallet-positions.js";
import { qualifyWalletAudit } from "./audit-wallet.js";

/**
 * Lightweight realized-P&L qualification.
 * Early exits are intentionally included: all CLOSED position rows in the
 * 60-day window are grouped by market and net realized P&L determines the
 * market result. No redeemable-position, token, or on-chain resolution audit.
 */
export async function auditCandidatesBatch(candidates, {
  client,
  concurrency = 16,
  nowSeconds = Math.floor(Date.now() / 1000),
  lookbackDays = 60,
  minimumResolvedMarkets = 5,
  minimumWinRate = 0.9,
  onProgress,
} = {}) {
  if (!Array.isArray(candidates)) throw new TypeError("candidates must be an array");
  if (!client || typeof client.collectPages !== "function") throw new TypeError("A Polymarket Data API client is required");
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new RangeError("concurrency must be 1..32");
  const windowStartSeconds = nowSeconds - lookbackDays * 86400;
  const results = new Array(candidates.length);
  let next = 0, completed = 0, failed = 0;
  const errors = {};
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= candidates.length) return;
      const candidate = candidates[index];
      try {
        const snapshot = await fetchClosedPositionSnapshot(client, candidate.wallet, {
          startSeconds: windowStartSeconds, endSeconds: nowSeconds,
          maxPages: Number(process.env.SCANNER_POSITION_MAX_PAGES ?? 4),
        });
        if (!snapshot.complete) throw new Error("Closed-position history is incomplete");
        const markets = new Map();
        for (const {position} of snapshot.records) {
          const condition = String(position.condition_id ?? "").toLowerCase();
          const pnl = Number(position.realized_pnl ?? position.realizedPnl);
          if (!condition || !Number.isFinite(pnl)) continue;
          markets.set(condition, (markets.get(condition) ?? 0) + pnl);
        }
        let wins = 0, losses = 0;
        for (const pnl of markets.values()) {
          if (pnl > 0) wins++;
          else if (pnl < 0) losses++;
        }
        const resolvedMarkets = wins + losses;
        const summary = {
          wins, losses, resolvedMarkets,
          winRate: resolvedMarkets ? wins / resolvedMarkets : null,
          earlyExitsCounted: snapshot.records.length,
          integrityPassed: true, integrityFailures: [],
          exclusions: { zeroNetPnlMarkets: markets.size - resolvedMarkets },
          complete: true, windowStartSeconds,
          basis: "60-day realized closed-market net P&L; early exits included",
        };
        const audit = {wallet:candidate.wallet, complete:true, summary};
        results[index] = {
          wallet:candidate.wallet, username:candidate.username, complete:true,
          qualification:qualifyWalletAudit(audit,{minimumResolvedMarkets,minimumWinRate}),
          summary, coverage:"60_DAY_REALIZED_CLOSED_MARKET_PNL",
          recentBuys:[], currentPositions:[], comboRows:[],
        };
      } catch (error) {
        failed++;
        const message=error?.message ?? String(error);
        errors[message]=(errors[message]??0)+1;
        results[index]={wallet:candidate.wallet,username:candidate.username,complete:false,
          qualification:{qualified:false,reason:"audit_error"},auditStage:"closed_positions",error:message};
      }
      completed++;
      if (onProgress && (completed%5===0 || completed===candidates.length)) {
        await onProgress({stage:"closed_positions",completed,total:candidates.length,failed,
          commonErrors:Object.entries(errors).sort((a,b)=>b[1]-a[1]).slice(0,8).map(([error,count])=>({error,count}))});
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(concurrency,candidates.length)},worker));
  return {results,complete:completed===candidates.length,allAuditsComplete:failed===0,
    completed,failed,errorCounts:errors,errorSamples:[],sharedTokenFacts:0,sharedResolutionFacts:0,
    uniqueTokens:0,uniqueMarkets:0,prefilteredWallets:0,settlementLookupWallets:0,
    tokenFactsCache:new Map(),resolutionsCache:new Map()};
}
