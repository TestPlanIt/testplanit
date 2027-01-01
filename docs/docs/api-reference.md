---
sidebar_position: 12
title: API Reference
---

# API Reference

TestPlanIt provides a comprehensive RESTful API for programmatic access to all test management functionality. The API uses ZenStack-generated endpoints with built-in type safety, authentication, and row-level security.

## Interactive API Documentation

TestPlanIt includes interactive Swagger UI documentation for exploring and testing the API:

**Access the API documentation at:** `/docs/api` in your TestPlanIt instance

The interactive documentation is organized into categories:

| Category                    | Description                                                              |
| --------------------------- | ------------------------------------------------------------------------ |
| **Custom API Endpoints**    | Authentication, file uploads, JUnit imports, search, and admin endpoints |
| **Projects & Folders**      | Project and folder management                                            |
| **Test Cases & Repository** | Test case management, steps, templates, and custom fields                |
| **Test Runs & Execution**   | Test run management, sessions, and execution tracking                    |
| **Planning & Organization** | Milestones, configurations, tags, workflows, and statuses                |
| **Users & Accounts**        | User management, roles, groups, and account settings                     |
| **Integrations & SSO**      | External integrations, SSO, and AI/LLM features                          |
| **Attachments & Other**     | File attachments, comments, and imports                                  |

## Overview

The API provides:

- **RESTful endpoints** for all entities and operations
- **Type-safe requests** with automatic validation
- **Row-level security** based on user permissions
- **Authentication** via NextAuth.js sessions
- **Rate limiting** and security measures
- **OpenAPI 3.1 specification** for documentation and client generation

## OpenAPI Specification

The OpenAPI specification is available programmatically:

```bash
# Get list of API categories
curl https://your-domain.com/api/docs

# Get OpenAPI spec for a specific category
curl https://your-domain.com/api/docs?category=custom
curl https://your-domain.com/api/docs?category=projects
curl https://your-domain.com/api/docs?category=testCases
curl https://your-domain.com/api/docs?category=testRuns
curl https://your-domain.com/api/docs?category=planning
curl https://your-domain.com/api/docs?category=users
curl https://your-domain.com/api/docs?category=integrations
curl https://your-domain.com/api/docs?category=other
```

You can use these specifications to:

- Generate API clients in any language
- Import into tools like Postman or Insomnia
- Build custom integrations

## Authentication

TestPlanIt supports two authentication methods:

1. **API Tokens** - For programmatic access (CLI, CI/CD, scripts)
2. **Session-Based** - For browser-based requests

### API Token Authentication (Recommended for Integrations)

API tokens provide persistent authentication for server-to-server integrations, CLI tools, and automated workflows.

```bash
curl -G "https://your-domain.com/api/model/projects/findMany" \
  -H "Authorization: Bearer tpi_your_token_here" \
  --data-urlencode 'q={"where": {"isDeleted": false}}'
```

```javascript
const q = encodeURIComponent(JSON.stringify({ where: { isDeleted: false } }));
const response = await fetch(`/api/model/projects/findMany?q=${q}`, {
  headers: {
    Authorization: 'Bearer tpi_your_token_here',
  },
});
```

To create and manage API tokens, see the [API Tokens documentation](./api-tokens.md).

### Session-Based Authentication

For browser-based requests, TestPlanIt uses NextAuth.js session cookies. Authentication is handled automatically:

```javascript
// Fetch with automatic session handling
const q = encodeURIComponent(JSON.stringify({ where: { isDeleted: false } }));
const response = await fetch(`/api/model/projects/findMany?q=${q}`, {
  credentials: 'include', // Include session cookies
});
```

## Base URL and Endpoints

**Base URL:** `https://your-domain.com/api`

### ZenStack Model Endpoints

ZenStack generates RESTful endpoints for all data models:

Model names are camelCase and match the schema (for example `projects`,
`repositoryCases`, `testRuns`, `issue`). Read operations are `GET` requests
with a URL-encoded `q` query parameter. Create and update operations send a
JSON body. `delete` and `deleteMany` take their arguments in `q` like reads,
and a request body sent with them is ignored. A write needs a signed-in
session or an API token; without one it is answered with `401`.

```text
GET     /api/model/{model}/findMany     - List records with filtering
GET     /api/model/{model}/findUnique   - Get a single record by unique key
GET     /api/model/{model}/findFirst    - Get the first matching record
GET     /api/model/{model}/count        - Count records
GET     /api/model/{model}/aggregate    - Aggregate operations
GET     /api/model/{model}/groupBy      - Group records by fields
POST    /api/model/{model}/create       - Create a record
POST    /api/model/{model}/createMany   - Create several records
POST    /api/model/{model}/upsert       - Create or update a record
PATCH   /api/model/{model}/update       - Update a record (PUT also accepted)
PATCH   /api/model/{model}/updateMany   - Update matching records
DELETE  /api/model/{model}/delete       - Delete a record
DELETE  /api/model/{model}/deleteMany   - Delete matching records
```

### Custom Endpoints

Additional endpoints for specialized operations:

```text
/api/junit/import          - Import JUnit XML test results
/api/test-results/import   - Import JUnit/TestNG/xUnit/NUnit/MSTest/Mocha/Cucumber results
/api/test-runs/{id}/automation-plan          - Plan of a run's automated cases (GET)
/api/test-runs/{id}/execute                  - Dispatch a run's automated cases to a target (POST)
/api/test-runs/{id}/executions               - Dispatch history (GET); /{eid}/started, /{eid}/cancel, /{eid}/finish (POST)
/api/projects/{id}/execute-cases             - Ad-hoc execution of automated cases (POST)
/api/projects/{id}/execution-targets         - Sanitized list of a project's execution targets (GET)
/api/search                - Full-text search
/api/upload-attachment     - Attachment upload (multipart: file, prependString)
/api/admin/*               - Administrative operations
```

## Common Operations

### Querying Data

All ZenStack endpoints support Prisma-style query parameters:

```javascript
// Find all projects with filtering and includes
const query = {
  where: {
    name: { contains: 'Test' },
  },
  include: {
    repositories: true,
    assignedUsers: {
      include: { user: true },
    },
  },
  orderBy: { createdAt: 'desc' },
  take: 10,
  skip: 0,
};
const response = await fetch(
  `/api/model/projects/findMany?q=${encodeURIComponent(JSON.stringify(query))}`,
  { credentials: 'include' }
);
```

### Creating Records

```javascript
// Create a new test case
const response = await fetch('/api/model/repositoryCases/create', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  credentials: 'include',
  body: JSON.stringify({
    data: {
      name: 'Login Test',
      project: { connect: { id: projectId } },
      repository: { connect: { id: repositoryId } },
      folder: { connect: { id: folderId } },
      template: { connect: { id: templateId } },
      state: { connect: { id: stateId } },
      creator: { connect: { id: userId } },
    },
  }),
});
```

### Updating Records

```javascript
// Update a test case
const response = await fetch('/api/model/repositoryCases/update', {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  credentials: 'include',
  body: JSON.stringify({
    where: { id: caseId },
    data: {
      name: 'Updated Name',
    },
  }),
});
```

### Deleting Records

```javascript
// Delete a test case
const q = encodeURIComponent(JSON.stringify({ where: { id: caseId } }));
const response = await fetch(`/api/model/repositoryCases/delete?q=${q}`, {
  method: 'DELETE',
  credentials: 'include',
});
```

### Checks on Writes

Besides the access rules of each model, these checks apply to writes made through the model endpoints. They apply to every form a write can take: a single record, a bulk operation, a write nested under another model, and an operation inside `$transaction`. A write that fails one is not applied, and the response carries the code in `error.code`. Its status is `403` unless the table gives another.

| Code                      | When                                                                                                                                                                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `REVIEW_REQUIRED`         | A test case, test run or session is moved to, or created in, a workflow state that needs an approved review, and no unused approval exists for it. System administrators are exempt.                                                                                                                                           |
| `COMPLETE_NOT_PERMITTED`  | A test run or session is completed, or a session is reopened, by a user without the Close permission for that area in the project. A completed test run cannot be reopened by anyone.                                                                                                                                          |
| `EDIT_WINDOW_EXPIRED`     | A recorded test result is edited or deleted after the result editing window has closed. System administrators are exempt.                                                                                                                                                                                                      |
| `ID_CHANGE_NOT_PERMITTED` | An update changes the `id` of a test case, test run, session or test result.                                                                                                                                                                                                                                                   |
| `RUN_COMPLETED`           | An issue is unlinked from a completed test run, from the run or from the issue. Issues can still be linked to it. Status `409`, with the reason in `error.message`. Applies to system administrators too.                                                                                                                      |
| `SENSITIVE_VALUE_MASKED`  | Dataset values that contain the mask shown in place of a sensitive value (`[REDACTED]`) are written by a user without the Read Sensitive permission. Status `422`, with the reason in `error.message`.                                                                                                                         |
| `SENSITIVE_VALUE_FILTER`  | A query filters, sorts or groups on stored dataset values, iteration values, a parameter's default value, or the parameter list kept with a dataset version, a run or a test case version, and the caller cannot read sensitive values in every project the query can reach. Status `422`, with the reason in `error.message`. |
| `SENSITIVE_FLAG`          | The Sensitive setting of a parameter is cleared, or a sensitive parameter is renamed or deleted permanently, by a user without the Read Sensitive permission on Test Case Restricted Fields. Status `403`, with the reason in `error.message`.                                                                                 |
| `RESULT_OF_EARLIER_ROWS`  | A deleted test result of an iteration is restored, and its case in the run took other parameters, rows or values after the result was deleted. Status `409`, with the reason in `error.message`. Applies to system administrators too.                                                                                         |

An approval is used up only when the state change it allows is saved.

The time a test result was recorded (`executedAt`) is set when the result is created and can then be changed only by a system administrator. A result created with a time more than a minute in the future is stored with the current time.

A deleted record is restored from the user's Trash or from Administration → Trash. An update that sets `isDeleted` back to `false` on a test case, folder, shared step group, test run, session, test result, session result, milestone, dataset, attachment or issue is refused for everyone but system administrators, and so is an update that sets `deletedAt` or `deletedById`.

Complete or reopen a run or session with an operation on that model itself (`update`, `updateMany`, `upsert` or `create`). Inside `$transaction`, or nested under another model's write, it is refused for everyone but system administrators.

## JUnit Import API

Import JUnit XML test results to create test runs with test cases:

```bash
curl -X POST "https://your-domain.com/api/junit/import" \
  -H "Authorization: Bearer tpi_your_token_here" \
  -F "name=My Test Run" \
  -F "projectId=1" \
  -F "files=@/path/to/junit-results.xml" \
  -F "stateId=5" \
  -F "parentFolderId=10" \
  -F "configId=2" \
  -F "milestoneId=3" \
  -F "tagIds=1" \
  -F "tagIds=2"
```

**Parameters:**

| Parameter        | Required | Description                               |
| ---------------- | -------- | ----------------------------------------- |
| `name`           | Yes      | Name for the test run                     |
| `projectId`      | Yes      | Project ID                                |
| `files`          | Yes      | One or more JUnit XML files               |
| `stateId`        | No       | Workflow state ID for the test run        |
| `parentFolderId` | No       | Folder ID for storing test cases          |
| `testRunId`      | No       | Existing test run ID to append results to |
| `configId`       | No       | Configuration ID                          |
| `milestoneId`    | No       | Milestone ID                              |
| `tagIds`         | No       | Tag IDs (repeat for multiple)             |

**Response:**

The API returns a Server-Sent Events (SSE) stream with progress updates:

```text
data: {"progress": 10, "status": "Validating input..."}
data: {"progress": 50, "status": "Processing test case 25 of 50..."}
data: {"progress": 100, "status": "Import completed!"}
data: {"complete": true, "testRunId": 456}
```

## Error Handling

All API endpoints return consistent error responses:

```json
{
  "error": "Error message",
  "code": "ERROR_CODE",
  "details": {}
}
```

### Common HTTP Status Codes

| Status | Description                          |
| ------ | ------------------------------------ |
| 200    | Success                              |
| 201    | Created                              |
| 400    | Bad Request - Invalid parameters     |
| 401    | Unauthorized - Not authenticated     |
| 403    | Forbidden - Insufficient permissions |
| 404    | Not Found                            |
| 500    | Internal Server Error                |

## Rate Limiting

TestPlanIt enforces a **global hourly rate limit** on all authenticated API requests. The limit applies per instance (not per token or per user) and resets on the hour. In a [multi-tenant deployment](./multi-tenant-workers.md), it applies per tenant: web instances that set the same `INSTANCE_TENANT_ID` share one count.

### Tier Limits

The `TIER` environment variable selects the hourly limit:

| Tier                     | Hourly Limit         | Typical Use                                |
| ------------------------ | -------------------- | ------------------------------------------ |
| `essentials`             | 1,000 requests/hour  | Small teams, light CI/CD integration       |
| `team`                   | 5,000 requests/hour  | Mid-size teams with moderate automation    |
| `professional` (default) | 10,000 requests/hour | Most production deployments                |
| `dedicated`              | 25,000 requests/hour | Heavy CI/CD workloads, large organizations |

When the limit is exceeded, requests return **HTTP 429** with a `Retry-After` header indicating seconds until the window resets.

### Custom Limit (Self-Hosted)

Self-hosted instances aren't bound by the tier presets. Set `API_RATE_LIMIT` to an explicit hourly limit (a positive integer) to override `TIER`:

```bash
API_RATE_LIMIT=100000
```

When set, it takes precedence over `TIER`. Invalid values (non-integers, zero, or negative numbers) are ignored with a warning and the `TIER` preset applies instead. To remove rate limiting entirely, see [Disabling Rate Limiting](#disabling-rate-limiting-load-testing-only) below.

### Response Headers

Every API response includes the following headers:

| Header                  | Description                                     |
| ----------------------- | ----------------------------------------------- |
| `X-RateLimit-Limit`     | Maximum requests allowed in the current hour    |
| `X-RateLimit-Remaining` | Requests remaining in the current window        |
| `X-RateLimit-Reset`     | Unix timestamp (seconds) when the window resets |

### Implementation

Rate limiting uses a Valkey-backed fixed-window counter aligned to hourly boundaries. If Valkey is unavailable, TestPlanIt falls back to in-memory counting (per-instance).

### Disabling Rate Limiting (Load Testing Only)

For isolated load-testing or development environments, you can disable rate limiting entirely by setting:

```bash
DISABLE_API_RATE_LIMIT=true
```

:::warning
**Never enable `DISABLE_API_RATE_LIMIT` in production.** This bypasses a key protection against abuse and accidental resource exhaustion. It is intended only for isolated test environments where you're intentionally probing throughput limits.
:::

When set, all authenticated requests are allowed through regardless of request volume. The `X-RateLimit-*` headers still report the configured tier's limit, but the counter never increments and 429 responses are never returned.

## Further Resources

- **Interactive Documentation:** Access `/docs/api` in your TestPlanIt instance
- **OpenAPI Spec:** Available at `/api/docs?category={category}`
- **CLI Tool:** See the [CLI documentation](./cli.md) for importing test results from CI/CD pipelines
- **API Tokens:** See the [API Tokens documentation](./api-tokens.md) for managing programmatic access
- **ZenStack Documentation:** [zenstack.dev](https://zenstack.dev/docs)
