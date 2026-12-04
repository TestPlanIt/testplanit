---
"@testplanit/mcp-server": patch
---

Read cases recorded as Untested as untested in rollups, run cases and iterations

A case holding the Untested status was listed as its own `statusCounts` entry,
apart from the cases with no status, so `untested` under-reported the work
still to do. Both are now counted in `untested`, and the Untested status no
longer appears in `statusCounts`. `statusCounts` and `untested` still add up
to `total`.

Each run case and each iteration now reads the same way: a case with no
status and a case recorded as Untested both carry `untested: true` and
`status: null`. `testplanit_test_runs_cases_list` takes an `untested` filter
that lists them, and a result recorded as Untested is never a case's
`latestResult`. `hasNeverExecuted` no longer counts a result recorded as
Untested, or a deleted one, as an execution.
