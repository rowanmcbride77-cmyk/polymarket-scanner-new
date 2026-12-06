# Verified Polymarket data sources

Last checked: 2026-11-18.

## Official Data API v2

Base URL: `https://data-api.polymarket.com`. The official v2 reference is https://data-api.polymarket.com/v2/docs.

Verified API contract details:
- Data routes are public and require no API key.
- Responses use a `data` envelope; paginated routes also include `pagination`.
- Pagination is cursor-only. Continue with `pagination.next_cursor` until it is `null`; do not send `offset`.
- Feed endpoints include `/v2/trades` and `/v2/activity`; wallet positions are served from `/v2/positions`.
- `/v2/positions` exposes `first_entry_at`, `last_event_at`, `current_size`, `redeemable`, `status`, `condition_id`, and `token_id`. Entry/event timestamps are Unix seconds; zero first-entry time means acquisition is not recorded.
- `REDEEMABLE` filters settled-but-unredeemed winning positions; `REDEEMABLE_LOST` is a separate filter for settled-but-unredeemed losing positions. The scanner queries both explicitly so losses cannot be silently omitted. Returned rows may echo status `REDEEMABLE`, so the source filter is preserved and cross-checked against token final payout.
- A `CLOSED` positions request can be bounded by `start` and `end` on `last_event_at`. The scanner only counts a closed position when its first entry predates the verified resolution and its last event is strictly after resolution. Pre-resolution closes and same-second ambiguous events are excluded.
- `/v2/tokens` provides token resolution state and `final_price`; `/v2/resolutions` provides the condition's verified resolution timestamp.
- On user-scoped `/v2/trades`, `start=1` requests full history; omitted or zero start is limited to a three-year lookback. The activity feed has the same documented start behavior. The qualification scanner does not replay full trade history.
- Re-send identical filters on each feed page.
- Retry 429 and retryable 503 responses using the `Retry-After` header.
- A missing/null numeric value is unavailable, not zero.
- Bare `size`/volume fields are shares; fields suffixed `_usdc` are USD-denominated.

## Gamma API

Base URL: `https://gamma-api.polymarket.com`. Used for market/event metadata, tags, categories, and event/market end dates. Gamma supports offset pagination with a documented maximum page size of 500 (distinct from Data API v2). The consensus stage requests tag metadata and requires an active, non-closed, order-book-enabled market.

## Important modeling constraint

A raw BUY or SELL is not proof of a settled win or loss. The scanner reconciles wallet position lifecycle, first-entry and last-event timestamps, token final payout, and authoritative resolution data. Early exits are excluded. Ambiguous same-second events, missing timestamps, missing token facts, resolution-state disagreements, and non-binary payouts fail closed. A position that cannot be proven held through resolution is not counted.

## Implementation status

The adapter in `scanner/data-api.js` implements the documented v2 envelope, cursor-only pagination, filter preservation, repeated-cursor protection, page-limit failure, and retry handling. The qualification path queries both explicit unredeemed settlement statuses plus bounded CLOSED positions rather than downloading and retaining each wallet's full activity history. The consensus path separately checks the last hour of BUY activity for qualified wallets and confirms that each counted wallet still holds the exact outcome token; mixed current holdings are excluded.


## Combo positions

The combo opportunity feed uses the public Data API v2 routes:
- `/v2/positions/combos?user={wallet}` for currently held combo positions.
- The same route with `status=RESOLVED_WIN,RESOLVED_LOSS,RESOLVED_PARTIAL` for the trader's resolved combo sample.
- Cursor pagination is followed for both queries; failed wallet requests are surfaced as incomplete coverage.

For an active combo, the scanner uses `entry_cost_usdc` (or documented gross entry cost when net entry is unavailable) and `current_size` shares. A winning binary combo share pays $1, so potential gross payout equals current shares. Potential profit is gross payout minus entry. No undocumented max-payout field is trusted. The trader's 30-day resolved combo W/L is descriptive only and is not a qualification threshold.

## Consensus probability calibration (Feature 4)

The consensus pipeline now evaluates each live signal against prior, resolved records in `site/data/consensus-history.json`. The calibration uses only previously recorded consensus signals from the same category, with first-observed outcome prices within 15 percentage points of the current signal. It weights closer prices more heavily, requires at least 100 matched resolved signals and an effective sample size of at least 50, and reports both the weighted outcome rate and a conservative 90% Wilson lower bound.

This is a conditional historical calibration of this scanner's own consensus-signal population. It is not a universal fair-value model and does not use qualified-trader win rates as a probability. Unresolved records, other categories, and distant price observations are excluded. If the sample threshold is not met, the probability remains unavailable.

The scanner also queries the token-specific public CLOB `GET /fee-rate?token_id=...` endpoint. It accepts the returned `base_fee` (or `fee_rate_bps`) only as an integer basis-point rate and fails closed if the response is missing or malformed. When both executable buy VWAP and this fee rate are available, net edge is calculated conservatively as: Wilson lower-bound probability − executable buy VWAP − (fee rate × VWAP × (1 − VWAP)). The pre-trade gate still requires a positive net edge plus fresh passing execution evidence. This excludes unmodeled external costs and is not a guarantee. Calibration is prospective: the current history snapshot has not yet accumulated resolved outcomes, so it will initially report insufficient history.
