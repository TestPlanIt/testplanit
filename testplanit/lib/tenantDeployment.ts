/**
 * Whether this process is part of a deployment that serves several tenants:
 * the shared worker runs in multi-tenant mode, and a tenant's web instance
 * names its tenant with INSTANCE_TENANT_ID and need not set that mode itself.
 * Reads the environment only, so any module can import it.
 */
export function isTenantDeployment(): boolean {
  return (
    process.env.MULTI_TENANT_MODE === "true" ||
    Boolean(process.env.INSTANCE_TENANT_ID)
  );
}
