import test from "node:test";
import assert from "node:assert/strict";
import { qualifyWalletAudit } from "./audit-wallet.js";

test("qualifies 90% realized market P&L across at least five closed markets", () => {
  assert.deepEqual(qualifyWalletAudit({complete:true,summary:{complete:true,resolvedMarkets:10,winRate:0.9}}),
    {qualified:true,reason:"all_thresholds_met"});
});
test("rejects incomplete, undersampled, and low-win-rate records", () => {
  assert.equal(qualifyWalletAudit({complete:false,summary:{complete:true,resolvedMarkets:10,winRate:1}}).reason,"incomplete_audit");
  assert.equal(qualifyWalletAudit({complete:true,summary:{complete:true,resolvedMarkets:4,winRate:1}}).reason,"insufficient_resolved_markets");
  assert.equal(qualifyWalletAudit({complete:true,summary:{complete:true,resolvedMarkets:10,winRate:0.89}}).reason,"win_rate_below_threshold");
  assert.equal(qualifyWalletAudit({complete:true,summary:{complete:true,resolvedMarkets:10,winRate:null}}).qualified,false);
});
test("early exits are included in the realized closed-market score", () => {
  assert.equal(qualifyWalletAudit({complete:true,summary:{complete:true,resolvedMarkets:8,winRate:1,earlyExitsCounted:12}}).qualified,true);
});
