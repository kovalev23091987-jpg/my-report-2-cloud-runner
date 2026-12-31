# BingX levels source-index wiring

Status: `SOURCE_OFFLINE_ONLY_COMPLETE; NOT_PRODUCTION_ADMITTED`.

Base main: `d80714371230750f1768972b9d414c319b245eaa`. Code candidate commit: `4d92c26fe05073993e2f51947342d90f1de35934`. Scoped lease ref: `refs/heads/leases/report2-sources`, acquired at `412faf1f8dedae7685de17b7fb577b9446865fe2` by `CODEX:SOURCES:BINGX_LEVELS_INDEX_WIRING_20261231:1798723116000`.

The expired prior lease was preserved byte-for-byte at `pump-report/checkpoints/archive/OFFLINE_SOURCE_WORKER_LEASE_1798670237425.json` (Git blob `a28bd5e79e0ca5987cad7f3a4c7319e141ed22ce`). The new canonical lease blob is `0ed5e5ba24e473b0c75b153eb7cd947da2d65a89` (SHA-256 `ee34defae08f48fa8d6d8725cb260c2d8a47f292cac4d7784c5d288a14e800c9`).

## Source behavior

- No per-coin liquidation route row is required. With the optional `bingx_level_credentials` argument omitted or `null` (the current Worker behavior), the BingX source remains off and makes no signed dispatch.
- When credentials are explicitly injected by a future caller, the source derives eligibility from the verified instrument identity and run scope. It requires an exact `BINGX:USDT_M:<contractId>:<base>-USDT` tuple, matching native contract ID and symbol, `BINGX` perpetual venue, USDT quote/settle, underlying ID, identity evidence, and a valid `run_id`.
- Existing qualified Swole, Orderly, and Hyperliquid paths retain precedence. BingX is the fallback for an exact BingX candidate when those paths do not apply.
- The existing adapter sends one direct `/openApi/swap/v1/liquidation/levels` signed GET per exact candidate. It does not call `chartSymbols`; repeat reads coalesce in the same run and a new run gets a fresh adapter/read. The fake broker observed `estimated_cost.http = 1` and no retries.
- A valid response stays `CAPTURED_UNQUALIFIED`; raw points, `modelIntensity`, source clock and receipt are retained. Absolute amount and unit stay `null`; `publishable` stays `false`; no zones or dollar threshold are generated.
- HTTP/API errors, malformed data, empty/missing/duplicate exact-symbol rows and unverified identity remain fail-closed. No case is upgraded to `UNSUPPORTED_CONFIRMED`.

## Verification

Affected command: `node --test pump-report/tests/sources/bingx-liquidation-levels-index.test.mjs pump-report/tests/sources/bingx-liquidation-levels.test.mjs` — **8/8 PASS**. `git diff --check` — **PASS**. Synthetic fixtures only; no provider, market, key, Worker, SQL, Telegram or Cloudflare calls.

Changed files:

- `pump-report/sources/index.mjs` — Git blob `eb230304df0945de90c74dd9015e951bdcac8b44`; SHA-256 `1db18eae299b216dd011af10dc85b285de70298303c92beadd87b97790c3478f`.
- `pump-report/tests/sources/bingx-liquidation-levels-index.test.mjs` — Git blob `f052208c6d05c8ac9f629ba36ae1189a23af242e`; SHA-256 `86de4d7330101d2c68778954b2c14851263ec6879f870ea9f182a21778f0dc5c`.

## Root integration gates

- `runtime/worker.mjs` does not pass `bingx_level_credentials`; `runtime/runner.mjs` on this base does not call `sources.getLiquidations`. No production wiring was added.
- `runtime/provider-policy.mjs` excludes `/openApi/swap/v1/liquidation/levels` from BingX `allowed_paths`; `runtime/production-policy.mjs` does not admit it. The signed broker must reject live use until ROOT provides a separate positive provider-purpose admission. This source package does not change policy or credentials.
- `CAPTURED_UNQUALIFIED` is not in `contracts/index.mjs` `MAP_STATUSES`. ROOT must keep the captured source result in diagnostic coverage or add a safe separate representation before placing it in analytics input; do not pass it as a normal map status.
- Current-main read-only blob pins: `runtime/runner.mjs` `ba72d102f364f706c43306c9b89ad6e0a3018ceb`; `runtime/worker.mjs` `e65b6452f45e0e6ebb8ea8a19e3e165e97c66225`; `runtime/provider-policy.mjs` `7270572633e57245c4b18ece98b7750172b919e2`; `runtime/production-policy.mjs` `5d3cbfb40b4519b6c73bcbabee17e2f0e04a18d9`; `contracts/index.mjs` `a9d9ee4f4140fad690a29a86299f4fa2a3ef6151`.
- Owner amendment 12 (`checkpoints/pump-report-20261025/OWNER_UNIFIED_LAUNCH_AND_SOURCES_AMENDMENTS.json`, blob `7500f72e1610fbe5b5ecd2db764dc5b5850d95fb`) excludes sources whose Free status is temporary or unknown. The newly noted 0xArchive first-30-days live window therefore remains outside the eligible permanent-Free set; no 0xArchive call or account action occurred here.

The broad existing `sources.test.mjs` run was interrupted after its unresolved timeout case. It reported 28 passed, 5 failures, and 1 cancelled test; the failing assertions concern candle-window lengths, optional OI fixture shape, and an existing Orderly expectation. This run does not establish a baseline for those unrelated cases. The two BingX-focused groups above completed cleanly.
