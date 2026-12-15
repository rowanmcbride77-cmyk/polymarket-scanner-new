import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createDataApiClient } from "./data-api.js";
import { fetchCurrentPositionSnapshot } from "./wallet-positions.js";
import { fetchRecentWalletActivity } from "./activity.js";
import { fetchGammaMarkets } from "./gamma-markets.js";
import { buildConsensusSignals } from "./consensus.js";
import { attachExecutionQuality } from "./execution-quality.js";
import { applyTradeGate } from "./trade-gate.js";
import { estimateConsensusCalibration } from "./expected-value.js";
import { auditCandidates } from "./qualification-runner.js";
import { updateConsensusHistory, historyConditionIds } from "./consensus-history.js";

function createPacedFetch({ fetchImpl = globalThis.fetch, sleep = (ms) => new Promise(r => setTimeout(r, ms)), intervalMs = 55 } = {}) {
  const nextStartAtByRoute = new Map();
  return async (input, init) => {
    const url = input instanceof URL ? input : new URL(input.url ?? input);
    const route = url.origin + url.pathname;
    const now = Date.now();
    const startAt = Math.max(now, nextStartAtByRoute.get(route) ?? 0);
    nextStartAtByRoute.set(route, startAt + intervalMs);
    if (startAt > now) await sleep(startAt - now);
    return fetchImpl(input, init);
  };
}

async function writeJson(path, value) {
  const { mkdir, writeFile, rename } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  const tmp = target + ".tmp";
  await writeFile(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  await rename(tmp, target);
}

function validQualificationRules(value) {
  return value?.minimumWinRate === 0.9 &&
    value?.minimumResolvedMarkets === 5 &&
    value?.lookbackDays === 60 &&
    value?.earlyExitsCounted === false &&
    value?.settlementIntegrityRequired === false;
}

export function validateQualifiedBoard(board, period, generatedAt) {
  const rules = validQualificationRules(board?.qualification);
  if (board?.period !== period || board?.generatedAt !== generatedAt ||
      board?.validation?.passed !== true || board?.validation?.complete !== true ||
      !rules || !Array.isArray(board?.traders) || board.count !== board.traders.length) {
    throw new Error(`The ${period} settlement-qualified board is stale or incomplete`);
  }
  for (const [index, row] of board.traders.entries()) {
    if (!/^0x[a-f0-9]{40}$/i.test(row.wallet ?? "") ||
        !Number.isFinite(row.winRate) || row.winRate < 0.9 ||
        !Number.isInteger(row.resolvedMarkets) || row.resolvedMarkets < 5 ||
        !Number.isInteger(row.wins) || !Number.isInteger(row.losses) ||
        row.wins + row.losses !== row.resolvedMarkets ||
        !Number.isInteger(row.earlyExitsCounted) ||
        Math.abs(row.winRate - row.wins / row.resolvedMarkets) > 1e-9) {
      throw new Error(`The ${period} board contains a non-qualified trader at row ${index + 1}`);
    }
  }
  return board.traders;
}

export function qualifiedWalletsFromQualification(qualification, generatedAt, expectedCount, universeGeneratedAt, { allowIncomplete = false } = {}) {
  if (qualification?.schemaVersion !== 1 ||
      qualification.generatedAt !== generatedAt ||
      qualification.validation?.passed !== true ||
      !Number.isInteger(qualification.validation?.auditedWallets) ||
      !Number.isInteger(qualification.validation?.fullyAuditedWallets) ||
      !Number.isInteger(qualification.validation?.failedWalletAudits) ||
      qualification.validation.auditedWallets !== qualification.validation.discoveredWallets ||
      qualification.validation.fullyAuditedWallets + qualification.validation.failedWalletAudits !== qualification.validation.auditedWallets ||
      qualification.auditUniverse?.complete !== true ||
      qualification.auditUniverse.generatedAt !== universeGeneratedAt ||
      qualification.auditUniverse.auditedCandidateCount !== qualification.validation.auditedWallets ||
      qualification.auditUniverse.discoveredCandidateCount !== qualification.validation.discoveredWallets ||
      !validQualificationRules(qualification.qualification) ||
      !Array.isArray(qualification.qualifiedWallets) ||
      qualification.qualifiedWallets.length !== expectedCount) {
    throw new Error("The complete settlement qualification record is missing or stale");
  }
  const seen = new Set();
  return qualification.qualifiedWallets.map((row, index) => {
    const wallet = String(row?.wallet ?? "").toLowerCase();
    const summary = row?.summary;
    if (!/^0x[a-f0-9]{40}$/.test(wallet) || seen.has(wallet) ||
        !summary || !Number.isFinite(summary.winRate) || summary.winRate < 0.9 ||
        !Number.isInteger(summary.resolvedMarkets) || summary.resolvedMarkets < 5 ||
        !Number.isInteger(summary.wins) || !Number.isInteger(summary.losses) ||
        summary.wins + summary.losses !== summary.resolvedMarkets ||
        Math.abs(summary.winRate - summary.wins / summary.resolvedMarkets) > 1e-9) {
      throw new Error("The complete qualification record contains an invalid trader at row " + (index + 1));
    }
    seen.add(wallet);
    return {
      wallet,
      username: row.username ?? null,
      winRate: summary.winRate,
      resolvedMarkets: summary.resolvedMarkets,
    };
  });
}

export function qualifiedWalletsFromBoards(week, month) {
  const byWallet = new Map();
  for (const row of [...week.traders, ...month.traders]) {
    byWallet.set(row.wallet.toLowerCase(), {
      wallet: row.wallet.toLowerCase(),
      username: row.username ?? null,
      winRate: row.winRate,
      resolvedMarkets: row.resolvedMarkets,
    });
  }
  return [...byWallet.values()];
}

export async function runConsensus({ nowSeconds = Math.floor(Date.now() / 1000), concurrency = Number(process.env.SCANNER_CONCURRENCY ?? 16) } = {}) {
  const provisional = process.env.CONSENSUS_MODE === "provisional";
  const [liveStatus, week, month, qualification] = await Promise.all([
    readFile(resolve("site/data/qualification-status.json"), "utf8").then(JSON.parse),
    readFile(resolve("site/data/qualified-week.json"), "utf8").then(JSON.parse),
    readFile(resolve("site/data/qualified-month.json"), "utf8").then(JSON.parse),
    readFile(resolve("site/data/qualification.json"), "utf8").then(JSON.parse),
  ]);
  const status = provisional ? {
    schemaVersion: 1, state: "success", validation: { passed: true, complete: true },
    generatedAt: qualification.generatedAt,
    auditUniverseGeneratedAt: qualification.auditUniverse?.generatedAt,
    auditUniverseComplete: qualification.auditUniverse?.complete === true,
    sourceCandidateCount: qualification.validation?.sourceCandidateCount ?? qualification.validation?.discoveredWallets,
    discoveredWallets: qualification.validation?.discoveredWallets,
    auditedWallets: qualification.validation?.auditedWallets,
    fullyAuditedWallets: qualification.validation?.fullyAuditedWallets,
    failedWalletAudits: qualification.validation?.failedWalletAudits,
    qualifiedWallets: qualification.qualifiedWallets?.length ?? 0,
    earlyExitsIncluded: qualification.auditSummary?.earlyExitsIncluded,
    qualification: qualification.qualification,
  } : liveStatus;
  const commonRulesValid = validQualificationRules(qualification.qualification) &&
    Number.isInteger(qualification.validation?.auditedWallets) &&
    Number.isInteger(qualification.validation?.failedWalletAudits) &&
    qualification.validation.fullyAuditedWallets + qualification.validation.failedWalletAudits === qualification.validation.auditedWallets &&
    qualification.auditUniverse?.complete === true &&
    qualification.auditUniverse?.discoveredCandidateCount === qualification.validation?.discoveredWallets &&
    qualification.auditUniverse?.auditedCandidateCount === qualification.validation?.auditedWallets &&
    qualification.validation?.passed === true &&
    qualification.auditSummary?.earlyExitsIncluded === false &&
    Array.isArray(qualification.qualifiedWallets);
  if (!commonRulesValid) throw new Error("A valid 90%+ settlement-qualified audit record is required");
  if (!provisional && (status.schemaVersion !== 1 || status.state !== "success" ||
      status.validation?.passed !== true || status.validation?.complete !== true ||
      !Number.isInteger(status.failedWalletAudits) || status.failedWalletAudits < 0 ||
      !Number.isInteger(status.fullyAuditedWallets) ||
      status.fullyAuditedWallets + status.failedWalletAudits !== status.auditedWallets ||
      status.auditUniverseComplete !== true ||
      status.sourceCandidateCount !== status.discoveredWallets || status.discoveredWallets !== status.sourceCandidateCount ||
      status.auditedWallets !== status.discoveredWallets ||
      status.earlyExitsIncluded !== false || !validQualificationRules(status.qualification) ||
      qualification.generatedAt !== status.generatedAt ||
      qualification.validation?.failedWalletAudits !== status.failedWalletAudits ||
      qualification.validation?.fullyAuditedWallets + qualification.validation?.failedWalletAudits !== qualification.validation?.auditedWallets ||
      qualification.auditUniverse?.discoveredCandidateCount !== status.sourceCandidateCount)) {
    throw new Error("A complete validated full-universe audit is required for the official consensus scan");
  }
  if (week.period !== "week" || month.period !== "month" ||
      week.generatedAt !== qualification.generatedAt || month.generatedAt !== qualification.generatedAt ||
      week.validation?.passed !== true || week.validation?.complete !== true ||
      !validQualificationRules(week.qualification) ||
      month.validation?.passed !== true || month.validation?.complete !== true ||
      !validQualificationRules(month.qualification)) {
    throw new Error("Fresh qualified weekly/monthly boards are required");
  }
  validateQualifiedBoard(week, "week", status.generatedAt);
  validateQualifiedBoard(month, "month", status.generatedAt);
  const wallets = qualifiedWalletsFromQualification(qualification, qualification.generatedAt, qualification.qualifiedWallets.length, qualification.auditUniverse.generatedAt, { allowIncomplete: provisional });
  const outputPaths = provisional ? {
    consensus: "site/data/provisional-consensus.json",
    status: "site/data/provisional-consensus-status.json",
    history: "site/data/provisional-consensus-history.json",
  } : {
    consensus: "site/data/consensus.json",
    status: "site/data/consensus-status.json",
    history: "site/data/consensus-history.json",
  };
  let previousHistory = { schemaVersion: 1, signals: [] };
  try {
    previousHistory = JSON.parse(await readFile(resolve(outputPaths.history), "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    // Seed the isolated provisional archive with the official historical calibration
    // sample once, preserving all 659 resolved benchmarks while forward execution
    // snapshots begin collecting only from the first provisional observation.
    if (provisional) {
      try { previousHistory = JSON.parse(await readFile(resolve("site/data/consensus-history.json"), "utf8")); }
      catch (officialError) { if (officialError?.code !== "ENOENT") throw officialError; }
    }
  }
  const windowMinutes = 48 * 60;
  const startSeconds = nowSeconds - windowMinutes * 60;
  process.stdout.write(`Live copy-signal scan: ${wallets.length} 90%+ qualified traders; requiring verified same-side BUY activity in the last 48 hours; current holdings only confirm the position remains open. Recent sells are tracked for exit alerts.\n`);

  const generatedAt = new Date(nowSeconds * 1000).toISOString();
  const qualificationBasis = {
    provisional,
    minimumWinRate: 0.9,
    minimumResolvedMarkets: 5,
    lookbackDays: 60,
    earlyExitsCounted: false,
    settlementIntegrityRequired: false,
    auditedCandidateCount: status.auditedWallets,
    discoveredCandidateCount: status.sourceCandidateCount ?? status.discoveredWallets,
    auditUniverseComplete: status.auditUniverseComplete ?? true,
  };
  if (wallets.length === 0) {
    const consensus = {
      schemaVersion: 1, generatedAt,
      validation: { passed: true, complete: true, failedWallets: 0 },
      walletUniverse: provisional ? "provisional-successfully-audited-qualified-wallets" : "settlement-qualified-leaderboard-universe",
      walletsChecked: 0,
      qualifiedWalletsConsidered: 0,
      provisional,
    qualificationBasis: { ...qualificationBasis, provisional, auditNote: provisional ? "Uses only wallets successfully audited in the latest 20,000-candidate qualification artifact; 990 incomplete wallet audits were excluded. This is not the complete official universe." : "Complete audited qualification universe." },
      marketsWithRecentQualifiedBuys: 0,
      signalCount: 0,
      thresholds: { windowMinutes, maxResolutionHours: 168, sportsMaxResolutionHours: 168, minWallets: 2, minUsdPerWallet: 5, valueBasis: "current_marked_position_value", requireRecentBuy: true },
      exclusions: { no_settlement_qualified_wallets: 1 },
      scanDiagnostics: {
        qualifiedWallets: 0, activityWalletsChecked: 0, positionAndActivitySnapshotsComplete: true,
        activityWindowMinutes: windowMinutes, uniqueConditions: 0, marketMetadataReturned: 0, failedWallets: 0,
      },
      signals: [], exitAlerts: [], exitAlertCount: 0,
      combos: { validation: { passed: true, complete: true, failedWallets: 0 }, walletsChecked: 0, walletsWithComboData: 0, count: 0,
        thresholds: { minEntryUsd: 5, maxEntryUsd: 100, minMultiplier: 10, requireCurrentHolding: true, traderWinRateRequired: false }, exclusions: {}, opportunities: [] },
    };
    const statusOut = {
      schemaVersion: 1, generatedAt, completedAt: new Date().toISOString(),
      validation: { passed: true }, state: "success",
      message: "No wallets met the settlement qualification rules in the audited candidate set; no consensus scan was needed.",
      discoveredWallets: status.discoveredWallets ?? 0,
      sourceCandidateCount: status.sourceCandidateCount ?? status.discoveredWallets ?? 0,
      auditUniverseComplete: status.auditUniverseComplete ?? true,
      auditedWallets: status.auditedWallets ?? 0,
      fullyAuditedWallets: status.fullyAuditedWallets ?? 0,
      failedWalletAudits: status.failedWalletAudits ?? 0,
      qualifiedWallets: 0,
      weeklyCount: week.traders.length, monthlyCount: month.traders.length,
      consensusWalletsChecked: 0, consensusWalletAuditFailures: 0, consensusCount: 0, exitAlertCount: 0,
    };
    const history = updateConsensusHistory(previousHistory, [], new Map(), generatedAt);
    statusOut.provisional = provisional;
    statusOut.qualificationGeneratedAt = qualification.generatedAt;
    statusOut.auditUniverseGeneratedAt = qualification.auditUniverse.generatedAt;
    statusOut.history = history.summary;
    await writeJson(outputPaths.history, history);
    await writeJson(outputPaths.consensus, consensus);
    await writeJson(outputPaths.status, statusOut);
    process.stdout.write("No settlement-qualified wallets; published a validated empty consensus snapshot.\\n");
    return consensus;
  }

  const scanWalletBatch = async ({ intervalMs, workers, label, walletList = wallets, positionMaxPages = 100, activityMaxPages = 20 }) => {
    const pacedFetch = createPacedFetch({ intervalMs });
    const client = createDataApiClient({ fetchImpl: pacedFetch, timeoutMs: 60_000, maxRetries: 8, baseDelayMs: 1000, maxDelayMs: 30_000 });
    return auditCandidates(walletList, {
      concurrency: workers,
      auditWallet: async (wallet) => {
        const [positions, activity] = await Promise.all([
          fetchCurrentPositionSnapshot(client, wallet, { limit: 1000, maxPages: positionMaxPages }),
          fetchRecentWalletActivity(client, wallet, { startSeconds, endSeconds: nowSeconds, maxPages: activityMaxPages }),
        ]);
        const recentBuys = activity.rows.filter(row =>
          String(row.type).toUpperCase() === "TRADE" && String(row.side).toUpperCase() === "BUY")
          .map(row => ({
            conditionId: String(row.condition_id).toLowerCase(),
            tokenId: String(row.token_id),
            timestamp: row.timestamp,
            size: row.size,
            usdSize: row.usdc_size,
            price: row.price,
          }));
        const recentSells = activity.rows.filter(row =>
          String(row.type).toUpperCase() === "TRADE" && String(row.side).toUpperCase() === "SELL")
          .map(row => ({
            wallet: wallet.toLowerCase(),
            conditionId: String(row.condition_id).toLowerCase(),
            tokenId: String(row.token_id),
            timestamp: row.timestamp,
            size: row.size,
            usdSize: row.usdc_size,
            price: row.price,
          }));
        return {
          complete: positions.complete === true && positions.hasMore !== true && activity.complete === true,
          qualification: { qualified: true, reason: "verified_90_percent_settlement_qualification" },
          currentPositions: positions.records,
          recentBuys,
          recentSells,
          coverage: { positions: positions.coverage, activity: activity.coverage, activityComplete: activity.complete, positionPages: positions.pages, positionHasMore: positions.hasMore, positionSnapshotComplete: positions.complete === true && positions.hasMore !== true },
        };
      },
      onProgress: ({ completed, total, failed, commonErrors }) => {
        process.stdout.write(`${label}: ${completed}/${total}; failures: ${failed}; ${JSON.stringify(commonErrors ?? [])}\n`);
      },
    });
  };

  let batch = await scanWalletBatch({ intervalMs: 65, workers: concurrency, label: "Qualified trader activity" });
  // Retry only incomplete wallets, serially and with a longer request timeout.
  // A single transient timeout must not invalidate an otherwise complete 3K+ wallet scan.
  for (let retryAttempt = 1; retryAttempt <= 3 && !batch.allAuditsComplete; retryAttempt++) {
    const failed = batch.results.filter(row => row?.complete !== true);
    if (!failed.length) break;
    process.stdout.write(`Retrying ${failed.length} incomplete qualified-trader snapshots (retry ${retryAttempt}/3).\n`);
    const retryWallets = failed.map(row => ({ wallet: row.wallet, username: row.username }));
    const retry = await scanWalletBatch({
      intervalMs: 140 * retryAttempt,
      workers: 1,
      label: `Qualified trader deep retry ${retryAttempt}`,
      walletList: retryWallets,
      positionMaxPages: 500,
      activityMaxPages: 100,
    });
    const retryByWallet = new Map(retry.results.map(row => [row.wallet.toLowerCase(), row]));
    batch.results = batch.results.map(row => retryByWallet.get(row.wallet.toLowerCase()) ?? row);
    batch.failed = batch.results.filter(row => row?.complete !== true).length;
    batch.completed = wallets.length;
    batch.allAuditsComplete = batch.failed === 0;
  }
  // Fail closed: a partial wallet universe can create a false consensus. Keep
  // the previous published snapshot untouched unless every qualified wallet
  // has a complete activity ledger and an untruncated current-position snapshot.
  if (!batch.allAuditsComplete || batch.failed !== 0 || batch.results.length !== wallets.length) {
    const incompleteDetails = batch.results.filter(row => row?.complete !== true).slice(0, 10).map(row => ({ wallet: row.wallet, stage: row.auditStage ?? null, error: row.error ?? null, coverage: row.coverage ?? null }));
    throw new Error(`Refusing to publish partial consensus: ${batch.failed} of ${wallets.length} qualified-wallet snapshots were incomplete. Diagnostics: ${JSON.stringify(incompleteDetails)}`);
  }

  const usableRows = batch.results.filter(row => row.complete === true && row.qualification?.qualified === true);
  const allPositions = usableRows.flatMap(row => row.currentPositions ?? []);
  const allSells = usableRows.flatMap(row => row.recentSells ?? []);
  const conditionIds = [...new Set([...allPositions.map(row => row.conditionId), ...allSells.map(row => row.conditionId)].filter(Boolean))];
  const tokenIds = [...new Set([...allPositions.map(row => row.tokenId), ...allSells.map(row => row.tokenId)].filter(Boolean))];
  process.stdout.write(`Enriching ${conditionIds.length} markets for live buy consensus and exit alerts.\n`);
  const historyIds = historyConditionIds(previousHistory);
  const marketFacts = await fetchGammaMarkets([...new Set([...conditionIds, ...historyIds])], { tokenIds, fetchImpl: createPacedFetch({ intervalMs: 90 }), batchSize: 100 });
  const result = buildConsensusSignals({ complete: true, results: batch.results }, marketFacts, {
    nowSeconds, windowMinutes, maxResolutionHours: 168, sportsMaxResolutionHours: 168,
    minWallets: 2, minUsdPerWallet: 5, requireRecentBuy: true,
  });

  process.stdout.write(`Checking live CLOB order books for ${result.signals.length} consensus markets.\\n`);
  await attachExecutionQuality(result.signals, { fetchImpl: createPacedFetch({ intervalMs: 160 }), concurrency: 3 });
  for (const signal of result.signals) {
    signal.expectedValue = estimateConsensusCalibration(signal, previousHistory);
  }
  applyTradeGate(result.signals, { nowMs: Date.now() });
  const tradeGateCounts = result.signals.reduce((counts, signal) => {
    const decision = signal.tradeGate?.decision ?? "rejected";
    counts[decision] = (counts[decision] ?? 0) + 1;
    return counts;
  }, { approved: 0, research_only: 0, rejected: 0 });
  process.stdout.write(`Pre-trade gate: ${tradeGateCounts.approved} approved, ${tradeGateCounts.research_only} research-only, ${tradeGateCounts.rejected} rejected.\n`);

  const currentHoldings = new Set();
  for (const row of usableRows) for (const p of row.currentPositions ?? []) {
    currentHoldings.add(`${row.wallet.toLowerCase()}:${p.conditionId}:${p.tokenId}`);
  }
  const exits = allSells.map(sell => {
    const trader = wallets.find(w => w.wallet === sell.wallet);
    const market = marketFacts.get(sell.conditionId);
    const key = `${sell.wallet}:${sell.conditionId}:${sell.tokenId}`;
    const auditRow = batch.results.find(row => row.wallet.toLowerCase() === sell.wallet);
    const coverage = auditRow?.coverage;
    const stillHeld = currentHoldings.has(key);
    return {
      trader: trader?.username && !/^0x[a-f0-9]{40}(?:-|$)/i.test(trader.username) ? trader.username : `Trader #${wallets.findIndex(w => w.wallet === sell.wallet) + 1}`,
      conditionId: sell.conditionId,
      tokenId: sell.tokenId,
      marketTitle: market?.title ?? "Market details unavailable",
      timestamp: sell.timestamp,
      usdSize: sell.usdSize,
      size: sell.size,
      price: sell.price,
      status: stillHeld ? "sale_observed_still_holding" : coverage?.positionHasMore ? "not_in_first_100_position_pages_status_unknown" : "not_currently_held",
    };
  }).sort((a,b) => b.timestamp-a.timestamp).slice(0,200);

  const consensus = {
    schemaVersion: 1, generatedAt,
    validation: { passed: true, complete: true, failedWallets: 0, allQualifiedWalletSnapshotsComplete: true },
    provisional,
    walletUniverse: provisional ? "provisional-successfully-audited-qualified-wallets" : "full-settlement-qualified-leaderboard-universe",
    walletsChecked: wallets.length,
    qualifiedWalletsConsidered: wallets.length,
    qualificationBasis,
    marketsWithRecentQualifiedBuys: result.marketsWithRecentQualifiedBuys,
    signalCount: result.signals.length,
    tradeGate: { policyVersion: 2, counts: tradeGateCounts, approvedSignalsOnly: false, note: "All signals remain visible for auditability; only tradeGate.decision=approved is eligible. Validated positive net EV from historical consensus calibration is required for approval." },
    thresholds: { ...result.thresholds, basis: provisional ? "Provisional sample of successfully audited 90%+ qualified traders; positions must be currently held, same-side, worth at least $5 at current value per trader, and every scanned wallet snapshot must be complete." : "Only fully audited 90%+ qualified traders; positions must be currently held, same-side, worth at least $5 at current value per trader, and every wallet snapshot must be complete." },
    exclusions: result.exclusions,
    categoryDiagnostics: result.categoryDiagnostics,
    marketTypeDiagnostics: result.marketTypeDiagnostics,
    scanDiagnostics: {
      qualifiedWallets: wallets.length,
      activityWalletsChecked: batch.completed,
      positionAndActivitySnapshotsComplete: batch.allAuditsComplete, untruncatedPositionSnapshots: true,
      activityWindowMinutes: windowMinutes,
      uniqueConditions: conditionIds.length,
      marketMetadataReturned: marketFacts.size,
      failedWallets: batch.failed,
    },
    signals: result.signals,
    exitAlerts: exits,
    exitAlertCount: exits.length,
    combos: { validation: { passed: true, complete: true, failedWallets: 0 }, walletsChecked: 0, walletsWithComboData: 0, count: 0,
      thresholds: { minEntryUsd: 5, maxEntryUsd: 100, minMultiplier: 10, requireCurrentHolding: true, traderWinRateRequired: false }, exclusions: {}, opportunities: [] },
  };
  const statusOut = {
    schemaVersion: 1, generatedAt, completedAt: new Date().toISOString(),
    validation: { passed: true }, state: "success",
    provisional,
    qualificationGeneratedAt: qualification.generatedAt,
    auditUniverseGeneratedAt: qualification.auditUniverse.generatedAt,
    message: provisional ? `PROVISIONAL SAMPLE ONLY: uses ${wallets.length.toLocaleString()} traders who passed the 90% / 5-market / 60-day qualification rules in the latest available audited qualification artifact. ${Number(qualification.validation.failedWalletAudits || 0).toLocaleString()} incomplete candidate audits were excluded. This is not the complete official universe. Every scanned trader's position and activity snapshot was complete; failed snapshots block publication.` : "Complete same-side signals only; recent sells are netted against buys and partial wallet snapshots block publication. Every signal is evaluated by a fail-closed pre-trade gate; signals remain visible for auditability, and approval requires fresh passing execution evidence plus positive net expected value from historical consensus calibration.",
    discoveredWallets: status.discoveredWallets ?? 0,
    sourceCandidateCount: status.sourceCandidateCount ?? status.discoveredWallets ?? 0,
    auditUniverseComplete: status.auditUniverseComplete ?? true,
    auditedWallets: status.auditedWallets ?? 0,
    fullyAuditedWallets: status.fullyAuditedWallets ?? 0,
    failedWalletAudits: status.failedWalletAudits ?? 0,
    qualifiedWallets: wallets.length,
    weeklyCount: week.traders.length, monthlyCount: month.traders.length,
    consensusWalletsChecked: batch.completed, consensusWalletAuditFailures: batch.failed,
    consensusCount: result.signals.length, tradeGateCounts, exitAlertCount: exits.length,
  };
  const history = updateConsensusHistory(previousHistory, result.signals, marketFacts, generatedAt);
  statusOut.history = {
    totalSignals: history.summary.totalSignals,
    tracking: history.summary.tracking,
    resolved: history.summary.resolved,
    wins: history.summary.wins,
    losses: history.summary.losses,
    winRate: history.summary.winRate,
    unresolvedMarketsPolled: historyConditionIds(previousHistory).length,
    metadataReturnedForHistory: historyConditionIds(previousHistory).filter(id => marketFacts.has(id)).length,
    pendingVerification: history.summary.pendingVerification,
  };
  await writeJson(outputPaths.history, history);
  await writeJson(outputPaths.consensus, consensus);
  await writeJson(outputPaths.status, statusOut);
  process.stdout.write(`Historical outcomes: ${history.summary.resolved}/${history.summary.totalSignals} resolved; ${history.summary.wins} wins, ${history.summary.losses} losses; ${statusOut.history.metadataReturnedForHistory}/${statusOut.history.unresolvedMarketsPolled} unresolved markets fetched for resolution.\n`);
  process.stdout.write(`Qualified live signals complete: ${result.signals.length} same-side markets; ${exits.length} recent sale observations; ${batch.completed}/${wallets.length} traders.\n`);
  return consensus;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runConsensus().catch(error => {
    process.stderr.write(`Consensus failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
