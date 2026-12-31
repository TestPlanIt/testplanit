import { getCurrentTenantId, isMultiTenantMode } from "@/lib/multiTenantDb";

/**
 * Whether the queues this instance reads also carry other tenants' jobs. A
 * tenant's web instance names its tenant with INSTANCE_TENANT_ID and need not
 * run in multi-tenant mode itself; the shared worker does.
 */
export function queuesAreShared(): boolean {
  return isMultiTenantMode() || Boolean(getCurrentTenantId());
}

/**
 * Whether a job is this instance's own to show or act on: any job when the
 * queues are its own, else only a job that carries its tenant id.
 */
export function jobBelongsToCurrentTenant(
  job: { data?: { tenantId?: string } | null } | null | undefined
): boolean {
  if (!queuesAreShared()) return true;
  const currentTenantId = getCurrentTenantId();
  if (!currentTenantId) {
    throw new Error(
      "Multi-tenant mode enabled but INSTANCE_TENANT_ID not configured"
    );
  }
  return job?.data?.tenantId === currentTenantId;
}
