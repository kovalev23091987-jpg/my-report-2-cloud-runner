# Runtime acceptance: fixture and summary correction

Пакет меняет только `pump-report/tests/analytics/runtime-acceptance.test.mjs`.

- E02 сохраняет штатные пороги и проверку плана. Искусственная серия остаётся структурно пригодной: только в этой фикстуре рост свечей перед хвостом увеличен на 2.5, переходная свеча стыкуется с новым close, а reported day growth равен 5%. Точный файл прогон подтвердил `current_threshold_passed=false`, `automatic_eligible=false`, `ready=true` и одну успешную отправку.
- E01/E02/E03/E04/E06/E07/E09/E10 теперь проверяют, что UNCLASSIFIED synthetic rows исключены из production summary. Проверки ready/card/text/send/UNKNOWN/original остаются.
- E09 читает реальный `createOutcomeWorkIndex`: один сигнал добавлен в append-only `pump:work-index:v1:outcomes:`, затем synthetic запись отмечена DONE с `PUMP_OUTCOME_WORK_EXCLUSION_V1`. ProductionRecord и runtime не менялись.

Результат: 11/11 PASS, exit 0. Из-за заполненной локальной файловой системы точный тестовый модуль исполнен через stdin; его единственная адаптация при запуске — разрешение относительных imports в file URLs текущего main source tree. Все 10 импортируемых source blobs были сверены с main (0d0b76d5e5e71a3513fc710f2df39cfa9b17f0ce). TAP сохранён рядом; внешнего IO не было. Этот пакет не интегрирован в main и не доказывает production-поведение.
