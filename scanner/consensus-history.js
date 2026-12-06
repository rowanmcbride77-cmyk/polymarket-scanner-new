import { summarizeConsensusBacktest, summarizeExecutionBacktest } from "./backtest.js";
// Recompute probability-calibration benchmarks from the archived event-time sample on each refresh.
function arr(v){if(Array.isArray(v))return v;if(typeof v!=="string")return[];try{const x=JSON.parse(v);return Array.isArray(x)?x:[]}catch{return[]}}
function priceFor(m,t){if(!m)return null;const ids=arr(m.clobTokenIds).map(String),p=arr(m.outcomePrices).map(Number),i=ids.indexOf(String(t));return i>=0&&Number.isFinite(p[i])&&p[i]>=0&&p[i]<=1?p[i]:null}
function resultFor(m,t){if(m?.closed!==true)return null;const ids=arr(m.clobTokenIds).map(String),p=arr(m.outcomePrices).map(Number),i=ids.indexOf(String(t));if(i<0||p.length!==ids.length||p.some(x=>!Number.isFinite(x)))return null;const w=p.filter(x=>x>=.99).length,l=p.filter(x=>x<=.01).length;if(w!==1||w+l!==p.length)return null;return p[i]>=.99?"win":"loss"}
function firstExecutionSnapshot(s){
 const q=s.executionQuality,b=q?.buy,fee=s.feeRateBps,target=Number(q?.targetUsd),filled=Number(b?.filledUsd),vwap=Number(b?.vwap);
 const complete=b?.complete===true&&Number.isFinite(filled)&&Number.isFinite(target)&&filled>=target;
 const usable=q?.status==="pass"&&complete&&Number.isFinite(vwap)&&vwap>0&&vwap<=1&&Number.isInteger(fee)&&fee>=0&&fee<=10000;
 return{status:q?.status??"unavailable",observedAt:q?.observedAt??null,targetUsd:Number.isFinite(target)?target:null,buyComplete:complete,filledUsd:Number.isFinite(filled)?filled:null,vwap:Number.isFinite(vwap)&&vwap>0&&vwap<=1?vwap:null,slippagePct:Number.isFinite(b?.slippagePct)?b.slippagePct:null,feeRateBps:Number.isInteger(fee)?fee:null,usableForSimulation:usable};
}
export function updateConsensusHistory(previous,signals,marketFacts,generatedAt){
 const map=new Map((Array.isArray(previous?.signals)?previous.signals:[]).filter(r=>r?.signalId).map(r=>[r.signalId,r]));
 for(const s of signals){const id=String(s.conditionId).toLowerCase()+":"+String(s.tokenId),m=marketFacts.get(String(s.conditionId).toLowerCase()),p=priceFor(m,s.tokenId),r=map.get(id);
 if(!r){
   const snapshot=resultFor(m,s.tokenId)===null?firstExecutionSnapshot(s):null;
   map.set(id,{signalId:id,conditionId:String(s.conditionId).toLowerCase(),tokenId:String(s.tokenId),outcome:s.outcome,marketTitle:s.marketTitle,marketSlug:s.marketSlug??"",category:s.category,endDate:s.endDate,firstSeenAt:generatedAt,lastSeenAt:generatedAt,firstObservedPrice:p,latestObservedPrice:p,firstObservedTraderCount:s.qualifiedWalletCount,latestObservedTraderCount:s.qualifiedWalletCount,firstObservedMarkedValueUsd:s.totalUsd,latestObservedMarkedValueUsd:s.totalUsd,observations:1,status:"tracking",result:null,resolvedAt:null,priceSource:"Gamma outcomePrices snapshot; indicative, not executable",firstExecutionAttempt:snapshot,firstObservedExecution:snapshot?.usableForSimulation?snapshot:null,firstExecutableObservedAt:snapshot?.usableForSimulation?snapshot.observedAt:null});
 }
 else{r.lastSeenAt=generatedAt;r.latestObservedPrice=p;r.latestObservedTraderCount=s.qualifiedWalletCount;r.latestObservedMarkedValueUsd=s.totalUsd;r.observations=Number(r.observations||0)+1;r.marketTitle=s.marketTitle||r.marketTitle;r.endDate=s.endDate||r.endDate;
 if(r.status!=="resolved"&&resultFor(m,s.tokenId)===null){
   const snapshot=firstExecutionSnapshot(s);
   if(!r.firstExecutionAttempt)r.firstExecutionAttempt=snapshot;
   // Preserve the first usable execution snapshot, not an unavailable first attempt.
   // The original signal timestamp and market price remain unchanged.
   if(!r.firstObservedExecution&&snapshot.usableForSimulation){
     r.firstObservedExecution=snapshot;
     r.firstExecutableObservedAt=snapshot.observedAt;
   }
 }}}
 for(const r of map.values()){const m=marketFacts.get(String(r.conditionId).toLowerCase());if(!m)continue;const p=priceFor(m,r.tokenId);if(p!==null)r.latestObservedPrice=p;const result=resultFor(m,r.tokenId);if(result&&r.status!=="resolved"){r.status="resolved";r.result=result;r.resolvedAt=generatedAt}}
 const signalsOut=[...map.values()].sort((a,b)=>Date.parse(b.firstSeenAt)-Date.parse(a.firstSeenAt)),resolved=signalsOut.filter(r=>r.status==="resolved"&&(r.result==="win"||r.result==="loss")),wins=resolved.filter(r=>r.result==="win").length,losses=resolved.length-wins;
 return{schemaVersion:1,generatedAt,methodology:{identity:"conditionId + outcome tokenId; each distinct market-side opportunity counted once",entry:"First observed Gamma outcomePrices snapshot at first successful scanner observation",entryPriceWarning:"Indicative snapshot, not bid/ask or guaranteed executable fill; no fees, spread, slippage, or ROI inferred",resolution:"Closed market with exactly one outcome price >=0.99 and all others <=0.01",strategy:"Equal-weight signal outcome tracking; no hypothetical position size or return calculation"},summary:{totalSignals:signalsOut.length,tracking:signalsOut.filter(r=>r.status==="tracking").length,resolved:resolved.length,wins,losses,winRate:resolved.length?wins/resolved.length:null},backtest:summarizeConsensusBacktest(signalsOut),executionBacktest:summarizeExecutionBacktest(signalsOut),signals:signalsOut}}
export function historyConditionIds(h){return[...new Set((h?.signals??[]).filter(r=>r?.status!=="resolved").map(r=>String(r.conditionId??"").toLowerCase()).filter(Boolean))]}
