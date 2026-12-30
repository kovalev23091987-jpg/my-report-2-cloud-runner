# BingX forced-order feed — SOURCE qualification

Retrieved: 2026-12-30 (official docs; no market/provider endpoint calls).
Base: current main 58d5a1fb7b11237d723882fcdee3a931f2c99dea. Scope: archive-first + official-doc-only assessment; no account, key, API/data/WS, test, or runtime action.

## Archive-first
No exact accepted handoff for a public BingX futures forced-liquidation event feed was found in the checked saved `pump-report/handoffs/sources/**` and `.../root/**` search for `forceOrders`, `liquidation/statistics`, `liquidationStats`, and `allLiquidation`. Earlier conversational references to forceOrders/statistics are not treated as an accepted public-feed proof.

## What the official API documents
- Swap Trade API reference §12: `GET /openApi/swap/v2/trade/forceOrders`, query `symbol` (optional), `currency` (USDT/USDC), `autoCloseType` (LIQUIDATION/ADL), `startTime`/`endTime` (ms), `limit` default 50/max 100; rate 10/s per UID. The route returns an unordered array, defaulting to the last 7 days, with the same fields as Order History.
- Inherited order fields: `symbol`, `orderId`, `side`, `positionSide`, `type`, `origQty`, `executedQty`, `price`, `avgPrice`, `status`, `time`, `updateTime`. Docs define time as order-placement ms and updateTime as last-update ms. No liquidation-trigger price is documented here. Exact quantity unit and price/quote denomination are not defined by this endpoint schema; do not infer them from the settlement currency or names. A 100-row maximum and no pagination/completeness contract leave full-history coverage UNKNOWN. The docs specify the default 7-day window, not a maximum retention horizon.
- Auth reference: authenticated routes require API key, HMAC-SHA256 signature and ms timestamp; newly created keys default to read-only. Rate limit is not a free/public entitlement. The route is in the authenticated swap trade/account surface and has no documented market-wide/public WS topic. Optional symbol is a filter, not evidence that the route reports other users' events.
- Separate account fill history `GET /openApi/swap/v2/trade/allFillOrders` is documented as account history, with 30-day retention, `tradingUnit=COIN|CONT`, and fields including `filledTime`, `volume`, `price`, `amount`, `liquidatedPrice`, and `liquidatedMarginRatio`. The doc names the unit selector but does not define each response amount field's denomination in the listed schema. This is richer evidence for that account's past fills only, not public market-wide labels.
- The product announcement's liquidation statistics are aggregate long/short amounts by period, not individual forced-order events. The announcement's map is an estimated future-level product; neither route should be conflated with forceOrders.

## Qualification
- Past labels: HOLD as a market-wide training source. An authenticated account endpoint may expose that account's own forced orders/fills for a symbol and time range; it cannot establish that no liquidation occurred market-wide and may miss other participants. Event-trigger clock, exact size/price units, completeness beyond the query cap, and training/storage permission are not established for forceOrders.
- Future map: NO. A past event/order feed is not a projected liquidation-price map.
- Rights: current Customer Agreement §§6.1–6.2 gives personal/internal use framing but also bars downloading/storing, derivative works and publication of Properties without prior written consent; do not infer that internal model training or Telegram use is allowed. Treat both as HOLD pending written confirmation of applicability/permission.

## Smallest next gate
Before any request, obtain written BingX confirmation covering automated read-only collection, retention for internal training, and derived private Telegram output; separately establish precise units/event-clock/completeness for the selected route. Then ROOT must record fresh provider/purpose and whole-budget/runtime admissions. This package authorizes no call.

Sources:
- https://github.com/BingX-API/api-ai-skills/blob/main/skills/swap-trade/api-reference.md — §12, §13 (reviewed 2026-12-30).
- https://github.com/BingX-API/api-ai-skills/blob/main/skills/references/authentication.md — private endpoint requirements and default read-only permission (reviewed 2026-12-30).
- https://bingx.com/ru/support/articles/18417651640079/ — liquidation-map/statistics product description (reviewed 2026-12-30).
- https://bingx.com/en/support/articles/360033286474-user-agreement — Customer Agreement, latest update shown 2026-12-28, §§6.1–6.2 (reviewed 2026-12-30).
