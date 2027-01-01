// One search index per kind of record;
// services/unifiedElasticsearchService.ts builds the same names.
const BASE_NAMES = [
  "repository-cases",
  "shared-steps",
  "test-runs",
  "sessions",
  "projects",
  "issues",
  "milestones",
] as const;

/**
 * The search indexes an instance owns, by exact name. On a shared cluster a
 * wildcard on "testplanit-<tenant>-" also matches a tenant whose id starts
 * with this one's.
 */
export function instanceSearchIndexNames(tenantId?: string): string[] {
  return BASE_NAMES.map((base) =>
    tenantId ? `testplanit-${tenantId}-${base}` : `testplanit-${base}`
  );
}
