import type { Client } from "@elastic/elasticsearch";
import { parseIdListQuery } from "~/lib/recordKey";
import {
  CustomFieldFilter,
  SearchableEntityType,
  SearchFacet,
  SearchFacetBucket,
} from "~/types/search";

/**
 * Build Elasticsearch query from unified filters
 */
/**
 * Indexed field behind each facet the filter panel asks for. A facet name that
 * is not listed here is used as the field name as-is.
 */
export const SEARCH_FACET_FIELDS: Record<string, string> = {
  projects: "projectId",
  states: "stateId",
  creators: "createdById",
  folders: "folderId",
  templates: "templateId",
  configurations: "configId",
  milestones: "milestoneId",
  assignedTo: "assignedToId",
};

const FIELD_TO_FACET: Record<string, string> = Object.fromEntries(
  Object.entries(SEARCH_FACET_FIELDS).map(([facet, field]) => [field, facet])
);

/**
 * The query text with every Lucene query-syntax character escaped, so it is
 * read as words only. Used once a query failed to parse: an unbalanced quote
 * or parenthesis, or a stray operator, is far more often pasted punctuation
 * than an operator the user meant.
 */
export function escapeQueryStringSyntax(query: string): string {
  return query
    .replace(/[+\-=&|><!(){}[\]^"~*?:\\/]/g, "\\$&")
    .replace(/\b(AND|OR|NOT)\b/g, (word) => word.toLowerCase());
}

/**
 * Whether an Elasticsearch error is the query text failing to parse (as
 * opposed to the cluster or an index being unavailable), in any of the
 * shapes the client reports it.
 */
export function isQueryStringParseError(error: unknown): boolean {
  const PARSE_TYPES = new Set(["query_shard_exception", "parse_exception"]);
  const seen = new Set<unknown>();
  const visit = (node: any): boolean => {
    if (!node || typeof node !== "object" || seen.has(node)) return false;
    seen.add(node);
    if (
      typeof node.type === "string" &&
      PARSE_TYPES.has(node.type) &&
      /parse/i.test(String(node.reason ?? ""))
    ) {
      return true;
    }
    if (node.type === "parse_exception") return true;
    return [
      node.caused_by,
      node.reason,
      ...(Array.isArray(node.root_cause) ? node.root_cause : []),
      ...(Array.isArray(node.failed_shards) ? node.failed_shards : []),
    ].some(visit);
  };
  return visit((error as any)?.meta?.body?.error);
}

/** A filter clause that is one facet's own selection. */
export interface FacetFilterClause {
  facet: string;
  clause: any;
}

/**
 * The facet a filter clause belongs to, or null for clauses that are not a
 * facet selection (date ranges, flags, access control, ...).
 */
export function facetForClause(clause: any): string | null {
  if (clause?.nested?.path === "tags") return "tags";
  const field = clause?.terms ? Object.keys(clause.terms)[0] : undefined;
  return field ? (FIELD_TO_FACET[field] ?? null) : null;
}

/**
 * The search query with the facet selections folded back into its filter.
 * Used wherever a plain, fully narrowed query is wanted (entity-type counts).
 */
export function withFacetFilters(
  query: any,
  facetFilters: FacetFilterClause[]
): any {
  if (facetFilters.length === 0) return query;
  return {
    ...query,
    bool: {
      ...query.bool,
      filter: [...query.bool.filter, ...facetFilters.map((f) => f.clause)],
    },
  };
}

/** The full search query, every filter included. */
export async function buildElasticsearchQuery(
  filters: any,
  user: any
): Promise<any> {
  const { query, facetFilters } = await buildSearchQueryParts(filters, user);
  return withFacetFilters(query, facetFilters);
}

/**
 * The search query split in two: `query` carries the text search and every
 * non-facet filter; `facetFilters` carries each dropdown's own selection. The
 * route applies the latter as a post_filter so a facet's counts can leave its
 * own selection out and show what picking another option would add.
 */
export async function buildSearchQueryParts(
  filters: any,
  user: any
): Promise<{ query: any; facetFilters: FacetFilterClause[] }> {
  const must: any[] = [];
  const filter: any[] = [];
  const entityFilter: any[] = [];

  // Add query string search with support for operators
  if (filters.query) {
    // Determine which entity types are being searched
    const entityTypes = filters.entityTypes || [];
    const hasRepositoryCases =
      entityTypes.length === 0 ||
      entityTypes.includes(SearchableEntityType.REPOSITORY_CASE);
    const hasSharedSteps =
      entityTypes.length === 0 ||
      entityTypes.includes(SearchableEntityType.SHARED_STEP);
    const hasTestRuns =
      entityTypes.length === 0 ||
      entityTypes.includes(SearchableEntityType.TEST_RUN);
    const hasSessions =
      entityTypes.length === 0 ||
      entityTypes.includes(SearchableEntityType.SESSION);

    // Use bool query with should clauses to search both regular and nested fields
    const searchQueries: any[] = [];

    // A query made only of ids (optionally "#"-prefixed, several joined by
    // OR, commas or spaces) also matches entities by exact ID, boosted above
    // text matches. The id mapping is a 32-bit integer, so out-of-range values
    // are skipped to avoid a query error.
    const idValues = (parseIdListQuery(filters.query) ?? []).filter(
      (id) => id <= 2147483647
    );
    if (idValues.length === 1) {
      searchQueries.push({
        term: { id: { value: idValues[0], boost: 100 } },
      });
    } else if (idValues.length > 1) {
      searchQueries.push({ terms: { id: idValues, boost: 100 } });
    }

    // Search regular (non-nested) fields
    searchQueries.push({
      query_string: {
        query: filters.query,
        fields: [
          "name^3",
          "title^2",
          "description",
          "searchableContent",
          "className",
          "note",
          "mission",
          "docs",
          "externalId",
        ],
        default_operator: "or",
        fuzzy_transpositions: true,
        fuzzy_max_expansions: 50,
        lenient: true,
        analyze_wildcard: true,
      },
    });

    // Search nested steps fields (for repository cases)
    if (hasRepositoryCases) {
      searchQueries.push({
        nested: {
          path: "steps",
          ignore_unmapped: true,
          query: {
            query_string: {
              query: filters.query,
              fields: ["steps.step", "steps.expectedResult"],
              default_operator: "or",
              lenient: true,
              analyze_wildcard: true,
            },
          },
          inner_hits: {
            size: 100,
            highlight: {
              type: "plain",
              encoder: "html",
              fields: {
                "steps.step": {
                  number_of_fragments: 0,
                  fragment_size: 0,
                },
                "steps.expectedResult": {
                  number_of_fragments: 0,
                  fragment_size: 0,
                },
              },
              pre_tags: ['<mark class="search-highlight">'],
              post_tags: ["</mark>"],
              require_field_match: false,
              highlight_query: {
                query_string: {
                  query: filters.query,
                  fields: ["steps.step", "steps.expectedResult"],
                  default_operator: "or",
                  lenient: true,
                  analyze_wildcard: true,
                },
              },
            },
          },
        },
      });
    }

    // Search nested items fields (for shared steps only)
    if (hasSharedSteps) {
      searchQueries.push({
        nested: {
          path: "items",
          ignore_unmapped: true,
          query: {
            query_string: {
              query: filters.query,
              fields: ["items.step", "items.expectedResult"],
              default_operator: "or",
              lenient: true,
              analyze_wildcard: true,
            },
          },
          inner_hits: {
            size: 100,
            highlight: {
              type: "plain",
              encoder: "html",
              fields: {
                "items.step": {
                  number_of_fragments: 0,
                  fragment_size: 0,
                },
                "items.expectedResult": {
                  number_of_fragments: 0,
                  fragment_size: 0,
                },
              },
              pre_tags: ['<mark class="search-highlight">'],
              post_tags: ["</mark>"],
              require_field_match: false,
              highlight_query: {
                query_string: {
                  query: filters.query,
                  fields: ["items.step", "items.expectedResult"],
                  default_operator: "or",
                  lenient: true,
                  analyze_wildcard: true,
                },
              },
            },
          },
        },
      });
    }

    // Search nested custom fields (for repository cases, test runs, sessions)
    if (hasRepositoryCases || hasTestRuns || hasSessions) {
      searchQueries.push({
        nested: {
          path: "customFields",
          ignore_unmapped: true,
          query: {
            query_string: {
              query: filters.query,
              fields: ["customFields.value"],
              default_operator: "or",
              lenient: true,
              analyze_wildcard: true,
            },
          },
        },
      });
    }

    // Combine all queries with should (OR)
    must.push({
      bool: {
        should: searchQueries,
        minimum_should_match: 1,
      },
    });
  }

  // Add entity type filters
  if (filters.entityTypes && filters.entityTypes.length > 0) {
    // Entity type filtering is handled by index selection
  }

  // Add entity-specific filters
  if (filters.repositoryCase) {
    addRepositoryCaseFilters(entityFilter, filters.repositoryCase);
  }
  if (filters.testRun) {
    addTestRunFilters(entityFilter, filters.testRun);
  }
  if (filters.session) {
    addSessionFilters(entityFilter, filters.session);
  }
  if (filters.sharedStep) {
    addSharedStepFilters(entityFilter, filters.sharedStep);
  }
  if (filters.project) {
    addProjectFilters(entityFilter, filters.project);
  }
  if (filters.issue) {
    addIssueFilters(entityFilter, filters.issue);
  }
  if (filters.milestone) {
    addMilestoneFilters(entityFilter, filters.milestone);
  }

  // Facet selections are kept apart from the rest of the filters
  const facetFilters: FacetFilterClause[] = [];
  for (const clause of entityFilter) {
    const facet = facetForClause(clause);
    if (facet) {
      facetFilters.push({ facet, clause });
    } else {
      filter.push(clause);
    }
  }

  // Limit the search to the live projects the user can open; a null scope
  // opens every project.
  const { resolveViewerProjectScope } = await import("~/lib/authContext");
  const projectScope = await resolveViewerProjectScope(user.id);
  if (projectScope !== null) {
    let liveProjectIds: number[] = [];
    if (projectScope.length > 0) {
      const { db } = await import("~/server/db");
      const liveProjects = await db.projects.findMany({
        where: { id: { in: projectScope }, isDeleted: false },
        select: { id: true },
      });
      liveProjectIds = liveProjects.map((p) => p.id);
    }
    // -1 stands in for an empty list: it is the system project's id, and
    // nothing indexed belongs to that project.
    filter.push({
      terms: { projectId: liveProjectIds.length > 0 ? liveProjectIds : [-1] },
    });
  }

  // Filter deleted items unless admin has explicitly requested them
  if (!filters.includeDeleted || user.access !== "ADMIN") {
    filter.push({ term: { isDeleted: false } });
  }

  // Filter out entities without a valid projectId (orphaned entities)
  // This is a safety check in case any get indexed
  filter.push({ exists: { field: "projectId" } });

  return {
    query: {
      bool: {
        must,
        filter,
      },
    },
    facetFilters,
  };
}

/**
 * A list filter from the request: a non-empty array of plain values. Anything
 * else, an object the index would read as a lookup included, is no filter.
 */
function plainList(value: unknown): value is Array<string | number> {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (item) =>
        typeof item === "string" ||
        (typeof item === "number" && Number.isFinite(item))
    )
  );
}

/**
 * Add repository case specific filters
 */
export function addRepositoryCaseFilters(filter: any[], rcFilters: any) {
  if (plainList(rcFilters.projectIds)) {
    filter.push({ terms: { projectId: rcFilters.projectIds } });
  }
  if (plainList(rcFilters.repositoryIds)) {
    filter.push({ terms: { repositoryId: rcFilters.repositoryIds } });
  }
  if (plainList(rcFilters.folderIds)) {
    filter.push({ terms: { folderId: rcFilters.folderIds } });
  }
  if (plainList(rcFilters.templateIds)) {
    filter.push({ terms: { templateId: rcFilters.templateIds } });
  }
  if (plainList(rcFilters.stateIds)) {
    filter.push({ terms: { stateId: rcFilters.stateIds } });
  }
  if (plainList(rcFilters.creatorIds)) {
    filter.push({ terms: { createdById: rcFilters.creatorIds } });
  }
  if (typeof rcFilters.automated === "boolean") {
    filter.push({ term: { automated: rcFilters.automated } });
  }
  if (typeof rcFilters.isArchived === "boolean") {
    filter.push({ term: { isArchived: rcFilters.isArchived } });
  }
  if (plainList(rcFilters.source)) {
    filter.push({ terms: { source: rcFilters.source } });
  }
  if (plainList(rcFilters.tagIds)) {
    filter.push({
      nested: {
        path: "tags",
        ignore_unmapped: true,
        query: {
          terms: { "tags.id": rcFilters.tagIds },
        },
      },
    });
  }
  if (rcFilters.customFields) {
    addCustomFieldFilters(filter, rcFilters.customFields);
  }
  if (rcFilters.estimateRange) {
    addNumericRangeFilter(filter, "estimate", rcFilters.estimateRange);
  }
  if (rcFilters.dateRange) {
    addDateRangeFilter(filter, rcFilters.dateRange);
  }
}

/**
 * Add custom field filters
 */
export function addCustomFieldFilters(
  filter: any[],
  customFields: CustomFieldFilter[]
) {
  customFields.forEach((cf) => {
    const fieldQuery = buildCustomFieldQuery(cf);
    if (fieldQuery) {
      filter.push({
        nested: {
          path: "customFields",
          ignore_unmapped: true,
          query: {
            bool: {
              must: [
                { term: { "customFields.fieldId": cf.fieldId } },
                fieldQuery,
              ],
            },
          },
        },
      });
    }
  });
}

/**
 * Build query for a single custom field filter
 */
export function buildCustomFieldQuery(cf: CustomFieldFilter): any {
  switch (cf.fieldType) {
    case "Checkbox":
      return { term: { "customFields.valueBoolean": cf.value } };

    case "Date":
      switch (cf.operator) {
        case "equals":
          return { term: { "customFields.valueDate": cf.value } };
        case "gt":
          return { range: { "customFields.valueDate": { gt: cf.value } } };
        case "lt":
          return { range: { "customFields.valueDate": { lt: cf.value } } };
        case "between":
          return {
            range: {
              "customFields.valueDate": {
                gte: cf.value,
                lte: cf.value2,
              },
            },
          };
        default:
          return null;
      }

    case "Number":
      switch (cf.operator) {
        case "equals":
          return { term: { "customFields.valueNumeric": cf.value } };
        case "gt":
          return { range: { "customFields.valueNumeric": { gt: cf.value } } };
        case "lt":
          return { range: { "customFields.valueNumeric": { lt: cf.value } } };
        case "gte":
          return { range: { "customFields.valueNumeric": { gte: cf.value } } };
        case "lte":
          return { range: { "customFields.valueNumeric": { lte: cf.value } } };
        case "between":
          return {
            range: {
              "customFields.valueNumeric": {
                gte: cf.value,
                lte: cf.value2,
              },
            },
          };
        default:
          return null;
      }

    case "Multi-Select":
      if (cf.operator === "in" && Array.isArray(cf.value)) {
        return { terms: { "customFields.valueArray": cf.value } };
      }
      return null;

    case "Select":
      return { term: { "customFields.valueKeyword": cf.value } };

    case "Text String":
    case "Link":
      if (cf.operator === "contains") {
        return { match: { "customFields.value": cf.value } };
      } else {
        return { term: { "customFields.valueKeyword": cf.value } };
      }

    case "Text Long":
    case "Steps":
      return { match: { "customFields.value": cf.value } };

    default:
      return { match: { "customFields.value": cf.value } };
  }
}

/**
 * Add a numeric min/max range filter.
 *
 * Durations (`estimate`, `elapsed`) are indexed in seconds, so callers pass
 * seconds — the filter panel converts from the minutes it shows the user.
 */
export function addNumericRangeFilter(
  filter: any[],
  field: string,
  range: { min?: number; max?: number }
) {
  const rangeQuery: any = {};
  if (typeof range.min === "number") {
    rangeQuery.gte = range.min;
  }
  if (typeof range.max === "number") {
    rangeQuery.lte = range.max;
  }
  if (Object.keys(rangeQuery).length > 0) {
    filter.push({ range: { [field]: rangeQuery } });
  }
}

/**
 * Add date range filter
 */
export function addDateRangeFilter(filter: any[], dateRange: any) {
  const rangeQuery: any = {};
  if (dateRange.from) {
    rangeQuery.gte = dateRange.from;
  }
  if (dateRange.to) {
    rangeQuery.lte = dateRange.to;
  }

  if (Object.keys(rangeQuery).length > 0) {
    filter.push({
      range: {
        [dateRange.field]: rangeQuery,
      },
    });
  }
}

/**
 * Add test run filters
 */
export function addTestRunFilters(filter: any[], trFilters: any) {
  if (plainList(trFilters.projectIds)) {
    filter.push({ terms: { projectId: trFilters.projectIds } });
  }
  if (plainList(trFilters.stateIds)) {
    filter.push({ terms: { stateId: trFilters.stateIds } });
  }
  if (plainList(trFilters.configurationIds)) {
    filter.push({ terms: { configId: trFilters.configurationIds } });
  }
  if (plainList(trFilters.milestoneIds)) {
    filter.push({ terms: { milestoneId: trFilters.milestoneIds } });
  }
  if (plainList(trFilters.creatorIds)) {
    filter.push({ terms: { createdById: trFilters.creatorIds } });
  }
  if (plainList(trFilters.tagIds)) {
    filter.push({
      nested: {
        path: "tags",
        ignore_unmapped: true,
        query: {
          terms: { "tags.id": trFilters.tagIds },
        },
      },
    });
  }
  if (typeof trFilters.isCompleted === "boolean") {
    filter.push({ term: { isCompleted: trFilters.isCompleted } });
  }
  if (trFilters.testRunType) {
    filter.push({ term: { testRunType: trFilters.testRunType } });
  }
  if (trFilters.customFields) {
    addCustomFieldFilters(filter, trFilters.customFields);
  }
  if (trFilters.elapsedRange) {
    addNumericRangeFilter(filter, "elapsed", trFilters.elapsedRange);
  }
  if (trFilters.dateRange) {
    addDateRangeFilter(filter, trFilters.dateRange);
  }
}

/**
 * Add session filters
 */
export function addSessionFilters(filter: any[], sFilters: any) {
  if (plainList(sFilters.projectIds)) {
    filter.push({ terms: { projectId: sFilters.projectIds } });
  }
  if (plainList(sFilters.templateIds)) {
    filter.push({ terms: { templateId: sFilters.templateIds } });
  }
  if (plainList(sFilters.stateIds)) {
    filter.push({ terms: { stateId: sFilters.stateIds } });
  }
  if (plainList(sFilters.assignedToIds)) {
    filter.push({ terms: { assignedToId: sFilters.assignedToIds } });
  }
  if (plainList(sFilters.configurationIds)) {
    filter.push({ terms: { configId: sFilters.configurationIds } });
  }
  if (plainList(sFilters.milestoneIds)) {
    filter.push({ terms: { milestoneId: sFilters.milestoneIds } });
  }
  if (plainList(sFilters.creatorIds)) {
    filter.push({ terms: { createdById: sFilters.creatorIds } });
  }
  if (plainList(sFilters.tagIds)) {
    filter.push({
      nested: {
        path: "tags",
        ignore_unmapped: true,
        query: {
          terms: { "tags.id": sFilters.tagIds },
        },
      },
    });
  }
  if (typeof sFilters.isCompleted === "boolean") {
    filter.push({ term: { isCompleted: sFilters.isCompleted } });
  }
  if (sFilters.customFields) {
    addCustomFieldFilters(filter, sFilters.customFields);
  }
  if (sFilters.estimateRange) {
    addNumericRangeFilter(filter, "estimate", sFilters.estimateRange);
  }
  if (sFilters.elapsedRange) {
    addNumericRangeFilter(filter, "elapsed", sFilters.elapsedRange);
  }
  if (sFilters.dateRange) {
    addDateRangeFilter(filter, sFilters.dateRange);
  }
}

/**
 * Add shared step filters
 */
export function addSharedStepFilters(filter: any[], ssFilters: any) {
  if (plainList(ssFilters.projectIds)) {
    filter.push({ terms: { projectId: ssFilters.projectIds } });
  }
  if (plainList(ssFilters.creatorIds)) {
    filter.push({ terms: { createdById: ssFilters.creatorIds } });
  }
  if (ssFilters.dateRange) {
    addDateRangeFilter(filter, ssFilters.dateRange);
  }
}

/**
 * Add project filters
 */
export function addProjectFilters(filter: any[], pFilters: any) {
  if (plainList(pFilters.creatorIds)) {
    filter.push({ terms: { createdById: pFilters.creatorIds } });
  }
  if (typeof pFilters.isDeleted === "boolean") {
    filter.push({ term: { isDeleted: pFilters.isDeleted } });
  }
  if (pFilters.dateRange) {
    addDateRangeFilter(filter, pFilters.dateRange);
  }
}

/**
 * Add issue filters
 */
export function addIssueFilters(filter: any[], iFilters: any) {
  if (plainList(iFilters.projectIds)) {
    filter.push({ terms: { projectId: iFilters.projectIds } });
  }
  if (plainList(iFilters.issueIds)) {
    filter.push({ terms: { id: iFilters.issueIds } });
  }
  if (plainList(iFilters.externalIds)) {
    filter.push({ terms: { externalId: iFilters.externalIds } });
  }
  if (plainList(iFilters.creatorIds)) {
    filter.push({ terms: { createdById: iFilters.creatorIds } });
  }
  if (iFilters.dateRange) {
    addDateRangeFilter(filter, iFilters.dateRange);
  }
}

/**
 * Add milestone filters
 */
export function addMilestoneFilters(filter: any[], mFilters: any) {
  if (plainList(mFilters.projectIds)) {
    filter.push({ terms: { projectId: mFilters.projectIds } });
  }
  if (plainList(mFilters.milestoneTypeIds)) {
    filter.push({ terms: { milestoneTypeId: mFilters.milestoneTypeIds } });
  }
  if (plainList(mFilters.parentIds)) {
    filter.push({ terms: { parentId: mFilters.parentIds } });
  }
  if (typeof mFilters.isCompleted === "boolean") {
    filter.push({ term: { isCompleted: mFilters.isCompleted } });
  }
  if (plainList(mFilters.creatorIds)) {
    filter.push({ terms: { createdById: mFilters.creatorIds } });
  }
  if (mFilters.dateRange) {
    addDateRangeFilter(filter, mFilters.dateRange);
  }
}

/**
 * Build sort configuration
 */
export function buildSort(sort: any[]) {
  return sort.map((s) => ({
    [s.field]: { order: s.order },
  }));
}

/**
 * Bucket limit per facet. Large enough that every option a filter dropdown
 * lists gets a count, so a missing bucket means zero matches.
 */
const FACET_BUCKET_SIZE = 500;

/**
 * Build aggregations for facets. With `facetFilters`, each facet's aggregation
 * is narrowed by every OTHER facet's selection but not its own, so its counts
 * say what each option would add to the results.
 */
export function buildSearchAggregations(
  facets: string[],
  entityTypes?: SearchableEntityType[],
  facetFilters: FacetFilterClause[] = []
) {
  const aggs: any = {};

  const scoped = (facet: string, agg: any) => {
    const others = facetFilters
      .filter((f) => f.facet !== facet)
      .map((f) => f.clause);
    if (others.length === 0) return agg;
    return { filter: { bool: { filter: others } }, aggs: { [facet]: agg } };
  };

  const hasTagsMapping =
    !entityTypes ||
    entityTypes.length === 0 ||
    entityTypes.includes(SearchableEntityType.REPOSITORY_CASE) ||
    entityTypes.includes(SearchableEntityType.TEST_RUN) ||
    entityTypes.includes(SearchableEntityType.SESSION);

  facets.forEach((facet) => {
    if (facet === "tags") {
      // Tags nested aggregation only works on indices with a "tags" nested mapping
      if (hasTagsMapping) {
        aggs.tags = scoped("tags", {
          nested: { path: "tags" },
          aggs: {
            tag_ids: {
              terms: {
                field: "tags.id",
                size: FACET_BUCKET_SIZE,
              },
            },
          },
        });
      }
    } else {
      aggs[facet] = scoped(facet, {
        terms: {
          field: SEARCH_FACET_FIELDS[facet] ?? facet,
          size: FACET_BUCKET_SIZE,
        },
      });
    }
  });

  return aggs;
}

/**
 * Process aggregation results into facets. Bucket keys are returned as strings
 * so numeric ids (states, folders) and user ids compare the same way.
 */
export function processFacets(
  aggregations: any,
  requestedFacets?: string[]
): Record<string, SearchFacet> | undefined {
  if (!aggregations || !requestedFacets) return undefined;

  const facets: Record<string, SearchFacet> = {};
  const toBuckets = (buckets: any[]): SearchFacetBucket[] =>
    buckets.map((b: any) => ({ key: String(b.key), count: b.doc_count }));

  requestedFacets.forEach((facet) => {
    // A facet scoped by the other facets' selections is nested one level down
    const agg = aggregations[facet]?.[facet] ?? aggregations[facet];
    if (!agg) return;
    if (facet === "tags") {
      facets.tags = {
        field: "tags.id",
        buckets: toBuckets(agg.tag_ids.buckets),
      };
    } else {
      facets[facet] = {
        field: SEARCH_FACET_FIELDS[facet] ?? facet,
        buckets: toBuckets(agg.buckets),
      };
    }
  });

  return facets;
}

/**
 * Get entity type from index name.
 * Handles both single-tenant (testplanit-{entity}) and multi-tenant (testplanit-{tenantId}-{entity}) index names.
 */
export function getEntityTypeFromIndex(
  indexName: string
): SearchableEntityType {
  const suffixToType: Record<string, SearchableEntityType> = {
    "repository-cases": SearchableEntityType.REPOSITORY_CASE,
    "shared-steps": SearchableEntityType.SHARED_STEP,
    "test-runs": SearchableEntityType.TEST_RUN,
    sessions: SearchableEntityType.SESSION,
    projects: SearchableEntityType.PROJECT,
    issues: SearchableEntityType.ISSUE,
    milestones: SearchableEntityType.MILESTONE,
  };

  for (const [suffix, type] of Object.entries(suffixToType)) {
    if (indexName.endsWith(suffix)) {
      return type;
    }
  }

  return SearchableEntityType.REPOSITORY_CASE;
}

/**
 * Strip nested clauses from a query so it can be used for per-index counts.
 * Nested queries (steps, items, customFields) are entity-specific and fail
 * when run against indices that don't have those nested mappings.
 */
export function stripNestedClauses(query: any): any {
  if (!query?.bool) return query;

  const stripped = { ...query, bool: { ...query.bool } };

  // Strip nested clauses from must → bool → should
  if (stripped.bool.must) {
    stripped.bool.must = stripped.bool.must
      .map((clause: any) => {
        if (clause.bool?.should) {
          const filteredShould = clause.bool.should.filter(
            (s: any) => !s.nested
          );
          if (filteredShould.length === 0) return null;
          return {
            bool: {
              ...clause.bool,
              should: filteredShould,
            },
          };
        }
        return clause;
      })
      .filter(Boolean);
  }

  // Strip nested clauses from filter
  if (stripped.bool.filter) {
    stripped.bool.filter = stripped.bool.filter.filter((f: any) => !f.nested);
  }

  return stripped;
}

/**
 * Get counts for each entity type
 */
export async function getEntityTypeCounts(
  client: Client,
  indices: string[],
  query: any
): Promise<Record<SearchableEntityType, number>> {
  const counts: any = {};
  const countQuery = stripNestedClauses(query);

  // Run a search for each index to get counts
  const countPromises = indices.map(async (index) => {
    try {
      const result = await client.count({
        index,
        query: countQuery,
      });
      const entityType = getEntityTypeFromIndex(index);
      counts[entityType] = result.count;
    } catch (error) {
      console.error(`Error counting ${index}:`, error);
    }
  });

  await Promise.all(countPromises);
  return counts;
}
