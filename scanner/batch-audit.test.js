import test from "node:test";
import assert from "node:assert/strict";
import { auditCandidatesBatch } from "./batch-audit.js";

test("scores closed markets using net realized P&L and includes early exits", async () => {
  const wallet="0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const client={async collectPages(path,params){
    assert.equal(path,"/v2/positions");
    assert.equal(params.status,"CLOSED");
    return {rows:[
      {condition_id:"market-win",realized_pnl:8},
      {condition_id:"market-win",realized_pnl:-2},
      {condition_id:"market-loss",realized_pnl:-3},
      {condition_id:"market-loss",realized_pnl:1},
      {condition_id:"market-3",realized_pnl:2},
      {condition_id:"market-4",realized_pnl:2},
      {condition_id:"market-5",realized_pnl:2},
    ],pages:1,complete:true};
  }};
  const result=await auditCandidatesBatch([{wallet,username:"Trader"}],{
    client,concurrency:1,nowSeconds:1796000000,minimumResolvedMarkets:5,minimumWinRate:0.9,
  });
  assert.equal(result.complete,true);
  assert.equal(result.results[0].summary.wins,4);
  assert.equal(result.results[0].summary.losses,1);
  assert.equal(result.results[0].summary.resolvedMarkets,5);
  assert.equal(result.results[0].summary.earlyExitsCounted,7);
  assert.equal(result.results[0].qualification.qualified,false);
});
test("a wallet with fewer than five net closed markets does not qualify", async()=>{
 const wallet="0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
 const client={async collectPages(){return {rows:[{condition_id:"m1",realized_pnl:5}],pages:1,complete:true};}};
 const result=await auditCandidatesBatch([{wallet}],{client,concurrency:1,nowSeconds:1796000000});
 assert.equal(result.results[0].qualification.reason,"insufficient_resolved_markets");
});
