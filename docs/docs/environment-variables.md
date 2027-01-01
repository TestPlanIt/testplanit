---
sidebar_label: 'Environment Variables'
title: 'Environment Variables'
description: Reference for every environment variable TestPlanIt reads, grouped by area, with defaults
---

# Environment Variables

This page lists every environment variable the application, its workers, and its build read, with the default that applies when the variable is unset. Variables marked **required** have no usable default. Variables marked **build-time** are baked into the Next.js build and take effect only after the `prod` image is rebuilt, not after a restart.

The `testplanit/.env.example` file in the repository carries the same variables with commented examples. Setup pages describe how each area fits together; this page is the reference.

## Core

| Variable           | Default         | Description                                                                                                                                                                                                                                                                                               |
| ------------------ | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`     | **required**    | PostgreSQL connection string, including `?schema=public`.                                                                                                                                                                                                                                                 |
| `NEXTAUTH_URL`     | **required**    | The public URL of the application. Also forms the OAuth callback URL that issue-tracker integrations register with their providers: `${NEXTAUTH_URL}/api/integrations/oauth/<provider>/callback`. Under a path prefix it must end in `/api/auth`; see [Serving under a subpath](./subpath-deployment.md). |
| `APP_URL`          | optional        | Public URL of the install including any path prefix (`https://example.com/testplanit`). The base for every link the server writes. Derived from `NEXTAUTH_URL` when unset.                                                                                                                                |
| `BASE_PATH`        | build-time      | Path prefix the app is served under, e.g. `/testplanit`. A Docker build argument, not a runtime variable: it is compiled into the image. Empty = root. See [Serving under a subpath](./subpath-deployment.md).                                                                                            |
| `NEXTAUTH_SECRET`  | **required**    | Session signing secret. Generate with `openssl rand -base64 32`.                                                                                                                                                                                                                                          |
| `ENCRYPTION_KEY`   | **required**    | Key for encrypting stored secrets such as integration credentials and two-factor seeds. Generate with `openssl rand -hex 32`. Changing it makes existing encrypted values unreadable.                                                                                                                     |
| `VALKEY_URL`       | **required**    | Valkey or Redis connection string, used for job queues, caches, rate limits, and real-time notifications.                                                                                                                                                                                                 |
| `INTERNAL_APP_URL` | see description | Address the server uses to call its own routes, such as when opening a shared report. Defaults to the address the server listens on (`HOSTNAME:PORT` in the Docker image), falling back to `NEXTAUTH_URL`. Set it only if neither is reachable from the server.                                           |

## Database

See [External Database Deployment](external-database-deployment.md) and [Horizontal Read Scaling](horizontal-read-scaling.md).

| Variable                              | Default        | Description                                                                                                                                                                                                                                                       |
| ------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DIRECT_DATABASE_URL`                 | `DATABASE_URL` | A connection that bypasses a transaction-mode pooler such as pgbouncer. Schema sync, index creation, and audit-trigger setup use it. Required when `DATABASE_URL` points at a pooler.                                                                             |
| `DATABASE_POOL_MAX`                   | `20`           | Client-side connection pool size per process. One pool per replica; keep the total under the server's `max_connections`.                                                                                                                                          |
| `DATABASE_POOL_CONNECTION_TIMEOUT_MS` | `10000`        | How long a query waits for a free pool slot before failing. `0` waits without limit.                                                                                                                                                                              |
| `DATABASE_POOL_IDLE_TIMEOUT_MS`       | `10000`        | How long an unused connection stays open before it is closed.                                                                                                                                                                                                     |
| `DATABASE_STATEMENT_TIMEOUT_MS`       | unset          | Server-side per-statement deadline. Set it on the web process only; workers run long statements legitimately.                                                                                                                                                     |
| `DATABASE_REPLICA_URLS`               | unset          | Comma-separated read-replica connection strings. Reads spread across them; writes and transactions stay on `DATABASE_URL`.                                                                                                                                        |
| `DATABASE_PRIMARY_STICKY_MS`          | `5000`         | After a write, how long a user's reads stay on the primary so they see their own changes. `0` disables.                                                                                                                                                           |
| `DATABASE_REPLICA_MAX_LAG_MS`         | unset          | Most replication lag, in milliseconds, a read replica may have and still be read from. A replica over it is skipped until it catches up. Unset or `0` means lag is not measured. See [Replication lag](horizontal-read-scaling.md#replication-lag).               |
| `AUDIT_TRIGGER_BOOTSTRAP`             | on             | Set to `off` to skip installing the audit triggers at startup, for example when the database role cannot run DDL.                                                                                                                                                 |
| `AUDIT_TRIGGER_BOOTSTRAP_FATAL`       | unset          | Set to `1` to abort startup when the audit triggers cannot be installed. Recommended on the worker tier. The default logs the failure and continues.                                                                                                              |
| `CREDENTIAL_ENCRYPTION_BOOTSTRAP`     | unset          | Set to `off` to skip the startup pass that encrypts code repository, issue integration, AI model and SSO provider credentials and outbound webhook URLs saved before they were encrypted at rest, and removes sign-in provider tokens stored by earlier versions. |

## Valkey and Job Queues

| Variable                   | Default    | Description                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VALKEY_SENTINELS`         | unset      | Comma-separated `host:port` list. When set, the app connects through Sentinel instead of `VALKEY_URL` directly; the password in `VALKEY_URL` still authenticates to the master.                                                                                                                                                                                                                            |
| `VALKEY_SENTINEL_MASTER`   | `mymaster` | Sentinel master name.                                                                                                                                                                                                                                                                                                                                                                                      |
| `VALKEY_SENTINEL_PASSWORD` | unset      | Password for the Sentinel nodes themselves.                                                                                                                                                                                                                                                                                                                                                                |
| `BULLMQ_PREFIX`            | `bull`     | Key prefix for all job queues. Any other value also prefixes what the app keeps per job beside the queues: cancel requests, and the crawled pages, page screenshots and saved test cases of URL-based test generation. Worker-group deployments set `bull-<group>` so each group works on its own keyspace. Letters, digits, `_` and `-` only. The app and the workers serving it must use the same value. |
| `SKIP_VALKEY_CONNECTION`   | unset      | Set to `true` to skip connecting to Valkey. Used during builds.                                                                                                                                                                                                                                                                                                                                            |

## Search

See [Search Configuration](search-configuration.md).

| Variable                 | Default | Description                                                                                                                                                                                                                                                                                                     |
| ------------------------ | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ELASTICSEARCH_NODE`     | unset   | Elasticsearch URL. Leave unset to disable search-backed features; keyword features fall back to the database where they can.                                                                                                                                                                                    |
| `ELASTICSEARCH_REPLICAS` | `0`     | Replica count of the search indices the workers create, `0` to `10`; any other value counts as `0`. Read only where `INSTANCE_TENANT_ID` is set or `MULTI_TENANT_MODE=true`; elsewhere the count is set under **Administration → Search Engine**. See [Index Settings](search-configuration.md#index-settings). |

## File Storage

See [File Storage](file-storage.md).

| Variable                         | Default      | Description                                                                                                                                                                                                                                                            |
| -------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AWS_ACCESS_KEY_ID`              | see note     | Access key for S3 or S3-compatible storage (such as the bundled RustFS). Required for S3-compatible storage; optional on AWS.                                                                                                                                          |
| `AWS_SECRET_ACCESS_KEY`          | see note     | Secret key for S3 or S3-compatible storage (such as the bundled RustFS). Required for S3-compatible storage; optional on AWS.                                                                                                                                          |
| `AWS_REGION`                     | **required** | Bucket region. `AWS_BUCKET_REGION` is accepted as a legacy alias.                                                                                                                                                                                                      |
| `AWS_BUCKET_NAME`                | **required** | Bucket name.                                                                                                                                                                                                                                                           |
| `AWS_ENDPOINT_URL`               | unset        | Storage endpoint the server talks to. Leave unset for AWS S3; set to the storage service URL for S3-compatible storage (`http://minio:9000` for the bundled RustFS).                                                                                                   |
| `AWS_PUBLIC_ENDPOINT_URL`        | unset        | Browser-reachable storage URL for presigned links when S3-compatible storage sits behind a proxy. When unset on a hosted instance, files are served through the application instead.                                                                                   |
| `MINIO_INTERNAL_ENDPOINT`        | unset        | **Build-time.** An extra internal storage host to allow in the image optimizer.                                                                                                                                                                                        |
| `UPLOAD_MAX_MB`                  | `10`         | Per-file upload ceiling in MB for attachments and inline images. Takes effect on restart in the Docker images; a source install (`pnpm build`) reads it at build time. Raise the bundled nginx limit to match.                                                         |
| `IS_HOSTED`                      | `false`      | Read it as "storage is not publicly readable". With no `AWS_PUBLIC_ENDPOINT_URL` this switches uploads to proxy mode and serves files through `/api/storage`. **Required for a private S3 bucket**, despite the name — see [File Storage](file-storage.md#proxy-mode). |
| `SELF_HOSTED`                    | unset        | **Build-time.** Set to `true` for self-hosted images to turn off the Next.js image optimizer, so one image runs on any host without a baked-in domain allowlist.                                                                                                       |
| `BASE_DOMAIN`                    | unset        | **Build-time.** Multi-tenant base domain; `*.BASE_DOMAIN` storage URLs are allowed in the image optimizer.                                                                                                                                                             |
| `NEXT_PUBLIC_APP_URL`, `APP_URL` | unset        | **Build-time.** Fallback public URL for the image optimizer allowlist when `AWS_PUBLIC_ENDPOINT_URL` is unset.                                                                                                                                                         |

:::note Credentials are optional on AWS

Leave **both** `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` unset and the AWS
SDK falls back to its default provider chain — an EC2 instance role, EKS IRSA,
an ECS task role, SSO, or the shared config file — so no long-lived keys sit on
disk. Set **both** to use static credentials.

Setting only one is treated as setting neither. RustFS and other S3-compatible
services accept static keys only, so those deployments must always set both.
Temporary (STS) keys also work: set `AWS_SESSION_TOKEN` alongside the pair.

:::

## Authentication

Single sign-on with SAML and OAuth2 providers is configured in Administration → Authentication, not with environment variables. The variables below cover the built-in social providers and the secrets behind tokens.

| Variable                                                                | Default           | Description                                                                                                                                                 |
| ----------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PASSWORDLESS_DEVICE_BOUND`                                             | `true`            | Magic-link sign-in completes only in the browser that requested it. Set to `false` for a plain clickable link.                                              |
| `PASSWORDLESS_IP_LIMIT_PER_HOUR`                                        | `5`               | Magic-link sign-in requests per IP address per hour, while Register through Magic Link is on.                                                               |
| `PASSWORDLESS_SEND_CEILING_PER_HOUR`                                    | `200`             | Magic-link emails to addresses with no account, per tenant per hour, while Register through Magic Link is on.                                               |
| `SIGNIN_ADMIN_CONTACT`                                                  | `true`            | Shows the "Trouble signing in?" line on the sign-in page, linked to the first active admin's email. Set to `false` to remove it and hide the address.       |
| `API_TOKEN_SECRET`                                                      | `NEXTAUTH_SECRET` | HMAC secret for hashing API tokens. Changing it invalidates every existing token.                                                                           |
| `TWO_FACTOR_ENCRYPTION_KEY`                                             | `NEXTAUTH_SECRET` | Legacy key used only to read two-factor secrets written before `ENCRYPTION_KEY` took over.                                                                  |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                              | unset             | Enables the Google sign-in button when both are set.                                                                                                        |
| `AZURE_AD_CLIENT_ID`, `AZURE_AD_CLIENT_SECRET`                          | unset             | Enables the Microsoft Entra ID sign-in button when both are set.                                                                                            |
| `AZURE_AD_TENANT_ID`                                                    | `common`          | Entra ID tenant for the button above. Set it to your Directory (tenant) ID to restrict sign-in to accounts from your directory.                             |
| `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | unset             | Enables the Apple sign-in button when all four are set. Newlines in the private key may be written as `\n`.                                                 |
| `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET`, `JIRA_REDIRECT_URI`             | unset             | Legacy global Jira OAuth credentials, consulted only when an integration has none of its own. New installs configure these per integration in the admin UI. |
| `DISABLE_SCIM_RATE_LIMIT`                                               | `false`           | Set to `true` to disable the per-token SCIM request limit. Development only.                                                                                |

## Email

| Variable                                     | Default | Description                                    |
| -------------------------------------------- | ------- | ---------------------------------------------- |
| `EMAIL_SERVER_HOST`                          | unset   | SMTP host. Email features are off while unset. |
| `EMAIL_SERVER_PORT`                          | `587`   | SMTP port.                                     |
| `EMAIL_SERVER_USER`, `EMAIL_SERVER_PASSWORD` | unset   | SMTP credentials.                              |
| `EMAIL_FROM`                                 | unset   | Sender address for all outgoing mail.          |

## API Rate Limiting

See [API Tokens](api-tokens.md).

| Variable                 | Default        | Description                                                                                                                                  |
| ------------------------ | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `TIER`                   | `professional` | Preset hourly limit on authenticated API requests per instance: `essentials` 1,000, `team` 5,000, `professional` 10,000, `dedicated` 25,000. |
| `API_RATE_LIMIT`         | unset          | Explicit hourly limit. Overrides `TIER`.                                                                                                     |
| `DISABLE_API_RATE_LIMIT` | `false`        | Set to `true` to turn rate limiting off. Use for load testing — Do not use in Production.                                                    |

## Outbound Requests and Link Previews

| Variable                        | Default | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALLOWED_PRIVATE_HOSTS`         | unset   | Comma-separated private or internal hostnames that outbound requests may reach: LLM endpoints, self-hosted git servers, the Qase API, URL-based test generation and, in a multi-tenant deployment (`MULTI_TENANT_MODE` is `true`, or `INSTANCE_TENANT_ID` is set), issue trackers, LDAP directories and outbound webhooks. Private addresses are otherwise blocked for these. On a single-tenant instance, issue trackers, LDAP directories and outbound webhooks reach private addresses without this list. Issue trackers, LDAP directories and outbound webhooks never reach the link-local range `169.254.0.0/16`, which holds the cloud metadata address `169.254.169.254`, listed or not. |
| `WEBHOOK_OUTBOUND_ALLOW_HTTP`   | `false` | Set to `true` to let outbound webhooks target plain `http://` URLs. Exists for test harnesses; never set it in production.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `EXECUTION_PROVIDER_TIMEOUT_MS` | `30000` | Milliseconds automated execution waits for a CI provider (GitHub, GitLab, generic webhook) to answer one request: starting a job, reading its status, verifying a target. Raise it for a slow self-hosted server. Values under `1000` fall back to the default.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `LINK_PREVIEW_MODE`             | `safe`  | What unauthenticated link previews show. `safe` shows the record kind only; `names` also shows the record and project name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `CRAWL_SCREENSHOTS`             | `false` | Set to `true` to capture a screenshot per page during URL-based test generation and offer it to vision-capable models. The official workers image enables this.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `CHROMIUM_EXECUTABLE_PATH`      | unset   | Chromium binary used for screenshots. The official workers image sets it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Release Check

Once a day, a production build asks GitHub for the newest published TestPlanIt release. When a stable release newer than the running version exists, every administrator gets a notification and a notice appears across the Administration area until the instance is upgraded. Prereleases are never announced.

The check is one `GET` request to the URL below, with the running version in the `User-Agent` header. No instance identifier or other data is sent. It does not run in development builds or on instances hosted by TestPlanIt.

| Variable                | Default                                                                    | Description                                                                                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RELEASE_CHECK_ENABLED` | `true`                                                                     | Set to `false` to stop the instance looking for new releases. No request is made and no notice is shown.                                                                                   |
| `RELEASE_CHECK_URL`     | `https://api.github.com/repos/TestPlanIt/testplanit/releases?per_page=100` | An HTTPS URL that returns the same JSON as GitHub's "list releases" API. Point it at an internal copy when the instance cannot reach GitHub, and add that host to `ALLOWED_PRIVATE_HOSTS`. |

## Webhook Actions

| Variable                        | Default  | Description                                                                                                                                                                                          |
| ------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBHOOK_UPDATE_CASES_DELAY_MS` | `300000` | How long, in milliseconds, an issue's text must stay unchanged before an [Update Test Cases with AI](./user-guide/webhooks.md#keeping-test-cases-current) action checks the test cases linked to it. |

## Content Security Policy

Every page is served with a `Content-Security-Policy` header that lets the browser run only the scripts the server emitted for that response. The policy is built per request, so no configuration is needed for the default install: the app's own origin, the storage endpoint the browser uploads to and downloads from (`AWS_PUBLIC_ENDPOINT_URL`, `AWS_ENDPOINT_URL`, or the bucket's own AWS hostname), the feedback survey in `FEEDBACK_SURVEY_URL`, and images and media from any web host are allowed.

| Variable              | Default   | Description                                                                                                                                                                                                                                            |
| --------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CSP_MODE`            | `enforce` | `enforce` blocks anything the policy does not allow. `report-only` sends the policy as `Content-Security-Policy-Report-Only`: the browser reports what it would have blocked and blocks nothing. `off` sends no policy.                                |
| `CSP_ALLOWED_ORIGINS` | unset     | Extra origins pages may load from or connect to, separated by commas or spaces, such as a CDN in front of storage or a document viewer: `https://cdn.example.com https://viewer.example.com`. Added to the image, media, connection and frame sources. |
| `CSP_FRAME_ANCESTORS` | `'self'`  | Sites allowed to show the app inside a frame, as CSP source expressions: `'self' https://jira.example.com`. By default only the app itself can frame its pages.                                                                                        |

Violations are posted by the browser to `/api/csp-report` and written to the application log as one `[csp] violation` line each, with the directive, the blocked URL and the page. A violation that names a host you expect means that host belongs in `CSP_ALLOWED_ORIGINS`. If something on a page stops loading after an upgrade, set `CSP_MODE=report-only` while you find the host in the log and add it.

Attachments uploaded while the instance used a different storage host keep that host in their address. Images and videos still display, but PDF, text and Office previews are blocked until the old host's origin is in `CSP_ALLOWED_ORIGINS`. See [Files on a previous storage host](file-storage.md#files-on-a-previous-storage-host).

## Real-Time Notifications

See [SSE Notifications](sse-notifications.md).

| Variable                    | Default | Description                                   |
| --------------------------- | ------- | --------------------------------------------- |
| `SSE_PER_TENANT_CAP`        | `1000`  | Open notification streams allowed per tenant. |
| `SSE_PER_USER_CAP`          | `10`    | Open notification streams allowed per user.   |
| `SSE_ISSUES_PER_TENANT_CAP` | `1000`  | Open issue-sync streams allowed per tenant.   |
| `SSE_ISSUES_PER_USER_CAP`   | `8`     | Open issue-sync streams allowed per user.     |

## Workers

See [Background Processes](background-processes.md). Each variable sets how many jobs the named worker processes at once.

| Variable                            | Default | Worker                       |
| ----------------------------------- | ------- | ---------------------------- |
| `TESTMO_IMPORT_CONCURRENCY`         | `1`     | Testmo import                |
| `QASE_IMPORT_CONCURRENCY`           | `1`     | Qase import                  |
| `SYNC_CONCURRENCY`                  | `2`     | Issue sync                   |
| `EMAIL_CONCURRENCY`                 | `3`     | Email                        |
| `NOTIFICATION_CONCURRENCY`          | `5`     | Notifications                |
| `FORECAST_CONCURRENCY`              | `5`     | Forecast                     |
| `ELASTICSEARCH_REINDEX_CONCURRENCY` | `2`     | Search reindex               |
| `AUDIT_LOG_CONCURRENCY`             | `10`    | Audit log                    |
| `BUDGET_ALERT_CONCURRENCY`          | `2`     | AI budget alerts             |
| `ALERT_CONCURRENCY`                 | `2`     | Alerts                       |
| `WEBHOOK_ACTIONS_CONCURRENCY`       | `2`     | Inbound webhook actions      |
| `AUTO_TAG_CONCURRENCY`              | `3`     | Auto-tag                     |
| `DERIVE_CASE_STEPS_CONCURRENCY`     | `2`     | Derive case steps            |
| `WEBHOOK_DISPATCH_CONCURRENCY`      | `5`     | Webhook dispatch             |
| `EXECUTION_DISPATCH_CONCURRENCY`    | `3`     | Automated execution dispatch |
| `IMPACT_ANALYSIS_CONCURRENCY`       | `1`     | Impact Analysis              |
| `FAILURE_TRIAGE_CONCURRENCY`        | `2`     | Failure triage               |
| `RISK_SCORE_CONCURRENCY`            | `2`     | Risk scoring                 |

The repo cache, copy/move, duplicate scan, Magic Select, and step scan workers always process one job at a time. The matching `*_CONCURRENCY` variables for them only change the value shown on the Job Queues page.

Memory ceilings, applied by the process manager in the workers image. Each worker restarts when its resident size passes its ceiling, and its Node heap defaults to 75% of that ceiling, so setting a ceiling alone is enough. Set a `*_MAX_OLD_SPACE_MB` value only to choose the heap yourself.

`WORKER_*` raises every worker whose default ceiling is 512M. Workers with higher defaults keep them. A worker-specific variable takes precedence over `WORKER_*`, and a heap set in `WORKER_MAX_OLD_SPACE_MB` is ignored for a worker whose own ceiling is set. A heap must be smaller than its ceiling; one that is not is ignored, and the 75% default applies.

| Variable                                   | Default            | Description                                                                                   |
| ------------------------------------------ | ------------------ | --------------------------------------------------------------------------------------------- |
| `WORKER_MAX_MEMORY_RESTART`                | `512M`             | Restart each 512M-tier worker above this resident size.                                       |
| `WORKER_MAX_OLD_SPACE_MB`                  | 75% of the ceiling | Node heap for each 512M-tier worker.                                                          |
| `TESTMO_IMPORT_MAX_MEMORY_RESTART`         | `4G`               | Restart the Testmo import worker above this resident size.                                    |
| `TESTMO_IMPORT_MAX_OLD_SPACE_MB`           | 75% of the ceiling | Node heap for the Testmo import worker.                                                       |
| `ELASTICSEARCH_REINDEX_MAX_MEMORY_RESTART` | `2G`               | Restart the reindex worker above this resident size.                                          |
| `ELASTICSEARCH_REINDEX_MAX_OLD_SPACE_MB`   | 75% of the ceiling | Node heap for the reindex worker.                                                             |
| `REPO_CACHE_MAX_MEMORY_RESTART`            | `512M`             | Restart the repo cache worker above this resident size. Raise it for very large repositories. |
| `REPO_CACHE_MAX_OLD_SPACE_MB`              | 75% of the ceiling | Node heap for the repo cache worker.                                                          |
| `STORAGE_SCAN_MAX_MEMORY_RESTART`          | `1G`               | Restart the storage scan worker above this resident size.                                     |
| `STORAGE_SCAN_MAX_OLD_SPACE_MB`            | 75% of the ceiling | Node heap for the storage scan worker.                                                        |

## Testmo Import

See [Import from Testmo](import-testmo.md). Chunk sizes are rows per batch write.

| Variable                                      | Default                |
| --------------------------------------------- | ---------------------- |
| `TESTMO_IMPORT_TRANSACTION_TIMEOUT_MS`        | `900000` (15 minutes)  |
| `TESTMO_AUTOMATION_TRANSACTION_TIMEOUT_MS`    | `2700000` (45 minutes) |
| `TESTMO_REPOSITORY_CASE_CHUNK_SIZE`           | `500`                  |
| `TESTMO_TEST_RUN_CASE_CHUNK_SIZE`             | `500`                  |
| `TESTMO_TEST_RUN_RESULT_CHUNK_SIZE`           | `2000`                 |
| `TESTMO_ISSUE_RELATIONSHIP_CHUNK_SIZE`        | `1000`                 |
| `TESTMO_AUTOMATION_CASE_CHUNK_SIZE`           | `500`                  |
| `TESTMO_AUTOMATION_RUN_CHUNK_SIZE`            | `500`                  |
| `TESTMO_AUTOMATION_RUN_TEST_CHUNK_SIZE`       | `2000`                 |
| `TESTMO_AUTOMATION_RUN_FIELD_CHUNK_SIZE`      | `500`                  |
| `TESTMO_AUTOMATION_RUN_LINK_CHUNK_SIZE`       | `500`                  |
| `TESTMO_AUTOMATION_RUN_TEST_FIELD_CHUNK_SIZE` | `500`                  |
| `TESTMO_AUTOMATION_RUN_TAG_CHUNK_SIZE`        | `500`                  |

## Audit Log Retention

See [Retention](user-guide/audit-logs.md#retention). In multi-tenant deployments, a tenant's `auditLogRetentionDays` and `auditLogRetentionMode` override the first two.

| Variable                   | Default           | Description                                                                                                |
| -------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `AUDIT_LOG_RETENTION_DAYS` | unset             | Keep this many days of audit log entries in the database. Unset, retention is off and every entry is kept. |
| `AUDIT_LOG_RETENTION_MODE` | `archive`         | What happens to older entries: `archive` moves them to object storage, `delete` removes them permanently.  |
| `AUDIT_LOG_ARCHIVE_BUCKET` | `AWS_BUCKET_NAME` | Bucket for archive files. Uses the same endpoint and credentials as file storage.                          |

## Parameterized Test Runs

| Variable                      | Default | Description                                                       |
| ----------------------------- | ------- | ----------------------------------------------------------------- |
| `PARAMETERIZED_RUN_HARD_CAP`  | `5000`  | Run creation refuses more total iterations than this.             |
| `PARAMETERIZED_RUN_SOFT_CAP`  | `1000`  | Above this many iterations, creation asks for confirmation.       |
| `PARAMETERIZED_RUN_ASYNC_CAP` | `500`   | Above this many iterations, the run is built by a background job. |

## Frozen Reports

See [Live and Frozen Data](user-guide/share-links.md#live-and-frozen-data).

| Variable                   | Default | Description                                                                                                                                                                                                       |
| -------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REPORT_SNAPSHOT_MAX_ROWS` | `10000` | Most rows a frozen report keeps. A larger report can still be frozen after a warning, keeping the first rows. Also the most rows the Execution Log returns to a shared live link or an API request for every row. |

## Magic Select

See [Magic Select](user-guide/llm-magic-select.md).

| Variable                            | Default | Description                                                    |
| ----------------------------------- | ------- | -------------------------------------------------------------- |
| `MAGIC_SELECT_TRUNCATE_CASE_NAME`   | `80`    | Characters of each case name sent to the model.                |
| `MAGIC_SELECT_TRUNCATE_TEXT_LONG`   | `100`   | Characters of each long text field sent to the model.          |
| `MAGIC_SELECT_TRUNCATE_OTHER_FIELD` | `100`   | Characters of other fields sent to the model.                  |
| `MAGIC_SELECT_TRUNCATE_ISSUE_DESC`  | `250`   | Characters of each linked issue description sent to the model. |
| `MAGIC_SELECT_SEARCH_THRESHOLD`     | `250`   | Case count above which search pre-filters the candidates.      |
| `MAGIC_SELECT_MIN_KEYWORD_LENGTH`   | `3`     | Shortest keyword used for search pre-filtering.                |
| `MAGIC_SELECT_MIN_SEARCH_SCORE`     | `50.0`  | Lowest search score kept as a candidate.                       |
| `MAGIC_SELECT_MAX_SEARCH_RESULTS`   | `2000`  | Most candidates taken from search.                             |

## Impact Analysis

See [Test Impact Analysis](user-guide/impact.md).

| Variable                                    | Default                   | Description                                                                                                                                                     |
| ------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IMPACT_DIFF_TOKEN_BUDGET`                  | `12000`                   | Tokens of diff sent to the model per analysis.                                                                                                                  |
| `IMPACT_TRUNCATE_PATCH_CHARS`               | `4000`                    | Characters of each file's patch kept in the prompt.                                                                                                             |
| `IMPACT_MAX_PATCH_FILES`                    | `40`                      | Files whose patch text is included; the rest are summarized by path.                                                                                            |
| `IMPACT_MAX_DIFF_FILES`                     | `500`                     | Most changed files read from the provider.                                                                                                                      |
| `IMPACT_TRUNCATE_CASE_NAME`                 | `80`                      | Characters of each case name sent to the model.                                                                                                                 |
| `IMPACT_TRUNCATE_TEXT_LONG`                 | `100`                     | Characters of each long text field sent to the model.                                                                                                           |
| `IMPACT_TRUNCATE_OTHER_FIELD`               | `100`                     | Characters of other fields sent to the model.                                                                                                                   |
| `IMPACT_AI_FULL_REPO_THRESHOLD`             | `250`                     | Case count up to which every case is an AI candidate.                                                                                                           |
| `IMPACT_MAX_AI_CANDIDATES`                  | `150`                     | Most cases the model ranks, strongest signal first. Cases a pin or another signal already settles are not sent.                                                 |
| `IMPACT_AI_SAMPLE_SIZE`                     | `50`                      | Most folder neighbours added under the cap in large repositories.                                                                                               |
| `IMPACT_MIN_SEARCH_SCORE`                   | `5`                       | Lowest keyword-search score kept.                                                                                                                               |
| `IMPACT_SEARCH_RELATIVE_CUTOFF`             | `0.1`                     | Keyword hits scoring under this fraction of the top hit are dropped (0 to 1).                                                                                   |
| `IMPACT_MAX_SEARCH_RESULTS`                 | `500`                     | Most keyword-search hits kept.                                                                                                                                  |
| `IMPACT_BM25_SATURATION`                    | `20`                      | Search score at which the keyword signal reaches its cap.                                                                                                       |
| `IMPACT_MIN_SCORE`                          | `20`                      | Lowest score a case needs to appear at all. Pinned cases always appear.                                                                                         |
| `IMPACT_AFFECTED_THRESHOLD`                 | `50`                      | Score at which a case moves from the related to the affected tier.                                                                                              |
| `IMPACT_HISTORY_LOOKBACK_DAYS`              | `365`                     | How far back earlier analyses count as history.                                                                                                                 |
| `IMPACT_HISTORY_MAX_ANALYSES`               | `25`                      | Most earlier analyses consulted.                                                                                                                                |
| `IMPACT_MAX_ANCHOR_FETCHES`                 | `50`                      | Pinned files fetched at the base commit to relocate line and symbol pins.                                                                                       |
| `IMPACT_THINKING_BUDGET`                    | `1024`                    | Thinking tokens allowed to models that support it.                                                                                                              |
| `IMPACT_LINKED_EXPANSION`                   | `true`                    | Also select cases linked to strongly selected cases.                                                                                                            |
| `IMPACT_REUSE_HOURS`                        | `24`                      | Reuse a completed analysis of the same commits within this window.                                                                                              |
| `IMPACT_ISSUE_MAX_COMMIT_FETCHES`           | `25`                      | Commits naming a ticket whose own file list is read per analysis.                                                                                               |
| `IMPACT_ISSUE_SCAN_LOOKBACK_DAYS`           | `90`                      | How far back the ticket scan reads commits on each cache refresh.                                                                                               |
| `IMPACT_ISSUE_SCAN_MAX_COMMITS`             | `300`                     | Most commits the ticket scan reads.                                                                                                                             |
| `IMPACT_ISSUE_SCAN_MAX_COMMIT_FETCHES`      | `100`                     | Ticket commits whose file list the scan reads per refresh.                                                                                                      |
| `IMPACT_ISSUE_SCAN_MAX_FILES_PER_COMMIT`    | `50`                      | A ticket commit touching more files than this is skipped.                                                                                                       |
| `IMPACT_ISSUE_SCAN_FULL_MAX_COMMITS`        | `20000`                   | Commits a manual full-history ticket scan reads from the repository per run; running it again continues from where the last run stopped.                        |
| `IMPACT_ISSUE_SCAN_FULL_MAX_COMMIT_FETCHES` | `2000`                    | Matched commits whose file lists a full-history scan reads.                                                                                                     |
| `IMPACT_ISSUE_IMPORT_MAX_LOOKUPS`           | `100`                     | Tracker lookups a refresh-time ticket scan may make to import unknown tickets.                                                                                  |
| `IMPACT_ISSUE_IMPORT_FULL_MAX_LOOKUPS`      | `5000`                    | Tracker lookups a full-history ticket scan may make to import unknown tickets.                                                                                  |
| `IMPACT_ISSUE_SCAN_SYMBOL_PINS`             | `true`                    | Ticket scans read each commit's diff and pin the changed functions or classes; `false` pins whole files only (cheaper on providers without a server-side diff). |
| `IMPACT_BUILD_PR_MAX_COMMITS`               | `100`                     | Push auto-runs: newest commits of the range asked for the pull requests they were merged through, for the run's description.                                    |
| `IMPACT_BUILD_BOT_COMMIT_PATTERN`           | `^Update version code to` | Push auto-runs: commits whose first message line matches this regular expression are a build bot's and are left out of the run's description. Empty = none.     |

## Multi-Tenant Deployments

See [Multi-Tenant Workers](multi-tenant-workers.md).

| Variable                                             | Default                         | Description                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MULTI_TENANT_MODE`                                  | `false`                         | Set to `true` to serve several tenants from one worker process, each with its own database.                                                                                                                                                                                               |
| `INSTANCE_TENANT_ID`                                 | unset                           | Pins an application pod to one tenant.                                                                                                                                                                                                                                                    |
| `TENANT_CONFIG_FILE`                                 | `/config/tenants.json`          | JSON file of tenant configurations. Re-read when it changes.                                                                                                                                                                                                                              |
| `TENANT_CONFIGS`                                     | unset                           | JSON object of tenant configurations keyed by tenant id, with `databaseUrl`, `replicaUrls`, `elasticsearchNode`, `elasticsearchIndex`, `baseUrl`, `auditLogRetentionDays`, and `auditLogRetentionMode`. Overrides the file.                                                               |
| `TENANT_<ID>_DATABASE_URL`                           | unset                           | Per-tenant database, as an alternative to the file or JSON. Companions: `TENANT_<ID>_DATABASE_REPLICA_URLS`, `TENANT_<ID>_ELASTICSEARCH_NODE`, `TENANT_<ID>_ELASTICSEARCH_INDEX`, `TENANT_<ID>_BASE_URL`, `TENANT_<ID>_AUDIT_LOG_RETENTION_DAYS`, `TENANT_<ID>_AUDIT_LOG_RETENTION_MODE`. |
| `TENANT_SECRETS_NAMESPACE`                           | pod namespace                   | Kubernetes namespace holding per-tenant secrets.                                                                                                                                                                                                                                          |
| `TENANT_SECRET_NAME_TEMPLATE`                        | `tpi-{tenant}-env`              | Name of each tenant's Kubernetes secret; `{tenant}` is replaced by the tenant id.                                                                                                                                                                                                         |
| `TENANT_SECRETS_CACHE_TTL_MS`                        | `600000`                        | How long a tenant secret is cached before it is read again.                                                                                                                                                                                                                               |
| `KUBERNETES_SERVICE_HOST`, `KUBERNETES_SERVICE_PORT` | `kubernetes.default.svc`, `443` | API server used to read tenant secrets. Kubernetes sets these in every pod.                                                                                                                                                                                                               |

## Trial Instances

| Variable                    | Default                  | Description                                                                                                                              |
| --------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `IS_TRIAL_INSTANCE`         | `false`                  | Marks a time-limited trial.                                                                                                              |
| `TRIAL_END_DATE`            | unset                    | When the trial ends.                                                                                                                     |
| `FEEDBACK_SURVEY_URL`       | unset                    | Survey link shown to trial users.                                                                                                        |
| `NEXT_PUBLIC_CONTACT_EMAIL` | `sales@testplanit.com`   | Where the "Upgrade" link in the trial banner and on the expired-trial page goes: an email address, or a URL such as a contact form page. |
| `NEXT_PUBLIC_WEBSITE_URL`   | `https://testplanit.com` | Website link shown when a trial has expired.                                                                                             |

## Build-Time Variables

These are read while the application is built. The release pipeline sets the version variables; operators building their own image may set the others.

| Variable                                                                                                                       | Default                           | Description                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_APP_VERSION`, `NEXT_PUBLIC_GIT_COMMIT`, `NEXT_PUBLIC_GIT_BRANCH`, `NEXT_PUBLIC_GIT_TAG`, `NEXT_PUBLIC_BUILD_DATE` | generated                         | Version information shown in the application. Written by the build script.                                                                                                                                                                                                                                                                            |
| `NEXT_PUBLIC_FORCE_RTL`                                                                                                        | unset                             | Set to `true` to render every locale right-to-left, for checking the mirrored layout.                                                                                                                                                                                                                                                                 |
| `DOCKER_BUILD`                                                                                                                 | unset                             | Set to `true` inside the image build to skip the local build cache.                                                                                                                                                                                                                                                                                   |
| `CI`                                                                                                                           | unset                             | Set by CI runners; also skips the local build cache.                                                                                                                                                                                                                                                                                                  |
| `SELF_HOSTED`, `BASE_DOMAIN`, `MINIO_INTERNAL_ENDPOINT`, `NEXT_PUBLIC_APP_URL`                                                 | see [File Storage](#file-storage) | Storage and image optimizer settings that are also build-time.                                                                                                                                                                                                                                                                                        |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`                                                                                           | random per build                  | A base64 32-byte key (`openssl rand -base64 32`) that keeps pages left open during an upgrade working. Set it in the environment for `pnpm build` or `docker buildx bake`; with `docker build`, add `--secret id=next_actions_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`. The key is stored inside the built image, so never reuse `ENCRYPTION_KEY`. |

## Seeding, Development, and Testing

| Variable                                      | Default       | Description                                                                                 |
| --------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------- |
| `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD` | unset         | The first administrator account, created when the database is seeded.                       |
| `TEST_REGULAR_USER_PASSWORD`                  | unset         | Password for the seeded non-admin user in test environments.                                |
| `TEST_EMAIL_DOMAIN`                           | `example.com` | Domain for generated E2E test user addresses.                                               |
| `E2E_PROD`                                    | unset         | Set to `on` to run E2E tests against a production build. See [E2E Testing](e2e-testing.md). |
| `RUN_DB_INTEGRATION`                          | unset         | Set to `1` to run the live-database integration tests.                                      |
| `TEST_VALKEY_URL`                             | unset         | Valkey used by tests that need a real instance.                                             |
| `DEBUG_FORECAST`                              | unset         | Any value turns on verbose forecast logging.                                                |

## Docker Compose

The variables in this section are read by Docker Compose as it reads
`docker-compose.prod.yml`, not by the application. Compose resolves them from
your shell, from the default `.env` file beside the compose file, or from a file
passed with `--env-file`. It does **not** read `.env.production`, which is a
runtime `env_file`: a value placed only there leaves the default in effect, and
Compose reports no error.

| Variable                              | Default       | Description                                                                                          |
| ------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------- |
| `TESTPLANIT_VERSION`                  | `latest`      | Release tag for the `prod`, `workers`, and `db-init-prod` images, for example `1.1.12`.              |
| `DOCKER_PROD_APP_PORT`                | `30000`       | Host port published for the application.                                                             |
| `DOCKER_POSTGRES_PORT`                | `5432`        | Host port published for the bundled PostgreSQL (`with-postgres`).                                    |
| `DOCKER_VALKEY_PORT`                  | `6379`        | Host port published for the bundled Valkey (`with-valkey`).                                          |
| `DOCKER_ELASTICSEARCH_HTTP_PORT`      | `9200`        | Host port published for the bundled Elasticsearch HTTP API (`with-elasticsearch`).                   |
| `DOCKER_ELASTICSEARCH_TRANSPORT_PORT` | `9300`        | Host port published for the Elasticsearch transport protocol (`with-elasticsearch`).                 |
| `DOCKER_MINIO_API_PORT`               | `9000`        | Host port published for the bundled file storage S3 API (`with-minio`).                              |
| `DOCKER_MINIO_CONSOLE_PORT`           | `9001`        | Host port published for the file storage console (`with-minio`).                                     |
| `DOCKER_NGINX_HTTP_PORT`              | `80`          | Host port published for the bundled nginx (`with-minio`). Point your external reverse proxy here.    |
| `PROD_DATABASE_POOL_MAX`              | `100`         | `DATABASE_POOL_MAX` for the application container. Overrides any value in `.env.production`.         |
| `WORKERS_DATABASE_POOL_MAX`           | `60`          | `DATABASE_POOL_MAX` for the worker fleet. Overrides any value in `.env.production`.                  |
| `WORKERS_MEMORY_LIMIT`                | `4G`          | Memory cap for the worker fleet.                                                                     |
| `POSTGRES_CPU_LIMIT`                  | `2`           | CPU cap for the bundled PostgreSQL.                                                                  |
| `POSTGRES_SHM_SIZE`                   | `256mb`       | Cap on the bundled PostgreSQL's `/dev/shm`, where parallel query workers put shared memory segments. |
| `UPLOAD_MAX_MB`                       | `10`          | Per-file ceiling for attachments and inline document images. Takes effect on restart.                |
| `SELF_HOSTED`                         | `true`        | Build argument. Turns off the Next.js image optimizer. Applies only to `up --build`.                 |
| `BASE_DOMAIN`                         | `example.com` | Build argument, consulted only when `SELF_HOSTED` is `false`. Applies only to `up --build`.          |

`SELF_HOSTED` and `BASE_DOMAIN` are baked into the image when it is built, so
setting them has no effect while running the prebuilt
`ghcr.io/testplanit/testplanit-selfhost` images. See
[Build-Time Variables](#build-time-variables).

### Setting compose variables

Put them in a local `.env` beside the compose file. Compose loads that file
automatically on every command, and it is not tracked by git:

```bash
# testplanit/.env
TESTPLANIT_VERSION=1.1.12
DOCKER_PROD_APP_PORT=8080
POSTGRES_SHM_SIZE=1gb
```

Per-command alternatives:

```bash
# Inline, for one command
WORKERS_MEMORY_LIMIT=20G docker compose -f docker-compose.prod.yml up -d

# From a named file
docker compose --env-file prod.vars -f docker-compose.prod.yml up -d
```

### Changing values the compose file does not expose

Settings with no variable in the table above — an added volume, a changed
healthcheck, extra PostgreSQL flags, another service — go in a second compose
file that Compose merges over the first. Leave `docker-compose.prod.yml`
unedited: it is tracked in git, and upgrading replaces it.

```yaml
# testplanit/docker-compose.custom.yml
services:
  postgres:
    command:
      - postgres
      - -c
      - max_connections=400
```

The repository ignores every `docker-compose.*.yml` file except the ones it
ships, so a file named this way persists across upgrades and never appears in
`git status`. Keep both parts of the name: a `.yaml` extension, or the shorter
`compose.*` form, is **not** ignored and would show up as an untracked file.

Pass both files, in this order, on every command:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.custom.yml \
  --profile with-postgres up -d
```

Naming that file `docker-compose.override.yml` has no effect. Compose loads an
override file automatically only when it discovers the compose file itself, and
every command in these guides names `-f docker-compose.prod.yml` explicitly. To
avoid repeating both flags, name the pair in `.env` and run `docker compose`
with no `-f`:

```bash
# testplanit/.env
COMPOSE_FILE=docker-compose.prod.yml:docker-compose.custom.yml
```

Run `docker compose` from `testplanit/` when you do this. The paths are relative,
and without a `-f` flag Compose has no compose file from which to locate `.env`,
so from any other directory it reports
`no configuration file provided: not found`. The `-f` form above has no such
restriction: it works from the repository root as
`-f testplanit/docker-compose.prod.yml -f testplanit/docker-compose.custom.yml`.

Confirm the merge took effect before starting the stack. `config` prints the
combined result, so your change appears there if the file is being read:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.custom.yml config
```

Merging replaces single values, but it appends list entries. Repeating a `ports`
or `volumes` entry therefore adds it alongside the original rather than
replacing it, which leaves the original host port published as well. Change a
published port with its `DOCKER_*_PORT` variable, or replace the whole list with
the `!override` tag (Compose 2.24.4 or newer):

```yaml
services:
  prod:
    ports: !override
      - '8080:3000'
```
