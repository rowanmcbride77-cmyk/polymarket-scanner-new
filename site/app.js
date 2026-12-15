import { reliabilityScore } from "./reliability.js";
import { calculateConsensusStrength } from "./consensus-strength.js";
import { consensusQualityTier } from "./consensus-tier.js";
import { buildTraderEvidenceReport } from "./trader-evidence.js";

const $ = (s) => document.querySelector(s);
const set = (s,v) => { const e=$(s); if(e) e.textContent=String(v); };
const node=(tag,value)=>{const e=document.createElement(tag);e.textContent=String(value??"");return e;};
const money=v=>Number.isFinite(Number(v))?new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0}).format(Number(v)):"—";
const percent=v=>Number.isFinite(Number(v))?(Number(v)*100).toFixed(1)+"%":"—";
async function json(path){const r=await fetch(path,{cache:"no-store"});if(!r.ok)throw new Error("Could not load "+path);return r.json();}
function render(rows){
 const target=$("#leaderboard");if(!target)throw new Error("Dashboard markup is missing #leaderboard");
 target.replaceChildren();target.className="table-wrap";
 if(!Array.isArray(rows)||rows.length===0){target.className="empty";target.textContent="No traders currently meet both requirements.";return;}
 const table=node("table",""),thead=node("thead",""),hr=node("tr","");
 for(const label of ["#","Trader","Win Rate (60 days)","Closed Markets","Wins–Losses","P&L"])hr.append(node("th",label));
 thead.append(hr);table.append(thead);const body=node("tbody","");
 for(const t of rows){
  const tr=node("tr","");
  const displayName="Trader #"+t.rank;
  tr.append(node("td",t.rank),node("td",displayName),node("td",percent(t.winRate)),node("td",t.resolvedMarkets),node("td",String(t.wins)+"–"+String(t.losses)),node("td",money(t.leaderboardPnl)));
  body.append(tr);
 }
 table.append(body);target.append(table);
}
let latestConsensus=null;
let qualifiedTraderStats=new Map();
let activeHistoryFile="./data/consensus-history.json";
function reliabilityTier(score){
 return score>=85?"Strong evidence":score>=70?"Moderate evidence":"Limited sample";
}
function renderReliability(qualification){
 const target=$("#reliability-records");if(!target)return;
 const rows=[...qualifiedTraderStats.values()].sort((a,b)=>b.reliabilityScore-a.reliabilityScore||b.resolvedMarkets-a.resolvedMarkets||b.winRate-a.winRate);
 const summary=$("#reliability-summary");
 if(summary){summary.replaceChildren();for(const[v,l]of[[rows.length.toLocaleString(),"Qualified traders scored"],[rows.length?rows.filter(x=>x.reliabilityScore>=85).length.toLocaleString():"0","Strong-evidence records"],["90%","One-sided confidence level"]]){const item=node("div","");item.className="summary-item";item.append(node("strong",v),node("span",l));summary.append(item)}}
 const audit=qualification.validation||{};
 const note=$("#reliability-method");
 if(note)note.textContent="Score = 90% one-sided Wilson lower confidence bound (z = 1.2816) of the trader's recorded win rate over the last 60 days. It rewards both winning consistency and larger samples; it is not the probability of winning the next trade. Provisional data-quality warning: "+Number(audit.failedWalletAudits||0).toLocaleString()+" wallet audits were incomplete, and settlement-integrity enforcement is not enabled in this dataset. Treat scores as comparative evidence, not verified lifetime rankings.";
 target.replaceChildren();
 if(!rows.length){target.className="empty";target.textContent="No qualified trader reliability records are available.";return;}
 target.className="table-wrap";
 const table=node("table",""),head=node("thead",""),hr=node("tr","");
 for(const label of ["Rank","Trader","Reliability score","Win rate","Resolved markets","Wins–losses","Evidence level"])hr.append(node("th",label));
 head.append(hr);table.append(head);const body=node("tbody","");
 rows.slice(0,25).forEach((t,index)=>{const tr=node("tr","");tr.append(node("td",index+1),node("td","Trader #"+t.rank),node("td",t.reliabilityScore.toFixed(1)+"/100"),node("td",percent(t.winRate)),node("td",t.resolvedMarkets),node("td",t.wins+"–"+t.losses),node("td",reliabilityTier(t.reliabilityScore)));body.append(tr)});
 table.append(body);target.append(table);
}
function consensusStrengthTier(score){return score>=80?"Strong signal structure":score>=65?"Moderate signal structure":"Weak signal structure";}
function renderConsensus(data){
 latestConsensus=data;
 const target=$("#consensus-markets");if(!target)return;
 const signals=(Array.isArray(data.signals)?data.signals:[]).filter(s=>data.thresholds?.requireRecentBuy===true&&(Array.isArray(s.wallets)?s.wallets:[]).length>=2&&s.wallets.every(t=>t.positionSnapshotOnly!==true&&Number(t.buyCount)>0&&Number(t.lastBuyAt)>0));
 const category=$("#consensus-category")?.value||"all";
 const minTraders=Number($("#consensus-min-traders")?.value||2);
 const sort=$("#consensus-sort")?.value||"traders";
 const executionFilter=$("#execution-filter")?.value||"all";
 const tierFilter=$("#consensus-tier")?.value||"all";
 const search=String($("#consensus-search")?.value||"").trim().toLowerCase();
 const filtered=signals.filter(s=>(category==="all"||s.category===category)&&Number(s.qualifiedWalletCount)>=minTraders&&
  (tierFilter==="all"||consensusQualityTier(s)===tierFilter)&&
  (!search||[s.marketTitle,s.outcome,s.category,s.eventSlug,s.marketSlug].some(v=>String(v||"").toLowerCase().includes(search)))&&
  (executionFilter==="all"||(executionFilter==="pass"&&s.executionQuality?.status==="pass")||(executionFilter==="pass-caution"&&["pass","caution"].includes(s.executionQuality?.status))||(executionFilter==="measured"&&["pass","caution","fail"].includes(s.executionQuality?.status))));
 const copyRank=s=>s.tradeGate?.decision==="approved"&&s.executionQuality?.status==="pass"&&s.expectedValue?.status==="validated"&&Number.isFinite(Number(s.expectedValue?.edgePct))&&Number(s.expectedValue.edgePct)>0?0:s.tradeGate?.decision==="research_only"?1:2;
 filtered.sort((a,b)=>copyRank(a)-copyRank(b)||(sort==="strength"?(consensusStrength(b)?.score??-1)-(consensusStrength(a)?.score??-1):sort==="volume"?Number(b.totalUsd)-Number(a.totalUsd):sort==="soonest"?Number(a.minutesToResolution)-Number(b.minutesToResolution):Number(b.qualifiedWalletCount)-Number(a.qualifiedWalletCount)||Number(b.totalUsd)-Number(a.totalUsd)));
 const summary=$("#consensus-summary");
 if(summary){
  summary.replaceChildren();
  const qualityCounts=signals.reduce((counts,s)=>{const key=s.executionQuality?.status||"unavailable";counts[key]=(counts[key]||0)+1;return counts;},{pass:0,caution:0,fail:0,unavailable:0});
  const gateCounts=signals.reduce((counts,s)=>{const key=s.tradeGate?.decision||"rejected";counts[key]=(counts[key]||0)+1;return counts;},{approved:0,research_only:0,rejected:0});
  const tierCounts=signals.reduce((counts,s)=>{const key=consensusQualityTier(s);counts[key]=(counts[key]||0)+1;return counts;},{strong:0,good:0,watchlist:0});
  for(const [value,label] of [[signals.length,"Same-side consensus candidates"],[gateCounts.approved,"Copy checks passed"],[gateCounts.research_only,"Need verification"],[gateCounts.rejected,"Failed copy checks"],[tierCounts.strong,"Strong consensus"],[tierCounts.good,"Good consensus"],[tierCounts.watchlist,"Watchlist"],[Number(data.walletsChecked||0).toLocaleString(),"Qualified traders checked"],[Number(data.marketsWithRecentQualifiedBuys||0).toLocaleString(),"Markets with verified recent buys"],[qualityCounts.pass,"Execution pass"],[qualityCounts.caution,"Execution caution"],[qualityCounts.fail+qualityCounts.unavailable,"Fail / unavailable"]]){
   const item=node("div","");item.className="summary-item";item.append(node("strong",value),node("span",label));summary.append(item);
  }
 }
 target.replaceChildren();
 if(!filtered.length){target.className="empty";target.textContent=signals.length?"No markets match these filters. Try lowering the minimum trader count or changing category.":"No markets currently meet the same-side consensus rules. The next successful scan will refresh this list.";return;}
 target.className="signal-list";
 for(const signal of filtered){
  const card=node("article","");card.className="signal";
  const heading=node("div","");heading.className="signal-heading";
  const title=node("strong",signal.marketTitle||"Untitled market");
  const count=node("span",String(signal.qualifiedWalletCount||0)+" qualified traders");count.className="signal-count";
  heading.append(title,count);card.append(heading);
  const tier=consensusQualityTier(signal);
  const tierLabel=tier==="strong"?"STRONG CONSENSUS":tier==="good"?"GOOD CONSENSUS":"WATCHLIST";
  const tierBadge=node("span",tierLabel);tierBadge.className="consensus-tier-badge tier-"+tier;card.append(tierBadge);
  const quickStatus=node("span", "Execution: "+String(signal.executionQuality?.status||"unavailable").toUpperCase());
  quickStatus.className="signal-quick-status execution-"+String(signal.executionQuality?.status||"unavailable");
  card.append(quickStatus);
  const gate=signal.tradeGate||{decision:"research_only",eligible:false,rejectReasons:[],reviewReasons:["No complete copy-check evidence was published."]};
  const edge=Number(signal.expectedValue?.edgePct);
  const copyReady=gate.eligible===true&&signal.executionQuality?.status==="pass"&&signal.expectedValue?.status==="validated"&&Number.isFinite(edge)&&edge>0;
  const decision=gate.decision||"research_only";
  const statusText="LIVE CONSENSUS — "+String(signal.outcome||"SAME SIDE").toUpperCase();
  const signalStatus=node("span",statusText);signalStatus.className="signal-gate-status consensus-found";card.append(signalStatus);
  const copyStatus=node("span",copyReady?"COPY CHECK: PASS":decision==="rejected"?"NOT COPYABLE — CHECKS FAILED":"NEEDS VERIFICATION");
  copyStatus.className="signal-gate-status "+(copyReady?"copy-ready":decision==="rejected"?"copy-rejected":"copy-review");card.append(copyStatus);
  const executionDecision=node("small",copyReady?"All required copy checks passed at the latest snapshot.":decision==="rejected"?"Consensus found, but at least one hard copy check failed.":"Consensus found; missing evidence must be verified before copying.");
  executionDecision.className="signal-gate-reason";card.append(executionDecision);
  const executionNote=signal.executionQuality?.status==="pass"?"Entry/exit liquidity: PASSED":signal.executionQuality?.status==="fail"?"Entry/exit liquidity: FAILED":signal.executionQuality?.status==="caution"?"Entry/exit liquidity: CAUTION":"Entry/exit liquidity: NOT VERIFIED";
  const evNote=signal.expectedValue?.status==="validated"&&Number.isFinite(edge)?"Net expected edge: "+(edge>=0?"+":"")+edge.toFixed(2)+" percentage points (1.0-point minimum to pass)": "Net expected value: NOT VERIFIED";
  const copyEvidenceNote=node("small",executionNote+" · "+evNote);copyEvidenceNote.className="signal-gate-reason";card.append(copyEvidenceNote);
  const blockers=[...(gate.rejectReasons||[]).map(reason=>"Fails copy criteria: "+reason),...(gate.reviewReasons||[]).map(reason=>"Still needs verification: "+reason)];
  if(signal.executionQuality?.status==="unavailable"&&!blockers.some(reason=>/order book|execution/i.test(reason)))blockers.push("Still needs verification: live order-book data is unavailable.");
  if(signal.executionQuality?.status==="fail"&&!blockers.some(reason=>/liquidity|slippage|spread|depth/i.test(reason)))blockers.push("Fails copy criteria: the modeled entry/exit liquidity limits were not met.");
  if(signal.expectedValue?.status!=="validated"&&!blockers.some(reason=>/expected value|edge|calibrat/i.test(reason)))blockers.push("Still needs verification: no fee-adjusted historical net expected value is available.");
  if(signal.expectedValue?.status==="validated"&&Number.isFinite(edge)&&edge<=0&&!blockers.some(reason=>/expected value|edge/i.test(reason)))blockers.push("Fails copy criteria: estimated net edge is not positive.");
  if(Number.isFinite(Number(gate.largestTraderShare))&&Number(gate.largestTraderShare)>0.90&&!blockers.some(reason=>/concentrat/i.test(reason)))blockers.push("Fails copy criteria: one trader represents more than 90% of the group's position value.");
  const uniqueBlockers=[...new Set(blockers)];
  if(uniqueBlockers.length){const why=node("div","");why.className="signal-gate-reason-list";why.append(node("strong","WHAT IS BLOCKING A COPY:"));uniqueBlockers.forEach(reason=>why.append(node("span","• "+reason)));card.append(why);}
  else if(copyReady){const ready=node("small","All configured consensus, timing, market-price, liquidity, concentration, and net-value checks passed at the latest snapshot. This is not a guarantee of a fill or profit.");ready.className="signal-gate-reason";card.append(ready);}
  const resolutionMinutes=Math.max(0,Number(signal.minutesToResolution)||0);
  const resolutionLabel=resolutionMinutes>=60?Math.floor(resolutionMinutes/60)+"h "+(resolutionMinutes%60)+"m":resolutionMinutes+"m";
  const typeLabel=signal.marketType==="player_prop"?"PLAYER PROP":signal.marketType==="game_or_team"?"GAME / TEAM": "GENERAL MARKET";
  const detail=node("p",String(signal.outcome||"Same-side")+" · "+String(signal.category||"").toUpperCase()+" · "+typeLabel+" · "+money(signal.totalUsd)+" current marked value");
  card.append(detail);
  const resolutionWindowLabel=signal.category==="sports"?"SPORTS RESOLUTION WINDOW: UP TO 7 DAYS":"RESOLUTION WINDOW: UP TO 24 HOURS";
  const timingSummary=node("small","QUALIFIED TRADERS BOUGHT WITHIN THE LAST 24H · "+resolutionWindowLabel+" · RESOLVES IN "+resolutionLabel);
  timingSummary.className="signal-gate-reason";card.append(timingSummary);
  const report=node("details","");report.className="signal-evidence-report";
  const reportSummary=node("summary","Open full evidence report");report.append(reportSummary);
  const reportBody=node("div","");reportBody.className="signal-evidence-body";
  const addReportSection=(heading,content)=>{const section=node("section","");section.className="signal-evidence-section";const label=node("h4",heading);section.append(label,content);reportBody.append(section)};
  const price = Number(signal.marketPrice);
  const priceAvailable = signal.marketPriceSource === "gamma_outcome_price_snapshot" && Number.isFinite(price) && price > 0 && price < 1;
  const traderShares = (signal.wallets || []).reduce((sum, trader) => sum + Math.max(0, Number(trader.netShares) || 0), 0);
  const traderCost = (signal.wallets || []).reduce((sum, trader) => sum + Math.max(0, Number(trader.retainedCostUsd) || 0), 0);
  const averageEntry = traderShares > 0 && traderCost > 0 ? traderCost / traderShares : null;
  const pricePanel = node("div", "");
  pricePanel.className = "signal-price";
  if (priceAvailable) {
   pricePanel.append(node("strong", "Market price snapshot: " + (price*100).toFixed(2) + "% · implied market probability " + (price*100).toFixed(2) + "%"));
   const entryLine = averageEntry !== null && Number.isFinite(averageEntry) && averageEntry > 0 && averageEntry < 1
    ? "Qualified traders' share-weighted retained entry: " + (averageEntry*100).toFixed(2) + "% · price move since their average entry: " + (price-averageEntry>=0?"+":"") + ((price-averageEntry)*100).toFixed(2) + "¢ per share."
    : "Qualified traders' average entry could not be calculated from retained share-cost data.";
   pricePanel.append(node("span", entryLine));
   pricePanel.append(node("span", "At this snapshot, buying at " + (price*100).toFixed(2) + "% costs $" + price.toFixed(4) + " per $1 settlement payout before fees; break-even probability is " + (price*100).toFixed(2) + "%."));
   const calibration = signal.expectedValue || {};
   if (calibration.status === "calibrated_gross_only") {
    pricePanel.append(node("span", "Historical consensus calibration: " + percent(calibration.probability) + " estimated outcome rate · conservative 90% lower bound " + percent(calibration.conservativeProbability) + " · sample " + String(calibration.sampleCount) + " resolved signals."));
    pricePanel.append(node("span", Number.isFinite(calibration.grossEdgePct) ? "Conservative gross edge vs estimated executable buy VWAP: " + (calibration.grossEdgePct >= 0 ? "+" : "") + calibration.grossEdgePct.toFixed(2) + " percentage points, before fees." : "Gross edge unavailable because executable buy VWAP is missing."));
    if (calibration.status === "validated" && Number.isFinite(calibration.edgePct)) {
     pricePanel.append(node("span", "NET EDGE ESTIMATE: " + (calibration.edgePct >= 0 ? "+" : "") + calibration.edgePct.toFixed(2) + " percentage points after the current token-specific CLOB taker fee (" + String(calibration.feeRateBps) + " bps)."));
     pricePanel.append(node("span", "This is a conservative historical calibration using the 90% lower confidence bound, less the executable buy VWAP and estimated taker fee. It excludes unmodeled external costs and is not a guarantee."));
    } else {
     pricePanel.append(node("span", "NET EXPECTED VALUE: NOT ESTIMATED. A valid executable buy VWAP and the token-specific CLOB fee rate are both required; gross edge alone cannot approve a trade."));
    }
   } else {
    pricePanel.append(node("span", "Independent probability: NOT YET CALIBRATED. " + String(calibration.reason || "Not enough resolved historical consensus outcomes are available for this category and price range.") + " Market-implied probability and trader win rates are not substituted."));
   }
  } else {
   pricePanel.append(node("strong", "Market price unavailable · expected value not estimated."));
   pricePanel.append(node("span", "No valid outcome-price snapshot was returned for this market. No edge or EV claim is made."));
  }
  addReportSection("Market price & entry evidence",pricePanel);
  const execution = signal.executionQuality || {status:"unavailable",reason:"No order-book snapshot is attached"};
  const executionPanel = node("div","");
  executionPanel.className = "signal-execution execution-" + execution.status;
  const qualityLabel = execution.status === "pass" ? "EXECUTION CHECK: PASS" : execution.status === "caution" ? "EXECUTION CHECK: CAUTION" : execution.status === "fail" ? "EXECUTION CHECK: FAIL" : "EXECUTION CHECK: UNAVAILABLE";
  executionPanel.append(node("strong", qualityLabel));
  if (execution.status !== "unavailable") {
   const spread = Number.isFinite(execution.spreadPct) ? execution.spreadPct.toFixed(2) + "%" : "—";
   const slip = Number.isFinite(execution.buy?.slippagePct) ? execution.buy.slippagePct.toFixed(2) + "%" : "not fillable";
   const askDepth = money(execution.askDepthUsd);
   executionPanel.append(node("span", "Best bid " + percent(execution.bestBid) + " · best ask " + percent(execution.bestAsk) + " · spread " + spread));
   const bidDepth = money(execution.bidDepthUsd);
   const sellSlip = Number.isFinite(execution.sell?.slippagePct) ? execution.sell.slippagePct.toFixed(2) + "%" : "not fillable";
   executionPanel.append(node("span", "$" + Number(execution.targetUsd || 100).toFixed(0) + " entry · buy VWAP " + percent(execution.buy?.vwap) + " · gross slippage " + (Number.isFinite(execution.buy?.grossSlippagePct)?execution.buy.grossSlippagePct.toFixed(2)+"%":"—") + " · fee-adjusted slippage " + slip + " · ask depth " + askDepth));
   executionPanel.append(node("span", execution.feeRateBps==null ? "Token fee unavailable; execution status cannot be PASS." : "Token fee " + execution.feeRateBps + " bps · estimated entry fee $" + Number(execution.buy?.feeUsd||0).toFixed(2) + " · modeled entry cost $" + Number(execution.buy?.totalCostUsd||execution.targetUsd||100).toFixed(2)));
   executionPanel.append(node("span", "Exit same modeled shares · sell VWAP " + percent(execution.sell?.vwap) + " · sell slippage " + sellSlip + " · bid depth " + bidDepth));
  }
  executionPanel.append(node("small", execution.reason || "Live order-book snapshot; estimates are indicative and can change before execution."));
  if (execution.observedAt) executionPanel.append(node("small", "Book checked " + new Date(execution.observedAt).toLocaleTimeString()));
  addReportSection("Liquidity & execution quality",executionPanel);
  const strength=calculateConsensusStrength(signal,{qualifiedTraderStats,nowMs:Date.now()});
  if(strength){
   const scoreLine=node("div","");
   scoreLine.className="signal-strength";
   scoreLine.append(node("strong","Consensus strength: "+strength.score.toFixed(0)+"/100 · "+consensusStrengthTier(strength.score)));
   scoreLine.append(node("span","Reliability "+strength.reliability.toFixed(0)+" × 50% · trader agreement "+strength.participation.toFixed(0)+" × 20% · position distribution "+strength.distribution.toFixed(0)+" × 15% · entry freshness "+(strength.knownFreshness?strength.freshness.toFixed(0):"unavailable")+" × 15%"));
    scoreLine.append(node("small","Weighted contributions: "+strength.contributions.reliability.toFixed(1)+" + "+strength.contributions.participation.toFixed(1)+" + "+strength.contributions.distribution.toFixed(1)+" + "+strength.contributions.freshness.toFixed(1)+" points · matched reliability records "+strength.eligible+"/"+strength.signalTraderCount+" · position sizes known "+strength.knownPositionSizes+"/"+strength.eligible+" · buy timestamps known "+strength.knownFreshness+"/"+strength.eligible));
   addReportSection("Consensus strength",scoreLine);
  }else{
   const scoreLine=node("div","");scoreLine.className="signal-strength";scoreLine.textContent="Consensus strength unavailable · trader reliability records could not be matched.";addReportSection("Consensus strength",scoreLine);
  }
  const minutes=Number(signal.minutesToResolution);
  const timing=node("small",Number.isFinite(minutes)?"Resolves in approximately "+(minutes<60?minutes+" minutes":(minutes/60).toFixed(1)+" hours"):"Resolution time unavailable");
  const timingEvidence=node("div","");timingEvidence.className="signal-timing";
  const knownBuyTimes=(signal.wallets||[]).map(t=>Number(t.lastBuyAt||0)).filter(t=>Number.isFinite(t)&&t>0).sort((a,b)=>a-b);
  timingEvidence.append(node("span",knownBuyTimes.length+" of "+(signal.wallets||[]).length+" traders have a recorded latest-buy timestamp."));
  if(knownBuyTimes.length){timingEvidence.append(node("span","Earliest recorded latest-buy: "+new Date(knownBuyTimes[0]*1000).toLocaleString()));timingEvidence.append(node("span","Most recent recorded latest-buy: "+new Date(knownBuyTimes[knownBuyTimes.length-1]*1000).toLocaleString()));}
  else timingEvidence.append(node("span","Entry timing unavailable for this signal; no timestamps are inferred."));
  timingEvidence.append(timing);addReportSection("Trade timing & resolution window",timingEvidence);
  const positionValues=(signal.wallets||[]).map(t=>Number(t.currentValueUsd??t.usdSize)).filter(v=>Number.isFinite(v)&&v>0);
  const largest=positionValues.length?Math.max(...positionValues):0;
  const smallest=positionValues.length?Math.min(...positionValues):0;
  const concentration=Number(signal.totalUsd)>0?largest/Number(signal.totalUsd):0;
  const risk=node("small", "Smallest trader position: "+money(smallest)+" · Largest trader share: "+percent(concentration));
  risk.className="signal-risk";
  const riskEvidence=node("div","");riskEvidence.className="signal-risk-list";riskEvidence.append(risk);
  const warnings=[];
  (gate.rejectReasons||[]).forEach(reason=>warnings.push("GATE REJECT: "+reason));
  (gate.reviewReasons||[]).forEach(reason=>warnings.push("GATE REVIEW: "+reason));
  if(execution.status==="fail")warnings.push("Execution check failed configured spread, depth, or slippage limits.");
  else if(execution.status==="caution")warnings.push("Execution check raised a caution; review the order book before acting.");
  else if(execution.status==="unavailable")warnings.push("Live order-book evidence is unavailable.");
  if(!priceAvailable)warnings.push("Market price snapshot unavailable; no expected value or edge is estimated.");
  const unmatched=(signal.wallets||[]).filter(t=>!qualifiedTraderStats.has(String(t.wallet||"").toLowerCase())).length;
  if(unmatched)warnings.push(unmatched+" trader reliability record(s) could not be matched.");
  if(!knownBuyTimes.length)warnings.push("Latest-buy timestamps are unavailable.");
  if(!warnings.length)warnings.push("No automated warning triggered by the available checks. This is not a guarantee of safety or profitability.");
  warnings.forEach(w=>riskEvidence.append(node("span","• "+w)));
  addReportSection("Risk warnings & data gaps",riskEvidence);
  const traderEvidence=buildTraderEvidenceReport(signal.wallets||[],qualifiedTraderStats);
  const traders=node("div","");traders.className="signal-wallets";
  traderEvidence.rows.forEach(row=>{
   const history=row.reliability
    ? row.reliability.winRate+" win rate · reliability "+row.reliability.score.toFixed(1)+"/100 · "+row.reliability.resolvedMarkets+" resolved ("+row.reliability.wins+"–"+row.reliability.losses+")"
    : "qualification history unavailable";
   const entry=row.averageEntry===null?"entry cost unavailable":"retained average entry "+(row.averageEntry*100).toFixed(2)+"¢";
   const timing=row.positionSnapshotOnly?"original buy time unavailable from current-holdings snapshot":row.lastBuyAt? "latest buy "+new Date(row.lastBuyAt*1000).toLocaleString():"latest buy time unavailable";
   const position=row.currentValueUsd===null?"current value unavailable":money(row.currentValueUsd)+" current value";
   const activity=row.positionSnapshotOnly?"current-holdings snapshot; recent trade counts unavailable":row.buyCount===null||row.sellCount===null?"buy/sell counts unavailable":row.buyCount+" buys / "+row.sellCount+" sells";
   traders.append(node("span",row.label+" · "+history+" · "+position+" · "+entry+" · "+row.netSharesLabel+" · "+activity+" · "+timing));
  });
  addReportSection("Trader-by-trader evidence",traders);
  const coverage=node("small",traderEvidence.coverage.qualifiedReliability+"/"+traderEvidence.coverage.traders+" traders matched to reliability records · "+traderEvidence.coverage.positionValues+"/"+traderEvidence.coverage.traders+" have position values · "+traderEvidence.coverage.entryCosts+"/"+traderEvidence.coverage.traders+" have retained entry-cost data · "+traderEvidence.coverage.buyTimes+"/"+traderEvidence.coverage.traders+" have buy timestamps.");
  coverage.className="signal-evidence-note";
  addReportSection("Evidence coverage",coverage);
  const methodologyNote=node("small","Research signal only · strength is a comparative 0–100 heuristic (50% trader reliability, 20% same-side qualified trader participation, 15% position-size balance, 15% buy recency), not a win probability. Reliability is sqrt-position-weighted to limit whale dominance; position balance uses the effective participant count from the Herfindahl concentration index. Missing timestamps receive a neutral freshness subscore and are explicitly counted; missing position sizes are excluded from the distribution subscore. The price panel uses a Gamma outcome-price snapshot (indicative, not executable); independent fair probability and realized ROI are not verified. Order-book spread, depth, and estimated slippage are shown separately; estimated entry and exit fees are included when fee and order-book evidence are available; external costs and actual fill outcomes are not included.");
  methodologyNote.className="signal-evidence-note";
  addReportSection("Methodology & limitations",methodologyNote);
  report.append(reportBody);card.append(report);
  const slug=signal.eventSlug||signal.marketSlug;
  if(slug){const link=node("a","Open on Polymarket");link.href="https://polymarket.com/event/"+encodeURIComponent(slug);link.target="_blank";link.rel="noopener noreferrer";card.append(link);}
  target.append(card);
 }
}
function renderHistory(d){
 const summary=$("#history-summary"),target=$("#history-records"),method=$("#history-method");
 if(!target)return;
 const x=d?.summary||{};
 const rows=Array.isArray(d?.signals)?d.signals:[];
 const verifiedRows=rows.filter(row=>row.status==="resolved"&&row.resolutionEvidence?.verified===true&&(row.result==="win"||row.result==="loss"));
 const verifiedWins=verifiedRows.filter(row=>row.result==="win").length;
 const pendingVerification=rows.filter(row=>row.resolutionEvidence?.verified!==true).length;
 const benchmark=d?.schemaVersion>=2?(d?.backtest||{}):{};
 const execution=d?.schemaVersion>=2?(d?.executionBacktest||{}):{};
 if(summary){
  summary.replaceChildren();
  const metrics=[
   [Number(x.totalSignals||rows.length).toLocaleString(),"Archived signals"],
   [Number(x.tracking||0).toLocaleString(),"Still tracking"],
   [Number(verifiedRows.length).toLocaleString(),"Officially verified resolutions"],
   [verifiedRows.length?percent(verifiedWins/verifiedRows.length):"—","Verified signal win rate"],
   [Number(pendingVerification).toLocaleString(),"Awaiting official confirmation"]
  ];
  if(benchmark.status==="measured"){
   metrics.push(
    [Number(benchmark.marketBrierScore).toFixed(3),"Market Brier score (lower is better)"],
    [percent(benchmark.averageMarketImpliedProbability),"Average market-implied probability"],
    [(benchmark.observedMinusImpliedPercentagePoints>=0?"+":"")+Number(benchmark.observedMinusImpliedPercentagePoints).toFixed(1)+" pp","Observed minus implied"]
   );
  }
  if(execution.status==="measured"){
   metrics.push(
    [Number(execution.eligibleSignals).toLocaleString(),"Resolved execution-test signals"],
    [percent(execution.averageModeledRoi),"Average modeled net ROI"],
    [(execution.totalModeledPnlUsd>=0?"+":"")+"$"+Number(execution.totalModeledPnlUsd).toFixed(2),"Modeled net P&L · $100 per signal"]
   );
  }else{
   metrics.push([Number(execution.eligibleSignals||0).toLocaleString(),"Resolved execution-test signals"],["Collecting","Fee-adjusted forward test"]);
  }
  for(const[value,label]of metrics){
   const item=node("div","");
   item.className="summary-item";
   item.append(node("strong",value),node("span",label));
   summary.append(item);
  }
 }
 if(method){
  const benchmarkText=benchmark.status==="measured"
   ?"Verified historical calibration: "+Number(benchmark.eligibleSignals).toLocaleString()+" resolved signals. Market Brier "+Number(benchmark.marketBrierScore).toFixed(4)+"; log loss "+Number(benchmark.marketLogLoss).toFixed(4)+"; majority-price accuracy "+percent(benchmark.majorityPriceAccuracy)+". This measures indicative market-price calibration, not a tradable strategy return."
   :"Verified historical calibration is collecting. Price-only legacy labels are excluded until official resolved/settled metadata is confirmed.";
  const executionText=execution.status==="measured"
   ?" Forward simulation: "+Number(execution.eligibleSignals).toLocaleString()+" resolved signals with complete passing first-observed buy VWAP and token-specific fees; average modeled net ROI "+percent(execution.averageModeledRoi)+", modeled P&L $"+Number(execution.totalModeledPnlUsd).toFixed(2)+" at $100 per signal. These are modeled results, not actual submitted or filled trades."
   :" Forward execution test is collecting. Only verified resolved signals with complete passing first-observed buy VWAP and token-specific fee evidence count.";
  const breakdown=(label,groups,valueKey)=>Array.isArray(groups)&&groups.length
   ?" "+label+": "+groups.map(group=>group.group+" "+(valueKey==="roi"?percent(group.averageModeledRoi):percent(group.observedWinRate))+" ("+group.signals+")").join("; ")+".":"";
  method.textContent=benchmarkText+executionText+
   breakdown("accuracy by category",benchmark.categoryBreakdown,"accuracy")+
   breakdown("accuracy by entry-price range",benchmark.priceRangeBreakdown,"accuracy")+
   breakdown("modeled ROI by category",execution.categoryBreakdown,"roi")+
   breakdown("modeled ROI by entry-price range",execution.priceRangeBreakdown,"roi")+
   " Resolution labels require Polymarket Gamma's explicit resolved/settled lifecycle metadata; this is provider-confirmed, not an independent Polygon contract audit. Modeled results exclude unobserved latency, gas, external costs, and market impact beyond the captured order book.";
 }
 target.replaceChildren();
 if(!rows.length){target.className="empty";target.textContent="No historical signals archived yet.";return;}
 target.className="table-wrap";
 const table=node("table",""),head=node("thead",""),header=node("tr","");
 for(const label of["Market","Side","First observed","Traders","Entry snapshot","Result"])header.append(node("th",label));
 head.append(header);table.append(head);
 const body=node("tbody","");
 for(const row of rows.slice(0,30)){
  const tr=node("tr","");
  const resultCell=node("td","");
  if(row.resolutionEvidence?.verified===true){
   resultCell.append(node("strong",row.result==="win"?"Verified WIN":"Verified LOSS"));
   const evidence=row.resolutionEvidence;
   resultCell.append(node("small",(evidence.source||"Polymarket")+" · confirmed "+(evidence.confirmedAt?new Date(evidence.confirmedAt).toLocaleString():"timestamp unavailable")));
  }else if(row.status==="resolved"){
   resultCell.textContent="Unverified legacy result";
  }else{
   resultCell.textContent="Awaiting official confirmation";
  }
  tr.append(
   node("td",row.marketTitle||"Untitled market"),
   node("td",row.outcome||"—"),
   node("td",row.firstSeenAt?new Date(row.firstSeenAt).toLocaleString():"—"),
   node("td",row.firstObservedTraderCount??"—"),
   node("td",row.firstObservedPrice==null?"Unavailable":percent(row.firstObservedPrice)),
   resultCell
  );
  body.append(tr);
 }
 table.append(body);target.append(table);
}
function renderLivePerformance(status, consensus, history, qualificationStatus) {
 const target=$("#live-performance-summary"), detail=$("#live-performance-detail"); if(!target||!detail)return; target.replaceChildren();
 const generated=Date.parse(status?.completedAt||consensus?.generatedAt||""); const age=Number.isFinite(generated)?Math.max(0,Math.floor((Date.now()-generated)/60000)):null;
 const valid=status?.state==="success"&&status?.validation?.passed===true&&consensus?.validation?.passed===true&&consensus?.validation?.complete===true&&consensus?.generatedAt===status.generatedAt&&Array.isArray(consensus?.signals)&&consensus.signalCount===consensus.signals.length&&consensus.walletsChecked===status.consensusWalletsChecked;
 const stale=age===null||age>90, gate=consensus?.tradeGate?.counts||{}, summary=history?.summary||{}, backtest=history?.backtest||{}, execution=history?.executionBacktest||{};
 const metrics=[[valid?(stale?"STALE":"HEALTHY"):"CHECK DATA","Published scan status"],[age===null?"—":age+" min","Age of last published scan"],[Number(status?.discoveredWallets||0).toLocaleString(),"Leaderboard candidates audited"],[Number(consensus?.walletsChecked||0).toLocaleString(),"Qualified traders checked"],[Number(consensus?.signalCount||0).toLocaleString(),"Current same-side signals"],[Number(gate.approved||0)+" / "+Number(gate.research_only||0)+" / "+Number(gate.rejected||0),"Approved / research / rejected"],[Number(summary.resolved||0).toLocaleString(),"Verified resolved signals"],[backtest.status==="measured"?Number(backtest.marketBrierScore).toFixed(3):"Collecting","Market Brier score · lower is better"],[execution.status==="measured"?(Number(execution.averageModeledRoi)*100).toFixed(1)+"%":"Collecting","Modeled average net ROI"],[execution.status==="measured"?(Number(execution.totalModeledPnlUsd)<0?"−":"+")+"$"+Math.abs(Number(execution.totalModeledPnlUsd)).toFixed(2):"Collecting","Modeled net P&L · $100 stake"]];
 for(const [value,label] of metrics){const item=node("div","");item.className="summary-item";item.append(node("strong",value),node("span",label));target.append(item);}
 const parts=[valid?"Last published consensus snapshot passed cross-file validation.":"Published consensus data is missing or failed validation."]; if(age!==null)parts.push("Snapshot completed "+new Date(generated).toLocaleString()+"."); if(stale)parts.push("WARNING: published consensus data is older than 90 minutes or its timestamp is unavailable.");
 if(consensus?.validation)parts.push(Number(consensus.validation.failedWallets||0)+" failed wallet snapshots in the consensus scan.");
 if(qualificationStatus?.state==="in_progress")parts.push("A separate qualification run is marked in progress at "+Number(qualificationStatus.auditedWallets||0).toLocaleString()+"/"+Number(qualificationStatus.discoveredWallets||0).toLocaleString()+" candidate audits; this does not replace the last published consensus snapshot.");
 if(execution.status==="measured")parts.push("Forward simulation uses "+Number(execution.eligibleSignals||0)+" resolved signals with passing first-observed order-book VWAP and token fees; it is modeled, not actual trading."); else parts.push("Fee-adjusted forward simulation is still collecting eligible resolved signals.");
 detail.className="feed-note"+(valid&&!stale?"":" feed-stale");detail.textContent=parts.join(" ");
}
async function loadLivePerformance(){try{const [s,c,h,q]=await Promise.all([json("./data/consensus-status.json"),json("./data/consensus.json"),json("./data/consensus-history.json"),json("./data/qualification-status.json")]);if(!h?.summary||!Array.isArray(h.signals))throw Error("Historical performance archive failed validation.");renderLivePerformance(s,c,h,q);}catch(e){const d=$("#live-performance-detail");if(d){d.className="feed-note feed-stale";d.textContent=e.message||"Live performance data is unavailable.";}}}
async function loadHistory(){
 try{
  const d=await json(activeHistoryFile);
  if(![1,2].includes(d.schemaVersion)||!Array.isArray(d.signals)||!d.summary||d.summary.totalSignals!==d.signals.length)
   throw Error("Historical archive failed validation.");
  renderHistory(d);
 }catch(e){
  const t=$("#history-records");
  if(t){t.className="empty";t.textContent=e.message||"Historical archive unavailable.";}
 }
}
async function loadConsensus(){
 const statusTarget=$("#consensus-status");
 try{
  const [qualification,week,month]=await Promise.all([
   json("./data/qualification.json"),json("./data/qualified-week.json"),json("./data/qualified-month.json")
  ]);
  const validRules=q=>q?.minimumWinRate===0.9&&q?.minimumResolvedMarkets===5&&q?.lookbackDays===60&&q?.earlyExitsCounted===false&&q?.settlementIntegrityRequired===false;
  const qv=qualification.validation||{},audit=qualification.auditUniverse||{};
  const qualificationValid=qualification.schemaVersion===1&&qv.passed===true&&audit.complete===true&&
   audit.generatedAt&&audit.discoveredCandidateCount===qv.discoveredWallets&&audit.auditedCandidateCount===qv.auditedWallets&&
   qv.auditedWallets===qv.discoveredWallets&&qv.fullyAuditedWallets+qv.failedWalletAudits===qv.auditedWallets&&
   qualification.auditSummary?.earlyExitsIncluded===false&&validRules(qualification.qualification)&&
   Array.isArray(qualification.qualifiedWallets)&&qualification.qualifiedWallets.length===Number(qv.qualifiedWallets);
  const validBoard=(board,period)=>board.period===period&&board.generatedAt===qualification.generatedAt&&
   board.validation?.passed===true&&board.validation?.complete===true&&validRules(board.qualification)&&
   Array.isArray(board.traders)&&board.count===board.traders.length;
  if(!qualificationValid||!validBoard(week,"week")||!validBoard(month,"month"))throw new Error("No matching validated qualification and Top 100 snapshot is available.");
  qualifiedTraderStats=new Map();
  qualification.qualifiedWallets.forEach((row,index)=>{
   const wallet=String(row.wallet||"").toLowerCase(),s=row.summary;
   if(/^0x[a-f0-9]{40}$/.test(wallet)&&s&&Number.isFinite(s.winRate)&&s.winRate>=0.9&&
      Number.isInteger(s.resolvedMarkets)&&s.resolvedMarkets>=5&&Number.isInteger(s.wins)&&
      Number.isInteger(s.losses)&&s.wins+s.losses===s.resolvedMarkets&&
      Math.abs(s.winRate-s.wins/s.resolvedMarkets)<1e-9){
    qualifiedTraderStats.set(wallet,{rank:index+1,winRate:s.winRate,resolvedMarkets:s.resolvedMarkets,wins:s.wins,losses:s.losses,reliabilityScore:reliabilityScore(s.wins,s.losses)});
   }
  });
  renderReliability(qualification);
  const candidates=[];let lastError=null;
  for(const prefix of ["provisional-consensus","consensus"]){
   try{
    const [status,data]=await Promise.all([json("./data/"+prefix+"-status.json"),json("./data/"+prefix+".json")]);
    const isProvisional=prefix==="provisional-consensus";
    const basis=data.qualificationBasis||{};
    const valid=status.state==="success"&&status.validation?.passed===true&&
     (isProvisional?status.provisional===true:data.provisional!==true)&&
     data.generatedAt===status.generatedAt&&data.validation?.passed===true&&data.validation?.complete===true&&
     Array.isArray(data.signals)&&data.signalCount===data.signals.length&&
     data.walletsChecked===data.qualifiedWalletsConsidered&&data.walletsChecked===status.consensusWalletsChecked&&
     (isProvisional||(Number.isInteger(qv.failedWalletAudits)&&qv.failedWalletAudits>=0&&
       Number.isInteger(qv.fullyAuditedWallets)&&qv.fullyAuditedWallets+qv.failedWalletAudits===qv.auditedWallets&&
       qv.auditedWallets===qv.discoveredWallets))&&
     (!status.qualificationGeneratedAt||status.qualificationGeneratedAt===qualification.generatedAt)&&
     basis.auditedCandidateCount===qv.auditedWallets&&basis.discoveredCandidateCount===qv.discoveredWallets&&
     data.walletsChecked===qualification.qualifiedWallets.length&&
     data.signals.every(signal=>{const q=signal.executionQuality,g=signal.tradeGate;return q&&["pass","caution","fail","unavailable"].includes(q.status)&&g&&["approved","research_only","rejected"].includes(g.decision)&&typeof g.eligible==="boolean";});
    if(!valid)throw new Error(prefix+" failed cross-file validation.");
    candidates.push({status,data,isProvisional});
   }catch(e){lastError=e;}
  }
  if(!candidates.length){
   if(!Number.isInteger(qv.auditedWallets)||qv.auditedWallets!==qv.discoveredWallets||
      !Number.isInteger(qv.failedWalletAudits)||!Number.isInteger(qv.fullyAuditedWallets)||
      qv.fullyAuditedWallets+qv.failedWalletAudits!==qv.auditedWallets){
    throw new Error("The 20,000-candidate qualification audit is incomplete or inconsistent. Incomplete wallet histories are excluded; a matching validated consensus snapshot is required.");
   }
   throw lastError||new Error("No complete consensus snapshot is available.");
  }
  // Keep the broader provisional sample visible, and merge in newer official signals.
  const selected=candidates.find(candidate=>candidate.isProvisional)||candidates[0];
  const official=candidates.find(candidate=>!candidate.isProvisional);
  if(official){
   const merged=new Map(selected.data.signals.map(signal=>[String(signal.conditionId),signal]));
   for(const signal of official.data.signals){
    const key=String(signal.conditionId);
    const prior=merged.get(key);
    if(!prior||Date.parse(official.status.completedAt||official.status.generatedAt)>=Date.parse(selected.status.completedAt||selected.status.generatedAt))merged.set(key,signal);
   }
   selected.data.signals=[...merged.values()];
   selected.data.signalCount=selected.data.signals.length;
   selected.data.mergedOfficialScanAt=official.status.completedAt||official.status.generatedAt;
  }
  // Older published snapshots predate the required same-share exit-liquidity check.
  // Keep their consensus visible for research, but fail closed until a v2 book snapshot arrives.
  for(const signal of selected.data.signals){
   if(![2,3].includes(signal.executionQuality?.modelVersion)){
    signal.executionQuality={modelVersion:2,status:"unavailable",reason:"Awaiting refreshed two-sided entry/exit order-book evidence; this snapshot predates exit-liquidity validation.",observedAt:signal.executionQuality?.observedAt||null};
    signal.tradeGate={decision:"rejected",eligible:false,rejectReasons:["Execution evidence predates the required two-sided entry/exit liquidity check."],reviewReasons:[],largestTraderShare:signal.tradeGate?.largestTraderShare??null,checkedAt:new Date().toISOString(),policy:{requiresExecutionPass:true,requiresIndependentPositiveExpectedValue:true}};
   }
  }
  activeHistoryFile=selected.isProvisional?"./data/provisional-consensus-history.json":"./data/consensus-history.json";
  renderConsensus(selected.data);
  await loadHistory();
  if(statusTarget){
   const ageMinutes=Math.max(0,Math.round((Date.now()-Date.parse(selected.status.completedAt||selected.status.generatedAt))/60000));
   statusTarget.className="feed-note"+(ageMinutes>30?" feed-stale":"");
   statusTarget.textContent=(selected.isProvisional?"PROVISIONAL SAMPLE — ":"")+"Last successful scan: "+new Date(selected.status.completedAt||selected.status.generatedAt).toLocaleString()+" · "+ageMinutes+" min ago · "+Number(selected.status.qualifiedWallets||0).toLocaleString()+" qualified traders checked."+(selected.isProvisional?" This uses only successfully audited qualified traders, not the complete leaderboard universe.":"");
  }
 }catch(error){
  if(statusTarget){statusTarget.className="feed-note";statusTarget.textContent=error?.message||"Consensus markets could not be loaded.";}
  const target=$("#consensus-markets");if(target){target.className="empty";target.textContent="No verified consensus markets are available yet.";}
 }
}
async function start(){
 try{
  const qualification=await json("./data/qualification.json");
  const validQualification=q=>q?.minimumWinRate===0.9&&q?.minimumResolvedMarkets===5&&q?.lookbackDays===60&&q?.earlyExitsCounted===false&&q?.settlementIntegrityRequired===false;
  const audit=qualification.auditUniverse||{},v=qualification.validation||{};
  const validArtifact=qualification.schemaVersion===1&&v.passed===true&&audit.complete===true&&
   audit.generatedAt&&audit.discoveredCandidateCount===v.discoveredWallets&&audit.auditedCandidateCount===v.auditedWallets&&
   v.auditedWallets===v.discoveredWallets&&v.fullyAuditedWallets+v.failedWalletAudits===v.auditedWallets&&
   qualification.auditSummary?.earlyExitsIncluded===false&&validQualification(qualification.qualification);
  if(!validArtifact)throw new Error("The last completed qualification artifact has not passed validation.");
  const [week,month]=await Promise.all([json("./data/qualified-week.json"),json("./data/qualified-month.json")]);
  const validBoard=(board,period)=>board.schemaVersion===1&&board.period===period&&board.generatedAt===qualification.generatedAt&&
   board.validation?.passed===true&&board.validation?.complete===true&&validQualification(board.qualification)&&
   Array.isArray(board.traders)&&board.count===board.traders.length&&
   board.traders.every((t,i)=>t.rank===i+1&&Number.isFinite(t.winRate)&&t.winRate>=0.9&&Number.isInteger(t.resolvedMarkets)&&t.resolvedMarkets>=5&&
    Number.isInteger(t.wins)&&Number.isInteger(t.losses)&&t.wins+t.losses===t.resolvedMarkets&&
    Math.abs(t.winRate-t.wins/t.resolvedMarkets)<1e-9&&Number.isFinite(t.leaderboardPnl));
  if(!validBoard(week,"week")||!validBoard(month,"month"))throw new Error("The published Top 100 data did not pass matching-snapshot validation.");
  const period=$("#leader-period");
  const show=()=>render(period?.value==="month"?month.traders:week.traders);
  show();if(period)period.addEventListener("change",show);
  const panel=$(".status");if(panel)panel.classList.add("status-success");
  set("#status-title","Top 100 — last validated snapshot");
  const failed=Number(v.failedWalletAudits||0),fully=Number(v.fullyAuditedWallets||0),total=Number(v.discoveredWallets||0);
  set("#status-detail","Showing traders with at least 90% wins across 5 or more resolved markets in the last 60 days. Early exits are excluded from settled-market win-rate calculations. "+fully.toLocaleString()+" complete wallet histories; "+failed.toLocaleString()+" incomplete histories excluded from "+total.toLocaleString()+" discovered candidates. A newer qualification run may still be in progress; this is the last matching validated snapshot.");
  set("#last-scan",new Date(qualification.generatedAt).toLocaleString());
 }catch(error){
  const panel=$(".status");if(panel)panel.classList.remove("status-success");
  set("#status-title","Top 100 not yet verified");
  set("#status-detail",error?.message||"The latest qualification snapshot could not be loaded.");
  set("#last-scan","Not yet available");
  const target=$("#leaderboard");if(target){target.className="empty";target.textContent="Waiting for a complete, verified Top 100 scan.";}
 }
}
for(const selector of ["#consensus-category","#consensus-min-traders","#consensus-sort","#execution-filter","#consensus-tier","#consensus-search"]){
 $(selector)?.addEventListener("change",()=>{if(latestConsensus)renderConsensus(latestConsensus);});
}
$("#consensus-refresh")?.addEventListener("click",async()=>{
 const button=$("#consensus-refresh");if(button){button.disabled=true;button.textContent="Refreshing…";}
 await loadConsensus();
 if(button){button.disabled=false;button.textContent="Refresh now";}
});
start();
loadConsensus();
loadHistory();
loadLivePerformance();
setInterval(loadConsensus,5*60*1000);
setInterval(loadHistory,5*60*1000);
setInterval(loadLivePerformance,60*1000);
