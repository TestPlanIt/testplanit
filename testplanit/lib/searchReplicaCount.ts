import { isTenantDeployment } from "./tenantDeployment";

const MAX_REPLICAS = 10;

let warnedAbout: string | undefined;

/**
 * The replica count of new search indexes where tenants share one cluster:
 * the operator sets it with ELASTICSEARCH_REPLICAS and no tenant's stored
 * setting applies. Null on an instance with a cluster of its own, which keeps
 * the count its administrator saved.
 */
export function sharedClusterReplicaCount(): number | null {
  if (!isTenantDeployment()) return null;

  const configured = process.env.ELASTICSEARCH_REPLICAS?.trim();
  if (!configured) return 0;
  if (/^\d+$/.test(configured) && Number(configured) <= MAX_REPLICAS) {
    return Number(configured);
  }
  if (warnedAbout !== configured) {
    warnedAbout = configured;
    console.warn(
      `[Search] Ignoring invalid ELASTICSEARCH_REPLICAS="${configured}"; ` +
        `expected a whole number from 0 to ${MAX_REPLICAS}. Using 0.`
    );
  }
  return 0;
}
