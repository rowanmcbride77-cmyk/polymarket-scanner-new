import { createDataApiClient } from "./data-api.js";
import { fetchTokenFacts } from "./tokens.js";
import { summarizeSettledPositions } from "./settlement.js";

const WALLET_RE = /^0x[a-fA-F0-9]{40}$/;

export async function fetchRedeemablePositionSnapshot(client, wallet, {
  limit = 1000,
  maxPages = Number(process.env.SCANNER_POSITION_MAX_PAGES ?? 10),
  includeTokenFacts = true,
  onPage,
} = {}) {
  if (!WALLET_RE.test(wallet ?? "")) throw new TypeError("A valid proxy wallet address is required");
  // Do not walk the wallet's entire OPEN book: that includes every live
  // position, most of which cannot affect settled win-rate qualification.
  // The v2 API exposes the settled winner and settled-loser cohorts directly.
  // Query both cohorts so losses are not silently omitted.
  const statusFilters = ["REDEEMABLE", "REDEEMABLE_LOST"];
  const results = await Promise.all(statusFilters.map(async (status) => ({
    sourceStatusFilter: status,
    result: await client.collectPages("/v2/positions", {
      user: wallet,
      status,
      limit,
      include_archived: true,
      sort_by: "TIMESTAMP",
      sort_direction: "DESC",
    }, { maxPages, onPage: (progress) => onPage?.({ ...progress, sourceStatusFilter: status }) }),
  })));
  const rows = results.flatMap(({ sourceStatusFilter, result }) =>
    result.rows.map((position) => ({ position, sourceStatusFilter })));
  const malformed = rows.filter(({ position: row }) =>
    !row || typeof row !== "object" ||
    String(row.proxy_wallet ?? "").toLowerCase() !== wallet.toLowerCase() ||
    typeof row.condition_id !== "string" || !row.condition_id ||
    typeof row.token_id !== "string" || !/^\\d+$/.test(row.token_id) ||
    !Number.isFinite(row.current_size) || row.current_size <= 0 ||
    !Number.isInteger(row.first_entry_at) || row.first_entry_at < 0);
  if (malformed.length) {
    const error = new Error("Redeemable position snapshot contains malformed rows");
    error.malformedRows = malformed.length;
    error.complete = false;
    throw error;
  }
  const uniqueRows = [...new Map(rows.map((entry) => [
    `${String(entry.position.condition_id).toLowerCase()}:${entry.position.token_id}`, entry,
  ])).values()];
  const tokenFacts = includeTokenFacts
    ? await fetchTokenFacts(client, uniqueRows.map(({ position }) => position.token_id))
    : new Map();
  const records = uniqueRows.map(({ position, sourceStatusFilter }) => ({
    position,
    sourceStatusFilter,
    tokenFact: tokenFacts.get(String(position.token_id)) ?? null,
  }));
  return {
    wallet: wallet.toLowerCase(),
    records,
    partitions: results.map(({ sourceStatusFilter, result }) => ({
      sourceStatusFilter,
      pages: result.pages,
      count: result.rows.length,
      complete: result.complete,
    })),
    complete: results.every(({ result }) => result.complete),
    coverage: "CURRENT_REDEEMABLE_WIN_AND_LOSS_POSITIONS",
  };
}

/**
 * This is a snapshot diagnostic, not the historical 30-day win-rate metric.
 * Redeemed positions are no longer in this current-position view; the scanner
 * must not use this result alone to qualify a trader.
 */
export async function auditCurrentRedeemableSnapshot(client, wallet, options = {}) {
  const snapshot = await fetchRedeemablePositionSnapshot(client, wallet, options);
  const summary = summarizeSettledPositions(snapshot.records, {
    historyComplete: snapshot.complete,
  });
  return { ...snapshot, summary, qualificationEligible: false };
}

export function createWalletPositionService(client = createDataApiClient()) {
  return {
    fetchRedeemablePositionSnapshot: (wallet, options) =>
      fetchRedeemablePositionSnapshot(client, wallet, options),
    auditCurrentRedeemableSnapshot: (wallet, options) =>
      auditCurrentRedeemableSnapshot(client, wallet, options),
  };
}

export async function fetchClosedPositionSnapshot(client, wallet, {
  startSeconds,
  endSeconds = Math.floor(Date.now() / 1000),
  limit = 1000,
  maxPages = Number(process.env.SCANNER_POSITION_MAX_PAGES ?? 10),
  onPage,
} = {}) {
  if (!WALLET_RE.test(wallet ?? "")) throw new TypeError("A valid proxy wallet address is required");
  if (!Number.isInteger(startSeconds) || !Number.isInteger(endSeconds) || startSeconds > endSeconds) {
    throw new TypeError("A valid closed-position time window is required");
  }
  const result = await client.collectPages("/v2/positions", {
    user: wallet,
    status: "CLOSED",
    start: startSeconds,
    end: endSeconds,
    limit,
    sort_by: "TIMESTAMP",
    sort_direction: "DESC",
  }, { maxPages, onPage });
  const malformed = result.rows.filter((row) =>
    !row || typeof row !== "object" ||
    String(row.proxy_wallet ?? "").toLowerCase() !== wallet.toLowerCase() ||
    row.status !== "CLOSED" ||
    typeof row.condition_id !== "string" || !row.condition_id ||
    typeof row.token_id !== "string" || !/^\d+$/.test(row.token_id) ||
    !Number.isInteger(row.first_entry_at) || row.first_entry_at < 0 ||
    !Number.isInteger(row.last_event_at) || row.last_event_at <= 0);
  if (malformed.length) {
    const error = new Error("Closed position snapshot contains malformed rows");
    error.malformedRows = malformed.length;
    error.complete = false;
    throw error;
  }
  return {
    wallet: wallet.toLowerCase(),
    records: result.rows.map((position) => ({ position })),
    pages: result.pages,
    complete: result.complete,
    coverage: "CLOSED_POSITIONS_LAST_EVENT_WINDOW",
    startSeconds,
    endSeconds,
  };
}

export async function fetchCurrentPositionSnapshot(client, wallet, {
  limit = 1000,
  maxPages = 100,
} = {}) {
  if (!WALLET_RE.test(wallet ?? "")) throw new TypeError("A valid proxy wallet address is required");
  const result = await client.collectPages("/v2/positions", {
    user: wallet,
    status: "OPEN",
    limit,
    filter_type: "TOKENS",
    filter_amount: 0.000001,
    include_archived: true,
    sort_by: "TIMESTAMP",
    sort_direction: "DESC",
  }, { maxPages, allowTruncated: true });
  const malformed = result.rows.filter((row) =>
    !row || typeof row !== "object" ||
    String(row.proxy_wallet ?? "").toLowerCase() !== wallet.toLowerCase() ||
    typeof row.condition_id !== "string" || !row.condition_id ||
    typeof row.token_id !== "string" || !/^\d+$/.test(row.token_id) ||
    !Number.isFinite(row.current_size) || row.current_size < 0);
  if (malformed.length) {
    const error = new Error("Current position snapshot contains malformed rows");
    error.malformedRows = malformed.length;
    error.complete = false;
    throw error;
  }
  return {
    wallet: wallet.toLowerCase(),
    records: result.rows
      .filter((row) => {
        const size = Number(row.current_size ?? row.currentSize ?? row.size);
        const status = String(row.status ?? "").toUpperCase();
        return Number.isFinite(size) && size > 0 &&
          (!status || status === "OPEN" || status === "ACTIVE") &&
          row.closed !== true && row.redeemable !== true && row.mergeable !== true;
      })
      .map((position) => {
        const size = Number(position.current_size ?? position.currentSize ?? position.size);
        const avgPrice = Number(position.avg_price ?? position.avgPrice ?? position.average_price ?? position.averagePrice);
        const currentPrice = Number(position.cur_price ?? position.current_price ?? position.currentPrice ?? position.outcome_price);
        const rawValue = Number(position.current_value ?? position.currentValue);
        const rawEntry = Number(position.entry_cost_usdc ?? position.total_cost_usdc ?? position.initial_value ?? position.initialValue);
        return {
          conditionId: String(position.condition_id ?? position.conditionId ?? "").toLowerCase(),
          tokenId: String(position.asset ?? position.token_id ?? position.tokenId ?? ""),
          currentSize: size,
          currentValue: Number.isFinite(rawValue) ? rawValue : Number.isFinite(currentPrice) ? currentPrice * size : null,
          initialValue: Number.isFinite(rawEntry) ? rawEntry : Number.isFinite(avgPrice) ? avgPrice * size : null,
          avgPrice: Number.isFinite(avgPrice) ? avgPrice : null,
          currentPrice: Number.isFinite(currentPrice) ? currentPrice : null,
          outcome: position.outcome ?? position.outcome_name ?? null,
          title: position.title ?? position.question ?? null,
          lastEventAt: Number.isInteger(position.last_event_at ?? position.lastEventAt) ? (position.last_event_at ?? position.lastEventAt) : null,
          status: position.status ?? null,
          closed: position.closed === true,
          redeemable: position.redeemable === true,
          mergeable: position.mergeable === true,
        };
      }).filter(position => position.conditionId && position.tokenId && position.outcome),
    pages: result.pages,
    // A deliberate per-wallet page cap is the same bounded discovery model
    // used by the previous scanner. Hitting that cap does not make fetched
    // rows incomplete; record hasMore separately for diagnostics.
    complete: result.complete === true,
    hasMore: result.hasMore === true || result.complete !== true,
  };
}
