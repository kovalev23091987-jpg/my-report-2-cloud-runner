# Runtime acceptance test result

The single scoped offline run on main 0d0b76d5e5e71a3513fc710f2df39cfa9b17f0ce produced 3 PASS and 8 FAIL. The saved source test blob is c2bd3ea7a9808c42c3c78b74c8881167480d2210.

E04 directly reached a SENT card in the synthetic harness and failed only at the later production summary count (`sent` expected 1, actual 0). The fixture is UNCLASSIFIED, which the production summary intentionally excludes. This is a stale test expectation, not proof of a live Telegram failure.

The other seven failing case IDs were recorded, but their exact TAP assertions were not preserved. No new test run was made. This packet does not diagnose the production outage.

No market, D1, Cloudflare, Telegram, deployment, or trading IO occurred. See `ROOT_TEST_RESULT.json` for the scoped facts.
