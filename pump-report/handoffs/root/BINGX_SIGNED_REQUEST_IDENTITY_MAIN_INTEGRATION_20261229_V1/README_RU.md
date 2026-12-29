# BingX signed broker seam in main

## Added

The main source tree now contains the fail-closed `requestSignedRead` method for the two documented BingX v1 GET paths. It checks the exact host, path, method, canonical query, signature form, API key header and `ttl_ms=0`. It routes the call through the existing provider admission and atomic reserve/finalize. Signed request URLs and credentials are excluded from broker cache keys, persisted responses and safe errors.

## Checked

`node --test pump-report/tests/runtime/bingx-signed-request-identity.test.mjs` passed 7/7 offline cases. The tests use an injected fake fetch and made no network call. The regular provider route policy, worker, and profile were unchanged.

## Still blocked

The current provider policy does not allow either v1 route. There is no confirmed API key or purpose-rights witness, no fresh provider/whole budget admission, and the source adapter is not wired into the Worker. No BingX data was fetched, no liquidation level was delivered, and this did not deploy a Worker.
