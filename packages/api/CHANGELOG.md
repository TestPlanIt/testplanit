# @testplanit/api

## 1.3.0

### Patch Changes

- [#916](https://github.com/TestPlanIt/testplanit/pull/916) [`18fc328`](https://github.com/TestPlanIt/testplanit/commit/18fc32818b97d7f9ea9b406ecb4eb2458d16e9a9) Thanks [@therealbrad](https://github.com/therealbrad)! - `addTestCaseToRun` generates the iterations of a data-driven case.

## 1.2.4

### Patch Changes

- [#814](https://github.com/TestPlanIt/testplanit/pull/814) [`06f8d5a`](https://github.com/TestPlanIt/testplanit/commit/06f8d5a2625553a2c09fbea386974f55fca543bf) Thanks [@therealbrad](https://github.com/therealbrad)! - Add `submitTestResult`, which records a result through `POST /api/test-runs/submit-result`. It sends the result with its custom result field values, step results and linked issues in one request, and can target one dataset row of a parameterized test case with `iterationId`. `createTestResult` is unchanged.

## 1.2.3

### Patch Changes

- [#777](https://github.com/TestPlanIt/testplanit/pull/777) [`4cf27f7`](https://github.com/TestPlanIt/testplanit/commit/4cf27f74d7732e6516223dd3e557889a18f6dc67) Thanks [@therealbrad](https://github.com/therealbrad)! - Respect Playwright's expected status, and stop depending on status names

  - **playwright-reporter**: a `test.fail()` test that passes is now recorded as
    failed, with the message `Expected to fail, but passed.`. Playwright fails
    the run for it, but the reporter recorded it as passed.
  - **playwright-reporter**: the new `expectedFailureStatus` option sets the
    status recorded for a `test.fail()` test that fails as expected, which
    Playwright counts as passing. It takes the ID or name of any status in the
    project, and the result counts as passed, failed or neither according to
    that status's own settings. Without the option these results are recorded as
    failed, as before.
  - **playwright-reporter**, **wdio-reporter**: a project with no status for
    passed or failed results no longer stops the run from being reported, and a
    skipped test is no longer recorded as failed when the project has no status
    for skipped results. A result with no matching status is recorded without
    one, with a warning, and TestPlanIt counts it from the result itself.
  - **api**: `getStatusId` falls back to a status's Success, Failure and
    Completed settings when no status matches `passed`, `failed` or `skipped` by
    name or alias, so projects with their own statuses resolve. A status whose
    system name, name or alias is the word now wins over one whose alias only
    contains it, and `getStatuses` returns statuses in the order set by the
    administrator.

## 1.2.2

### Patch Changes

- [#754](https://github.com/TestPlanIt/testplanit/pull/754) [`8cbe0bd`](https://github.com/TestPlanIt/testplanit/commit/8cbe0bd2e58c98a21f99daee8ebcd080906a9dba) Thanks [@therealbrad](https://github.com/therealbrad)! - Copy Playwright tags onto test cases

  - **playwright-reporter**: a test's Playwright tags are copied onto the test
    case the reporter creates for it (`@smoke` becomes a `smoke` tag; tags that
    do not exist yet are created). On by default with `autoCreateTestCases`;
    set `captureTags: false` to turn it off. The new `overwriteTags` option makes
    an existing case's tags match the test's tags on every run, for cases linked
    by ID and cases matched by auto-create. It removes tags added to the case by
    hand, and a test with no tags clears the case's tags. A tag that matches
    `caseIdPattern` links the test to a case and is never copied.
  - **api**: `setTestCaseTags(caseId, tagIds, { replace })` adds tags to a case,
    or with `replace` makes the case have exactly those tags.

## 1.2.1

### Patch Changes

- [#751](https://github.com/TestPlanIt/testplanit/pull/751) [`3ea9d86`](https://github.com/TestPlanIt/testplanit/commit/3ea9d86b94be120be3202514be36a938f21b4068) Thanks [@therealbrad](https://github.com/therealbrad)! - Correct the README examples and option tables

  Documentation only; no code changes.

  - **api**: `completeTestRun` examples pass the project ID, `findOrCreateTestCase`
    returns `{ testCase, action }`, and `listTestRuns` is noted as returning
    completed runs only.
  - **mcp-server**: the `whoami` tool is listed under its real name,
    `testplanit_issues_resolve` is documented, and `TESTPLANIT_API_URL` is shown
    as optional with its default.
  - **playwright-reporter**: the `caseIdAnnotation` option is documented, and
    `caseIdPattern` is described as applying to titles and tags.
  - **wdio-reporter**: WebdriverIO 10 and Node.js 20 are listed as supported, and
    `captureSteps` / `overwriteSteps` describe AI-derived steps for Mocha and
    Jasmine.
  - API tokens are created from your Profile under API Tokens, with the
    **Create Token** button.

## 1.2.0

### Patch Changes

- [#738](https://github.com/TestPlanIt/testplanit/pull/738) [`2f18355`](https://github.com/TestPlanIt/testplanit/commit/2f183550820fa7b89f917cc3f4660c5ca342659a) Thanks [@therealbrad](https://github.com/therealbrad)! - README matches the client

  `elapsed` is documented in seconds (the README still said milliseconds),
  result `notes` as plain text, and `createTestCase` no longer shows a
  `repositoryId` the client does not take. The bulk `createTestCases` call and
  the folder, template, tag, step, lookup, automation-plan and JUnit helpers
  are now listed, with examples in the API client guide.

- [#738](https://github.com/TestPlanIt/testplanit/pull/738) [`7cc11b3`](https://github.com/TestPlanIt/testplanit/commit/7cc11b3c0993ab353fb15f1363be4de022ae811a) Thanks [@therealbrad](https://github.com/therealbrad)! - Cases and sessions created without a `templateId` now use the project's default template when the project sets one, then the template marked Default.

- [#738](https://github.com/TestPlanIt/testplanit/pull/738) [`c80ee95`](https://github.com/TestPlanIt/testplanit/commit/c80ee95e171445f912cbee1d95fe23333fdab159) Thanks [@therealbrad](https://github.com/therealbrad)! - Result attempt numbers are assigned by the server

  The MCP server counted a run case's live results to number the next
  attempt, so a removed result's number was reused; the web UI's quick status
  buttons always sent 1 and `@testplanit/api` defaulted to 1. The server now
  numbers every new result per run case (and iteration): a missing number, or
  one an existing result already carries, becomes the next free one. The MCP
  tool no longer sends an attempt and the API client only sends one you give
  it.

- [#738](https://github.com/TestPlanIt/testplanit/pull/738) [`c1d735a`](https://github.com/TestPlanIt/testplanit/commit/c1d735a8b7a7ed282f072b423c20f767056ace39) Thanks [@therealbrad](https://github.com/therealbrad)! - Join API paths onto the configured base URL as strings, so an instance served under a path prefix (for example `https://example.com/testplanit`) is reached when its full URL is given as the base URL. Previously the prefix was dropped from every request.

## 1.1.0

### Minor Changes

- [#674](https://github.com/TestPlanIt/testplanit/pull/674) [`733a195`](https://github.com/TestPlanIt/testplanit/commit/733a1956aa0fa16e2de03fa58c37afc146c3ed43) Thanks [@therealbrad](https://github.com/therealbrad)! - Add `getAutomationPlan`, `finishExecution` and the `plan-run` pipeline helper

  When TestPlanIt dispatches a run's automated cases to CI, the job reads the
  plan of cases to execute. `client.getAutomationPlan(runId, executionId?)`
  returns it (case ids, titles, class names, `selector.fullName` and the
  `[123]` / `C123` / `TC123` id tokens the reporters match on);
  `client.finishExecution(runId, executionId, conclusion)` reports the outcome
  for targets TestPlanIt cannot poll. The `testplanit plan-run` bin command
  prints the plan, defaulting to `TESTPLANIT_RUN_ID` / `TESTPLANIT_EXECUTION_ID`.

  `TestRunType` gains `HYBRID`: a manual run that has also received automated
  results. Reporters pinned to such a run keep working unchanged.

### Patch Changes

- [#674](https://github.com/TestPlanIt/testplanit/pull/674) [`733a195`](https://github.com/TestPlanIt/testplanit/commit/733a1956aa0fa16e2de03fa58c37afc146c3ed43) Thanks [@therealbrad](https://github.com/therealbrad)! - Default to the workflow state marked Default when none is named

  Creating a case, run or session without a state name picked the enabled
  state with the lowest order, so an admin's Default state was ignored and new
  items landed in a different state than the web UI puts them in. The MCP
  `cases_create`, `cases_create_many`, `runs_create` and `sessions_create`
  tools, and `createTestCase` / `createTestCases` in the API client, now prefer
  the state marked Default and fall back to the first by order.

  The API client's published build also catches up with `getAutomationPlan`
  and `finishExecution`, which were in the source but missing from `dist`.

## 1.0.1

### Patch Changes

- [#642](https://github.com/TestPlanIt/testplanit/pull/642) [`1b4bf39`](https://github.com/TestPlanIt/testplanit/commit/1b4bf39af86bce705de7cec6623745a8e9e6bbc2) Thanks [@therealbrad](https://github.com/therealbrad)! - Result `elapsed` is documented as seconds everywhere (the unit the database, UI, exports and `/api/test-runs/submit-result` use — the MCP tool described it as milliseconds and stored the value unchanged, so 95000 showed as "1 day 2 h"), and plain-text result `notes` are stored as a rich-text document (one paragraph per line) so they render in the Test Result History panel instead of an empty editor. `@testplanit/api`'s `createTestResult` now accepts a plain string for `notes` and wraps it the same way.

## 1.0.0

### Minor Changes

- [#604](https://github.com/TestPlanIt/testplanit/pull/604) [`dcfc040`](https://github.com/TestPlanIt/testplanit/commit/dcfc0405418616dc9e1dd56840a0555853e8b9e6) Thanks [@therealbrad](https://github.com/therealbrad)! - Add a `testplanit` CLI for pipeline-owned test runs

  `testplanit create-run` creates a run and prints its ID to stdout (diagnostics
  go to stderr, so the ID is safe to capture in a shell variable). Export it as
  `TESTPLANIT_RUN_ID` and every reporter invocation attaches to that run instead
  of creating its own. `testplanit complete-run --id <id>` closes it once all
  invocations have finished, reading the project from the run when `--project` is
  omitted.

  Both commands read `TESTPLANIT_URL` (or `TESTPLANIT_API_URL`) and
  `TESTPLANIT_API_TOKEN`.

- [#604](https://github.com/TestPlanIt/testplanit/pull/604) [`dcfc040`](https://github.com/TestPlanIt/testplanit/commit/dcfc0405418616dc9e1dd56840a0555853e8b9e6) Thanks [@therealbrad](https://github.com/therealbrad)! - Report the worker/thread each test ran on. The Playwright reporter sends the attempt's `parallelIndex` (the stable 0-based worker lane) and the WebdriverIO reporter sends the runner `cid` (e.g. `0-1`) with every result, so TestPlanIt can show exact parallelization and a per-worker execution timeline instead of inferring lanes from timestamps. Servers that don't know the field yet are handled gracefully: the API client retries the result without it and stops sending it for the rest of the run, so no results are lost either way.

- [#604](https://github.com/TestPlanIt/testplanit/pull/604) [`dcfc040`](https://github.com/TestPlanIt/testplanit/commit/dcfc0405418616dc9e1dd56840a0555853e8b9e6) Thanks [@therealbrad](https://github.com/therealbrad)! - Mark a case as automated once it starts receiving automated results.

  - **`@testplanit/api`**: new `client.updateTestCase(caseId, { automated? })` — a minimal, forward-compatible partial update (only the fields you pass are written, so more can be added later without a breaking change). `findOrCreateTestCase` now also flips an existing **found** case to `automated: true` when the caller wants an automated case (the default) and the case isn't already automated; the write is skipped when it already is.
  - **`@testplanit/wdio-reporter`**: when `matchByCustomField` attaches a result to an existing case (typically a migrated `MANUAL` case), the reporter now flips that case to `automated: true` if it isn't already — so a case that started manual but now runs under automation stops showing as "not automated". The write is skipped when the case is already automated (no redundant call per run) and, like the rest of the `matchByCustomField` path, a failure here never aborts result reporting.
  - **`@testplanit/mcp-server`**: `testplanit_cases_update` accepts an `automated` boolean, for one-off cleanup of cases that should be flagged automated.

- [#604](https://github.com/TestPlanIt/testplanit/pull/604) [`dcfc040`](https://github.com/TestPlanIt/testplanit/commit/dcfc0405418616dc9e1dd56840a0555853e8b9e6) Thanks [@therealbrad](https://github.com/therealbrad)! - Add `matchByCustomField` case resolution to the WebdriverIO reporter — attach automated results to an existing case by a custom field value.

  - **`@testplanit/wdio-reporter`**: new opt-in `matchByCustomField: { fieldName, idPattern? }` option. When a test title carries a legacy external identifier (default `idPattern: /^(\d+)/`, a bare leading number) that was backfilled onto migrated cases as a custom field, the reporter resolves the existing case by that field's value and attaches the result **directly** to it — regardless of the case's `source` (e.g. `MANUAL`), creating no new case, folder, or link. It runs before the name-matching / `autoCreateTestCases` fallback and is independent of `caseIdPattern`; on no match, or if the named field does not exist, it falls through to the existing behavior without error. Off by default, so existing configurations are unaffected.
  - **`@testplanit/api`**: new `client.findTestCaseByCustomField({ projectId, fieldName, value })` that resolves a case by a custom field value (matched on the field's display name, in both its numeric and string forms) rather than by name/className/source.

- [#604](https://github.com/TestPlanIt/testplanit/pull/604) [`dcfc040`](https://github.com/TestPlanIt/testplanit/commit/dcfc0405418616dc9e1dd56840a0555853e8b9e6) Thanks [@therealbrad](https://github.com/therealbrad)! - Add first-class run-level attachments — links, files, and key/value metadata on the test run itself (not on individual results) — so consumers no longer need to import `@testplanit/api` or call private client internals.

  - **`@testplanit/wdio-reporter`**: new declarative `TestPlanItService` options applied exactly once (in the launcher) right after the run is created: `runLinks` (clickable link attachments, e.g. a CI build URL), `runAttachments` (file attachments; a `path` that doesn't exist yet is retried once after all workers finish), and `runMetadata` (rendered as `**key:** value` lines in the run's documentation). All string values support `{env:VAR}` placeholders; entries referencing unset environment variables are skipped instead of producing broken values. New runtime API installed on the WebdriverIO browser in every worker — `browser.testplanit.attachToRun({ url | path | buffer, ... })`, `browser.testplanit.setRunMetadata({...})`, and `browser.testplanit.getRunId()` — always resolving to the single service-managed run regardless of which worker calls it. All run-level operations log and swallow failures; they can never fail the test run.
  - **`@testplanit/playwright-reporter`**: the same declarative `runLinks` / `runAttachments` / `runMetadata` options on the reporter, applied once right after the reporter creates the run (skipped when appending to an existing run via `testRunId`, so re-runs don't attach duplicates); unreadable `runAttachments` paths are retried once in `onEnd`. New runtime helpers `attachToRun(testInfo, { url | path | buffer, ... })` and `setRunMetadata(testInfo, {...})` — they ride Playwright's own attachment transport under reserved `testplanit:run-*` names, which the reporter intercepts in the main process and routes to run-level API calls (never uploaded to the result; identical operations are deduped so retried tests don't create duplicates).
  - **`@testplanit/api`**: new public `TestPlanItClient` methods `addTestRunLink(testRunId, url, name?, note?)` (creates a `text/uri-list` link attachment on the run), `uploadTestRunAttachment(testRunId, file, fileName, mimeType?)` (uploads and attaches a file to the run), and `setTestRunMetadata` / `getTestRunMetadata` (merge/read key-value metadata in the run's `docs` field, preserving hand-written content). Also exports the pure `mergeRunMetadataIntoDoc` / `parseRunMetadataFromDoc` helpers and `RunMetadata` types, and `createTestRun` now honors its previously declared-but-ignored `note`/`docs` options.

### Patch Changes

- [#604](https://github.com/TestPlanIt/testplanit/pull/604) [`dcfc040`](https://github.com/TestPlanIt/testplanit/commit/dcfc0405418616dc9e1dd56840a0555853e8b9e6) Thanks [@therealbrad](https://github.com/therealbrad)! - Stop losing test results when parallel workers race to create the same folder. The API client now recognizes a unique-constraint violation in every form the server reports it (Postgres SQLSTATE 23505 and message, Prisma message, P2002 code) and recovers by fetching the folder the other worker created. Folder creation is also memoized per `projectId` + `parentId` + `name` within a client instance, so concurrent describe paths that share an ancestor issue a single create instead of racing. And if folder resolution still fails, both reporters now file the case under the configured parent folder instead of dropping the result.

## 0.5.0

### Minor Changes

- [#459](https://github.com/TestPlanIt/testplanit/pull/459) [`79c4db0`](https://github.com/TestPlanIt/testplanit/commit/79c4db008dc0d021844a1aaf60c6e790f750582f) Thanks [@therealbrad](https://github.com/therealbrad)! - Add `client.createTestCases()` — bulk test-case creation in a single request, with per-case steps, tags, and custom fields, optional per-case folder/state, and a per-case success/failure result (so partial failures are visible). Backed by the `/api/projects/{projectId}/cases/bulk-create` endpoint; requires a TestPlanIt instance running app v0.39.0+.

## 0.4.0

### Minor Changes

- [#444](https://github.com/TestPlanIt/testplanit/pull/444) [`ea8f7cd`](https://github.com/TestPlanIt/testplanit/commit/ea8f7cd199dc239bb105cb876bc4120dff43827e) Thanks [@therealbrad](https://github.com/therealbrad)! - Capture Playwright `test.step()` calls as authored steps on test cases.
  - **`captureSteps`** (default `true`): when the reporter creates a new test case (via `autoCreateTestCases`), it seeds the case's steps from the test's `test.step()` calls. Nested steps are flattened in execution order and prefixed by depth; auto-instrumented actions (`expect`, `pw:api`, hooks, fixtures) are ignored.
  - **`overwriteSteps`** (default `false`): keep an existing case's steps in sync with the script — on every run, the steps of cases linked by ID or matched by auto-create are replaced with the current `test.step()` calls. This is destructive (existing steps are soft-deleted), so a test with no `test.step()` calls never clears an existing case's steps.

  The `@testplanit/api` client gains `createStep()`, `createSteps()` (batched), and `softDeleteCaseSteps()` to support this. Steps are written in a single batched `createMany` per case (instead of one request per step), and the client now honors `429 Retry-After` backoff — keeping API call volume and rate-limit pressure low when reporting large suites.

## 0.3.1

### Patch Changes

- [#389](https://github.com/TestPlanIt/testplanit/pull/389) [`28121cd`](https://github.com/TestPlanIt/testplanit/commit/28121cd565165135f38c032c073fe5964efbdab7) Thanks [@therealbrad](https://github.com/therealbrad)! - Lower minimum Node.js requirement to 20

  Relaxes `engines.node` from `>=24` to `>=20` so the packages can be installed on projects that have not yet upgraded to Node 24. The client code only relies on APIs available since Node 18 (`fetch`, `FormData`, `Blob`, `AbortSignal.timeout`, and Web Streams); the previous `>=24` pin came from a workspace-wide standardization rather than an actual code requirement.

## 0.3.0

### Minor Changes

- [#262](https://github.com/TestPlanIt/testplanit/pull/262) [`478e170`](https://github.com/TestPlanIt/testplanit/commit/478e170e5d395c18ce4a9593f765f4a2db26cc33) Thanks [@therealbrad](https://github.com/therealbrad)! - Require Node.js 24 LTS or later
  - Bumps `engines.node` to `>=24` (was `>=18`) to align with the rest of the workspace, which is now standardized on Node 24 LTS
  - `@testplanit/wdio-reporter` also refreshes `@types/node` from `^20` to `^25` to match

## 0.2.0

### Minor Changes

- [#25](https://github.com/TestPlanIt/testplanit/pull/25) [`0baed0a`](https://github.com/TestPlanIt/testplanit/commit/0baed0a9145d95994a1a12b068a38016340c1b7d) Thanks [@therealbrad](https://github.com/therealbrad)! - Initial release of TestPlanIt npm packages
  - `@testplanit/api`: Official JavaScript/TypeScript API client for TestPlanIt
  - `@testplanit/wdio-reporter`: WebdriverIO reporter for TestPlanIt test management

## 0.1.0

### Minor Changes

- Initial release of the TestPlanIt API client
- Added `TestPlanItClient` class with methods for:
  - Projects: `getProject`, `listProjects`
  - Test Runs: `createTestRun`, `getTestRun`, `updateTestRun`, `completeTestRun`, `listTestRuns`
  - Test Cases: `createTestCase`, `getTestCase`, `findTestCases`, `findOrCreateTestCase`
  - Test Run Cases: `addTestCaseToRun`, `getTestRunCases`, `findOrAddTestCaseToRun`
  - Test Results: `createTestResult`, `getTestResults`
  - Attachments: `uploadAttachment`
  - Status mappings: `getStatuses`, `getStatusId`
  - Bulk import: `importTestResults`
- Full TypeScript support with exported types
- Automatic retry logic for failed requests
- Status caching for improved performance
