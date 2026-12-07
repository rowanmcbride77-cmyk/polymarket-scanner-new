# Polymarket Consensus & Combo Scanner

A static dashboard for trader performance, same-side consensus and low-cost high-multiplier combo opportunities.

## Trader qualification
- The current proof-of-concept discovers and audits **up to 20,000 unique wallets** from Polymarket's official daily, weekly, monthly, and all-time overall P&L leaderboards. It paginates each period (up to 400 pages per period), deduplicates the combined results, and ranks candidates by best leaderboard rank then average rank.
- Audit the trailing **60 days** of resolved-market settlement evidence.
- Require **90%+ settlement win rate** and at least **5 resolved markets**.
- **Exclude every position exited before the market actually resolves** from wins, losses, resolved-market denominator and win rate. Early exits are recorded only as an exclusion diagnostic; the market's eventual result is not credited to the trader.
- Require complete position snapshots and resolution evidence for each counted result. Missing or conflicting evidence is excluded, never guessed. Official full-universe qualification is published only when all 20,000 candidate wallet audits are complete. Incomplete histories remain in the resumable checkpoint and are retried; they are never silently dropped to make a partial audit look complete. A separate provisional mode may use only successfully audited wallets while the full audit is running; it is labeled provisional and never substitutes for the official result.
- Position history is currently capped at **100 pages per status**. If a checkpoint was created with a lower cap, the next run retries previously incomplete wallets using the expanded cap before final qualification.

The weekly/monthly Top 100 boards are display rankings only. Consensus scanning uses the complete qualified-wallet list from the full audit, not just traders who fit on those Top 100 display boards. A board can contain fewer than 100 traders if fewer pass.

## Consensus markets
- Only qualified wallets are considered.
- Require a BUY in the last **60 minutes**, at least **$10 per wallet**, and proof the exact outcome token is still held.
- Require at least **2 distinct wallets** on the same outcome.
- Exclude markets where wallets hold both outcomes or qualified buyers split across outcomes.
- Limit to active sports, esports and crypto markets resolving within **24 hours**.
- Exclude politics/government and duplicate representations of the same event/market.

## Combo opportunities
- Fetch public combo-position records for the qualified-wallet universe.
- Show currently held combos with a verified **$5–$100 entry**.
- Default to at least **10× potential gross payout**; the dashboard allows 5×, 10×, 20× and 50× filters.
- Calculate the potential payout as current combo shares × $1 per winning share. Do not use undocumented payout fields.
- Display each trader's 30-day combo wins/losses/partials and sample size as context. **No arbitrary minimum combo win-rate is required.**
- Label potential payout/profit as estimates, never realized returns.

## Pipeline
1. Discover up to 20,000 unique wallets from the official daily, weekly, monthly, and all-time overall leaderboard pages.
2. Audit the full discovered candidate set with 60-day settlement evidence. The official result is withheld until every candidate audit is complete; every displayed trader must pass 90%+ and 5+ resolved markets; early exits do not count.
3. Retry previously incomplete wallet histories when a larger pagination cap is configured; never turn an incomplete audit into a qualified result.
4. Check only settlement-qualified wallets for last-hour BUY activity and current holdings.
5. Verify Gamma market state, exact outcome token, allowed category and 24-hour resolution window.
6. Validate output schemas and publish only after the full candidate set has terminal audit results and all displayed traders pass qualification.

A zero-signal result is valid if no market meets the filters. It must not be replaced with fabricated signals. Consensus counts include **only** traders who independently passed the same 90% / 5 resolved-market settlement qualification. A signal's YES/NO counts represent verified current holdings and recent buys by those qualified traders only. The audit pipeline automatically processes the full discovered candidate pool in resumable batches; 20,000 is the current discovery target; the audit universe is capped at 20,000 unique official leaderboard wallets.

## Feature 4: historical probability calibration

Live consensus signals are compared with prior resolved consensus signals in the same category and a nearby entry-price range. The model requires at least 100 matched resolved outcomes and an effective sample size of 50 before reporting a calibrated historical outcome rate and conservative 90% lower bound. This is a conditional research estimate, not a guaranteed fair probability. It never substitutes trader win rates or current market-implied probability for an independent estimate.

The scanner reads the token-specific CLOB fee-rate endpoint and can calculate conservative net edge only when both that fee rate and an executable buy VWAP are available. The trade gate still requires positive net edge and fresh passing execution evidence. The initial history file has no resolved signals yet, so probability calibration will remain unavailable until the scanner accumulates resolved observations.
