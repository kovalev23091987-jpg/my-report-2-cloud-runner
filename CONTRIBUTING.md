# Archive Planner developer guide

This guide covers the [planner](runner/binance-cold-batch-layout.mjs) and its [tests](runner/binance-cold-batch-layout.test.mjs). Both run offline with Node.js 24. No exchange account, environment file or deployment is required.

## Reproduce a path collision

Run the [two-symbol example](README.md#check-archive-paths-locally). The first call separates BTCUSDT and ETHUSDT into different directories. The second call uses the default layout and rejects the second symbol because the market and month already occupy the same slot.

| Error | What to check |
| --- | --- |
| `BOUNDED_EXPLICIT_BATCH_LAYOUT_REQUIRED` | Confirm that the layout is supported and that the input contains an array of at most 612 records. |
| `EXACT_BATCH_MARKET_SYMBOL_CALENDAR_REQUIRED` | Check the market, symbol and month against the [input table](README.md#input-and-failure-modes). |
| `DUPLICATE_BATCH_ARCHIVE_IDENTITY` | Look for a repeated market, symbol and month. Changing the layout cannot resolve an exact duplicate. |
| `LEGACY_MULTI_SYMBOL_PATH_COLLISION` | Use `MARKET_SYMBOL_MONTH` if different symbols share a market and month. Update readers to use the same layout. |

When splitting a large input into batches, check the combined list of paths for collisions before writing. Each call starts with an empty set of paths.

## Verify a change

1. Reproduce the problem with synthetic records. Keep account data, API keys and production logs out of examples.
2. Add a test that checks the exact path list or error message. Include a nearby valid case so the test catches overly strict validation.
3. Run `node --test runner/binance-cold-batch-layout.test.mjs` from the directory containing `runner/`. Check both layouts, record order and duplicate detection.
4. Compare the output with the [documented example](README.md#check-archive-paths-locally). Record the Node.js version, input and expected output alongside the change.

The [MIT notice](runner/binance-cold-batch-layout.LICENSE.txt) lists the two covered files. The reporting service, historical records and deployment configuration are outside that scope.
