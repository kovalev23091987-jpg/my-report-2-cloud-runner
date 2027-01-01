# Saved capsule audit: large exact analysis value

Предел на одно прочитанное JSON-значение увеличен только для точного ключа `pump:analysis:<64 lowercase hex>`: `SAVED_CAPSULE_AUDIT_BOUNDS.analysis_value_bytes = 1200000`. Другие ключи остаются на `read_value_bytes = 524288`. Общий `read_bytes = 2000000` и все лимиты записей, вызовов, версий, evidence и journal сохранены.

`auditSavedCapsules.load()` выбирает специальный предел через уже существующий exact `keyIs(key, 'pump:analysis:')`; формат ключа и проверки hash/content не менялись. Переполнение одного значения или общего бюджета вызывает существующий fatal abort, а весь audit отклоняется без частичного результата или пропуска записи.

Focused synthetic MemoryStore case Z09 проверил exact 524288/524289/600000/1200000 accepted для analysis, 1200001 rejected; для `pump:card:<hash>` 524288 accepted, 524289 и 1200000 rejected. Два analysis значения по 1200000 каждый превышают общий 2 MB бюджет и валят весь audit. Результат 1/1 PASS; node checks и diff check PASS.

Статически прочитан main API `runtime/saved-statistics-audit.mjs` (blob `7b99bc20acfcc3782e17512ad427eb33ab4193f7`). Его текущий `readAuditPoint` отвергает `max_bytes > 524288`; ROOT владеет отдельной runtime правкой, которая должна передавать `analysis_value_bytes` только для точного analysis key. Этот ANA пакет сам по себе не подтверждает сквозной runtime интеграции. Native store/SQL/D1 и другие внешние вызовы не выполнялись.
