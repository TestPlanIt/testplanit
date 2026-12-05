---
"@testplanit/api": patch
---

Add `submitTestResult`, which records a result through `POST /api/test-runs/submit-result`. It sends the result with its custom result field values, step results and linked issues in one request, and can target one dataset row of a parameterized test case with `iterationId`. `createTestResult` is unchanged.
