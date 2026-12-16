import { fetchRedeemablePositionSnapshot, fetchClosedPositionSnapshot } from "./wallet-positions.js";
import { fetchTokenFacts } from "./tokens.js";
import { fetchMarketResolutions } from "./resolutions.js";
import { summarizeSettledEvidence } from "./settlement-evidence.js";
import { qualifyWalletAudit } from "./audit-wallet.js";

async function mapLimit(items, concurrency, worker) {
  const output = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      output[index] = await worker(items[index], index);
    }
  }));
  return output;
}

/**
 * Audits many wallets in three shared stages:
 * 1) fetch each wallet's position snapshots,
 * 2) resolve all unique token IDs and market IDs in cross-wallet batches,
 * 3) calculate each wallet's settlement record independently.
 *
 * This avoids repeating the same token/resolution requests for every wallet.
 */
export async function auditCandidatesBatch(candidates, {
  client,
  concurrency = 16,
  nowSeconds = Math.floor(Date.now() / 1000),
  lookbackDays = 60,
  minimumResolvedMarkets = 5,
  minimumWinRate = 0.9,
  onProgress,
  sharedTokenFacts = new Map(),
  sharedResolutions = new Map(),
} = {}) {
  if (!Array.isArray(candidates)) throw new TypeError("candidates must be an array");
  if (!client || typeof client.collectPages !== "function" || typeof client.getJson !== "function") {
    throw new TypeError("A Polymarket Data API client is required");
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
    throw new RangeError("concurrency must be 1..64");
  }
  if (!Number.isInteger(nowSeconds) || !Number.isInteger(lookbackDays) || lookbackDays < 1) {
    throw new TypeError("Invalid audit time window");
  }
  const windowStartSeconds = nowSeconds - lookbackDays * 86400;
  let completed = 0;
  const failures = new Map();
  const samples = [];

  const snapshots = await mapLimit(candidates, concurrency, async (candidate) => {
    try {
      const [redeemable, closed] = await Promise.all([
        fetchRedeemablePositionSnapshot(client, candidate.wallet, { includeTokenFacts: false,
          maxPages: Number(process.env.SCANNER_POSITION_MAX_PAGES ?? 100),
          onPage: (progress) => onProgress?.({ ...progress, stage: "redeemable_positions", wallet: candidate.wallet }),
        }),
        fetchClosedPositionSnapshot(client, candidate.wallet, {
          startSeconds: windowStartSeconds,
          endSeconds: nowSeconds,
          maxPages: Number(process.env.SCANNER_POSITION_MAX_PAGES ?? 100),
          onPage: (progress) => onProgress?.({ ...progress, stage: "closed_positions", wallet: candidate.wallet }),
        }),
      ]);
      if (!redeemable.complete || !closed.complete) {
        const error = new Error("Wallet position snapshots are incomplete");
        error.auditStage = "position_snapshot_validation";
        throw error;
      }
      return { candidate, redeemable, closed, error: null };
    } catch (error) {
      const stage = error?.auditStage ?? "position_snapshots";
      const message = error?.message ?? String(error);
      const key = `${stage}: ${message}`;
      failures.set(key, (failures.get(key) ?? 0) + 1);
      if (samples.length < 12) samples.push({ wallet: candidate.wallet, stage, message });
      return { candidate, error: { stage, message } };
    } finally {
      completed += 1;
      if (onProgress && (completed % 5 === 0 || completed === candidates.length)) {
        await onProgress({
          stage: "position_snapshots",
          completed,
          total: candidates.length,
          failed: [...failures.values()].reduce((sum, count) => sum + count, 0),
          commonErrors: [...failures.entries()].sort((a,b)=>b[1]-a[1]).slice(0,8)
            .map(([error,count])=>({error,count})),
          errorSamples: samples.slice(0,5),
        });
      }
    }
  });

  const usable = snapshots.filter((item) => !item.error);

  // A wallet with fewer than the required number of distinct candidate markets
  // cannot qualify, regardless of the eventual token outcomes. Do not spend
  // token/resolution API calls enriching those wallets.
  const settlementLookupWallets = usable.filter((item) => {
    const possibleMarkets = new Set([
      ...item.redeemable.records.map((record) => String(record.position.condition_id ?? "").toLowerCase()),
      ...item.closed.records.map((record) => String(record.position.condition_id ?? "").toLowerCase()),
    ].filter(Boolean));
    item.possibleMarketCount = possibleMarkets.size;
    return possibleMarkets.size >= minimumResolvedMarkets;
  });

  const tokenIds = new Set();
  const conditionIds = new Set();
  for (const item of settlementLookupWallets) {
    for (const record of item.redeemable.records) {
      tokenIds.add(String(record.position.token_id));
      conditionIds.add(String(record.position.condition_id).toLowerCase());
    }
    for (const record of item.closed.records) {
      tokenIds.add(String(record.position.token_id));
      conditionIds.add(String(record.position.condition_id).toLowerCase());
    }
  }

  const missingTokenIds = [...tokenIds].filter((id) => !sharedTokenFacts.has(id));
  const missingConditionIds = [...conditionIds].filter((id) => !sharedResolutions.has(id));
  // Resolve the two shared datasets independently. Each helper isolates a
  // failed batch by splitting it, retaining every successful partial result.
  const [newTokenFacts, newResolutions] = settlementLookupWallets.length
    ? await Promise.all([
      fetchTokenFacts(client, missingTokenIds, {
        concurrency: 16,
        onProgress: (progress) => onProgress?.({ ...progress, failed: [...failures.values()].reduce((sum, count) => sum + count, 0) }),
      }),
      fetchMarketResolutions(client, missingConditionIds, {
        concurrency: 32,
        onProgress: (progress) => onProgress?.({ ...progress, failed: [...failures.values()].reduce((sum, count) => sum + count, 0) }),
      }),
    ])
    : [new Map(), new Map()];
  for (const [id, fact] of newTokenFacts) sharedTokenFacts.set(id, fact);
  for (const [id, fact] of newResolutions) sharedResolutions.set(id, fact);
  const tokenLookupErrors = newTokenFacts.errors ?? [];
  const resolutionLookupErrors = newResolutions.errors ?? [];
  for (const error of tokenLookupErrors) {
    const key = `shared_token_facts: ${error.message}`;
    failures.set(key, (failures.get(key) ?? 0) + 1);
  }
  for (const error of resolutionLookupErrors) {
    const key = `shared_market_resolutions: ${error.message}`;
    failures.set(key, (failures.get(key) ?? 0) + 1);
  }

  const results = snapshots.map((item) => {
    if (item.error) {
      return {
        wallet: item.candidate.wallet,
        username: item.candidate.username,
        complete: false,
        qualification: { qualified: false, reason: "audit_error" },
        auditStage: item.error.stage,
        error: item.error.message,
      };
    }
    if (item.possibleMarketCount < minimumResolvedMarkets) {
      const summary = {
        wins: 0,
        losses: 0,
        resolvedMarkets: 0,
        winRate: null,
        earlyExitsCounted: 0,
        exclusions: { prefilter_insufficient_possible_markets: 1 },
        integrityPassed: true,
        integrityFailures: [],
        complete: true,
        windowStartSeconds,
      };
      const audit = { wallet: item.candidate.wallet, complete: true, summary };
      return {
        wallet: item.candidate.wallet,
        username: item.candidate.username,
        complete: true,
        qualification: qualifyWalletAudit(audit, { minimumResolvedMarkets, minimumWinRate }),
        summary,
        coverage: "60_DAY_CLOSED_POSITIONS_PLUS_REDEEMABLE_WINS_AND_LOSSES",
        recentBuys: [],
        currentPositions: [],
        comboRows: [],
      };
    }
    const missingToken = [...new Set([
      ...item.redeemable.records.map((record) => String(record.position.token_id)),
      ...item.closed.records.map((record) => String(record.position.token_id)),
    ])].find((id) => !sharedTokenFacts.has(id));
    const missingCondition = [...new Set([
      ...item.redeemable.records.map((record) => String(record.position.condition_id).toLowerCase()),
      ...item.closed.records.map((record) => String(record.position.condition_id).toLowerCase()),
    ])].find((id) => resolutionLookupErrors.some((entry) => entry.conditionId === id));
    if (missingToken || missingCondition) {
      const stage = missingToken ? "shared_token_facts" : "shared_market_resolutions";
      const message = missingToken
        ? (tokenLookupErrors.find((entry) => entry.tokenId === missingToken)?.message ?? "Token resolution fact missing from API response")
        : (resolutionLookupErrors.find((entry) => entry.conditionId === missingCondition)?.message ?? "Market resolution fact missing from API response");
      return {
        wallet: item.candidate.wallet, username: item.candidate.username,
        complete: false, qualification: { qualified: false, reason: "audit_error" },
        auditStage: stage, error: message,
      };
    }
    const summary = summarizeSettledEvidence({
      closedPositions: item.closed.records,
      currentPositions: item.redeemable.records,
      tokenFacts: sharedTokenFacts,
      resolutions: sharedResolutions,
      closedPositionsComplete: item.closed.complete,
      positionsComplete: item.redeemable.complete,
      windowStartSeconds,
    });
    const audit = {
      wallet: item.candidate.wallet,
      complete: true,
      coverage: "60_DAY_CLOSED_POSITIONS_PLUS_REDEEMABLE_WINS_AND_LOSSES",
      closedPositions: item.closed.records.length,
      closedPositionPages: item.closed.pages,
      positionPartitions: item.redeemable.partitions,
      tokenFacts: sharedTokenFacts.size,
      resolutionFacts: sharedResolutions.size,
      summary,
    };
    return {
      wallet: item.candidate.wallet,
      username: item.candidate.username,
      complete: true,
      qualification: qualifyWalletAudit(audit, { minimumResolvedMarkets, minimumWinRate }),
      summary,
      coverage: audit.coverage,
      recentBuys: [],
      currentPositions: [],
      comboRows: [],
    };
  });

  const failed = results.filter((row) => row.complete !== true).length;
  return {
    results,
    complete: results.length === candidates.length,
    allAuditsComplete: failed === 0,
    completed: results.length,
    failed,
    errorCounts: Object.fromEntries(failures),
    errorSamples: samples,
    sharedTokenFacts: sharedTokenFacts.size,
    sharedResolutionFacts: sharedResolutions.size,
    uniqueTokens: tokenIds.size,
    uniqueMarkets: conditionIds.size,
    prefilteredWallets: snapshots.filter((item) => !item.error && item.possibleMarketCount < minimumResolvedMarkets).length,
    settlementLookupWallets: settlementLookupWallets.length,
    tokenFactsCache: sharedTokenFacts,
    resolutionsCache: sharedResolutions,
  };
}

// Re-run the full settlement qualification after the resilient lookup tests passed.
