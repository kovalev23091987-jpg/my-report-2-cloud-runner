# Causal availability projection

Пакет добавляет в active feature capsule отдельную `causal_availability` проекцию. Она не добавляет first-available поля в обычные feature values и не меняет price-response outcome, OI semantics, карточку или отбор сигнала.

Для source fact время доступности берётся из целочисленного `received_ts` только при внутренней проверке envelope: BingX source/provider/venue, `cache_hit` boolean, `fact_id` с source-version/instrument prefix и suffix, совпадающий с `evidence_ref`. При receipt позже decision `t0`, нецелом timestamp, отсутствующем receipt или неподтверждённой связке сохраняются исходные clocks отдельно, а `first_available_ms=null`, status `UNKNOWN` и точная причина.

Для derived feature проекция ссылается на его сохранённые `source_fact_ids`. При доступных basis facts `first_available_ms` равен максимуму исходных `received_ts`; event time и receive time записаны отдельными полями. Если basis отсутствует, неоднозначен, недоступен к `t0` или сам derived value отсутствует, first availability остаётся `UNKNOWN`.

BingX model snapshot получает first availability только из исходного receipt `received_ts`; `updateTime` остаётся отдельным source clock. Семантика snapshot сохранена: `MODEL_INPUT_ONLY`, `publishable=false`, absolute magnitude `null`. Цена/касание и `modelIntensity` не становятся liquidation labels.

Сохранённые капсулы без optional availability extension восстанавливаются без него. Размерный cap `CAPSULE_BOUNDS.bytes=65536` не изменён; synthetic over-cap snapshot остаётся цельно опущенным без частичных points, итоговая капсула укладывается в cap.

Проверены только новые именованные тесты V10 и W12 (2/2), `node --check` четырёх затронутых code/test файлов и `git diff --check`. Fixtures синтетические; реальных captured snapshots или независимых liquidation labels этот пакет не добавляет. Изменения находятся только на ANA lease branch, не в main и не в production.
