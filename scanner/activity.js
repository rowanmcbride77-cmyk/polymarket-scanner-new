import { createDataApiClient } from "./data-api.js";

const WALLET_RE = /^0x[a-fA-F0-9]{40}$/;
const NON_POSITION_TYPES = new Set([
  "REWARD", "YIELD", "MAKER_REBATE", "TAKER_REBATE",
  "REFERRAL_REWARD", "DEPOSIT", "WITHDRAWAL", "TIP",
]);

function firstDefined(row, ...keys) {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null) return row[key];
  }
  return undefined;
}

function finiteNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Polymarket's public Data API uses camelCase fields (proxyWallet,
 * conditionId, asset, usdcSize, transactionHash). Keep accepting the
 * snake_case form used by older snapshots and normalize both to one shape.
 */
export function normalizeActivityRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const timestamp = finiteNumber(firstDefined(row, "timestamp", "created_at", "createdAt"));
  const rawSize = finiteNumber(firstDefined(row, "size", "amount", "shares"));
  const rawUsdcSize = finiteNumber(firstDefined(row, "usdc_size", "usdcSize", "usdc_amount", "usdcAmount"));
  const rawPrice = finiteNumber(firstDefined(row, "price", "fill_price", "fillPrice"));
  const size = rawSize ?? (rawUsdcSize !== null && rawPrice !== null && rawPrice > 0 ? rawUsdcSize / rawPrice : null);
  const price = rawPrice ?? (rawSize !== null && rawUsdcSize !== null && rawSize > 0 ? rawUsdcSize / rawSize : null);
  const usdcSize = rawUsdcSize ?? (size !== null && price !== null ? size * price : null);
  const proxyWallet = firstDefined(row, "proxy_wallet", "proxyWallet", "wallet");
  const conditionId = firstDefined(row, "condition_id", "conditionId", "condition");
  const tokenId = firstDefined(row, "token_id", "tokenId", "asset");
  const transactionHash = firstDefined(row, "transaction_hash", "transactionHash", "transaction_hash_id");
  const side = firstDefined(row, "side");
  const type = firstDefined(row, "type");
  return {
    ...row,
    proxy_wallet: typeof proxyWallet === "string" ? proxyWallet : "",
    timestamp,
    type: typeof type === "string" ? type.toUpperCase() : "",
    condition_id: typeof conditionId === "string" ? conditionId : "",
    token_id: tokenId === undefined ? "" : String(tokenId),
    transaction_hash: typeof transactionHash === "string" ? transactionHash : "",
    side: typeof side === "string" ? side.toUpperCase() : "",
    size,
    usdc_size: usdcSize,
    price,
  };
}

function validActivityRow(row, wallet) {
  const normalized = normalizeActivityRow(row);
  if (!normalized ||
      normalized.proxy_wallet.toLowerCase() !== wallet.toLowerCase() ||
      !Number.isInteger(normalized.timestamp) || normalized.timestamp <= 0 ||
      !normalized.type) return false;

  if (NON_POSITION_TYPES.has(normalized.type)) return true;
  if (["TRADE", "SPLIT", "MERGE", "REDEEM"].includes(normalized.type)) {
    if (!normalized.condition_id) return false;
    // MERGE activity rows can legitimately omit an individual asset/token ID:
    // the merge combines both outcomes and is not a directional trade.
    if (normalized.type !== "MERGE" && !/^\d+$/.test(normalized.token_id)) return false;
  }
  if (normalized.type === "TRADE") {
    return ["BUY", "SELL"].includes(normalized.side) &&
      normalized.size !== null && normalized.size > 0 &&
      normalized.usdc_size !== null && normalized.usdc_size >= 0 &&
      normalized.price !== null && normalized.price >= 0;
  }
  return true;
}

function normalizeAndValidateRows(rows, wallet, message) {
  const malformed = rows.filter((row) => !validActivityRow(row, wallet));
  if (malformed.length) {
    const sample = malformed[0] ?? {};
    const error = new Error(message + " (sample shape: " + Object.keys(sample).sort().join(",") +
      "; type=" + String(sample.type ?? "") +
      "; timestampType=" + typeof sample.timestamp +
      "; proxyWalletPresent=" + Boolean(firstDefined(sample, "proxy_wallet", "proxyWallet", "wallet")) +
      "; conditionIdPresent=" + Boolean(firstDefined(sample, "condition_id", "conditionId", "condition")) +
      "; tokenIdPresent=" + Boolean(firstDefined(sample, "token_id", "tokenId", "asset")) +
      "; side=" + String(sample.side ?? "") +
      "; sizeType=" + typeof firstDefined(sample, "size", "amount", "shares") +
      "; usdcSizeType=" + typeof firstDefined(sample, "usdc_size", "usdcSize", "usdc_amount", "usdcAmount") +
      "; priceType=" + typeof sample.price + ")");
    error.malformedRows = malformed.length;
    error.complete = false;
    throw error;
  }
  return rows.map(normalizeActivityRow);
}

/**
 * Complete wallet activity is the source ledger for reconstructing inventory.
 * start=1 is essential: omitted/zero start is only a rolling three-year window.
 * Ascending order makes replay deterministic; cursor and filters are preserved.
 */
export async function fetchCompleteWalletActivity(client, wallet, {
  limit = 1000,
  maxPages = 10000,
  onPage,
} = {}) {
  if (!WALLET_RE.test(wallet ?? "")) throw new TypeError("A valid proxy wallet address is required");
  const result = await client.collectPages("/v2/activity", {
    user: wallet,
    start: 1,
    sort_direction: "ASC",
    limit,
  }, { maxPages, onPage });

  const rows = normalizeAndValidateRows(result.rows, wallet, "Wallet activity contains malformed rows; refusing incomplete ledger");
  const seen = new Set();
  const deduplicated = [];
  for (const row of rows) {
    const eventId = row.id ?? row.activity_id ?? row.activityId ?? row.event_id ?? row.eventId ?? null;
    if (eventId !== null) {
      const key = String(eventId);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    deduplicated.push(row);
  }
  deduplicated.sort((a, b) => a.timestamp - b.timestamp);
  return {
    wallet: wallet.toLowerCase(),
    rows: deduplicated,
    pages: result.pages,
    complete: result.complete,
    malformedRows: 0,
    deduplicatedRows: rows.length - deduplicated.length,
    coverage: "FULL_AVAILABLE_ACTIVITY_START_1",
  };
}

export function createActivityService(client = createDataApiClient()) {
  return {
    fetchCompleteWalletActivity: (wallet, options) =>
      fetchCompleteWalletActivity(client, wallet, options),
  };
}

export async function fetchRecentWalletActivity(client, wallet, {
  startSeconds,
  endSeconds = Math.floor(Date.now() / 1000),
  type,
  limit = 1000,
  maxPages = 100,
} = {}) {
  if (!WALLET_RE.test(wallet ?? "")) throw new TypeError("A valid proxy wallet address is required");
  if (!Number.isInteger(startSeconds) || !Number.isInteger(endSeconds) || startSeconds > endSeconds) {
    throw new TypeError("A valid recent activity time window is required");
  }
  const result = await client.collectPages("/v2/activity", {
    user: wallet,
    start: startSeconds,
    end: endSeconds,
    ...(type ? { type } : {}),
    sort_direction: "DESC",
    limit,
  }, { maxPages });
  // Consensus uses only directional trades. MERGE/SPLIT/REDEEM rows are not buys or sells and\n  // may omit token IDs or sides; ignore them instead of failing a valid trade snapshot.\n  const tradeRows = result.rows.filter(row =>\n    String(firstDefined(row ?? {}, "type") ?? "").toUpperCase() === "TRADE");\n  const rows = normalizeAndValidateRows(tradeRows, wallet, "Recent wallet activity contains malformed trade rows");
  return {
    wallet: wallet.toLowerCase(),
    rows,
    pages: result.pages,
    complete: result.complete,
    coverage: "RECENT_ACTIVITY_WINDOW",
    startSeconds,
    endSeconds,
  };
}
