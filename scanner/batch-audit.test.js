import test from "node:test";
import assert from "node:assert/strict";
import { auditCandidatesBatch } from "./batch-audit.js";

test("scores closed markets by net realized P&L and includes early exits", async () => {
  const wallet = "0x" + "a".repeat(40);
  const rows = Array.from({length:5},(_,i)=>({
    proxy_wallet:wallet, condition_id:"0x"+String(i).padStart(64,"0"),
    token_id:String(100+i), status:"CLOSED", first_entry_at:1794000000,
    last_event_at:1794916900, realized_pnl:i===4?-2:1,
  }));
  const client = { async collectPages(path,params) {
    assert.equal(path,"/v2/positions"); assert.equal(params.status,"CLOSED");
    return {rows,pages:1,complete:true};
  }};
  const result=await auditCandidatesBatch([{wallet,username:"Trader"}],{
    client,nowSeconds:1796000000,minimumResolvedMarkets:5,minimumWinRate:0.8
  });
  assert.equal(result.complete,true);
  assert.equal(result.results[0].summary.wins,4);
  assert.equal(result.results[0].summary.losses,1);
  assert.equal(result.results[0].summary.resolvedMarkets,5);
  assert.equal(result.results[0].summary.earlyExitsCounted,5);
  assert.equal(result.results[0].qualification.qualified,true);
});

test("does not qualify a trader below the five-market minimum", async () => {
  const wallet="0x"+"b".repeat(40);
  const client={async collectPages(){return {rows:[{
    proxy_wallet:wallet,condition_id:"0x"+"c".repeat(64),token_id:"1",
    status:"CLOSED",first_entry_at:1794000000,last_event_at:1794916900,realized_pnl:5
  }],pages:1,complete:true};}};
  const result=await auditCandidatesBatch([{wallet}],{client,nowSeconds:1796000000});
  assert.equal(result.results[0].qualification.reason,"insufficient_resolved_markets");
});
