import test from "node:test";
import assert from "node:assert/strict";
import { validateQualifiedBoard, qualifiedWalletsFromBoards, qualifiedWalletsFromQualification } from "./consensus-run.js";

const wallet = "0x" + "a".repeat(40);
const generatedAt = "2026-11-27T21:38:44.000Z";
const row = {
  wallet, username: "Trader",
  winRate: 0.95, resolvedMarkets: 20, wins: 19, losses: 1,
  earlyExitsCounted: 4,
};
const board = (period = "week", overrides = {}) => ({
  schemaVersion: 1, period, generatedAt, count: 1,
  validation: { passed: true, complete: true },
  qualification: {
    minimumResolvedMarkets: 5, minimumWinRate: 0.9,
    lookbackDays: 60, earlyExitsCounted: false,
    settlementIntegrityRequired: false,
  },
  traders: [{ ...row }],
  ...overrides,
});

test("accepts a fresh board using settled outcomes and excludes early exits", () => {
  assert.equal(validateQualifiedBoard(board(), "week", generatedAt).length, 1);
});

test("rejects a stale board even when its rows look qualified", () => {
  assert.throws(
    () => validateQualifiedBoard(board("week", { generatedAt: "2026-11-26T00:00:00.000Z" }), "week", generatedAt),
    /stale or incomplete/,
  );
});

test("accepts an early-exit diagnostic count without adding it to the settled win-rate denominator", () => {
  const valid = board();
  valid.traders[0].earlyExitsCounted = 1;
  assert.equal(validateQualifiedBoard(valid, "week", generatedAt).length, 1);
});

test("rejects a trader below the 90 percent or 5 resolved-market thresholds", () => {
  const invalid = board();
  invalid.traders[0].winRate = 0.89;
  assert.throws(() => validateQualifiedBoard(invalid, "week", generatedAt), /non-qualified trader/);
});

test("merges weekly and monthly boards by unique wallet only after validation", () => {
  const week = board();
  const month = board("month");
  const wallets = qualifiedWalletsFromBoards(week, month);
  assert.equal(wallets.length, 1);
  assert.equal(wallets[0].wallet, wallet);
});


test("consensus uses the full verified qualification list rather than only the Top 1000 display boards", () => {
  const qualification = {
    schemaVersion: 1,
    generatedAt,
    qualification: {
      minimumResolvedMarkets: 5, minimumWinRate: 0.9,
      lookbackDays: 60, earlyExitsCounted: false,
      settlementIntegrityRequired: false,
    },
    auditUniverse: { generatedAt: generatedAt, complete: true, auditedCandidateCount: 2, discoveredCandidateCount: 2 },
    validation: { passed: true, allWalletAuditsComplete: true, auditedWallets: 2, discoveredWallets: 2, fullyAuditedWallets: 2, failedWalletAudits: 0 },
    qualifiedWallets: [{
      wallet, username: "Trader",
      summary: { wins: 19, losses: 1, resolvedMarkets: 20, winRate: 0.95 },
    }],
  };
  const wallets = qualifiedWalletsFromQualification(qualification, generatedAt, 1, generatedAt);
  assert.equal(wallets.length, 1);
  assert.equal(wallets[0].wallet, wallet);
});


test("accepts the full 20K audit universe while excluding incomplete wallet rows", () => {
  const qualification = {
    schemaVersion: 1,
    generatedAt,
    qualification: {
      minimumResolvedMarkets: 5, minimumWinRate: 0.9,
      lookbackDays: 60, earlyExitsCounted: false,
      settlementIntegrityRequired: false,
    },
    auditUniverse: { generatedAt, complete: true, auditedCandidateCount: 2, discoveredCandidateCount: 2 },
    validation: { passed: true, allWalletAuditsComplete: false, auditedWallets: 2, discoveredWallets: 2, fullyAuditedWallets: 1, failedWalletAudits: 1 },
    qualifiedWallets: [{
      wallet, username: "Trader",
      summary: { wins: 19, losses: 1, resolvedMarkets: 20, winRate: 0.95 },
    }],
  };
  assert.deepEqual(
    qualifiedWalletsFromQualification(qualification, generatedAt, 1, generatedAt),
    [{ wallet, username: "Trader", summary: { wins: 19, losses: 1, resolvedMarkets: 20, winRate: 0.95 } }],
  );
});


test("allows only explicitly provisional scans to use the successfully audited subset", () => {
  const qualification = {
    schemaVersion: 1,
    generatedAt,
    qualification: {
      minimumResolvedMarkets: 5, minimumWinRate: 0.9,
      lookbackDays: 60, earlyExitsCounted: false,
      settlementIntegrityRequired: false,
    },
    auditUniverse: { generatedAt, complete: true, auditedCandidateCount: 2, discoveredCandidateCount: 2 },
    validation: { passed: true, allWalletAuditsComplete: false, auditedWallets: 2, discoveredWallets: 2, fullyAuditedWallets: 1, failedWalletAudits: 1 },
    qualifiedWallets: [{
      wallet, username: "Trader",
      summary: { wins: 19, losses: 1, resolvedMarkets: 20, winRate: 0.95 },
    }],
  };
  const wallets = qualifiedWalletsFromQualification(qualification, generatedAt, 1, generatedAt, { allowIncomplete: true });
  assert.equal(wallets.length, 1);
  assert.equal(wallets[0].wallet, wallet);
});
