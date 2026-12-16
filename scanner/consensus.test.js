import test from "node:test";
import assert from "node:assert/strict";
import { buildConsensusSignals } from "./consensus.js";

const now = 1796000000;
const condition = "0x" + "a".repeat(64);
const market = (overrides = {}) => ({
  conditionId: condition, title:"Team vs Team", slug:"team-vs-team", eventId:"event-1",
  active:true, enableOrderBook:true, closed:false, endDate:new Date((now+12*3600)*1000).toISOString(),
  category:"Sports", tags:["NBA"],
  clobTokenIds:["yes-token","no-token"], outcomes:["Yes","No"],
  ...overrides,
});
function audit(wallet, tokenId="yes-token", usdSize=12, qualified=true) {
  return {
    wallet, complete:true,
    qualification:{qualified},
    recentBuys:[{
      conditionId:condition, tokenId, timestamp:now-120,
      usdSize, size:20, price:.6,
    }],
    currentPositions:[{conditionId:condition,tokenId,currentSize:20,currentValue:usdSize}],
  };
}

test("creates a signal from two qualified wallets buying the same outcome", () => {
  const results = Array.from({length:2},(_,i)=>audit(`wallet-${i}`));
  const result = buildConsensusSignals({
    complete:true, results,
  }, new Map([[condition,market()]]), {nowSeconds:now});
  assert.equal(result.signals.length,1);
  assert.equal(result.signals[0].qualifiedWalletCount,2);
  assert.equal(result.signals[0].outcome,"Yes");
  assert.equal(result.signals[0].totalUsd,24);
});

test("includes player props and non-sports Polymarket categories while retaining explicit exclusions", () => {
  const results = [audit("prop-wallet-1"), audit("prop-wallet-2")];
  const playerProp = market({
    title: "LeBron James points over 24.5",
    category: "Sports",
    tags: ["NBA", "Player Props"],
  });
  const propResult = buildConsensusSignals(
    { complete: true, results },
    new Map([[condition, playerProp]]),
    { nowSeconds: now },
  );
  assert.equal(propResult.signals.length, 1);
  assert.equal(propResult.signals[0].category, "sports");
  assert.equal(propResult.signals[0].marketType, "player_prop");
  assert.equal(propResult.marketTypeDiagnostics.metadata_found.player_prop, 1);
  assert.equal(propResult.marketTypeDiagnostics.signal_emitted.player_prop, 1);

  const entertainment = market({ category: "Entertainment", tags: ["Awards"] });
  const otherResult = buildConsensusSignals(
    { complete: true, results },
    new Map([[condition, entertainment]]),
    { nowSeconds: now },
  );
  assert.equal(otherResult.signals.length, 1);
  assert.equal(otherResult.signals[0].category, "other");
  assert.equal(otherResult.signals[0].marketType, "general");

  for (const excluded of [
    market({ category: "Politics", tags: ["Election"] }),
    market({ category: "Weather", title: "Will the temperature exceed 90 degrees?" }),
    market({ category: "Business", title: "Will company earnings beat estimates?" }),
  ]) {
    const result = buildConsensusSignals(
      { complete: true, results },
      new Map([[condition, excluded]]),
      { nowSeconds: now },
    );
    assert.equal(result.signals.length, 0);
  }
});


test("uses Gamma sports metadata and recognizes abbreviated player props", () => {
  const results = [audit("metadata-prop-one"), audit("metadata-prop-two")];
  const propMarket = market({
    title: "Jalen Hurts: Pass Yds over 245.5",
    category: "",
    tags: [],
    sportsMarketType: "player",
    gameId: "nfl-game-123",
    sport: "nfl",
  });
  const result = buildConsensusSignals(
    { complete: true, results },
    new Map([[condition, propMarket]]),
    { nowSeconds: now },
  );
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0].category, "sports");
  assert.equal(result.signals[0].marketType, "player_prop");
  assert.equal(result.categoryDiagnostics.market_metadata_found.sports, 1);
  assert.equal(result.categoryDiagnostics.signal_emitted.sports, 1);
});

test("includes sports props inside the 24-hour resolution and recent-buy windows", () => {
  const results = [audit("sports-window-one"), audit("sports-window-two")];
  const upcomingProp = market({
    title: "Jalen Hurts passing yards over 245.5",
    category: "Sports",
    tags: ["NFL", "Player Props"],
    endDate: new Date((now + 12 * 3600) * 1000).toISOString(),
  });
  const result = buildConsensusSignals(
    { complete: true, results },
    new Map([[condition, upcomingProp]]),
    { nowSeconds: now, windowMinutes: 1440, maxResolutionHours: 24, sportsMaxResolutionHours: 24 },
  );
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0].marketType, "player_prop");
  assert.equal(result.signals[0].resolutionWindowHours, 24);
  assert.equal(result.marketTypeDiagnostics.metadata_found.player_prop, 1);
  assert.equal(result.marketTypeDiagnostics.signal_emitted.player_prop, 1);
  assert.equal(result.thresholds.windowMinutes, 60 * 24);
});

test("reports category-specific resolution-window exclusions", () => {
  const results = [audit("late-one"), audit("late-two")];
  const lateMarket = market({
    endDate: new Date((now + 8 * 24 * 3600) * 1000).toISOString(),
  });
  const result = buildConsensusSignals(
    { complete: true, results },
    new Map([[condition, lateMarket]]),
    { nowSeconds: now },
  );
  assert.equal(result.signals.length, 0);
  assert.equal(result.categoryDiagnostics.outside_resolution_window.sports, 1);
});

test("keeps the dominant same-side group when a smaller qualified group buys the opposite outcome", () => {
  const results = [
    ...Array.from({length:8},(_,i)=>audit(`wallet-${i}`)),
    audit("opposite-wallet","no-token",25),
  ];
  const result = buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,1);
  assert.equal(result.signals[0].outcome,"Yes");
  assert.equal(result.signals[0].qualifiedWalletCount,8);
  assert.equal(result.exclusions.opposing_side_group_not_selected,1);
});

test("rejects duplicate wallet audit rows instead of double-counting one trader", () => {
  const results = Array.from({length:8},(_,i)=>audit(`wallet-${i}`));
  results.push(audit("wallet-0"));
  assert.throws(
    () => buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now}),
    /distinct wallet/,
  );
});

test("only qualified wallets with at least five dollars count", () => {
  const results = [
    ...Array.from({length:1},(_,i)=>audit(`wallet-${i}`)),
    audit("unqualified","yes-token",100,false),
    audit("small-position","yes-token",4),
  ];
  const result = buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,0);
  assert.equal(result.exclusions.insufficient_qualified_wallets,1);
});

test("requires open market, allowed category and resolution within 24 hours", () => {
  const results = Array.from({length:8},(_,i)=>audit(`wallet-${i}`));
  const tooLate = market({endDate:new Date((now+8*24*3600)*1000).toISOString()});
  const political = market({category:"Politics",tags:["Election"]});
  const closed = market({closed:true});
  for (const m of [tooLate,political,closed]) {
    const result = buildConsensusSignals({complete:true,results},new Map([[condition,m]]),{nowSeconds:now});
    assert.equal(result.signals.length,0);
  }
});

test("ignores stale or future-invalid buy records and rejects incomplete audit batches", () => {
  const results = Array.from({length:8},(_,i)=>audit(`wallet-${i}`));
  for (const row of results) row.recentBuys[0].timestamp = now - 49*60*60;
  const result = buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,0);
  assert.throws(() => buildConsensusSignals({complete:false,results},new Map()),/complete wallet audit batch/);
});

test("does not publish duplicate market representations within one event", () => {
  const secondCondition = "0x" + "c".repeat(64);
  const results = Array.from({length:8},(_,i)=>({
    wallet:`wallet-${i}`, complete:true, qualification:{qualified:true},
    recentBuys:[
      {conditionId:condition,tokenId:"yes-token",timestamp:now-120,size:20,usdSize:12},
      {conditionId:secondCondition,tokenId:"yes-token-2",timestamp:now-120,size:20,usdSize:12},
    ],
    currentPositions:[
      {conditionId:condition,tokenId:"yes-token",currentSize:20,currentValue:12},
      {conditionId:secondCondition,tokenId:"yes-token-2",currentSize:20,currentValue:12},
    ],
  }));
  const first = market();
  const second = market({
    conditionId:secondCondition,
    slug:"team-vs-team-duplicate",
    clobTokenIds:["yes-token-2","no-token-2"],
  });
  const result = buildConsensusSignals(
    {complete:true,results},
    new Map([[condition,first],[secondCondition,second]]),
    {nowSeconds:now},
  );
  assert.equal(result.signals.length,1);
  assert.equal(result.exclusions.duplicate_market_representation,1);
});

test("requires the recent BUY token to remain in current holdings", () => {
  const results = Array.from({length:8},(_,i)=>({
    ...audit(`wallet-${i}`), currentPositions:[],
  }));
  const result = buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,0);
  assert.equal(result.exclusions.recent_buy_not_currently_held,8);
});

test("does not let an additional opposite-side holding erase an otherwise valid same-side group", () => {
  const results = Array.from({length:8},(_,i)=>audit(`wallet-${i}`));
  results[0].currentPositions.push({conditionId:condition,tokenId:"no-token",currentSize:5,currentValue:5});
  const result = buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,1);
  assert.equal(result.signals[0].outcome,"Yes");
  assert.equal(result.signals[0].qualifiedWalletCount,8);
});

test("does not create consensus from only one qualified wallet", () => {
  const results = [audit("wallet-1")];
  const result = buildConsensusSignals(
    {complete:true,results},
    new Map([[condition,market()]]),
    {nowSeconds:now},
  );
  assert.equal(result.signals.length,0);
  assert.equal(result.exclusions.insufficient_qualified_wallets,1);
});

test("nets same-token sells against recent buys before counting consensus", () => {
  const results = Array.from({length:2},(_,i)=>({
    ...audit(`wallet-${i}`,"yes-token",30),
    recentSells:[{conditionId:condition,tokenId:"yes-token",timestamp:now-60,size:10,usdSize:8}],
    currentPositions:[{conditionId:condition,tokenId:"yes-token",currentSize:10,currentValue:15}],
  }));
  const result = buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,1);
  assert.equal(result.signals[0].totalUsd,30);
  assert.equal(result.signals[0].wallets[0].netShares,10);
  assert.equal(result.signals[0].wallets[0].sellCount,1);
});

test("rejects consensus when recent sells fully offset recent buys", () => {
  const results = Array.from({length:2},(_,i)=>({
    ...audit(`wallet-${i}`),
    recentSells:[{conditionId:condition,tokenId:"yes-token",timestamp:now-60,size:20,usdSize:12}],
  }));
  const result = buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,0);
  assert.equal(result.exclusions.recent_buys_fully_or_over_sold,2);
});

test("rejects a recent net buy larger than the current held share count", () => {
  const results = Array.from({length:2},(_,i)=>({
    ...audit(`wallet-${i}`),
    currentPositions:[{conditionId:condition,tokenId:"yes-token",currentSize:5,currentValue:8}],
  }));
  const result = buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,0);
  assert.equal(result.exclusions.net_buy_exceeds_current_holding,2);
});


test("builds consensus from existing current holdings even when the entry was older than the recent-trade window", () => {
  const results = Array.from({length:3},(_,i)=>({
    wallet:`holder-${i}`, complete:true, qualification:{qualified:true},
    recentBuys:[],
    currentPositions:[{conditionId:condition,tokenId:"yes-token",currentSize:25,currentValue:18,initialValue:30,lastEventAt:now-7*86400}],
  }));
  const result=buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now,requireRecentBuy:false});
  assert.equal(result.signals.length,1);
  assert.equal(result.signals[0].qualifiedWalletCount,3);
  assert.equal(result.signals[0].totalUsd,54);
  assert.equal(result.signals[0].wallets[0].positionSnapshotOnly,true);
  assert.equal(result.signals[0].wallets[0].lastBuyAt,0);
  assert.equal(result.signals[0].wallets[0].buyCount,0);
  assert.equal(result.signals[0].wallets[0].retainedCostUsd,null);
});

test("uses current position value, not historical entry cost, for the per-trader minimum", () => {
  const results = Array.from({length:2},(_,i)=>({
    wallet:`holder-${i}`, complete:true, qualification:{qualified:true},
    recentBuys:[],
    currentPositions:[{conditionId:condition,tokenId:"yes-token",currentSize:25,currentValue:4,initialValue:40}],
  }));
  const result=buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now,requireRecentBuy:false});
  assert.equal(result.signals.length,0);
  assert.equal(result.exclusions.wallet_below_minimum_usd,2);
});


test("uses current marked value, not retained buy cost, for the minimum and displayed total", () => {
  const results = Array.from({length:2},(_,i)=>({
    wallet:`marked-${i}`, complete:true, qualification:{qualified:true},
    recentBuys:[{conditionId:condition,tokenId:"yes-token",timestamp:now-60,size:20,usdSize:40}],
    currentPositions:[{conditionId:condition,tokenId:"yes-token",currentSize:20,currentValue:4,initialValue:40}],
  }));
  const result=buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,0);
  assert.equal(result.exclusions.wallet_below_minimum_usd,2);
});

test("fails closed when a held position has no usable current market value", () => {
  const results = Array.from({length:2},(_,i)=>({
    wallet:`unpriced-${i}`, complete:true, qualification:{qualified:true},
    recentBuys:[{conditionId:condition,tokenId:"yes-token",timestamp:now-60,size:20,usdSize:40}],
    currentPositions:[{conditionId:condition,tokenId:"yes-token",currentSize:20}],
  }));
  const result=buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,0);
  assert.equal(result.exclusions.missing_current_position_value,2);
});


test("timestamps market prices from the Gamma response rather than the wallet scan start", () => {
  const observedAt = "2026-12-09T18:30:00.000Z";
  const results = [audit("wallet-1"), audit("wallet-2")];
  const result = buildConsensusSignals(
    { complete: true, results },
    new Map([[condition, market({ priceObservedAt: observedAt, outcomePrices: ["0.62", "0.38"] })]]),
    { nowSeconds: now },
  );
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0].marketPrice, 0.62);
  assert.equal(result.signals[0].marketPriceObservedAt, observedAt);
});

test("default live consensus never treats current holdings as recent purchases", () => {
  const results = Array.from({length:3},(_,i)=>({
    wallet:`holder-only-${i}`, complete:true, qualification:{qualified:true},
    recentBuys:[],
    currentPositions:[{conditionId:condition,tokenId:"yes-token",currentSize:25,currentValue:18}],
  }));
  const result=buildConsensusSignals({complete:true,results},new Map([[condition,market()]]),{nowSeconds:now});
  assert.equal(result.signals.length,0);
  assert.equal(result.thresholds.requireRecentBuy,true);
});


test("classifies common player-stat and scoring markets as player props", () => {
  const results = [audit("prop-one"), audit("prop-two")];
  const titles = [
    "Jalen Hurts passing completions over 21.5",
    "Will CeeDee Lamb score a touchdown?",
    "Stephen Curry made threes over 4.5",
    "Patrick Mahomes longest completion over 37.5 yards",
    "Nikola Jokic to record a triple double",
  ];
  for (const title of titles) {
    const propMarket = market({ title, category: "Sports", tags: ["NFL"] });
    const result = buildConsensusSignals(
      { complete: true, results },
      new Map([[condition, propMarket]]),
      { nowSeconds: now },
    );
    assert.equal(result.signals.length, 1, title);
    assert.equal(result.signals[0].marketType, "player_prop", title);
  }
});
