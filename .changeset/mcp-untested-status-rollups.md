---
"@testplanit/mcp-server": patch
---

Count cases recorded as Untested in the `untested` figure of run and milestone rollups

A case holding the Untested status was listed as its own `statusCounts` entry,
apart from the cases with no status, so `untested` under-reported the work
still to do. Both are now counted in `untested`, and the Untested status no
longer appears in `statusCounts`. `statusCounts` and `untested` still add up
to `total`.
