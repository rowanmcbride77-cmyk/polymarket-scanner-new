const DEFAULTS = { targetUsd: 100, maxSpreadPct: 3, maxBuySlippagePct: 1.5, maxSellSlippagePct: 1.5, minAskDepthUsd: 100, minBidDepthUsd: 100 };

function levels(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map(row => ({ price: Number(row?.price), size: Number(row?.size) }))
    .filter(row => Number.isFinite(row.price) && row.price > 0 && row.price <= 1 &&
      Number.isFinite(row.size) && row.size > 0);
}

function buyForUsd(asks, targetUsd) {
  let remaining = targetUsd, shares = 0, spent = 0;
  for (const level of [...asks].sort((a,b) => a.price-b.price)) {
    const availableUsd = level.price * level.size;
    const takeUsd = Math.min(remaining, availableUsd);
    shares += takeUsd / level.price;
    spent += takeUsd;
    remaining -= takeUsd;
    if (remaining <= 1e-8) break;
  }
  return { complete: remaining <= 1e-8, filledUsd: spent, shares, vwap: shares ? spent/shares : null };
}

function sellForShares(bids, targetShares) {
  let remainingShares = targetShares, proceeds = 0, shares = 0;
  for (const level of [...bids].sort((a,b) => b.price-a.price)) {
    const take = Math.min(remainingShares, level.size);
    proceeds += take * level.price;
    shares += take;
    remainingShares -= take;
    if (remainingShares <= 1e-8) break;
  }
  return { complete: remainingShares <= 1e-8, filledShares: shares, proceeds, vwap: shares ? proceeds/shares : null };
}

export function analyzeOrderBook(book, { targetUsd = DEFAULTS.targetUsd, maxSpreadPct = DEFAULTS.maxSpreadPct,
  maxBuySlippagePct = DEFAULTS.maxBuySlippagePct, maxSellSlippagePct = DEFAULTS.maxSellSlippagePct, feeRateBps = null,
  minAskDepthUsd = DEFAULTS.minAskDepthUsd, minBidDepthUsd = DEFAULTS.minBidDepthUsd,
  observedAt = new Date().toISOString() } = {}) {
  const bids = levels(book?.bids), asks = levels(book?.asks);
  const bookDiagnostics = {
    rawBidLevelCount: Array.isArray(book?.bids) ? book.bids.length : 0,
    rawAskLevelCount: Array.isArray(book?.asks) ? book.asks.length : 0,
    validBidLevelCount: bids.length,
    validAskLevelCount: asks.length,
  };
  if (!bids.length || !asks.length || !Number.isFinite(targetUsd) || targetUsd <= 0) {
    const reason = !bids.length && !asks.length
      ? "CLOB returned an empty order book: no bids or asks"
      : !bids.length
        ? "CLOB returned no valid bids; exit liquidity cannot be verified"
        : !asks.length
          ? "CLOB returned no valid asks; entry liquidity cannot be verified"
          : "Invalid execution target";
    return { modelVersion: 3, status: "unavailable", reason, observedAt, bookDiagnostics,
      targetUsd, bestBid: null, bestAsk: null, spreadPct: null, askDepthUsd: 0, bidDepthUsd: 0,
      buy: { complete: false, filledUsd: 0, vwap: null, slippagePct: null },
      sell: { complete: false, proceeds: 0, vwap: null, slippagePct: null } };
  }
  const bestBid = Math.max(...bids.map(x=>x.price));
  const bestAsk = Math.min(...asks.map(x=>x.price));
  const mid = (bestBid + bestAsk) / 2;
  if (bestAsk <= bestBid) {
    return { modelVersion: 3, status: "unavailable", reason: "Crossed or locked order book; execution estimate withheld", observedAt, bookDiagnostics,
      targetUsd, bestBid, bestAsk, spreadPct: null, askDepthUsd: 0,
      buy: { complete: false, filledUsd: 0, vwap: null, slippagePct: null },
      sell: { complete: false, proceeds: 0, vwap: null, slippagePct: null } };
  }
  const spreadPct = mid > 0 ? ((bestAsk-bestBid)/mid)*100 : null;
  const askDepthUsd = asks.reduce((sum,x)=>sum+x.price*x.size,0);
  const bidDepthUsd = bids.reduce((sum,x)=>sum+x.price*x.size,0);
  const buy = buyForUsd(asks, targetUsd);
  // Exit the exact number of shares filled by the modeled $100 buy.
  const sell = buy.complete ? sellForShares(bids, buy.shares) :
    { complete: false, filledShares: 0, proceeds: 0, vwap: null };
  buy.grossSlippagePct = buy.complete && mid > 0 ? ((buy.vwap-mid)/mid)*100 : null;
  const validFee = Number.isInteger(feeRateBps) && feeRateBps >= 0 && feeRateBps <= 10000;
  buy.feeRateBps = validFee ? feeRateBps : null;
  buy.feePerShare = validFee && buy.complete ? (feeRateBps / 10000) * buy.vwap * (1 - buy.vwap) : null;
  buy.feeUsd = buy.feePerShare !== null ? buy.feePerShare * buy.shares : null;
  buy.totalCostUsd = buy.feeUsd !== null ? buy.filledUsd + buy.feeUsd : null;
  buy.effectiveVwap = buy.feePerShare !== null ? buy.vwap + buy.feePerShare : null;
  buy.slippagePct = buy.complete && mid > 0
    ? ((buy.effectiveVwap ?? buy.vwap)-mid)/mid*100 : null;
  // Model the exit fee too: a trade is only liquid if the position can be
  // exited at a realistic net price, not merely a gross bid VWAP.
  sell.feeRateBps = validFee ? feeRateBps : null;
  sell.feePerShare = validFee && sell.complete
    ? (feeRateBps / 10000) * sell.vwap * (1 - sell.vwap) : null;
  sell.feeUsd = sell.feePerShare !== null ? sell.feePerShare * sell.filledShares : null;
  sell.netProceedsUsd = sell.feeUsd !== null ? sell.proceeds - sell.feeUsd : null;
  sell.effectiveVwap = sell.netProceedsUsd !== null && sell.filledShares > 0
    ? sell.netProceedsUsd / sell.filledShares : null;
  sell.slippagePct = sell.complete && mid > 0
    ? ((mid - (sell.effectiveVwap ?? sell.vwap)) / mid) * 100 : null;
  const reasons = [];
  if (spreadPct > maxSpreadPct) reasons.push("Spread exceeds " + maxSpreadPct + "%");
  if (!validFee) reasons.push("Token-specific fee rate unavailable; net entry cost cannot be verified");
  if (!buy.complete) reasons.push("Insufficient ask depth for $" + targetUsd);
  if (askDepthUsd < minAskDepthUsd) reasons.push("Ask depth below $" + minAskDepthUsd);
  if (!buy.complete || buy.slippagePct === null || buy.slippagePct > maxBuySlippagePct)
    reasons.push("Buy slippage exceeds " + maxBuySlippagePct + "% or cannot be estimated");
  if (!sell.complete) reasons.push("Insufficient bid depth to exit the modeled $" + targetUsd + " buy");
  if (bidDepthUsd < minBidDepthUsd) reasons.push("Bid depth below $" + minBidDepthUsd);
  if (!sell.complete || sell.slippagePct === null || sell.slippagePct > maxSellSlippagePct)
    reasons.push("Sell slippage exceeds " + maxSellSlippagePct + "% or cannot be estimated");
  const hardExecutionFailure = spreadPct > maxSpreadPct*1.5 || !buy.complete || buy.slippagePct === null ||
    buy.slippagePct > maxBuySlippagePct*2 || askDepthUsd < minAskDepthUsd*0.5 || !sell.complete ||
    sell.slippagePct === null || sell.slippagePct > maxSellSlippagePct*2 || bidDepthUsd < minBidDepthUsd*0.5;
  const status = reasons.length === 0 ? "pass" :
    (!hardExecutionFailure && spreadPct <= maxSpreadPct*1.5 && buy.complete && buy.slippagePct !== null &&
      buy.slippagePct <= maxBuySlippagePct*2 && askDepthUsd >= minAskDepthUsd*0.5 &&
      sell.complete && sell.slippagePct !== null && sell.slippagePct <= maxSellSlippagePct*2 &&
      bidDepthUsd >= minBidDepthUsd*0.5 ? "caution" : "fail");
  return { modelVersion: 3, status, feeRateBps: validFee ? feeRateBps : null, reason: reasons.join("; ") || "Spread, entry and exit depth, and buy/sell slippage pass configured limits",
    observedAt, targetUsd, bestBid, bestAsk, mid, spreadPct, askDepthUsd, bidDepthUsd, bookDiagnostics, buy, sell,
    limits: { maxSpreadPct, maxBuySlippagePct, maxSellSlippagePct, minAskDepthUsd, minBidDepthUsd } };
}

export async function fetchOrderBook(tokenId, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (!tokenId) throw new TypeError("A CLOB token ID is required");
  const url = new URL("https://clob.polymarket.com/book");
  url.searchParams.set("token_id", String(tokenId));
  const response = await fetchImpl(url, { headers: { accept: "application/json" }, signal });
  if (!response.ok) throw new Error("CLOB order book returned HTTP " + response.status);
  return response.json();
}

export async function fetchFeeRateBps(tokenId, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (!tokenId) throw new TypeError("A CLOB token ID is required");
  const url = new URL("https://clob.polymarket.com/fee-rate");
  url.searchParams.set("token_id", String(tokenId));
  const response = await fetchImpl(url, { headers: { accept: "application/json" }, signal });
  if (!response.ok) throw new Error("CLOB fee-rate endpoint returned HTTP " + response.status);
  const body = await response.json();
  const feeRateBps = Number(body?.base_fee ?? body?.fee_rate_bps);
  if (!Number.isInteger(feeRateBps) || feeRateBps < 0 || feeRateBps > 10000) {
    throw new Error("CLOB fee-rate response is missing a valid basis-point rate");
  }
  return feeRateBps;
}

async function fetchOrderBooksBatch(signals, { fetchImpl = globalThis.fetch } = {}) {
  if (!signals.length) return new Map();
  const response = await fetchImpl("https://clob.polymarket.com/books", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(signals.map(signal => ({ token_id: String(signal.tokenId) }))),
  });
  if (!response.ok) throw new Error("CLOB batch order books returned HTTP " + response.status);
  const body = await response.json();
  if (!Array.isArray(body)) throw new Error("CLOB batch order books returned an invalid response");
  const books = new Map();
  for (const book of body) {
    const assetId = String(book?.asset_id ?? book?.market ?? "");
    if (assetId) books.set(assetId, book);
  }
  return books;
}

async function fetchOrderBookWithRetry(tokenId, { fetchImpl = globalThis.fetch, attempts = 3 } = {}) {
  let lastError;
  let lastPartialBook = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const book = await fetchOrderBook(tokenId, { fetchImpl });
      if (Array.isArray(book?.bids) && Array.isArray(book?.asks) &&
          book.bids.length > 0 && book.asks.length > 0) return book;
      // A batch snapshot may be transiently one-sided. Retry the single-token
      // endpoint; retain the last partial book only so the analyzer can report
      // the missing side honestly if the book remains one-sided.
      if (Array.isArray(book?.bids) && Array.isArray(book?.asks)) lastPartialBook = book;
      lastError = new Error("CLOB returned an incomplete two-sided order-book snapshot");
    } catch (error) { lastError = error; }
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
  }
  if (lastPartialBook) return lastPartialBook;
  throw lastError ?? new Error("CLOB order book unavailable after retries");
}

export async function attachExecutionQuality(signals, { fetchImpl = globalThis.fetch,
  concurrency = 4, analyze = analyzeOrderBook } = {}) {
  if (!Array.isArray(signals) || signals.length === 0) return signals;
  let batchBooks = new Map();
  let batchError = null;
  try {
    batchBooks = await fetchOrderBooksBatch(signals, { fetchImpl });
  } catch (error) {
    batchError = String(error?.message || error);
  }
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, signals.length)) }, async () => {
    while (next < signals.length) {
      const index = next++;
      const signal = signals[index];
      const batchBook = batchBooks.get(String(signal.tokenId));
      const batchBookIsTwoSided = Array.isArray(batchBook?.bids) && batchBook.bids.length > 0 &&
        Array.isArray(batchBook?.asks) && batchBook.asks.length > 0;
      const [bookResult, feeResult] = await Promise.allSettled([
        batchBookIsTwoSided
          ? Promise.resolve(batchBook)
          : fetchOrderBookWithRetry(signal.tokenId, { fetchImpl }),
        fetchFeeRateBps(signal.tokenId, { fetchImpl }),
      ]);
      if (feeResult.status === "fulfilled") signal.feeRateBps = feeResult.value;
      else signal.feeRateError = String(feeResult.reason?.message || feeResult.reason);
      if (bookResult.status === "fulfilled") {
        signal.executionQuality = analyze(bookResult.value, { feeRateBps: feeResult.status === "fulfilled" ? feeResult.value : null });
        signal.executionQuality.source = batchBookIsTwoSided ? "clob_batch_orderbook" : "clob_single_orderbook_retry";
      } else {
        signal.executionQuality = { modelVersion: 3, status: "unavailable",
          reason: String(bookResult.reason?.message || bookResult.reason),
          batchFallbackReason: batchError, observedAt: new Date().toISOString(), targetUsd: DEFAULTS.targetUsd };
      }
    }
  });
  await Promise.all(workers);
  return signals;
}
