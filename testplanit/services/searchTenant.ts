// services/searchTenant.ts
// Which tenant's Elasticsearch indexes, and which tenant's database, a search
// call uses when its caller names neither.
import { getTenantDbClient } from "../lib/multiTenantDb";
import { rawDb as defaultDb } from "../lib/rawDb";
import { getTenantContext } from "../lib/tenantContext";

type DbClientType = typeof defaultDb;

/**
 * The tenant whose indexes a search call reads or writes. An explicit id wins;
 * then the tenant of the job a shared worker is running; then the tenant this
 * instance is pinned to (INSTANCE_TENANT_ID). With none of those, multi-tenant
 * mode refuses: the unprefixed index names belong to single-tenant
 * installations, and writing to them from a multi-tenant deployment mixes
 * tenants in one index.
 */
export function resolveSearchTenantId(tenantId?: string): string | undefined {
  const resolved =
    tenantId || getTenantContext()?.tenantId || process.env.INSTANCE_TENANT_ID;
  if (resolved) return resolved;
  if (process.env.MULTI_TENANT_MODE === "true") {
    throw new Error(
      "Elasticsearch index requested without a tenant id in multi-tenant mode"
    );
  }
  return undefined;
}

/**
 * The database a search indexer reads rows from when the caller passes none.
 * A shared worker serves many tenants from one process, so its process-wide
 * client is not the job's tenant: there the default is the client of the
 * tenant the job runs for.
 */
export function resolveSearchDb(dbClient?: DbClientType): DbClientType {
  if (dbClient) return dbClient;
  const jobTenantId = getTenantContext()?.tenantId;
  if (jobTenantId && process.env.MULTI_TENANT_MODE === "true") {
    return getTenantDbClient(jobTenantId);
  }
  return defaultDb;
}
