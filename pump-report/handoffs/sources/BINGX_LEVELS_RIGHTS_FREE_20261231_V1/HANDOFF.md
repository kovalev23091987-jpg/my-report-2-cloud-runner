# BingX v1 levels: auth, recurring cost and Telegram rights

Status: `DOCUMENTARY_ONLY; HOLD; NO PROVIDER OR MARKET DATA CALL`.

## Official documentation

**Endpoint contract.** The current BingX Developer API reference identifies `GET /openApi/swap/v1/liquidation/levels` as signed, Read-permission access, with HMAC-SHA256 authentication, required `symbol` and millisecond `timestamp`, and a documented limit of 2 requests/second per UID. The response includes `symbol`, `updateTime` (milliseconds), `refreshSeconds` (documented as 300), `currentPrice`, and price-ordered points (`price`, `currentIntensity`, `cumulativeLong`, `cumulativeShort`). The reference explicitly sets `intensityUnit=modelIntensity`; this is not a USD liquidation amount. It says to use `chartSymbols` to check supported pairs. The exact endpoint page has no displayed publication/update date; checked 2026-12-31: [BingX endpoint reference](https://developers.bingx.com/api-docs?id=swap-v1-liquidation-levels&view=docs).

**Key and Free status.** BingX's API FAQ, displayed as updated 2026-12-02, says API key creation is through logged-in API Management and may require account/security verification; new keys default to read-only. It also says some market-data endpoints are public, while each endpoint's signature label controls. This endpoint is marked signed. The reviewed endpoint reference and FAQ state no recurring Free plan, fee, or continuing no-cost entitlement for this route. Permanent Free/zero-cost access is therefore `UNKNOWN`, not established by the 2/s rate limit or the existence of API documentation. No account, key, key metadata, or secret was checked: [BingX API FAQ](https://bingx.com/en/support/articles/18616973128975).

**Data use and redistribution.** The current [BingX Customer Agreement](https://bingx.com/en/support/articles/360033286474-user-agreement) shows “Latest Update Date: 2026-12-28 (UTC+8).” Its access license describes personal/internal use; §6.2 addresses commercial uses of Company data and requires written consent for the listed use. That list includes storing, further transmitting, disseminating, broadcasting, publishing, and creating derivative works; the clause ends “without the Company’s prior written consent.”

**Interpretation boundary.** The agreement does not specifically classify an automated, non-monetized owner-only Telegram card, a closed channel with other subscribers, internal model training, derived `modelIntensity` bands, or a proposed retention period. Whether any such use falls within the clause is `UNRESOLVED`; the docs do not establish permission. Do not treat API-key access as redistribution consent. The actual Telegram audience and monetization status also need to be stated in any permission request.

## Project consequence and minimum gates

- `AUTH`: verify an already authorized BingX account/key path with Read scope and confirm the account's current/continuing no-cost entitlement. Do not create a key or expose its value.
- `RIGHTS`: obtain written BingX confirmation covering automated reads, snapshot retention duration, transformation/internal learning, and the actual Telegram audience (owner-only versus other subscribers; monetization status).
- `ROOT ADMISSION`: separately approve the exact provider purpose/route and whole-budget use, then establish exact-symbol support before the first one-per-candidate levels read. Documentation is not an admission. The accepted source handoff says the candidate remains default-off: Worker credential injection and the positive provider-policy admission are absent on the pinned main.

Even after these gates, the V1 response is only a relative model-intensity diagnostic. It cannot support an absolute USD-size claim or the project's monetary “large zone” threshold without independent calibration/size evidence.

## Evidence pins and limits

- Main checked: `d80714371230750f1768972b9d414c319b245eaa`; 24/24 named guards and the four current authority files were read at that exact main. ROOT phase lease was expired (`expires_ts=1798709840587`, expected main `b412a16b...`) and was not revived; execution lock inactive; phase fence null.
- Prior source-only integration handoff: `pump-report/handoffs/sources/BINGX_LEVELS_INDEX_WIRING_20261231_V1/HANDOFF.md`, blob `2e1720ddc80009920863986a049d3c14537cf835`. It records the candidate as non-production-admitted and default-off; this documentary package does not change it.
- No market/provider/API data endpoint, account, key, Worker, SQL/D1, Telegram, Cloudflare, tests, or runtime changes were performed for this package. Official documentation reads do not prove a specific symbol is currently supported or an account has access.

Prepared under a new bounded SOURCE lease, acquired 2026-12-31 14:10:49 UTC against main `d80714371230750f1768972b9d414c319b245eaa`; lease expiry 15:10:49 UTC. The invalid-timestamp first acquire attempt is preserved under `pump-report/checkpoints/archive/OFFLINE_SOURCE_WORKER_LEASE_FAILED_TIMESTAMP_1798726039000.json`; it was not treated as an active lease.
