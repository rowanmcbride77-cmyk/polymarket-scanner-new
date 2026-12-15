const DEFAULT_BASE_URL = "https://gamma-api.polymarket.com";

function retryDelay(response, attempt) {
  const header = response.headers?.get?.("retry-after");
  if (header !== null && header !== undefined) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(15000, seconds * 1000);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, Math.min(15000, date - Date.now()));
  }
  return Math.min(15000, 500 * (2 ** attempt));
}

export async function fetchGammaMarkets(conditionIds, {
  tokenIds = [],
  fetchImpl = globalThis.fetch,
  baseUrl = DEFAULT_BASE_URL,
  batchSize = 100,
  maxUrlLength = 3500,
  maxRetries = 4,
  sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
} = {}) {
  if (!Array.isArray(conditionIds)) throw new TypeError("conditionIds must be an array");
  if (typeof fetchImpl !== "function") throw new TypeError("fetch implementation is required");
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new RangeError("Gamma batchSize must be 1..100");
  }
  if (!Number.isInteger(maxUrlLength) || maxUrlLength < 512) {
    throw new RangeError("Gamma maxUrlLength must be at least 512");
  }
  const ids = [...new Set(conditionIds.map((id) => String(id).toLowerCase()))];
  const markets = new Map();

  function buildUrl(batch, parameter) {
    const url = new URL("/markets", baseUrl);
    for (const value of batch) url.searchParams.append(parameter, value);
    url.searchParams.set("limit", String(batch.length));
    url.searchParams.set("include_tag", "true");
    // ID lookups must include inactive and closed markets. Gamma's default
    // public listing omits resolved rows, which silently breaks history updates.
    if (parameter === "condition_ids" || parameter === "clob_token_ids") {
      url.searchParams.set("active", "any");
      url.searchParams.set("closed", "any");
    }
    return url;
  }

  async function fetchBatch(batch, parameter) {
    if (!batch.length) return;
    const url = buildUrl(batch, parameter);
    // Some Gamma gateways reject long query strings with HTTP 414 even when
    // the item count is below the documented batch cap. Split before sending.
    if (url.toString().length > maxUrlLength && batch.length > 1) {
      const midpoint = Math.ceil(batch.length / 2);
      await fetchBatch(batch.slice(0, midpoint), parameter);
      await fetchBatch(batch.slice(midpoint), parameter);
      return;
    }

    let response;
    for (let attempt = 0; ; attempt += 1) {
      try {
        response = await fetchImpl(url, { method: "GET", headers: { accept: "application/json" } });
      } catch (error) {
        if (attempt >= maxRetries) throw error;
        await sleep(Math.min(15000, 500 * (2 ** attempt)));
        continue;
      }
      if (response.status === 414 && batch.length > 1) {
        const midpoint = Math.ceil(batch.length / 2);
        await fetchBatch(batch.slice(0, midpoint), parameter);
        await fetchBatch(batch.slice(midpoint), parameter);
        return;
      }
      if ((response.status === 429 || response.status === 503 || response.status >= 500) &&
          attempt < maxRetries) {
        await sleep(retryDelay(response, attempt));
        continue;
      }
      break;
    }
    if (!response.ok) throw new Error(`Gamma API returned HTTP ${response.status}`);
    const body = await response.json();
    if (!Array.isArray(body)) throw new Error("Gamma markets response was not an array");
    // Timestamp the price metadata when Gamma actually returns it, not when the
    // much longer wallet-audit phase began. The trade gate rejects snapshots
    // older than five minutes, so using the scan start time made every signal
    // stale after a long but successful wallet scan.
    const priceObservedAt = new Date().toISOString();
    for (const market of body) {
      const conditionId = market?.conditionId ?? market?.condition_id;
      if (typeof conditionId !== "string") throw new Error("Gamma market is missing conditionId");
      markets.set(conditionId.toLowerCase(), {
        conditionId: conditionId.toLowerCase(),
        title: market.question ?? market.title ?? "",
        slug: market.slug ?? "",
        eventId: market.eventId ?? market.event_id ?? market.events?.[0]?.id ?? null,
        eventSlug: market.eventSlug ?? market.event_slug ?? market.events?.[0]?.slug ?? null,
        endDate: market.endDate ?? market.end_date ?? market.endDateIso ?? null,
        closedTime: market.closedTime ?? market.closed_time ?? null,
        updatedAt: market.updatedAt ?? market.updated_at ?? null,
        active: market.active === true,
        enableOrderBook: market.enableOrderBook === true,
        closed: typeof market.closed === "boolean" ? market.closed : null,
        resolutionStatus: market.resolutionStatus ?? market.resolution_status ?? null,
        umaResolutionStatus: market.umaResolutionStatus ?? market.uma_resolution_status ?? null,
        resolutionMechanism: market.resolutionMechanism ?? market.resolution_mechanism ?? null,
        resolutionSource: market.resolutionSource ?? market.resolution_source ?? null,
        resolvedBy: market.resolvedBy ?? market.resolved_by ?? null,
        category: market.category ?? "",
        tags: Array.isArray(market.tags) ? market.tags : [],
        eventTags: Array.isArray(market.events)
          ? market.events.flatMap(event => Array.isArray(event?.tags) ? event.tags : [])
          : [],
        sportsMarketType: market.sportsMarketType ?? market.sports_market_type ?? null,
        gameId: market.gameId ?? market.game_id ?? null,
        seriesId: market.seriesId ?? market.series_id ?? market.events?.[0]?.seriesId ?? market.events?.[0]?.series_id ?? null,
        sport: market.sport ?? market.events?.[0]?.sport ?? null,
        league: market.league ?? market.events?.[0]?.league ?? null,
        clobTokenIds: market.clobTokenIds ?? market.clob_token_ids ?? [],
        outcomes: market.outcomes ?? [],
        outcomePrices: market.outcomePrices ?? market.outcome_prices ?? [],
        priceObservedAt,
      });
    }
  }

  async function fetchBatches(values, parameter) {
    let batch = [];
    for (const value of values) {
      const candidate = [...batch, value];
      if (batch.length > 0 &&
          (candidate.length > batchSize || buildUrl(candidate, parameter).toString().length > maxUrlLength)) {
        await fetchBatch(batch, parameter);
        batch = [value];
      } else {
        batch = candidate;
      }
    }
    if (batch.length) await fetchBatch(batch, parameter);
  }

  await fetchBatches(ids, "condition_ids");
  // Condition-ID lookups can be partially successful: Gamma may return some
  // markets while omitting others. Always enrich by CLOB token IDs as well,
  // otherwise a single successful condition lookup suppresses fallback for
  // every missing market and silently drops valid consensus candidates.
  if (tokenIds.length > 0) {
    const tokens = [...new Set(tokenIds.map((id) => String(id)).filter(Boolean))];
    await fetchBatches(tokens, "clob_token_ids");
  }
  if (ids.length > 0 && markets.size === 0) {
    throw new Error(`Gamma returned zero market metadata for ${ids.length} conditions (including token-ID fallback). Refusing to publish empty consensus.`);
  }
  return markets;
}
