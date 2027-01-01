# Сверка runtime acceptance на main и baseline

## Результат

На current main `0d0b76d5e5e71a3513fc710f2df39cfa9b17f0ce` и чистом parent `ce3095fa080855866d8bf8ec40726dbaa52b2422` один и тот же файл `tests/analytics/runtime-acceptance.test.mjs` дал 3 PASS / 8 FAIL, exit code 1. TAP и полный stderr сохранены рядом. На обоих запусках stderr пустой.

## Что означают падения

E01, E03, E04, E06, E07 и E10 падают только на финальных summary assertions. Тест создаёт непродакшн записи: createPumpRunner по умолчанию использует UNCLASSIFIED для run purpose и evidence class, а productionRecord включает только PRODUCTION + OBSERVED. Поэтому эти artificial rows намеренно не входят в production summary. Предшествующие assertions о сохранённых оригиналах, SENT/UNKNOWN и отсутствии повтора проходят там, где они стоят перед summary assertion.

E02 содержит искусственные свечи, которые не обосновывают независимый pullback plan. Фактическая причина отказа - INDEPENDENT_PULLBACK_PLAN_NOT_JUSTIFIED; ожидание ready=true не подтверждено fixture.

E09 ожидает устаревший массив `pump:outcomes-pending`. Текущий код ведёт outcomes через append-only work index и `pump:work:outcomes`; original signal и t0/P0 в тесте уже проходят. Это несовпадение теста с текущим интерфейсом.

Падения совпали на main и parent, поэтому текущая ROOT dispatch coverage правка их не породила. Проверка не доказывает неисправность production доставки.

## Ограничения проверки

Тесты использовали только artificial in-memory harness: injected sources и send stub. Никаких provider/market HTTP, SQL/D1, Telegram, Cloudflare или deploy вызовов не было. Код и тесты не изменялись. В current-main прогоне production файлы runner/delivery совпали с точными GitHub blobs main; остальные imported source файлы совпали с baseline, а целевой test blob одинаков на обеих ревизиях.

Для следующего шага достаточно test-only обновления acceptance fixture и summary/queue assertions в пределах ANA scope, не ослабляя production filter и не трогая runtime.