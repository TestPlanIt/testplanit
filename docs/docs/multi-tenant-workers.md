---
sidebar_position: 9
---

# Multi-Tenant Worker Deployment

TestPlanIt supports a multi-tenant architecture where a single shared worker container can process jobs for multiple production instances. This is useful for reducing infrastructure costs while maintaining data isolation between tenants.

## Overview

In multi-tenant mode:

- **Web Application Instances**: Each tenant runs their own web application container with their own database
- **Shared Workers**: A single worker container processes background jobs for all tenants
- **Job Isolation**: Jobs include a `tenantId` field to ensure data isolation
- **Elasticsearch Isolation**: Each tenant has separate Elasticsearch indices with tenant-prefixed names (e.g., `testplanit-tenant-a-repository-cases`)
- **Admin UI Filtering**: The job queue admin UI only shows jobs for the current tenant

## Architecture

```text
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│   Tenant A      │     │   Tenant B      │     │   Tenant C      │
│   Web App       │     │   Web App       │     │   Web App       │
│   (Database A)  │     │   (Database B)  │     │   (Database C)  │
└────────┬────────┘     └────────┬────────┘     └────────┬────────┘
         │                       │                       │
         │                       │                       │
         └───────────────┬───────┴───────────────────────┘
                         │
                         ▼
              ┌─────────────────────┐
              │   Shared Valkey     │
              │   (Job Queue)       │
              └──────────┬──────────┘
                         │
                         ▼
              ┌─────────────────────┐
              │   Shared Workers    │
              │   (Multi-tenant)    │
              └──────────┬──────────┘
                         │
                         ▼
              ┌─────────────────────┐
              │   Elasticsearch     │
              │  (Tenant-prefixed   │
              │      indices)       │
              └─────────────────────┘
```

## Configuration

### Web Application Instances

Each web application instance needs to set its tenant ID:

```bash
# .env for Tenant A web app
INSTANCE_TENANT_ID="tenant-a"
DATABASE_URL="postgresql://user:pass@host:5432/tenant_a_db"
VALKEY_URL="valkey://shared-valkey:6379"
```

```bash
# .env for Tenant B web app
INSTANCE_TENANT_ID="tenant-b"
DATABASE_URL="postgresql://user:pass@host:5432/tenant_b_db"
VALKEY_URL="valkey://shared-valkey:6379"
```

### Shared Worker Container

The worker container requires multi-tenant mode enabled and tenant configurations:

```bash
# .env for shared workers
MULTI_TENANT_MODE="true"
VALKEY_URL="valkey://shared-valkey:6379"

# Option 1: JSON configuration
TENANT_CONFIGS='{
  "tenant-a": {
    "databaseUrl": "postgresql://user:pass@host:5432/tenant_a_db",
    "elasticsearchNode": "http://elasticsearch:9200",
    "elasticsearchIndex": "tenant_a"
  },
  "tenant-b": {
    "databaseUrl": "postgresql://user:pass@host:5432/tenant_b_db",
    "elasticsearchNode": "http://elasticsearch:9200",
    "elasticsearchIndex": "tenant_b",
    "auditLogRetentionDays": 90,
    "auditLogRetentionMode": "delete"
  }
}'

# Option 2: Individual environment variables
TENANT_TENANT_A_DATABASE_URL="postgresql://user:pass@host:5432/tenant_a_db"
TENANT_TENANT_A_ELASTICSEARCH_NODE="http://elasticsearch:9200"
TENANT_TENANT_A_ELASTICSEARCH_INDEX="tenant_a"

TENANT_TENANT_B_DATABASE_URL="postgresql://user:pass@host:5432/tenant_b_db"
TENANT_TENANT_B_ELASTICSEARCH_NODE="http://elasticsearch:9200"
TENANT_TENANT_B_ELASTICSEARCH_INDEX="tenant_b"
TENANT_TENANT_B_AUDIT_LOG_RETENTION_DAYS="90"
TENANT_TENANT_B_AUDIT_LOG_RETENTION_MODE="delete"
```

`auditLogRetentionDays` and `auditLogRetentionMode` are optional and give a tenant its own [audit log retention](user-guide/audit-logs.md#retention); without them the tenant uses the global `AUDIT_LOG_RETENTION_DAYS` and `AUDIT_LOG_RETENTION_MODE`. The application instance reads the same values to report retention in the archive API, so give it the tenant configuration too if you want that to be accurate.

## Environment Variables Reference

### Web Application Instance

| Variable                 | Description                                                                                          | Required           |
| ------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------ |
| `INSTANCE_TENANT_ID`     | Unique identifier for this tenant instance                                                           | Yes (multi-tenant) |
| `DATABASE_URL`           | PostgreSQL connection string for this tenant                                                         | Yes                |
| `VALKEY_URL`             | Shared Valkey/Redis connection string                                                                | Yes                |
| `ALLOWED_PRIVATE_HOSTS`  | Private or internal hostnames this instance may reach, such as an issue tracker or an LDAP directory | No                 |
| `ELASTICSEARCH_REPLICAS` | Same value as on the worker; this instance's search settings API reports it (default `0`)            | No                 |

An instance that sets `INSTANCE_TENANT_ID` blocks requests to private and internal addresses for issue trackers and LDAP directories, as the shared worker does. List the hosts it has to reach in `ALLOWED_PRIVATE_HOSTS` on the web instance and on the worker. Outbound webhooks are sent by the shared worker, which blocks private and internal addresses for them in the same way: list a webhook receiver's host in `ALLOWED_PRIVATE_HOSTS` on the worker. The worker's list applies to every tenant it serves, and to every kind of request the list covers.

API token requests are counted against the [API rate limit](api-reference.md#rate-limiting) per `INSTANCE_TENANT_ID`: each tenant has its own hourly count.

### Worker Container

| Variable                          | Description                                 | Required     |
| --------------------------------- | ------------------------------------------- | ------------ |
| `MULTI_TENANT_MODE`               | Set to `"true"` to enable multi-tenant mode | Yes          |
| `VALKEY_URL`                      | Shared Valkey/Redis connection string       | Yes          |
| `TENANT_CONFIGS`                  | JSON object with tenant configurations      | One of these |
| `TENANT_CONFIG_FILE`              | Path to a JSON file with tenant configurations (default `/config/tenants.json`); re-read when it changes | One of these |
| `TENANT_<ID>_DATABASE_URL`        | Database URL for tenant `<ID>`              | One of these |
| `TENANT_<ID>_ELASTICSEARCH_NODE`  | Elasticsearch URL for tenant                | Optional     |
| `TENANT_<ID>_ELASTICSEARCH_INDEX` | Elasticsearch index prefix                  | Optional     |
| `ALLOWED_PRIVATE_HOSTS`           | Private or internal hostnames the worker may reach, such as an issue tracker or the receiver of an outbound webhook | Optional     |
| `ELASTICSEARCH_REPLICAS`          | Replica count of the search indices the worker creates, `0` to `10` (default `0`) | Optional     |

## Scheduler Configuration

The scheduler automatically creates jobs for each tenant in multi-tenant mode:

```bash
# Run scheduler with multi-tenant config
MULTI_TENANT_MODE="true" \
TENANT_CONFIGS='{"tenant-a": {...}, "tenant-b": {...}}' \
pnpm scheduler
```

This creates separate scheduled jobs per tenant:

- `update-all-cases-forecast-tenant-a`
- `update-all-cases-forecast-tenant-b`
- `send-daily-digest-tenant-a`
- `send-daily-digest-tenant-b`
- `refresh-expired-repo-caches-tenant-a`
- `refresh-expired-repo-caches-tenant-b`
- `sweep-abandoned-runs-tenant-a`
- `sweep-abandoned-runs-tenant-b`
- `sweep-report-builder-states-tenant-a`
- `sweep-report-builder-states-tenant-b`

## Job Queue Admin UI

On an instance that sets `INSTANCE_TENANT_ID`, the Admin > Job Queues page keeps to that tenant:

- **Job counts** show only jobs for the current tenant
- **Job list** shows only jobs belonging to the current tenant
- **Job actions** (retry, remove, etc.) are restricted to the current tenant's jobs
- **Queue actions** (pause, resume, clean) are not available, because a queue is shared with the other tenants

Job status and cancel requests elsewhere in the app are limited to the current tenant's jobs in the same way.

## Storage Scan

On an instance that sets `INSTANCE_TENANT_ID`, Admin > Attachments has no **Storage** tab. Storage scans and deleting orphaned files are not available there, and the shared worker fails any storage scan job it receives.

## Supported Workers

Workers in multi-tenant mode:

| Worker                         | Multi-tenant | Notes                                                                                                                                                                                                                                                                           |
| ------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Notification Worker            | Yes          | Creates tenant-specific notifications                                                                                                                                                                                                                                           |
| Email Worker                   | Yes          | Sends emails for correct tenant                                                                                                                                                                                                                                                 |
| Forecast Worker                | Yes          | Updates forecasts per tenant database; also sweeps abandoned automated runs per tenant                                                                                                                                                                                          |
| Sync Worker                    | Yes          | Syncs issues to correct tenant database                                                                                                                                                                                                                                         |
| Elasticsearch Reindex Worker   | Yes          | Indexes to tenant-specific ES index                                                                                                                                                                                                                                             |
| Auto Tag Worker                | Yes          | Runs AI tagging against correct tenant database                                                                                                                                                                                                                                 |
| Audit Log Worker               | Yes          | Persists semantic audit entries to the correct tenant database (per-job `tenantId`); its CDC correlation loop (Loop B) drains every configured tenant's `DataChangeLog` into that tenant's `AuditLog` each cycle, re-reading the tenant list so runtime additions are picked up |
| Budget Alert Worker            | Yes          | Checks budgets per tenant database                                                                                                                                                                                                                                              |
| Alert Worker               | Yes          | Evaluates alert rules per tenant database; the hourly and daily scheduled passes are registered per tenant                                                                                                                                                                         |
| Repo Cache Worker              | Yes          | Refreshes tenant-scoped Valkey caches                                                                                                                                                                                                                                           |
| Testmo Import Worker           | Yes          | Memory-intensive; consider per-tenant deployment for frequent imports                                                                                                                                                                                                           |
| Qase Import Worker             | Yes          | Uses the tenant database named by each job's `tenantId`                                                                                                                                                                                                                         |
| Webhook Dispatch Worker        | Yes          | Routes per-job via `tenantId` stamped on each dispatch job by the outbox poller                                                                                                                                                                                                 |
| Webhook Outbox Worker          | Yes          | Polls every configured tenant per cycle, claims per-tenant batches via `FOR UPDATE SKIP LOCKED`, stamps `tenantId` on each enqueued dispatch job                                                                                                                                |
| Webhook Retention Worker       | Yes          | Runs the daily 30-day purge against every configured tenant database, emits one audit row per tenant per run                                                                                                                                                                    |
| DataChangeLog Retention Worker | Yes          | Runs the daily 30-day purge of the audit change-capture log against every configured tenant database, emits one audit row per tenant per run                                                                                                                                    |
| Audit Log Retention Worker     | Yes          | Applies each tenant's own audit log retention per cycle and skips tenants with none |
| Dataset Lease Sweep Worker     | Yes          | Sweeps expired dataset-row leases in every configured tenant database per cycle |
| Execution Dispatch Worker      | Yes          | Dispatches per-job via `tenantId`; the execution status poll is registered per tenant |
| Webhook Actions Worker         | Yes          | Uses the tenant database named by each job's `tenantId` |
| Magic Select Worker            | Yes          | Uses the tenant database named by each job's `tenantId` |
| Impact Analysis Worker         | Yes          | Uses the tenant database named by each job's `tenantId` |
| Failure Triage Worker          | Yes          | Uses the tenant database named by each job's `tenantId` |
| Risk Score Worker              | Yes          | Uses the tenant database named by each job's `tenantId`; the nightly sweep is registered per tenant |
| Derive Case Steps Worker       | Yes          | Uses the tenant database named by each job's `tenantId` |
| Copy/Move Worker               | Yes          | Uses the tenant database named by each job's `tenantId` |
| Duplicate Scan Worker          | Yes          | Uses the tenant database named by each job's `tenantId` |
| Step Scan Worker               | Yes          | Uses the tenant database named by each job's `tenantId` |
| Generate from URL Worker       | Yes          | Uses the tenant database named by each job's `tenantId` |
| Iteration Generation Worker    | Yes          | Uses the tenant database named by each job's `tenantId` |
| SCIM Access Recompute Worker   | Yes          | Uses the tenant database named by each job's `tenantId` |
| Storage Scan Worker            | No           | Fails every storage scan job; see [Storage Scan](#storage-scan) |

### Testmo Import Worker Note

The Testmo Import Worker is memory-intensive and processes large JSON files. In multi-tenant deployments:

- Set `TESTMO_IMPORT_CONCURRENCY=1` to limit memory usage
- Monitor memory during large imports
- Consider running separate import workers per tenant if imports are frequent and concurrent

## Docker Compose Example

```yaml
version: '3.8'

services:
  # Shared infrastructure
  valkey:
    image: valkey/valkey:8
    volumes:
      - valkey_data:/data

  # Tenant A web app
  tenant-a-web:
    image: ghcr.io/testplanit/testplanit-selfhost:latest
    environment:
      - INSTANCE_TENANT_ID=tenant-a
      - DATABASE_URL=postgresql://user:pass@tenant-a-db:5432/testplanit
      - VALKEY_URL=valkey://valkey:6379

  # Tenant B web app
  tenant-b-web:
    image: ghcr.io/testplanit/testplanit-selfhost:latest
    environment:
      - INSTANCE_TENANT_ID=tenant-b
      - DATABASE_URL=postgresql://user:pass@tenant-b-db:5432/testplanit
      - VALKEY_URL=valkey://valkey:6379

  # Shared workers
  workers:
    image: ghcr.io/testplanit/testplanit-selfhost:latest-workers
    environment:
      - MULTI_TENANT_MODE=true
      - VALKEY_URL=valkey://valkey:6379
      - TENANT_CONFIGS={"tenant-a":{"databaseUrl":"postgresql://user:pass@tenant-a-db:5432/testplanit"},"tenant-b":{"databaseUrl":"postgresql://user:pass@tenant-b-db:5432/testplanit"}}

volumes:
  valkey_data:
```

## Monitoring

### Worker Logs

Workers log tenant information for each job:

```text
Processing sync job 123 of type sync-issues for tenant tenant-a
Processing notification job 456 of type create-notification for tenant tenant-b
```

### PM2 Monitoring

```bash
# View all worker logs
pm2 logs

# Filter by tenant in logs
pm2 logs | grep "tenant-a"
```

### Admin UI

Each tenant's admin UI shows:

- Job counts for their tenant only
- Job details and logs for their jobs
- No visibility into other tenants' jobs

## Troubleshooting

### Jobs not processing

1. Verify `MULTI_TENANT_MODE=true` on workers
2. Check tenant configuration is loaded:

   ```bash
   # Worker startup should log:
   # "Loaded 2 tenant configurations from TENANT_CONFIGS env var"
   ```

3. Verify job data includes `tenantId`

### Missing tenant configuration

```text
Error: No configuration found for tenant: tenant-x
```

Add the missing tenant to `TENANT_CONFIGS` or create environment variables:

```bash
TENANT_TENANT_X_DATABASE_URL="postgresql://..."
```

### Jobs visible across tenants

Ensure web apps have `INSTANCE_TENANT_ID` set correctly. A job created without `tenantId` fails on the shared worker and is hidden on every instance that sets `INSTANCE_TENANT_ID`.

### Database connection errors

Each tenant database URL must be accessible from the worker container. Verify network connectivity and credentials.

## Security Considerations

1. **Database Isolation**: Each tenant has a separate database; workers connect dynamically based on job data
2. **Elasticsearch Isolation**: Each tenant has separate Elasticsearch indices with tenant-prefixed names
3. **Job Data**: The `tenantId` in job data determines which database and ES indices are used; tampering could cause cross-tenant access
4. **Network Security**: Ensure worker container can only reach authorized tenant databases
5. **Credentials**: Use separate database credentials per tenant when possible
6. **Valkey Security**: Use authentication on shared Valkey instance

## Elasticsearch Index Isolation

In multi-tenant mode, Elasticsearch indices are automatically prefixed with the tenant ID to ensure complete data isolation between tenants.

### Index Naming Convention

| Entity Type      | Single-Tenant Index           | Multi-Tenant Index (Tenant A)          |
| ---------------- | ----------------------------- | -------------------------------------- |
| Repository Cases | `testplanit-repository-cases` | `testplanit-tenant-a-repository-cases` |
| Shared Steps     | `testplanit-shared-steps`     | `testplanit-tenant-a-shared-steps`     |
| Test Runs        | `testplanit-test-runs`        | `testplanit-tenant-a-test-runs`        |
| Sessions         | `testplanit-sessions`         | `testplanit-tenant-a-sessions`         |
| Projects         | `testplanit-projects`         | `testplanit-tenant-a-projects`         |
| Issues           | `testplanit-issues`           | `testplanit-tenant-a-issues`           |
| Milestones       | `testplanit-milestones`       | `testplanit-tenant-a-milestones`       |

### How It Works

Every Elasticsearch read and write names its index from a tenant ID. The tenant ID is the first of these that is set:

1. The tenant ID the calling code passes, such as the `tenantId` of the job a worker is processing
2. The tenant of the job the shared worker is currently running
3. `INSTANCE_TENANT_ID`, on a web application instance

A worker reads the rows it indexes through the tenant-specific database client, so search results and counts reflect only that tenant's data.

When `MULTI_TENANT_MODE` is `true` and none of the three is set, the operation fails with the error `Elasticsearch index requested without a tenant id in multi-tenant mode` and nothing is written. The unprefixed index names are only used by a single-tenant installation, which sets neither `MULTI_TENANT_MODE` nor `INSTANCE_TENANT_ID`.

### Benefits

- **Complete Data Isolation**: Each tenant's search data is in separate indices
- **Accurate Counts**: Index document counts show only that tenant's data
- **Independent Management**: Indices can be managed (reindexed, deleted) per tenant
- **Simplified Search**: No need for tenant filters in search queries

### Reindexing Per Tenant

When reindexing Elasticsearch, the reindex worker automatically uses the correct tenant-prefixed indices:

```bash
# Worker logs show tenant-specific operations
Processing Elasticsearch reindex job 123 for tenant tenant-a
Initializing Elasticsearch indexes (tenant: tenant-a)
Starting test run sync for project 1 (tenant: tenant-a)
```

### Shared Elasticsearch Cluster

All tenants can share a single Elasticsearch cluster. The tenant prefix in index names provides logical separation without requiring separate clusters:

```yaml
# docker-compose.yml
services:
  elasticsearch:
    image: elasticsearch:9.0.3
    environment:
      - discovery.type=single-node
      - xpack.security.enabled=false
    volumes:
      - es_data:/usr/share/elasticsearch/data

  workers:
    environment:
      - MULTI_TENANT_MODE=true
      - ELASTICSEARCH_NODE=http://elasticsearch:9200
      # Each tenant's data goes to prefixed indices automatically
```

## Migration from Single-Tenant

To migrate an existing single-tenant deployment to multi-tenant:

1. **Existing Jobs**: Jobs without `tenantId` will fail in multi-tenant mode; let them complete or remove them in **Administration → Job Queues**, and clear the old scheduled jobs there. Do this first: once `INSTANCE_TENANT_ID` is set, the page shows only that tenant's jobs and offers no queue actions
2. **Assign Tenant ID**: Set `INSTANCE_TENANT_ID` on web app
3. **Update Workers**: Configure `MULTI_TENANT_MODE=true` and tenant configs. Set `ELASTICSEARCH_REPLICAS` on the workers and on each web app to the replica count the installation uses: the count saved under **Administration → Search Engine** no longer applies to new indices
4. **Rerun Scheduler**: Run scheduler with multi-tenant config
5. **Reindex Elasticsearch**: Trigger a full reindex to create tenant-prefixed indices:
   - Go to **Administration → Search Engine** in each tenant's web app
   - Under **Reindex Data**, leave **All Entities** selected and click **Start Reindex** to create the new tenant-prefixed indices
   - Optionally delete the old non-prefixed indices after verifying search works

## Performance Considerations

- **Connection Pooling**: Each tenant gets a separate database client with its own connection pool; monitor total database connections
- **Memory**: Multiple tenant clients increase memory usage; plan accordingly
- **Scheduler**: More tenants = more scheduled jobs; stagger schedules if needed
- **Queue Depth**: Monitor queue depth per tenant to identify bottlenecks
