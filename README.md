# My Report 2

My Report 2 processes cryptocurrency market data for automated reports. This repository contains part of the reporting system and its development history. **Archive Planner** is a standalone Node.js module for checking monthly archive paths before writing files.

[Release notes](https://github.com/kovalev23091987-jpg/my-report-2-cloud-runner/releases/tag/archive-planner-v1.0.0) · [Local example](#check-archive-paths-locally) · [Source](runner/binance-cold-batch-layout.mjs) · [Developer guide](CONTRIBUTING.md) · [Planner changelog](CHANGELOG.md) · [Состояние проекта](#состояние-проекта)

## Archive Planner v1.0.0

[Download ZIP](https://github.com/kovalev23091987-jpg/my-report-2-cloud-runner/releases/download/archive-planner-v1.0.0/archive-planner-v1.0.0.zip) · [SHA-256 checksum](https://github.com/kovalev23091987-jpg/my-report-2-cloud-runner/releases/download/archive-planner-v1.0.0/archive-planner-v1.0.0.zip.sha256) · [License scope](#license-for-the-archive-planner)

The ZIP contains the module, seven tests, a guide and the license notice. Save both downloads in the same folder. From that folder, use Node.js 24 and these commands on macOS or Linux.

```sh
shasum -a 256 -c archive-planner-v1.0.0.zip.sha256 &&
unzip archive-planner-v1.0.0.zip &&
cd archive-planner-v1.0.0 &&
node --test runner/binance-cold-batch-layout.test.mjs
```

On Linux systems without `shasum`, use `sha256sum -c archive-planner-v1.0.0.zip.sha256`. The [main branch test suite](runner/binance-cold-batch-layout.test.mjs) includes the seven release tests plus five additional checks. Both use the same planner implementation.

## Check archive paths locally

A monthly archive for BTCUSDT and one for ETHUSDT can both land in `spot/2026-06`. The archive planner catches that collision before a writer touches either file. Choose `MARKET_SYMBOL_MONTH` to give each pair a separate directory.

Run this example from the extracted folder or the repository root with Node.js 24. It uses two sample records and requires no packages, network access, credentials or running services.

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

Run the regression tests locally with Node's built-in test runner.

```sh
node --test runner/binance-cold-batch-layout.test.mjs
```

### License for the archive planner

The [MIT License](runner/binance-cold-batch-layout.LICENSE.txt) covers only
`runner/binance-cold-batch-layout.mjs` and `runner/binance-cold-batch-layout.test.mjs`.
Include the copyright and permission notices when distributing copies or substantial portions of these files.
This license does not cover the rest of My Report 2.

## Состояние проекта

### Памп-отчёт — текущее состояние

Актуальная работающая сборка: **B105** в Cloudflare Worker `my-report-2-hub`.
Проверено 6 ноября 2026: все 105 серверных модулей совпадают с сохранённым артефактом.
Проект ещё не завершён. По последней команде владельца разработка во всех трёх чатах
приостановлена после упорядочивания облака. Работающий отчёт и Telegram сохраняют настройки.

**[Текущая версия, резервная копия и порядок восстановления](CLOUD_CURRENT_RU.md)**

Полный снимок нынешних файлов, включая незакоммиченные изменения и незавершённые пакеты,
сохранён в [закрытом репозитории восстановления](https://github.com/kovalev23091987-jpg/my-report-2-recovery/releases/tag/snapshot-20261106).
Публичный `main` содержит служебные записи и историческую работу; он сам по себе
не является полным снимком установленного B105.

Старый отчёт остаётся на паузе. GitHub Actions и старые фоновые сборщики не включать.
[Прежний README](docs/history/README_BEFORE_PUMP_CLOUD_ORDER_20261106.md) сохранён как история;
его стратегия и команды не являются указанием возобновить старый отчёт.

Для будущего продолжения обязательны новая команда владельца, свежие [инструкции](AGENTS.md),
[статус](checkpoints/CURRENT_PROJECT_STATUS.json), [точка продолжения](checkpoints/OWNER_REVIEW_RESUME_POINT_20261010.json),
проверка authority и новая собственная ограниченная аренда. Сохранённые leases исторические.
