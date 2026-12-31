# BingX model-level snapshot bridge test — SOURCE handoff

Status: **PASS (4/4)** on immutable main `3fdefbb9244c868f2ec96c5f219b958a047e854f`.

## Exact run

- Command: `node --test pump-report/tests/runtime/bingx-model-level-snapshot-bridge.test.mjs`
- Detached clean worktree: `/tmp/pump-bingx-model-level-bridge-test-1798756323325`
- Test source Git blob: `cdb950e5abcd3783fb07cd74b4cdd562e244a232`
- Exit: 0; 4 passed, 0 failed; duration 141.872041 ms.
- Exact output and pinned test identity: [TEST_RESULT.json](TEST_RESULT.json), Git blob `a0cf7027d0a0ff653d64f2db8cae67131e45dd0c`.

## What the four synthetic cases establish

1. A fake source returning a BingX model snapshot can be captured privately while the ordinary analysis remains READY and the delivery fixture returns SENT. The model stays `CAPTURED_UNQUALIFIED` / `modelIntensity`, `publishable=false`, absolute magnitude null; liquidation zones stay empty, map coverage remains `NOT_CHECKED`, and the retained feature capsule carries the model snapshot and receipt.
2. With no usable source clock, the private original retains the capture, while the feature capsule omits it.
3. With an incomplete HTTP receipt, coverage does not claim `response_received`, does not set `response_checked`, and has no `evidence_ref`; the ordinary signal fixture still sends, and the feature capsule omits the capture.
4. A receipt later than the final signal timestamp is retained in the private original but excluded from the feature capsule; it does not block the ordinary signal fixture.

These are synthetic in-memory bridge behaviors, not live-source proof. The fake `getLiquidations` returns the fixture; the test does not execute the real BingX adapter, inspect an API response, or establish that every production READY candidate obtains a capture. It also does not qualify units, absolute size, a large-zone threshold, market coverage, legal rights, or publication of a map.

## Current production blockers

- `pump-report/runtime/worker.mjs` blob `07489a2316c5852a4269044923fb4bc754c49457`, line 266 constructs `createPumpSources` without `bingx_level_credentials`.
- `pump-report/sources/index.mjs` blob `eb230304df0945de90c74dd9015e951bdcac8b44`, lines 41–45 defaults that credential input to null; lines 474–483 reach the direct BingX model-level branch only when it is non-null and the full exact binding/run scope checks pass.
- `pump-report/runtime/provider-policy.mjs` blob `7270572633e57245c4b18ece98b7750172b919e2`, line 23 does not allow `/openApi/swap/v1/liquidation/levels`. `pump-report/runtime/production-policy.mjs` blob `5d3cbfb40b4519b6c73bcbabee17e2f0e04a18d9`, lines 32–34 adds the trades route only. Therefore production request admission is absent even if credentials were wired.

## Authority and scope

Fresh main, all 24 guard blobs/bytes, all4 consistency, inactive execution lock, and no active ROOT fence were checked before the run. Own bounded SOURCE CAS owner `CODEX:SOURCES:BINGX_MODEL_LEVEL_SNAPSHOT_BRIDGE_TEST_20261231:1798756323325`, expected main `3fdefbb9244c868f2ec96c5f219b958a047e854f`, active through `1798759923325`. Acquire receipt Git blob: `f02c5a52a3e890c554767953bc4707404d6d34a6`.

No source/runtime code changed. No provider, market, API, credential, account, SQL/D1, Cloudflare, Telegram, or deploy operation occurred. Main remains unchanged.
