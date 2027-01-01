# BingX OI и liquidation endpoints — документальный итог

**Статус:** только документация; ни одного market/API/data вызова, регистрации, ключа или теста не было. Основа кода — main `4877f6f65d73a083da996bdbcb293712faf4170d`. OpenAPI body-хеш не сохранён в корпусе, поэтому ниже дана ссылка на текущую официальную схему, а не утверждение о byte-pinned ответе.

## Что показывают endpoint

| Маршрут | Подтверждено | Не закрыто |
|---|---|---|
| BingX `GET /openApi/swap/v2/quote/openInterest` | Один символ и текущие `symbol/openInterest/time`. Changelog 28.12.2026 уточняет: значение — notional в quote currency, для USDT-M это USDT, без дополнительного multiplier. Один HTTP на снимок. Публичный market-data GET; точная auth/permission строка не сохранена как pinned witness, поэтому account entitlement не утверждается. | Перечень малых поддерживаемых контрактов и точный rate из сохранённого witness не установлены. В старом F550 (`F550_ACTUAL_SOURCE_FEASIBILITY_MATRIX_V1.json`, blob `936e0b28587791f32c74cff8c12f5a676df83e80`) записан BASE_ASSET; более позднее официальное уточнение от 28.12.2026 заменяет старую единицу в документационном выводе, но не меняет runtime-квалификацию. OI агрегатный: не даёт сторону, entry, leverage и ценовое распределение ликвидаций. |
| BingX `GET /openApi/swap/v1/openInterest/history` | Сериализованные точки `time/openInterest/price`, границы/интервал и `openInterestValue`; point OI — base quantity, value — quote notional, подтверждён только как текущая/latest величина. Signed Read, 2 req/s per UID; один запрос на symbol/range. | Retention, полный point limit/pagination, first-available time и small-symbol support неизвестны. История не раскрывает позиции или будущие цены ликвидации. |
| BingX `GET /openApi/swap/v1/liquidation/statistics` | Прошлые временные buckets с long/short/total aggregates и ценово-временными полями; signed Read, 2 req/s per UID. | Деноминация сумм не названа в проверенном witness; это не event journal. Не использовать как USD mass labels. |
| BingX `GET /openApi/swap/v2/trade/forceOrders` | Signed, user-scoped «Force Orders»; поля включают symbol/side/qty/price/cumQuote/status/time/updateTime/leverage; опубликован предел до 100 строк и 10 req/s per UID. | Это записи аккаунта, не все рыночные ликвидации. Контрактная единица qty и полнота/retention не подтверждены. |
| BingX V1 `/liquidation/levels` | `points.price/currentIntensity/cumulativeLong/cumulativeShort`, `intensityUnit=modelIntensity`. | Не даёт абсолютный размер. V2 `/liquidationMap` пока известен из product notice как latest estimate примерно раз в минуту; точной API-схемы и денежной единицы в сохранённых OpenAPI bytes нет. |
| ByKaranteli `GET /api/liqmap/public?symbol=...` | Документация: 24h model, пять минут HTTP cache, 207 perpetuals по Binance/Bybit/OKX/Gate/HTX/Hyperliquid; Free key 30/min и 15,000/month. 3–10 символов/день арифметически составляют 90–300 запросов за 30 дней. | BingX среди venue нет; exact small-symbol catalog/crosswalk, точная response unit и актуальный account/key/quota не доказаны. Free — personal/research с attribution; docs относят continuous bot к Terminal, обслуживание других/derived redistribution — к Scale. Owner-only и subscriber Telegram applicability не разобраны. |

## Решение для обучения и публикации

Сохранённый T02: 10 окон, 0 first-available clocks, 0 пригодных независимых OI-пар, 0 независимых size/concentration labels, калибровки model levels нет. OI можно рассматривать лишь как агрегатный diagnostic feature после точного identity и отдельного admission. Statistics пока не годится как monetary label из-за неизвестной единицы; forceOrders не является market-wide источником.

Customer Agreement BingX §§6.1–6.2 (редакция 28.12.2026) описывает personal/internal license; §6.2 перечисляет data-feed ограничения и запрещает дальнейшую передачу/распространение/публикацию без prior written consent. Применимость к хранению/преобразованию и конкретному Telegram — owner-only или с подписчиками — **не установлена**; считать разрешение полученным нельзя. ByK Free terms также не дают доказанного права на автоматическую Telegram-передачу.

Старое испытание ByK из отчёта 2026-10-01: SOL дал 76 уровней (12 попали в короткий блок), точный малый BTW был неподдержан. Это исторический результат, не текущая entitlement, coverage или право.

## Текущая интеграционная граница

На main `4877f6f…` runner запрашивает trades+funding, но не OI/history/statistics/forceOrders. Worker не передаёт BingX level credentials; provider policy не разрешает levels/history/statistics. ByK LiqMap не wired. Эти статические pins не доказывают состояние deployed Worker.

Ключевые blobs: `sources/bingx.mjs` `9c406a87…`; `sources/index.mjs` `eb230304…`; `runtime/runner.mjs` `b0471fb5…`; `runtime/worker.mjs` `07489a23…`; `runtime/provider-policy.mjs` `72705726…`; `runtime/production-policy.mjs` `5d3cbfb4…`. F589/F609: `F589_PACKAGE_PROVIDER_LEVEL_COVERAGE_FINAL_V1.json` `69f2cb96…`, `F589_DOC_GRANT_LEDGER_V1.json` `e04ea5e3…`, `F609_CURRENT_FOUR_TOOL_METADATA_V1.json` `9109b51d…`; T02 `2d346a5e…`.

## Следующий gate

Для future-map gap следующий конкретный первичный witness — полная операция BingX V2 liquidationMap в текущем OpenAPI/API reference: exact symbol support/error, rung price, side, explicit amount unit, snapshot/update/refresh clocks, auth и route limit. Product notice подтверждает лишь latest estimated-volume map с постепенным охватом mainstream pairs; в сохранённой API-схеме exact response/деноминации нет. Не строить парсер или денежную зону по одному notice.

До любого data call нужны: письменная классификация/согласие по фактической аудитории и хранению/производному выводу; подтверждённые key/plan/quota; exact support и instrument binding выбранной монеты; отдельные provider и whole-budget admissions. Для обучения дополнительно нужны first-available clocks и независимые side/size labels.

Официальные страницы: [BingX OpenAPI](https://developers.bingx.com/openapi.json), [BingX V1 levels reference](https://developers.bingx.com/api-docs?id=swap-v1-liquidation-levels&view=docs), [BingX Customer Agreement](https://bingx.com/en/support/articles/360033286474), [ByKaranteli Developers](https://bykaranteli.com/developers), [ByKaranteli Terms](https://bykaranteli.com/terms).

Старый ByK архив: `reference/library_documents/LIQUIDATION_FUTURE_MAP_REPAIR_20261001.md` SHA256 `ee4d5706e70ab7b0cfdba863e5f2aeda97a0d0b9fe773d12a904e2bcb3b6655e`; SOL control `e7e7f8a4deca8398029f6decad0ec2bae084b5e5d8a02dcd81ccfa9484a9ce68`; supplemental JSON `8d0fe74313d81fcbf375395382319947c58d45d8855a55248697829947575293`.
