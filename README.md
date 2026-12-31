# My Report 2 · Archive path planner v1.0.0

Plan monthly archive directories for Binance spot and USD-M futures data. The module returns path strings only. It never writes files or contacts an exchange.

## Quick start

Extract the ZIP, open a terminal in the folder containing this README and run the following command with Node.js 24.

```sh
node --test runner/binance-cold-batch-layout.test.mjs
```

The test suite includes boundary checks for batch size, symbol length and dates. The example below uses a POSIX shell such as Bash or Zsh.

[Original module and history](https://github.com/kovalev23091987-jpg/my-report-2-cloud-runner/blob/242c3cfe0a17755044ee71c276c64148500b4940/runner/binance-cold-batch-layout.mjs). Version 1.0.0 includes the original implementation and four additional regression tests.

## Check archive paths locally

A monthly archive for BTCUSDT and one for ETHUSDT can both land in `spot/2026-06`. The archive planner catches that collision before a writer touches either file. Choose `MARKET_SYMBOL_MONTH` to give each pair a separate directory.

Run this example from the extracted directory with Node.js 24. It uses two sample records and requires no packages, network access, credentials or running services.

```sh
node --input-type=module <<'JS'
import { resolveBinanceColdBatchDirectories as plan } from './runner/binance-cold-batch-layout.mjs'

const archives = ['BTCUSDT', 'ETHUSDT'].map(symbol => ({
  market: 'spot', symbol, month: '2026-06'
}))

console.log(plan({ storage_layout: 'MARKET_SYMBOL_MONTH', archives }).join('\n'))

try {
  plan({ archives })
} catch (error) {
  console.log(error.message)
}
JS
```

Expected output

```text
spot/BTCUSDT/2026-06
spot/ETHUSDT/2026-06
LEGACY_MULTI_SYMBOL_PATH_COLLISION
```

The last line comes from the second call. Omitting `storage_layout` selects the legacy layout, which permits only one symbol per market and month in a batch.

### Input and failure modes

| Input | Accepted values |
| --- | --- |
| `archives` | Array of up to 612 records. An empty array returns an empty array. |
| `market` | `spot` or `usd_m_futures` |
| `symbol` | 2–24 uppercase ASCII letters or digits followed by `USDT` |
| `month` | `YYYY-MM` from `2000-01` through `2099-12` |
| `storage_layout` | `MARKET_SYMBOL_MONTH` or `MARKET_MONTH_SINGLE_SYMBOL` (default) |

The planner returns relative paths in input order. Both layouts reject duplicate market, symbol and month combinations. A failed check throws an error for the whole batch. Validation covers only the supplied batch. Callers must check existing files separately and verify that the exchange actually offers each pair.

### License for the archive planner

The [MIT License](runner/binance-cold-batch-layout.LICENSE.txt) covers only
`runner/binance-cold-batch-layout.mjs` and `runner/binance-cold-batch-layout.test.mjs`.
Include the copyright and permission notices when distributing copies or substantial portions of these files.
This license does not cover the rest of My Report 2.

