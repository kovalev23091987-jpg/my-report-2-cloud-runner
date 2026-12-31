# Archive Planner changelog

This history covers the standalone archive path planner only.

## Unreleased

- Added the four boundary and error tests from v1.0.0 to the main branch.
- Added five tests for invalid batches, malformed records, market separation, non-adjacent collisions and retries with immutable input.
- Documented the validation sequence in the [developer guide](CONTRIBUTING.md#how-the-planner-checks-a-batch).

The planner implementation matches v1.0.0. The published ZIP still contains the original seven tests.

## [1.0.0](https://github.com/kovalev23091987-jpg/my-report-2-cloud-runner/releases/tag/archive-planner-v1.0.0) · 2026-12-31 UTC

- First standalone package for monthly spot and USD-M futures archive paths.
- Supports market/month and market/symbol/month directory layouts.
- Checks up to 612 records per batch for malformed input, duplicate identities and directory collisions.
- Includes seven offline tests, a runnable example and a [scoped MIT notice](runner/binance-cold-batch-layout.LICENSE.txt).
