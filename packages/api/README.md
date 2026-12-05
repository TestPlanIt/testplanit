# @testplanit/api

Official JavaScript/TypeScript API client for [TestPlanIt](https://github.com/testplanit/testplanit) - the open-source test management platform.

## Installation

```bash
npm install @testplanit/api
# or
pnpm add @testplanit/api
# or
yarn add @testplanit/api
```

## Quick Start

```typescript
import { TestPlanItClient } from '@testplanit/api';

const client = new TestPlanItClient({
  baseUrl: 'https://testplanit.example.com',
  apiToken: 'tpi_your_token_here',
});

// Create a test run
const testRun = await client.createTestRun({
  projectId: 1,
  name: 'Automated Test Run',
});

// Get status ID for "passed"
const passedStatusId = await client.getStatusId(1, 'passed');

// Add a test result
await client.createTestResult({
  testRunId: testRun.id,
  testRunCaseId: 123,
  statusId: passedStatusId!,
  elapsed: 15, // seconds
});

// Complete the test run
await client.completeTestRun(testRun.id, 1); // run ID, project ID
```

## Configuration

```typescript
const client = new TestPlanItClient({
  // Required
  baseUrl: 'https://testplanit.example.com',
  apiToken: 'tpi_your_token_here',

  // Optional
  timeout: 30000,      // Request timeout in ms (default: 30000)
  maxRetries: 3,       // Number of retries for failed requests (default: 3)
  retryDelay: 1000,    // Delay between retries in ms (default: 1000)
  headers: {},         // Custom headers to include in all requests
});
```

## API Token

Generate an API token from your TestPlanIt instance:

1. Open your **Profile** and go to the **API Tokens** section
2. Click **Create Token**
3. Copy the token (it starts with `tpi_`)

Store the token securely (e.g., environment variable):

```typescript
const client = new TestPlanItClient({
  baseUrl: process.env.TESTPLANIT_URL!,
  apiToken: process.env.TESTPLANIT_API_TOKEN!,
});
```

## API Reference

### Projects

```typescript
// Get a project by ID
const project = await client.getProject(1);

// List all accessible projects
const projects = await client.listProjects();
```

### Test Runs

```typescript
// Create a new test run
const testRun = await client.createTestRun({
  projectId: 1,
  name: 'My Test Run',
  testRunType: 'REGULAR', // or 'JUNIT', 'TESTNG', etc.
  configId: 1,            // optional
  milestoneId: 1,         // optional
  stateId: 1,             // optional
});

// Get a test run
const testRun = await client.getTestRun(123);

// Update a test run
await client.updateTestRun(123, {
  name: 'Updated Name',
  isCompleted: true,
});

// Complete a test run
await client.completeTestRun(123, 1); // run ID, project ID

// List a project's completed test runs (active runs are not returned)
const { data, totalCount, pageCount } = await client.listTestRuns({
  projectId: 1,
  page: 1,
  pageSize: 25,
  search: 'smoke',
  runType: 'automated', // 'manual', 'automated', or 'both'
});
```

### Test Cases

```typescript
// Create a test case
const testCase = await client.createTestCase({
  projectId: 1,
  folderId: 1,
  templateId: 1,
  name: 'Login should work',
  className: 'AuthTests',
  source: 'API',
  automated: true,
});

// Create many test cases in one request (steps, tags and custom fields
// included); returns a per-case result so partial failures are visible
const bulk = await client.createTestCases({
  projectId: 1,
  folderId: 1,
  cases: [
    {
      name: 'Login with valid credentials',
      steps: [{ text: 'Open /login', expectedResult: 'Form renders' }],
      tags: ['regression'],
      customFields: { Priority: 'High' },
    },
  ],
});

// Find test cases
const cases = await client.findTestCases({
  projectId: 1,
  name: 'Login',
  className: 'AuthTests',
});

// Find or create a test case (action: 'found' | 'created' | 'moved')
const { testCase, action } = await client.findOrCreateTestCase({
  projectId: 1,
  folderId: 1,
  templateId: 1,
  name: 'Login should work',
  className: 'AuthTests',
});
```

### Test Results

```typescript
// Add a test case to a run
const testRunCase = await client.addTestCaseToRun({
  testRunId: 123,
  repositoryCaseId: 456,
});

// Create a test result
const result = await client.createTestResult({
  testRunId: 123,
  testRunCaseId: testRunCase.id,
  statusId: 1, // Use getStatusId() to get the correct ID
  elapsed: 15, // seconds
  notes: 'Test passed', // plain text, or a Tiptap document object
  evidence: { logs: ['Step 1 completed'] },
});

// Record a result with custom result fields (for example an evaluator's
// score), step results or linked issues, in one request
await client.submitTestResult({
  testRunId: 123,
  testRunCaseId: testRunCase.id,
  statusId: 1,
  testRunCaseVersion: 4, // the test case's currentVersion
  fieldValues: [{ fieldId: 12, value: 0.91 }],
});

// Get test results for a run
const results = await client.getTestResults(123);
```

### Status Mappings

```typescript
// Get all statuses for a project
const statuses = await client.getStatuses(1);

// Get status ID by normalized name
const passedId = await client.getStatusId(1, 'passed');
const failedId = await client.getStatusId(1, 'failed');
const skippedId = await client.getStatusId(1, 'skipped');
const blockedId = await client.getStatusId(1, 'blocked');

// Clear status cache (if statuses are updated)
client.clearStatusCache();
```

`getStatusId` matches a status by system name, display name, or alias. For `passed`, `failed`, and `skipped` it then falls back to the status's Success, Failure, and Completed settings. It returns `undefined` when no status matches.

### Attachments

```typescript
// Upload an attachment to a test result
const attachment = await client.uploadAttachment(
  testResultId,
  fileBuffer,      // Buffer or Blob
  'screenshot.png',
  'image/png'
);
```

### Run-Level Attachments and Metadata

Attach links, files, and key/value metadata to the **test run itself** (not to
an individual result) — they render on the run detail page:

```typescript
// Attach an external link (e.g. the CI build that produced the run).
// Rendered as a clickable link attachment.
await client.addTestRunLink(testRunId, 'https://ci.example.com/job/42', 'CI Build #42');

// Attach a file to the run (uploads to storage, then links it to the run)
await client.uploadTestRunAttachment(
  testRunId,
  reportBuffer,    // Buffer or Blob
  'report.html',
  'text/html'
);

// Set key/value metadata — rendered as "**key:** value" lines in the run's
// documentation field. Repeated calls merge: existing keys are updated,
// new keys appended, other documentation content is preserved.
await client.setTestRunMetadata(testRunId, {
  version: '1.2.3',
  triggeredBy: 'jenkins',
  retries: 2,
});

// Read the metadata back (values are always strings)
const metadata = await client.getTestRunMetadata(testRunId);
```

The attachment's creator is resolved server-side from the API token, so no
user ID needs to be supplied.

> Using WebdriverIO? The `@testplanit/wdio-reporter` service exposes all of
> this declaratively (`runLinks`, `runAttachments`, `runMetadata` options) and
> at runtime via `browser.testplanit` — no direct use of this client needed.

### More Helpers

The client also covers folders (`listFolders`, `createFolder`,
`findOrCreateFolderPath`), templates and tags (`findTemplateByName`,
`findOrCreateTag`, `resolveTagIds`, `setTestCaseTags`), authored steps (`createSteps`,
`softDeleteCaseSteps`, `requestStepDerivation`), name lookups
(`findConfigurationByName`, `findMilestoneByName`, `findWorkflowStateByName`,
`findTestRunByName`), QuickScript generation (`generateQuickScript`), the
automation plan a CI job executes (`getAutomationPlan`, `finishExecution`) and
JUnit suites and results (`createJUnitTestSuite`, `createJUnitTestResult`,
`uploadJUnitAttachment`). Every call is documented with examples in the
[API client guide](https://docs.testplanit.com/docs/sdk/api-client).

### Bulk Import

Import test results from JUnit, TestNG, xUnit, NUnit, MSTest, Mocha, or Cucumber format:

```typescript
const { testRunId } = await client.importTestResults(
  {
    projectId: 1,
    files: [junitXmlFile],
    format: 'junit', // or 'auto' for auto-detection
    name: 'CI Build #123',
  },
  (event) => {
    // Progress callback
    console.log(`${event.progress}%: ${event.status}`);
  }
);
```

## CLI

The package installs a `testplanit` command for owning a test run's lifecycle
from a pipeline. A suite executed as several separate reporter invocations —
shards across agents, or retry waves — would otherwise create one run per
invocation. Create the run up front and export its ID so every invocation
attaches to it:

```bash
export TESTPLANIT_URL="https://testplanit.example.com"
export TESTPLANIT_API_TOKEN="tpi_your_token_here"

RUN_ID=$(testplanit create-run --project 9 --name "Web Regression - DEV #984" --type MOCHA)
export TESTPLANIT_RUN_ID="$RUN_ID"

# ...run every shard, agent and retry wave...

testplanit complete-run --id "$RUN_ID"
```

`create-run` prints only the new run ID to stdout, so it is safe to capture in a
shell variable; diagnostics go to stderr. `complete-run` reads the project from
the run when `--project` is omitted. Run `testplanit --help` for all options.

Both the [WebdriverIO](https://www.npmjs.com/package/@testplanit/wdio-reporter)
and [Playwright](https://www.npmjs.com/package/@testplanit/playwright-reporter)
reporters honour `TESTPLANIT_RUN_ID`, and never create or complete a run they
did not make.

## Error Handling

```typescript
import { TestPlanItClient, TestPlanItError } from '@testplanit/api';

try {
  await client.createTestRun({ projectId: 999, name: 'Test' });
} catch (error) {
  if (error instanceof TestPlanItError) {
    console.error('API Error:', error.message);
    console.error('Status Code:', error.statusCode);
    console.error('Details:', error.details);
  }
}
```

## TypeScript Support

This package includes full TypeScript definitions. All types are exported:

```typescript
import type {
  TestPlanItClientConfig,
  TestRun,
  TestRunType,
  RepositoryCase,
  RepositoryCaseSource,
  TestRunCase,
  TestRunResult,
  Status,
  NormalizedStatus,
  CreateTestRunOptions,
  CreateTestResultOptions,
  // ... and more
} from '@testplanit/api';
```

## Related Packages

- [@testplanit/wdio-reporter](../wdio-testplanit-reporter) - WebdriverIO reporter using this client

## License

MIT
