# Исправление пути T-04

Пакет повторно закрепляет focused test T-04 в правильном префиксе проекта `pump-report/`. На прежней ветке `leases/report2-root-learning-evidence-lifecycle-20270101-1798765348000` remote commit `245243078087b5b3628609c8f336db7ff85322a6` содержал тест по GitHub-пути `tests/runtime/learning-evidence-lifecycle.test.mjs`, а доказательства — в корне `handoffs/root/...`. Заявленные пути с `pump-report/` отсутствовали. Поэтому прежняя локальная проверка не доказывала запуск точных remote bytes по заявленному пути; старый release остаётся в истории и считается superseded.

Исправленный тест находится по `pump-report/tests/runtime/learning-evidence-lifecycle.test.mjs` и запускается из repository root. При таком расположении относительные импорты разрешаются внутри `pump-report/runtime`. Проверка повторена: 2/2 PASS, `git diff --check` PASS. Runtime не менялся.

Это локальная проверка существующего MemoryStore пути обработки доказательств. Она не доказывает наличие независимых OI/ликвидационных меток, обучение модели, текущие D1 ёмкость/лимиты, реальную карту, Telegram-доставку или production-выпуск.
