# Финальный кандидат и liquidation coverage

**Основание:** current main `b412a16b3a1264c9b03443727a37cfb50b4a1ff5` (2026-12-31). Статическая сверка pinned-кода и тестов; тесты и внешние вызовы не запускались.

## Результат

Отдельная durable coverage-строка для каждого финального кандидата не формируется. Сохранённый `pump:analysis:<hash>` содержит `analysis` и полный `input`, поэтому текущий `input.liquidations` сохраняется вместе с оригиналом. Но возвращаемое `checked_result.source_coverage` берётся из `core.coverage`, а отдельная запись map-status не сохраняется.

## Точная цепочка

- `runtime/runner.mjs` создаёт `input.liquidations=emptyMap()` (L164). После publication preflight runner сохраняет `analysis,input` через `saveAnalysisOriginal` (L111–114, L182–190). Итоговое поле `source_coverage` — `core.coverage` (L226). В runner и worker нет вызова `sources.getCoverage()`.
- `runtime/worker.mjs` вызывает `sources.getLiquidations()` только после успешных plan/window checks, если owner не запретил публикацию, map ещё не `WITH_MAP`, метод подключён и deadline остаётся положительным (L45–62). Ошибку worker превращает в `emptyMap(ERROR|NOT_CHECKED_BUDGET, reason)`; это меняет saved input, но не создаёт coverage-row (L60–62).
- `sources/index.mjs` хранит `coverageRows` только в памяти source-instance (L71). `note()` добавляет/обновляет строку после вызова (L84–87). В `getLiquidations()` `resolve(instrument)` выполняется раньше `finish()`/`note()` (L419–422); identity error может выйти до записи. Проверка без маршрута даёт `NOT_CHECKED / NO_VERIFIED_LIQUIDATION_ROUTE` (L426–445), не подтверждённый `UNSUPPORTED`.
- `getCoverage()` агрегирует текущие memory rows и registry fallback (L460–496), но runtime его не вызывает. `sources/coverage.mjs` нормализует только переданные оператором observations/reports; сам не читает runner input и ничего не сохраняет (L1–8, L20–26, L75–85).

## Тестовая граница

- `tests/sources/coverage.test.mjs` (L3–30) проверяет синтетические observations/reports в `normalizeSourceCoverage`.
- `tests/sources/coverage-not-checked-once.test.mjs` (L3–60) проверяет synthetic 550 registry, нормализатор и прямые вызовы `sources.getCoverage()` (L45–49), без runner/publication chain.
- `tests/runtime/publication-preflight-and-map-connected-once.mjs` (L50–52, L64–72) связывает runner/preflight/map fixture и сохранённый original, но `getLiquidations` здесь stub возвращает заранее сохранённую map; тест не проверяет durable per-candidate coverage-row, `getCoverage()` или identity failure.
- В `contracts/index.mjs` `MAP_STATUSES` — `USABLE`, `PARTIAL`, `ABSENT`, `STALE`, `ERROR`, `NOT_CHECKED`, `NOT_CHECKED_BUDGET`, `TIMEOUT` (L7). Имена `CHECKED`, `NO_USABLE_ZONE`, `UNSUPPORTED` не входят в map contract; их наличие в отчёте/нормализаторе не доказывает end-to-end запись.

## Контракт для ROOT

1. Для каждого кандидата, дошедшего до final publication outcome, атомарно сохранить одну отдельную coverage-row рядом с original. Ключ связать с `run_id + analysis_key + instrument_id`; повторная запись должна быть идемпотентной и не смешивать разные runs.
2. Начинать с `NOT_CHECKED` и точной причины до необязательного map вызова. После него записать `CHECKED` с `usable_zone_count`, либо `NO_USABLE_ZONE` при валидном ответе без пригодных зон. Ошибки, пропуск до запроса, exhausted deadline и identity rejection остаются `NOT_CHECKED` с причиной. `UNSUPPORTED` разрешать только при явном подтверждённом support evidence.
3. Сохранять точную связь с тем же final input: instrument, source/provider, map status, `response_checked`, checked sources, receipt/evidence ref, capture/event/received/expiry clocks, usable-zone count и artifact hash. Не перезаписывать `core.coverage` картой.
4. Добавить один runner→worker integration group: valid response без пригодных зон даёт одну связанную `CHECKED/NO_USABLE_ZONE` row; preflight/deadline skip и `resolve()` throw дают одну `NOT_CHECKED` row при нуле map requests; отсутствие маршрута не даёт `UNSUPPORTED`; повтор одного candidate идемпотентен, разные run IDs не смешиваются.

## Проверенные blobs

- `runtime/runner.mjs` `d585b7ab5b17862d1e3876eabebd3eb6065f0af8`
- `runtime/worker.mjs` `ef460a5fa676807efaf82df915d3d2e21cc2071d`
- `sources/index.mjs` `46321e517136d72619d0f502e9eeaf6d04934949`
- `sources/coverage.mjs` `080d6f3c413c19286cd8191fcc55ca2182186784`
- `contracts/index.mjs` `a9d9ee4f4140fad690a29a86299f4fa2a3ef6151`
- `tests/sources/coverage.test.mjs` `2ae0943f8aff1b7cf5b9d1e5453190f8f9091757`
- `tests/sources/coverage-not-checked-once.test.mjs` `d3d6e374de79af124381d8eb23e354a0d524b64e`
- `tests/runtime/publication-preflight-and-map-connected-once.mjs` `dd17f467e4f9dc4d73b6dc6ce958954b9347a572`
