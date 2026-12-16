// Consensus is grouped by distinct wallet and outcome; opposite-side minorities do not erase a valid majority.\nfunction parseArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function tagText(tag) {
  if (typeof tag === "string") return tag.toLowerCase();
  if (tag && typeof tag === "object") {
    return [tag.label, tag.name, tag.slug].filter(Boolean).join(" ").toLowerCase();
  }
  return "";
}

function marketCategory(market) {
  const category = String(market.category ?? "").toLowerCase();
  const tags = [...(market.tags ?? []), ...(market.eventTags ?? [])].map(tagText);
  const sportsMetadata = [
    market.sportsMarketType, market.gameId, market.sport, market.league,
  ].filter(value => value !== null && value !== undefined && String(value).trim() !== "").join(" ");
  const all = [category, market.title ?? "", ...tags, sportsMetadata].join(" ").toLowerCase();
  // Explicit user exclusions always win, even if metadata is malformed.
  if (/politic|election|government|congress|senate|president|white house/.test(all)) return null;
  if (/\b(business|corporate|company earnings)\b/.test(all)) return null;
  if (/\b(weather|temperature|high temp|low temp)\b/.test(all)) return null;
  if (/esport/.test(all)) return "esports";
  if (/crypto|bitcoin|ethereum|solana/.test(all)) return "crypto";
  // Gamma's sports metadata is stronger than title heuristics: a game ID,
  // sport/league field, or sports market type identifies a sports market even
  // when the question is abbreviated (e.g. "Player A: Pass Yds").
  if (sportsMetadata || /\b(sport|sports|nba|wnba|nfl|mlb|nhl|ncaa|ncaaf|ncaab|soccer|football|basketball|baseball|hockey|tennis|golf|mma|ufc|boxing|cricket|rugby|volleyball|formula 1|f1|nascar|pga|atp|wta|player prop|points|rebounds|assists|touchdowns|receiving yards|rushing yards|passing yards|strikeouts|shots on goal)\b/.test(all)) return "sports";
  return "other";
}

function marketType(market, category) {
  if (category !== "sports") return "general";
  const all = [
    market.title ?? "", ...(market.tags ?? []).map(tagText),
    ...(market.eventTags ?? []).map(tagText), market.sportsMarketType ?? "",
  ].join(" ").toLowerCase();
  if (/\b(player prop|player props|points|rebounds|assists|three pointers|3 pointers|3pm|touchdowns?|tds?|receiving yards|rec yards|rec yds|receptions|rushing yards|rush yards|rush yds|passing yards|pass yards|pass yds|strikeouts|hits|home runs|goals|shots on goal|saves|tackles|fantasy points|passing completions|pass completions|passing attempts|pass attempts|interceptions|int|longest completion|longest reception|longest rush|made threes|blocks|steals|double double|triple double|anytime scorer|first basket|first touchdown|score|to score|to record|over under)\b/.test(all) ||
      /player.?prop/.test(String(market.sportsMarketType ?? "").toLowerCase())) {
    return "player_prop";
  }
  return "game_or_team";
}

function countCategory(diagnostics, stage, category) {
  const key = category || "unclassified";
  diagnostics[stage] ??= {};
  diagnostics[stage][key] = (diagnostics[stage][key] ?? 0) + 1;
}

function count(exclusions, key) {
  exclusions[key] = (exclusions[key] ?? 0) + 1;
}

function normalizeTitle(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function buildConsensusSignals(auditBatch, marketFacts, {
  nowSeconds = Math.floor(Date.now() / 1000),
  windowMinutes = 24 * 60,
  maxResolutionHours = 24,
  sportsMaxResolutionHours = 24,
  minWallets = 2,
  minUsdPerWallet = 5,
  requireRecentBuy = true,
} = {}) {
  if (auditBatch?.complete !== true || !Array.isArray(auditBatch.results)) {
    throw new Error("Consensus requires a complete wallet audit batch");
  }
  const auditWallets = auditBatch.results.map(row => String(row?.wallet ?? "").toLowerCase());
  if (auditWallets.some(wallet => !wallet) || new Set(auditWallets).size !== auditWallets.length) {
    throw new Error("Consensus requires one audit row per distinct wallet");
  }
  if (!(marketFacts instanceof Map)) throw new TypeError("marketFacts must be a Map");
  if (!Number.isInteger(nowSeconds) || !Number.isInteger(windowMinutes) ||
      !Number.isInteger(maxResolutionHours) || !Number.isInteger(minWallets) ||
      !Number.isFinite(minUsdPerWallet)) {
    throw new TypeError("Invalid consensus thresholds");
  }

  const cutoff = nowSeconds - windowMinutes * 60;
  const qualified = new Set(auditBatch.results
    .filter((row) => row.complete === true && row.qualification?.qualified === true)
    .map((row) => row.wallet.toLowerCase()));
  const byCondition = new Map();
  const heldByWallet = new Map();
  const heldValueByWallet = new Map();
  const exclusions = {};
  const mixedCurrentHoldings = new Set();
  const categoryDiagnostics = {};
  const marketTypeDiagnostics = {};

  for (const audit of auditBatch.results) {
    const wallet = audit.wallet.toLowerCase();
    if (!qualified.has(wallet)) continue;
    const recentBuys = requireRecentBuy ? (audit.recentBuys ?? []) : (audit.currentPositions ?? []).map((position) => ({
      conditionId: position.conditionId, tokenId: position.tokenId,
      timestamp: nowSeconds,
      size: position.currentSize,
      positionSnapshotOnly: true,
      usdSize: Number.isFinite(position.currentValue) && position.currentValue > 0
        ? position.currentValue
        : Number.isFinite(position.initialValue) && position.initialValue > 0 ? position.initialValue
        : Number.isFinite(position.avgPrice) && Number.isFinite(position.currentSize) ? position.avgPrice * position.currentSize : 0,
    }));
    const recentSells = requireRecentBuy ? (audit.recentSells ?? []) : [];
    const heldByCondition = new Map();
    const heldValueByCondition = new Map();
    for (const position of audit.currentPositions ?? []) {
      if (!position?.conditionId || !position?.tokenId ||
          !Number.isFinite(position.currentSize) || position.currentSize <= 0) continue;
      const conditionId = String(position.conditionId).toLowerCase();
      const tokens = heldByCondition.get(conditionId) ?? new Map();
      tokens.set(String(position.tokenId), (tokens.get(String(position.tokenId)) ?? 0) + position.currentSize);
      heldByCondition.set(conditionId, tokens);
      const value = Number(position.currentValue);
      if (Number.isFinite(value) && value > 0) {
        const values = heldValueByCondition.get(conditionId) ?? new Map();
        values.set(String(position.tokenId), (values.get(String(position.tokenId)) ?? 0) + value);
        heldValueByCondition.set(conditionId, values);
      }
    }
    heldByWallet.set(wallet, heldByCondition);
    heldValueByWallet.set(wallet, heldValueByCondition);

    // Reconcile directional trades by shares, then value only the retained
    // shares at the current marked value from the open-position snapshot.
    const tradesByToken = new Map();
    const aggregateTrade = (trade, side) => {
      if (!trade || !trade.conditionId || !trade.tokenId ||
          !Number.isInteger(trade.timestamp) || trade.timestamp < cutoff ||
          trade.timestamp > nowSeconds || !Number.isFinite(trade.size) || trade.size <= 0 ||
          !Number.isFinite(trade.usdSize) || trade.usdSize <= 0) return;
      const conditionId = String(trade.conditionId).toLowerCase();
      const tokenId = String(trade.tokenId);
      const key = conditionId + ":" + tokenId;
      const totals = tradesByToken.get(key) ?? {
        conditionId, tokenId, buyShares: 0, buyUsd: 0, buyCount: 0,
        sellShares: 0, sellUsd: 0, sellCount: 0, lastBuyAt: 0, lastSellAt: 0,
        positionSnapshotOnly: false,
      };
      if (side === "BUY") {
        totals.buyShares += trade.size;
        totals.buyUsd += trade.usdSize;
        if (trade.positionSnapshotOnly === true) {
          totals.positionSnapshotOnly = true;
        } else {
          totals.buyCount += 1;
          totals.lastBuyAt = Math.max(totals.lastBuyAt, trade.timestamp);
        }
      } else {
        totals.sellShares += trade.size;
        totals.sellUsd += trade.usdSize;
        totals.sellCount += 1;
        totals.lastSellAt = Math.max(totals.lastSellAt, trade.timestamp);
      }
      tradesByToken.set(key, totals);
    };
    for (const buy of recentBuys) aggregateTrade(buy, "BUY");
    for (const sell of recentSells) aggregateTrade(sell, "SELL");

    for (const totals of tradesByToken.values()) {
      if (totals.buyShares <= 0) continue;
      const netShares = totals.buyShares - totals.sellShares;
      if (netShares <= 1e-8) {
        count(exclusions, "recent_buys_fully_or_over_sold");
        continue;
      }
      const heldTokens = heldByCondition.get(totals.conditionId);
      const currentSize = heldTokens?.get(totals.tokenId) ?? 0;
      if (currentSize <= 0) {
        count(exclusions, "recent_buy_not_currently_held");
        continue;
      }
      if (netShares > currentSize + 1e-6) {
        count(exclusions, "net_buy_exceeds_current_holding");
        continue;
      }
      const currentPositionValue = heldValueByWallet.get(wallet)?.get(totals.conditionId)?.get(totals.tokenId);
      if (!Number.isFinite(currentPositionValue) || currentPositionValue <= 0) {
        count(exclusions, "missing_current_position_value");
        continue;
      }
      const currentValueUsd = currentPositionValue * (netShares / currentSize);
      const retainedCostUsd = totals.buyUsd * (netShares / totals.buyShares);
      if (!Number.isFinite(currentValueUsd) || currentValueUsd <= 0 ||
          !Number.isFinite(retainedCostUsd) || retainedCostUsd <= 0) {
        count(exclusions, "invalid_net_buy_value");
        continue;
      }
      const tokens = byCondition.get(totals.conditionId) ?? new Map();
      const walletBuys = tokens.get(totals.tokenId) ?? new Map();
      walletBuys.set(wallet, {
        wallet,
        username: audit.username ?? null,
        usdSize: currentValueUsd,
        currentValueUsd,
        retainedCostUsd: totals.positionSnapshotOnly ? null : retainedCostUsd,
        grossBuyUsd: totals.positionSnapshotOnly ? null : totals.buyUsd,
        grossSellUsd: totals.positionSnapshotOnly ? null : totals.sellUsd,
        netShares,
        buyCount: totals.positionSnapshotOnly ? 0 : totals.buyCount,
        sellCount: totals.positionSnapshotOnly ? 0 : totals.sellCount,
        lastBuyAt: totals.positionSnapshotOnly ? 0 : totals.lastBuyAt,
        lastSellAt: totals.positionSnapshotOnly ? 0 : totals.lastSellAt,
        positionSnapshotOnly: totals.positionSnapshotOnly,
        currentSize,
      });
      tokens.set(totals.tokenId, walletBuys);
      byCondition.set(totals.conditionId, tokens);
    }
  }

  for (const [conditionId, tokenGroups] of byCondition) {
    for (const [tokenId, walletBuys] of tokenGroups) {
      for (const [wallet, buy] of walletBuys) {
        if (buy.usdSize < minUsdPerWallet) {
          walletBuys.delete(wallet);
          count(exclusions, "wallet_below_minimum_usd");
        }
      }
      if (walletBuys.size === 0) tokenGroups.delete(tokenId);
    }
    if (tokenGroups.size === 0) {
      byCondition.delete(conditionId);
      continue;
    }
    for (const walletBuys of tokenGroups.values()) {
      for (const [wallet, buy] of walletBuys) {
        if (buy.usdSize >= minUsdPerWallet &&
            (heldByWallet.get(wallet)?.get(conditionId)?.size ?? 0) > 1) {
          mixedCurrentHoldings.add(conditionId);
        }
      }
    }
  }

  const signals = [];
  for (const [conditionId, tokenGroups] of byCondition) {
    const market = marketFacts.get(conditionId);
    if (!market) { count(exclusions, "missing_market_metadata"); continue; }
    const category = marketCategory(market);
    const detectedMarketType = marketType(market, category);
    countCategory(categoryDiagnostics, "market_metadata_found", category);
    countCategory(marketTypeDiagnostics, "metadata_found", detectedMarketType);
    // Opposite-side activity must not erase a valid same-side group.
    // A trader who currently holds and recently bought both outcomes is
    // excluded from both sides; remaining traders are grouped independently.
    if (tokenGroups.size > 1) {
      const walletSides = new Map();
      for (const [sideTokenId, sideWallets] of tokenGroups) {
        for (const wallet of sideWallets.keys()) {
          const sides = walletSides.get(wallet) ?? new Set();
          sides.add(sideTokenId);
          walletSides.set(wallet, sides);
        }
      }
      const hedgedWallets = new Set([...walletSides]
        .filter(([, sides]) => sides.size > 1)
        .map(([wallet]) => wallet));
      if (hedgedWallets.size) {
        for (const sideWallets of tokenGroups.values()) {
          for (const wallet of hedgedWallets) sideWallets.delete(wallet);
        }
        count(exclusions, "wallets_excluded_for_opposite_side_activity");
      }
      for (const [sideTokenId, sideWallets] of tokenGroups) {
        if (sideWallets.size === 0) tokenGroups.delete(sideTokenId);
      }
      if (tokenGroups.size > 1) {
        const rankedSides = [...tokenGroups.entries()].sort((a, b) =>
          b[1].size - a[1].size);
        if (rankedSides[0][1].size === rankedSides[1][1].size) {
          count(exclusions, "opposite_sides_tied_no_consensus");
          countCategory(categoryDiagnostics, "opposite_sides_tied", category);
          countCategory(marketTypeDiagnostics, "opposite_sides_tied", detectedMarketType);
          continue;
        }
        count(exclusions, "opposing_side_group_not_selected");
        tokenGroups.clear();
        tokenGroups.set(rankedSides[0][0], rankedSides[0][1]);
      }
    }
    if (tokenGroups.size === 0) continue;
    const [tokenId, walletBuys] = [...tokenGroups.entries()][0];
    if (market.active !== true || market.enableOrderBook !== true || market.closed !== false) {
      count(exclusions, "market_not_open");
      countCategory(categoryDiagnostics, "market_not_open", category);
      countCategory(marketTypeDiagnostics, "market_not_open", detectedMarketType);
      continue;
    }
    const endDateMs = Date.parse(market.endDate ?? "");
    if (!Number.isFinite(endDateMs)) {
      count(exclusions, "missing_market_end_date");
      countCategory(categoryDiagnostics, "missing_end_date", category);
      continue;
    }
    const secondsToResolution = Math.floor(endDateMs / 1000) - nowSeconds;
    const resolutionLimitHours = category === "sports" || category === "esports" ? sportsMaxResolutionHours : maxResolutionHours;
    if (secondsToResolution <= 0 || secondsToResolution > resolutionLimitHours * 3600) {
      count(exclusions, "outside_24h_resolution_window");
      countCategory(categoryDiagnostics, "outside_resolution_window", category);
      countCategory(marketTypeDiagnostics, "outside_resolution_window", detectedMarketType);
      continue;
    }
    if (!category) {
      count(exclusions, "excluded_or_unclassified_category");
      countCategory(categoryDiagnostics, "excluded_category", detectedMarketType);
      continue;
    }

    const tokenIds = parseArray(market.clobTokenIds).map(String);
    if (!tokenIds.length || !tokenIds.includes(tokenId)) {
      count(exclusions, "token_not_in_market"); countCategory(categoryDiagnostics, "token_not_in_market", category); continue;
    }
    const outcomes = parseArray(market.outcomes);
    const outcomeIndex = tokenIds.indexOf(tokenId);
    if (outcomeIndex < 0 || outcomes[outcomeIndex] === undefined) {
      count(exclusions, "missing_token_outcome"); countCategory(categoryDiagnostics, "missing_token_outcome", category); continue;
    }
    const outcome = String(outcomes[outcomeIndex]);
    const outcomePrices = parseArray(market.outcomePrices);
    const rawOutcomePrice = Number(outcomePrices[outcomeIndex]);
    const marketPrice = Number.isFinite(rawOutcomePrice) && rawOutcomePrice > 0 && rawOutcomePrice < 1
      ? rawOutcomePrice : null;

    const wallets = [...walletBuys.values()]
      .filter((row) => row.usdSize >= minUsdPerWallet)
      .sort((a, b) => b.usdSize - a.usdSize);
    if (wallets.length < minWallets) {
      count(exclusions, "insufficient_qualified_wallets");
      countCategory(categoryDiagnostics, "insufficient_traders", category);
      countCategory(marketTypeDiagnostics, "insufficient_traders", detectedMarketType);
      continue;
    }
    countCategory(categoryDiagnostics, "signal_emitted", category);
    countCategory(marketTypeDiagnostics, "signal_emitted", detectedMarketType);
    signals.push({
      conditionId,
      tokenId,
      outcome,
      sameSideConsensus: true,
      marketPrice,
      marketPriceSource: marketPrice === null ? "unavailable" : "gamma_outcome_price_snapshot",
      // Use the timestamp of the actual Gamma market-price response. The
      // wallet scan can take several minutes, so nowSeconds (the scan start)
      // is not a valid observation time for a freshly fetched market snapshot.
      marketPriceObservedAt: marketPrice === null ? null :
        (market.priceObservedAt ?? new Date(nowSeconds * 1000).toISOString()),
      marketTitle: market.title,
      marketSlug: market.slug,
      eventId: market.eventId,
      eventSlug: market.eventSlug,
      category,
      marketType: detectedMarketType,
      endDate: new Date(endDateMs).toISOString(),
      minutesToResolution: Math.round(secondsToResolution / 60),
      resolutionWindowHours: resolutionLimitHours,
      qualifiedWalletCount: wallets.length,
      totalUsd: wallets.reduce((sum, row) => sum + row.usdSize, 0),
      wallets,
    });
  }

  signals.sort((a, b) =>
    b.qualifiedWalletCount - a.qualifiedWalletCount ||
    b.totalUsd - a.totalUsd ||
    a.minutesToResolution - b.minutesToResolution);
  const seenRepresentations = new Set();
  const uniqueSignals = [];
  for (const signal of signals) {
    const eventIdentity = signal.eventId ?? signal.eventSlug;
    const titleIdentity = normalizeTitle(signal.marketTitle);
    const duplicateKey = eventIdentity && titleIdentity
      ? `${eventIdentity}:${titleIdentity}` : null;
    if (duplicateKey && seenRepresentations.has(duplicateKey)) {
      count(exclusions, "duplicate_market_representation");
      continue;
    }
    if (duplicateKey) seenRepresentations.add(duplicateKey);
    uniqueSignals.push(signal);
  }
  return {
    signals: uniqueSignals,
    qualifiedWalletsConsidered: qualified.size,
    marketsWithRecentQualifiedBuys: byCondition.size,
    exclusions,
    categoryDiagnostics,
    marketTypeDiagnostics,
    thresholds: { windowMinutes, maxResolutionHours, sportsMaxResolutionHours, minWallets, minUsdPerWallet, valueBasis: "current_marked_position_value", requireCurrentHoldings: true, requireRecentBuy, netBuysAfterSells: true, shareInventoryReconciled: true, sameSideOnly: true, excludeDuplicateRepresentations: true },
    complete: true,
  };
}
