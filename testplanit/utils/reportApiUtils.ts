import { baseDb } from "@/lib/db";
import { resolveRequestDateRange } from "~/lib/reports/dateRangePresets";
import { getServerSession } from "next-auth";
import { NextRequest } from "next/server";
import {
  authenticateRequest,
  type AuthenticatedUser,
} from "~/lib/api-token-auth";
import { getEnhancedDb } from "~/lib/auth/utils";
import { resolveViewerProjectScope } from "~/lib/authContext";
import { isValidReportBypass } from "~/lib/internalReportBypass";
import { reportRequestSchema } from "~/lib/schemas/reportRequestSchema";
import {
  bucketDateIso,
  isDateGrouping,
  type DateGrouping,
} from "~/lib/reports/dateGrouping";
import { authOptions } from "~/server/auth";
import {
  isRatioMetric,
  isTotalMetric,
  metricUnit,
  SPAN_METRICS,
} from "~/utils/metricUnits";
import { distinctTotal } from "~/utils/reportGroupTotals";
import { sortReportRows } from "~/utils/reportRowSort";

// Type for Prisma client
type Prisma = typeof baseDb;

// Filters passed through to a metric's aggregate. Date bounds plus
// per-dimension options: the folder subtree roll-up and the calendar period
// a date dimension buckets into.
interface DateFilters {
  startDate?: string;
  endDate?: string;
  folderIncludeDescendants?: boolean;
  dateGrouping?: DateGrouping;
}

// Dimension value display result
// Date dimensions return { executedAt: string } or { createdAt: string }
// Other dimensions return { name: string, id: number | string | null, ... }
interface DimensionDisplayValue {
  name?: string;
  id?: number | string | null;
  executedAt?: string | Date | null;
  createdAt?: string | Date | null;
  [key: string]: unknown; // Allow additional properties like color, etc.
}

// Dimension configuration interface
interface DimensionConfig {
  id: string;
  label: string;
  getValues: (baseDb: Prisma, projectId?: number) => Promise<unknown[]>;
  groupBy: string;
  join: Record<string, unknown>;
  display: (val: unknown) => DimensionDisplayValue;
  /**
   * Optional dedicated lookup for the per-dimension value-filter picker,
   * with DB-side search and pagination. Used when the picker's options
   * should differ from the raw group values (e.g. the test-execution
   * testCase dimension groups by run-case instance but users pick
   * repository cases).
   */
  filterValues?: (
    baseDb: Prisma,
    projectId: number | undefined,
    opts: { search?: string; ids?: string[]; skip: number; take: number }
  ) => Promise<{ results: DimensionDisplayValue[]; total: number }>;
  /**
   * Translates picked filter-value ids into the dimension's group keys
   * before rows are filtered (e.g. repository case ids -> run-case ids).
   */
  mapFilterValuesToGroupKeys?: (
    baseDb: Prisma,
    projectId: number | undefined,
    selected: Array<string | number>
  ) => Promise<Array<string | number>>;
}

// Metric configuration interface
interface MetricConfig {
  id: string;
  label: string;
  /**
   * Absent on listing-only registries (automation-trends serves POST through
   * its own handler); handleReportPOST validates metric ids against the
   * registry, and a metric without an aggregate contributes no rows.
   */
  aggregate?: (
    baseDb: Prisma,
    projectId: number | undefined,
    groupBy: string[],
    filters?: DateFilters,
    dims?: string[]
  ) => Promise<Record<string, unknown>[] | unknown[]>;
  hidden?: boolean;
  /** An absent value is null ("—"), never 0: averages, like rates. */
  nullWhenAbsent?: boolean;
  /** Set on a metric generated from a result field (see resultFieldMetrics). */
  resultField?: { id: number; name: string };
  figure?: string;
}

/**
 * Metrics that are not a fixed list, such as those generated from result
 * fields. One source is made per request.
 */
interface DynamicMetricSource {
  /** What the metric picker offers besides the fixed registry. */
  list: (
    baseDb: Prisma,
    projectId: number | undefined
  ) => Promise<MetricConfig[]>;
  /** The metrics behind a run's ids, keyed by id; unknown ids are left out. */
  resolve: (baseDb: Prisma, metricIds: string[]) => Promise<MetricRegistry>;
}

// Report row type - dynamic object with dimension and metric values
type ReportRow = Record<string, unknown>;

// Registry types
type DimensionRegistry = Record<string, DimensionConfig | undefined>;
type MetricRegistry = Record<string, MetricConfig>;

/** The projects a report may draw records from; `null` is every project. */
export type ReportViewerScope = number[] | null;

// Report configuration interface
interface ReportConfig {
  reportType: string;
  requiresProjectId: boolean;
  requiresAdmin?: boolean;
  /**
   * Set by a report whose rows reach records of other projects (an issue is
   * shared between projects): its registries are handed the projects the
   * viewer can open.
   */
  usesViewerScope?: boolean;
  createDimensionRegistry: (
    isProjectSpecific: boolean,
    viewerScope?: ReportViewerScope
  ) => DimensionRegistry;
  createMetricRegistry: (
    isProjectSpecific: boolean,
    viewerScope?: ReportViewerScope
  ) => MetricRegistry;
  createDynamicMetricSource?: (
    isProjectSpecific: boolean
  ) => DynamicMetricSource;
}

/**
 * The generated metrics of a run, echoed with the rows. A reader that has
 * only the run (a shared or frozen report) can label a column from this even
 * after the field left the metric picker.
 */
const generatedMetricsMeta = (metricConfigs: MetricConfig[]) => {
  const generated = metricConfigs.filter((metric) => metric.resultField);
  return generated.length > 0
    ? {
        generatedMetrics: generated.map((metric) => ({
          id: metric.id,
          label: metric.label,
          resultField: metric.resultField,
          figure: metric.figure,
        })),
      }
    : {};
};

/** Whether a row with no value for the metric shows "—" and not 0. */
const absentIsNull = (metric: MetricConfig) =>
  RATE_METRIC_IDS.has(metric.id) || metric.nullWhenAbsent === true;

/**
 * Authorization for every report endpoint (shared handlers, custom report
 * routes, drill-down). Order of precedence:
 * 1. A valid internal share-replay token (x-shared-report-bypass) — the
 *    share route has already validated the shareKey, so no user auth.
 * 2. Session or API-token auth. Admin-only (cross-project) surfaces require
 *    ADMIN; project-scoped surfaces require the caller to be able to read
 *    the project (checked through the policy-enhanced client, so it follows
 *    the same access rules as the rest of the app).
 */
/** Metrics that are rates: an absent value is null ("—"), never 0. */
const RATE_METRIC_IDS = new Set(["passRate", "selectionPrecision"]);

/**
 * The project a report request names: a positive integer, or one written as
 * digits. Anything else is no project.
 */
export function parseReportProjectId(value: unknown): number | undefined {
  const id =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/**
 * A report that is not administrator-only is a report on one project: the
 * request has to name it, and `projectId` in the answer is the project that
 * was checked. Handlers filter on that value, never on the request's own.
 */
export async function authorizeReportRequest(
  req: NextRequest,
  opts: { requiresAdmin: boolean; projectId?: unknown }
): Promise<
  | { ok: true; bypass: true; user?: undefined; projectId?: number }
  | { ok: true; bypass: false; user: AuthenticatedUser; projectId?: number }
  | { ok: false; response: Response }
> {
  const projectId = parseReportProjectId(opts.projectId);

  if (isValidReportBypass(req.headers.get("x-shared-report-bypass"))) {
    return { ok: true, bypass: true, projectId };
  }

  const session = await getServerSession(authOptions);
  // Report POSTs carry filters in the body but only read; a read-only token
  // must be able to run them.
  const auth = await authenticateRequest(req, session, {
    readOperation: true,
  });
  if (!auth.authenticated) {
    return {
      ok: false,
      response: Response.json({ error: auth.error }, { status: auth.status }),
    };
  }

  if (opts.requiresAdmin) {
    if (auth.user.access !== "ADMIN") {
      return {
        ok: false,
        response: Response.json({ error: "Unauthorized" }, { status: 401 }),
      };
    }
    return { ok: true, bypass: false, user: auth.user };
  }

  if (projectId === undefined) {
    return {
      ok: false,
      response: Response.json(
        { error: "Project ID is required" },
        { status: 400 }
      ),
    };
  }

  if (auth.user.access !== "ADMIN") {
    const enhanced = await getEnhancedDb({
      user: { id: auth.user.userId },
    } as any);
    const project = await enhanced.projects.findFirst({
      where: { id: projectId },
      select: { id: true },
    });
    if (!project) {
      return {
        ok: false,
        response: Response.json({ error: "Forbidden" }, { status: 403 }),
      };
    }
  }

  return { ok: true, bypass: false, user: auth.user, projectId };
}

/**
 * The projects a report may draw records from: every project for an
 * administrators-only report, the shared project alone for a share replay
 * (it has no viewer), otherwise the projects the caller can open.
 */
async function reportViewerScope(
  config: ReportConfig,
  authz: { bypass: boolean; user?: AuthenticatedUser; projectId?: number }
): Promise<ReportViewerScope> {
  if (!config.usesViewerScope || config.requiresAdmin) return null;
  if (authz.bypass || !authz.user) {
    return authz.projectId === undefined ? [] : [authz.projectId];
  }
  return resolveViewerProjectScope(authz.user.userId);
}

// Exact-id label lookups arrive with however many ids the builder's
// "Select all" produced. Each chunk becomes one IN list, keeping every query
// well inside the driver's bind-parameter limit.
const VALUE_LOOKUP_CHUNK_SIZE = 1000;

interface DimensionValueLookupOptions {
  search?: string;
  ids?: string[];
  page: number;
  pageSize: number;
}

/**
 * Values of one dimension for the per-dimension filter picker: searched and
 * paginated, or looked up by exact ids to restore picker labels. Serves both
 * the GET query-string form and the POST JSON form of the lookup.
 */
async function lookupDimensionValues(
  dimension: DimensionConfig,
  projectId: number | undefined,
  { search, ids, page, pageSize }: DimensionValueLookupOptions
): Promise<{ results: DimensionDisplayValue[]; total: number }> {
  // Dimensions with a dedicated filter-value lookup search and paginate
  // in the database instead of materializing every group value.
  if (dimension.filterValues) {
    if (ids && ids.length > VALUE_LOOKUP_CHUNK_SIZE) {
      const results: DimensionDisplayValue[] = [];
      let total = 0;
      for (let i = 0; i < ids.length; i += VALUE_LOOKUP_CHUNK_SIZE) {
        const chunk = ids.slice(i, i + VALUE_LOOKUP_CHUNK_SIZE);
        const lookup = await dimension.filterValues(baseDb, projectId, {
          search: search || undefined,
          ids: chunk,
          skip: 0,
          take: chunk.length,
        });
        results.push(...lookup.results);
        total += lookup.total;
      }
      return { results, total };
    }
    return dimension.filterValues(baseDb, projectId, {
      search: search || undefined,
      ids,
      skip: page * pageSize,
      take: pageSize,
    });
  }

  const rawValues = await dimension.getValues(baseDb, projectId);
  const displayValues = (rawValues as unknown[]).map((value) => {
    const display = dimension.display(value);
    // Value ids key the filter; date-style dimensions have no id and are
    // excluded from the pickers, but fall back to the date string.
    const dateKey = (v: string | Date | null | undefined) =>
      v instanceof Date ? v.toISOString() : v;
    const id =
      display.id ??
      dateKey(display.executedAt) ??
      dateKey(display.createdAt) ??
      null;
    const name =
      display.name ??
      (typeof display.executedAt === "string"
        ? display.executedAt
        : typeof display.createdAt === "string"
          ? display.createdAt
          : String(id));
    return { ...display, id, name };
  });

  const idSet = ids ? new Set(ids) : null;
  const idFiltered = idSet
    ? displayValues.filter((v) => idSet.has(String(v.id)))
    : displayValues;
  const filtered = search
    ? idFiltered.filter((v) => String(v.name).toLowerCase().includes(search))
    : idFiltered;

  return {
    results: filtered.slice(page * pageSize, (page + 1) * pageSize),
    total: filtered.length,
  };
}

// Helper: cartesian product
export function cartesianProduct<T>(arrays: T[][]): T[][] {
  return arrays.reduce(
    (a: T[][], b: T[]) => a.flatMap((d: T[]) => b.map((e: T) => [...d, e])),
    [[]]
  );
}

/**
 * Drops aggregated rows whose group key for a filtered dimension is not in
 * that dimension's selected-value list — or, for a dimension whose filter
 * mode is "exclude", rows whose key IS in the list. Because report rows are
 * grouped BY the selected dimensions, filtering on group keys after
 * aggregation is equivalent to filtering the underlying records first — each
 * group either matches wholly or not at all, so averages and sums are
 * unaffected.
 *
 * `dimensionFilters` maps dimension id -> selected group-key ids. Dimension
 * ids not present in `dimensionConfigs` are ignored; a present-but-empty
 * list matches nothing (empty *selections* are stripped before this point —
 * see resolveDimensionFilterGroupKeys). Date group keys are normalized to
 * UTC-midnight ISO strings before comparison.
 */
export function filterRowsByDimensionValues(
  rows: Record<string, unknown>[],
  dimensionConfigs: DimensionConfig[],
  dimensionFilters?: Record<string, Array<string | number>>,
  dimensionFilterModes?: Record<string, string>
): Record<string, unknown>[] {
  if (!dimensionFilters) return rows;

  const activeFilters = dimensionConfigs
    .map((config) => {
      const selected = dimensionFilters[config.id];
      if (!selected) return null;
      return {
        groupBy: config.groupBy,
        exclude: dimensionFilterModes?.[config.id] === "exclude",
        values: new Set(selected.map((v) => String(v))),
      };
    })
    .filter(
      (f): f is { groupBy: string; exclude: boolean; values: Set<string> } =>
        f !== null
    );

  if (activeFilters.length === 0) return rows;

  const normalizeKey = (groupBy: string, value: unknown): string => {
    if (value === null || value === undefined) return "null";
    if (groupBy === "executedAt" || groupBy === "createdAt") {
      const date = new Date(value as string);
      date.setUTCHours(0, 0, 0, 0);
      return date.toISOString();
    }
    return String(value);
  };

  return rows.filter((row) =>
    activeFilters.every((filter) => {
      const matches = filter.values.has(
        normalizeKey(filter.groupBy, row[filter.groupBy])
      );
      return filter.exclude ? !matches : matches;
    })
  );
}

/**
 * Translates picked filter-value ids into group keys for dimensions whose
 * picker options differ from their group values (mapFilterValuesToGroupKeys).
 * Other dimensions pass through unchanged. An empty translation result is
 * kept — it means "the selection matches nothing", not "no filter".
 */
async function resolveDimensionFilterGroupKeys(
  dimensionConfigs: DimensionConfig[],
  dimensionFilters: Record<string, Array<string | number>> | undefined,
  projectId: number | undefined
): Promise<Record<string, Array<string | number>> | undefined> {
  if (!dimensionFilters) return undefined;

  const resolved: Record<string, Array<string | number>> = {};
  for (const [dimId, selected] of Object.entries(dimensionFilters)) {
    if (!selected || selected.length === 0) continue;
    const config = dimensionConfigs.find((c) => c.id === dimId);
    if (!config) continue;
    resolved[dimId] = config.mapFilterValuesToGroupKeys
      ? await config.mapFilterValuesToGroupKeys(baseDb, projectId, selected)
      : selected;
  }
  return resolved;
}

export async function handleReportGET(req: NextRequest, config: ReportConfig) {
  try {
    const { searchParams } = new URL(req.url);
    const projectIdParam = searchParams.get("projectId");
    const projectId = projectIdParam ? Number(projectIdParam) : undefined;

    const authz = await authorizeReportRequest(req, {
      requiresAdmin: !!config.requiresAdmin,
      projectId,
    });
    if (!authz.ok) return authz.response;

    // Check project ID requirement
    if (config.requiresProjectId && !projectId) {
      return Response.json(
        { error: "Project ID is required" },
        { status: 400 }
      );
    }

    // Get dimensions and metrics using provided factories
    const viewerScope = await reportViewerScope(config, authz);
    const dimensionRegistry = config.createDimensionRegistry(
      !config.requiresAdmin,
      viewerScope
    );
    const metricRegistry = config.createMetricRegistry(
      !config.requiresAdmin,
      viewerScope
    );

    // Value-lookup mode: with ?dimensionId=… return that dimension's values,
    // searched and paginated, for the per-dimension filter pickers.
    const dimensionId = searchParams.get("dimensionId");
    if (dimensionId) {
      const dimension = dimensionRegistry[dimensionId];
      if (!dimension) {
        return Response.json(
          { error: `Unsupported dimension: ${dimensionId}` },
          { status: 400 }
        );
      }

      const search = (searchParams.get("search") ?? "").trim().toLowerCase();
      // Exact-id lookup, used to restore filter labels from URL-stored ids
      const idsParam = searchParams.get("ids");
      const ids = idsParam
        ? idsParam
            .split(",")
            .map((v) => v.trim())
            .filter(Boolean)
        : undefined;
      const pageParam = Number(searchParams.get("page") ?? 0);
      const valuesPage = Number.isFinite(pageParam)
        ? Math.max(0, pageParam)
        : 0;
      const pageSizeParam = Number(searchParams.get("pageSize") ?? 25);
      const valuesPageSize = Number.isFinite(pageSizeParam)
        ? Math.min(Math.max(1, pageSizeParam), 10000)
        : 25;

      return Response.json(
        await lookupDimensionValues(dimension, projectId, {
          search,
          ids,
          page: valuesPage,
          pageSize: valuesPageSize,
        })
      );
    }

    // Filter out undefined entries
    const validDimensions = Object.values(dimensionRegistry).filter(
      (dim): dim is DimensionConfig => dim !== undefined
    );
    const validMetrics = Object.values(metricRegistry) as MetricConfig[];

    // Don't fetch dimension values on GET - only return metadata
    // Values will be fetched as needed when the report is run (POST)
    const dimensions = validDimensions.map((dim: DimensionConfig) => ({
      id: dim.id,
      label: dim.label,
      // Don't include values on initial metadata fetch to avoid expensive queries
    }));

    const dynamicMetrics = config.createDynamicMetricSource
      ? await config
          .createDynamicMetricSource(!config.requiresAdmin)
          .list(baseDb, projectId)
      : [];

    const metrics = [
      ...validMetrics
        .filter((metric: MetricConfig) => !metric.hidden) // Filter out hidden metrics
        .map((metric: MetricConfig) => ({
          id: metric.id,
          label: metric.label,
        })),
      ...dynamicMetrics.map((metric: MetricConfig) => ({
        id: metric.id,
        label: metric.label,
        resultField: metric.resultField,
        figure: metric.figure,
      })),
    ];

    return Response.json({ dimensions, metrics });
  } catch (e: unknown) {
    const errorMessage = e instanceof Error ? e.message : "Unknown error";
    return Response.json({ error: errorMessage }, { status: 500 });
  }
}

export async function handleReportPOST(req: NextRequest, config: ReportConfig) {
  try {
    const body = await req.json();

    const authz = await authorizeReportRequest(req, {
      requiresAdmin: !!config.requiresAdmin,
      projectId: body?.projectId,
    });
    if (!authz.ok) return authz.response;
    const projectId = authz.projectId;

    // Value-lookup mode: { dimensionId, ids } resolves picker labels for a
    // stored selection. The id list can run to thousands of entries (the
    // picker's "Select all"), which is why it travels in the body and not in
    // the query string like the GET form.
    const viewerScope = await reportViewerScope(config, authz);
    if (typeof body?.dimensionId === "string") {
      return handleDimensionValueLookupPOST(
        { ...body, projectId },
        config,
        viewerScope
      );
    }

    const {
      dimensions,
      metrics,
      folderIncludeDescendants,
      dimensionFilters,
      dimensionFilterModes,
      page = 1,
      pageSize,
      sortColumn,
      sortDirection,
    } = body;
    const { startDate, endDate } = resolveRequestDateRange(body);
    // The date dimension's calendar period. Absent means daily, which is
    // what every run before the option existed grouped by.
    const dateGrouping: DateGrouping = isDateGrouping(body.dateGrouping)
      ? body.dateGrouping
      : "daily";

    // Validate with Zod schema
    const validation = reportRequestSchema.safeParse({
      ...body,
      reportType: config.reportType,
    });

    if (!validation.success) {
      return Response.json(
        { error: validation.error.issues[0].message },
        { status: 400 }
      );
    }

    // Check project ID requirement
    if (config.requiresProjectId && !projectId) {
      return Response.json(
        { error: "Project ID is required" },
        { status: 400 }
      );
    }

    const dims: string[] = dimensions || [];
    const mets: string[] = metrics || [];

    // Get registries
    const dimensionRegistry = config.createDimensionRegistry(
      !config.requiresAdmin,
      viewerScope
    );
    const metricRegistry = config.createMetricRegistry(
      !config.requiresAdmin,
      viewerScope
    );

    // Filter out undefined entries
    const validDimensionRegistry = Object.fromEntries(
      Object.entries(dimensionRegistry).filter(
        ([, value]) => value !== undefined
      )
    );
    // Generated metrics (result fields) are resolved from the ids of this
    // run; an id that resolves to nothing fails validation below.
    const dynamicMetricIds = mets.filter((m) => !(m in metricRegistry));
    const validMetricRegistry: MetricRegistry =
      config.createDynamicMetricSource && dynamicMetricIds.length > 0
        ? {
            ...metricRegistry,
            ...(await config
              .createDynamicMetricSource(!config.requiresAdmin)
              .resolve(baseDb, dynamicMetricIds)),
          }
        : metricRegistry;

    // Validate dimensions
    for (const d of dims) {
      if (!validDimensionRegistry[d]) {
        return Response.json(
          { error: `Unsupported dimension: ${d}` },
          { status: 400 }
        );
      }
    }

    // Validate metrics
    for (const m of mets) {
      if (!(m in validMetricRegistry)) {
        return Response.json(
          { error: `Unsupported metric: ${m}` },
          { status: 400 }
        );
      }
    }

    if (dims.length === 0 || mets.length === 0) {
      return Response.json(
        { error: "At least one dimension and one metric required" },
        { status: 400 }
      );
    }

    // For cross-project reports, use simplified aggregation
    if (config.requiresAdmin) {
      return handleCrossProjectAggregation({
        dimensions: dims,
        metrics: mets,
        dimensionRegistry: validDimensionRegistry,
        metricRegistry: validMetricRegistry,
        startDate,
        endDate,
        folderIncludeDescendants,
        dateGrouping,
        dimensionFilters,
        dimensionFilterModes,
        page,
        pageSize,
        sortColumn,
        sortDirection,
      });
    }

    // For project-specific reports, use cartesian product approach
    if (projectId === undefined) {
      return Response.json(
        { error: "Project ID is required" },
        { status: 400 }
      );
    }
    return handleProjectSpecificAggregation({
      projectId,
      dimensions: dims,
      metrics: mets,
      dimensionRegistry: validDimensionRegistry,
      metricRegistry: validMetricRegistry,
      startDate,
      endDate,
      folderIncludeDescendants,
      dateGrouping,
      dimensionFilters,
      dimensionFilterModes,
      page,
      pageSize,
      sortColumn,
      sortDirection,
    });
  } catch (e: unknown) {
    const errorMessage = e instanceof Error ? e.message : "Unknown error";
    return Response.json({ error: errorMessage }, { status: 500 });
  }
}

async function handleDimensionValueLookupPOST(
  body: { dimensionId: string; ids?: unknown; projectId?: unknown },
  config: ReportConfig,
  viewerScope: ReportViewerScope
) {
  const projectId = body.projectId ? Number(body.projectId) : undefined;
  if (config.requiresProjectId && !projectId) {
    return Response.json({ error: "Project ID is required" }, { status: 400 });
  }

  const dimensionRegistry = config.createDimensionRegistry(
    !config.requiresAdmin,
    viewerScope
  );
  const dimension = dimensionRegistry[body.dimensionId];
  if (!dimension) {
    return Response.json(
      { error: `Unsupported dimension: ${body.dimensionId}` },
      { status: 400 }
    );
  }

  if (!Array.isArray(body.ids)) {
    return Response.json({ error: "ids must be an array" }, { status: 400 });
  }
  const ids = body.ids
    .filter(
      (v): v is string | number =>
        typeof v === "string" || typeof v === "number"
    )
    .map((v) => String(v).trim())
    .filter(Boolean);
  if (ids.length === 0) {
    return Response.json({ results: [], total: 0 });
  }

  return Response.json(
    await lookupDimensionValues(dimension, projectId, {
      ids,
      page: 0,
      pageSize: ids.length,
    })
  );
}

/** The key of an aggregated row on one dimension. */
function dimensionKeyOf(
  config: DimensionConfig,
  result: Record<string, unknown>,
  dateGrouping: DateGrouping
): string {
  const value = result[config.groupBy];
  if (config.groupBy === "executedAt" || config.groupBy === "createdAt") {
    return value ? bucketDateIso(value as string, dateGrouping) : "unknown";
  }
  return String(value ?? "unknown");
}

/**
 * Puts a group's exact totals on its rows where adding the rows up gives
 * another number, keyed by metric label like the row's own values:
 * `groupTotals` for the first dimension, which the table groups by,
 * `dateTotals` for a date dimension in a later position, which the chart's
 * total line runs along, and `reportTotals` for the whole report, which the
 * chart of a single metric shows at its centre. A count or sum with no entry
 * is the sum of the rows.
 */
function attachGroupTotals({
  dimensionConfigs,
  metricConfigs,
  metricResults,
  resultMap,
  dateGrouping,
}: {
  dimensionConfigs: DimensionConfig[];
  metricConfigs: MetricConfig[];
  metricResults: Record<string, unknown>[][];
  resultMap: Map<string, ReportRow>;
  dateGrouping: DateGrouping;
}) {
  const attach = (grouping: DimensionConfig | null, property: string) => {
    const groups = new Map<
      string,
      { rows: Set<ReportRow>; totals: Record<string, number> }
    >();
    metricResults.forEach((results, metricIndex) => {
      const metric = metricConfigs[metricIndex];
      const resultsByGroup = new Map<string, Record<string, unknown>[]>();
      for (const result of results) {
        const rowKey = dimensionConfigs
          .map((config) => dimensionKeyOf(config, result, dateGrouping))
          .join("|");
        const row = resultMap.get(rowKey);
        // The table groups rows by the id they carry, and two values can
        // share one: issue types of different trackers, for instance.
        const shown = grouping
          ? (row?.[grouping.id] as { id?: unknown } | undefined)
          : undefined;
        const groupKey = grouping
          ? String(shown?.id ?? dimensionKeyOf(grouping, result, dateGrouping))
          : "";
        let group = groups.get(groupKey);
        if (!group) {
          group = { rows: new Set(), totals: {} };
          groups.set(groupKey, group);
        }
        if (row) group.rows.add(row);
        const members = resultsByGroup.get(groupKey);
        if (members) members.push(result);
        else resultsByGroup.set(groupKey, [result]);
      }

      // Neither a span nor a rate is ever the sum of the rows.
      const neverAddsUp =
        SPAN_METRICS.has(metric.id) || isRatioMetric(metric.id);
      if (!neverAddsUp && !isTotalMetric(metric.id)) return;
      for (const [groupKey, members] of resultsByGroup) {
        const total = distinctTotal(members, metric.id);
        if (total === undefined) continue;
        const sum = members.reduce(
          (acc, member) => acc + (Number(member[metric.id]) || 0),
          0
        );
        if (neverAddsUp || total !== sum) {
          groups.get(groupKey)!.totals[metric.label] = total;
        }
      }
    });

    for (const { rows, totals } of groups.values()) {
      if (Object.keys(totals).length === 0) continue;
      for (const row of rows) row[property] = totals;
    }
  };

  if (dimensionConfigs.length === 0) return;
  const charted = metricConfigs.filter(
    (metric) => metricUnit(metric.id) !== "date"
  );
  if (charted.length === 1) attach(null, "reportTotals");
  if (dimensionConfigs.length === 1) return;
  attach(dimensionConfigs[0], "groupTotals");
  const date = dimensionConfigs.slice(1).find((config) => config.id === "date");
  if (date) attach(date, "dateTotals");
}

async function handleCrossProjectAggregation({
  dimensions,
  metrics,
  dimensionRegistry,
  metricRegistry,
  startDate,
  endDate,
  folderIncludeDescendants,
  dateGrouping = "daily",
  dimensionFilters,
  dimensionFilterModes,
  page = 1,
  pageSize,
  sortColumn,
  sortDirection,
}: {
  dimensions: string[];
  metrics: string[];
  dimensionRegistry: DimensionRegistry;
  metricRegistry: MetricRegistry;
  startDate?: string;
  endDate?: string;
  folderIncludeDescendants?: boolean;
  dateGrouping?: DateGrouping;
  dimensionFilters?: Record<string, Array<string | number>>;
  dimensionFilterModes?: Record<string, string>;
  page?: number;
  pageSize?: number | "All";
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
}) {
  // Get dimension configurations
  const dimensionConfigs: DimensionConfig[] = dimensions
    .map((dimId: string) => dimensionRegistry[dimId])
    .filter((config): config is DimensionConfig => config !== undefined);

  const metricConfigs: MetricConfig[] = metrics
    .map((metricId: string) => {
      const config = Object.values(metricRegistry).find(
        (metric: MetricConfig) => metric.id === metricId
      ) as MetricConfig | undefined;
      return config;
    })
    .filter((config): config is MetricConfig => config !== undefined);

  // Get group by fields
  const groupBy = dimensionConfigs.map(
    (config: DimensionConfig) => config.groupBy
  );

  // Aggregate all metrics using the same groupBy
  const rawMetricResults = await Promise.all(
    metricConfigs.map((metricConfig: MetricConfig) =>
      metricConfig.aggregate
        ? metricConfig.aggregate(
            baseDb,
            undefined, // No projectId for cross-project
            groupBy,
            { startDate, endDate, folderIncludeDescendants, dateGrouping },
            dimensions
          )
        : Promise.resolve([])
    )
  );

  // Apply per-dimension value filters on the group keys
  const resolvedDimensionFilters = await resolveDimensionFilterGroupKeys(
    dimensionConfigs,
    dimensionFilters,
    undefined
  );
  const metricResults = rawMetricResults.map((rows) =>
    filterRowsByDimensionValues(
      rows as Record<string, unknown>[],
      dimensionConfigs,
      resolvedDimensionFilters,
      dimensionFilterModes
    )
  );

  // Get all dimension values lookup for display formatting. Date dimensions
  // derive their buckets from the aggregated rows (special-cased in row
  // assembly), so their getValues — a full distinct-timestamp scan — would
  // never be consulted; skip it.
  const dimensionValues = await Promise.all(
    dimensionConfigs.map((config: DimensionConfig) =>
      config.groupBy === "executedAt" || config.groupBy === "createdAt"
        ? Promise.resolve([] as unknown[])
        : config.getValues(baseDb)
    )
  );

  // Create lookup maps for dimension values (CROSS-PROJECT)
  const dimensionLookups = dimensionConfigs.map(
    (config: DimensionConfig, index: number) => {
      const values = dimensionValues[index];
      const lookup = new Map<string, unknown>();
      (values as unknown[]).forEach((value: unknown) => {
        const valueObj = value as Record<string, unknown>;
        // For dimensions ending in "Id", use the id as key
        // For other dimensions, try to use the groupBy field, then name, then id as fallback
        const key = config.groupBy.endsWith("Id")
          ? valueObj.id
          : valueObj[config.groupBy] || valueObj.name || valueObj.id;
        // Ensure consistent types for lookups (convert to string)
        lookup.set(String(key), value);
      });
      return lookup;
    }
  );

  // Merge results from all metrics based on matching keys
  const resultMap = new Map<string, ReportRow>();

  // Process each metric's results
  metricResults.forEach((currentMetricResults, metricIndex) => {
    const metricConfig = metricConfigs[metricIndex];
    // Type assertion: metric results should be Record<string, unknown>[]
    const typedResults = currentMetricResults as Record<string, unknown>[];

    typedResults.forEach((result: Record<string, unknown>) => {
      // Create a key for this result
      const resultKey = dimensionConfigs
        .map((config: DimensionConfig) =>
          dimensionKeyOf(config, result, dateGrouping)
        )
        .join("|");

      // Get or create the row for this key
      if (!resultMap.has(resultKey)) {
        const row: ReportRow = {};

        // Add dimension values with display formatting
        dimensionConfigs.forEach(
          (config: DimensionConfig, dimIndex: number) => {
            const resultObj = result as Record<string, unknown>;
            const dimValue = resultObj[config.groupBy];
            const lookup = dimensionLookups[dimIndex];

            if (config.groupBy === "executedAt") {
              // Date dimension: the row carries the period start
              if (!resultObj.executedAt) {
                row[config.id] = { executedAt: null, name: "None" };
              } else {
                row[config.id] = {
                  executedAt: bucketDateIso(
                    resultObj.executedAt as string,
                    dateGrouping
                  ),
                };
              }
            } else if (config.groupBy === "createdAt") {
              // Date dimension keyed on creation: same, on createdAt
              if (!resultObj.createdAt) {
                row[config.id] = { createdAt: null, name: "None" };
              } else {
                row[config.id] = {
                  createdAt: bucketDateIso(
                    resultObj.createdAt as string,
                    dateGrouping
                  ),
                };
              }
            } else {
              const fullDimValue = lookup.get(String(dimValue));

              if (fullDimValue) {
                const displayValue = config.display(fullDimValue);
                row[config.id] = displayValue;
              } else if (dimValue === null || dimValue === undefined) {
                // Handle null/undefined values
                row[config.id] =
                  config.id === "status"
                    ? { name: "None", id: null, color: "#6b7280" }
                    : { name: "None", id: null };
              } else {
                // Handle status dimension specially - check if status data is in result
                if (config.id === "status" && resultObj.status) {
                  const displayValue = config.display(resultObj.status);
                  row[config.id] = displayValue;
                } else {
                  // Handle other unknown values
                  row[config.id] = { name: "Unknown", id: dimValue };
                }
              }
            }
          }
        );

        // Initialize all metric values for this new row so every row has
        // every metric even when a metric has no data for it. Rates
        // initialize to null ("—" on screen): an absent rate is not 0%.
        metricConfigs.forEach((mc: MetricConfig) => {
          row[mc.label] = absentIsNull(mc) ? null : 0;
        });

        resultMap.set(resultKey, row);
      }

      // Add the metric value to the row
      const row = resultMap.get(resultKey);
      if (row && metricConfig) {
        row[metricConfig.label] = result[metricConfig.id];
      }
    });
  });

  // If no dimensions specified and no results found, return default zero values
  if (dimensions.length === 0 && resultMap.size === 0) {
    const defaultResult: ReportRow = {};
    metricConfigs.forEach((metricConfig: MetricConfig) => {
      defaultResult[metricConfig.label] = 0;
    });
    return Response.json({ results: [defaultResult] });
  }

  attachGroupTotals({
    dimensionConfigs,
    metricConfigs,
    metricResults,
    resultMap,
    dateGrouping,
  });

  // Convert result map to array
  const results = Array.from(resultMap.values());

  // Apply sorting if specified
  if (sortColumn && sortDirection) {
    sortReportRows(results, {
      dimensions,
      metricConfigs,
      sortColumn,
      sortDirection,
    });
  } else if (dimensions.includes("date")) {
    // Default sort by date if date dimension is used (for backward compatibility)
    results.sort((a: ReportRow, b: ReportRow) => {
      // Try both executedAt and createdAt fields since different reports use different date fields
      const dateA = a.date as DimensionDisplayValue | undefined;
      const dateB = b.date as DimensionDisplayValue | undefined;
      const dateAValue = dateA?.executedAt || dateA?.createdAt;
      const dateBValue = dateB?.executedAt || dateB?.createdAt;

      if (!dateAValue && !dateBValue) return 0;
      if (!dateAValue) return 1;
      if (!dateBValue) return -1;

      return (
        new Date(dateAValue as string).getTime() -
        new Date(dateBValue as string).getTime()
      );
    });
  }

  // Apply pagination
  const totalCount = results.length;
  let paginatedResults = results;

  if (pageSize && pageSize !== "All") {
    const skip = (page - 1) * pageSize;
    const take = pageSize;
    paginatedResults = results.slice(skip, skip + take);
  }

  return Response.json({
    results: paginatedResults,
    // The full set for the chart, only when `results` is a page of it;
    // under "All" the two are the same rows and readers fall back to
    // `results`, so the payload is not sent twice.
    ...(paginatedResults !== results ? { allResults: results } : {}),
    totalCount,
    page,
    pageSize: pageSize || totalCount,
    // Echoed so the table, chart, CSV and shares label each date row by
    // the period it covers.
    ...(dimensions.includes("date") ? { dateGrouping } : {}),
    ...generatedMetricsMeta(metricConfigs),
  });
}

async function handleProjectSpecificAggregation({
  projectId,
  dimensions,
  metrics,
  dimensionRegistry,
  metricRegistry,
  startDate,
  endDate,
  folderIncludeDescendants,
  dateGrouping = "daily",
  dimensionFilters,
  dimensionFilterModes,
  page = 1,
  pageSize,
  sortColumn,
  sortDirection,
}: {
  projectId: number;
  dimensions: string[];
  metrics: string[];
  dimensionRegistry: DimensionRegistry;
  metricRegistry: MetricRegistry;
  startDate?: string;
  endDate?: string;
  folderIncludeDescendants?: boolean;
  dateGrouping?: DateGrouping;
  dimensionFilters?: Record<string, Array<string | number>>;
  dimensionFilterModes?: Record<string, string>;
  page?: number;
  pageSize?: number | "All";
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
}) {
  // Get dimension configurations
  const dimensionConfigs: DimensionConfig[] = dimensions
    .map((dimId: string) => dimensionRegistry[dimId])
    .filter((config): config is DimensionConfig => config !== undefined);

  const metricConfigs: MetricConfig[] = metrics
    .map((metricId: string) => {
      const config = Object.values(metricRegistry).find(
        (metric: MetricConfig) => metric.id === metricId
      ) as MetricConfig | undefined;
      return config;
    })
    .filter((config): config is MetricConfig => config !== undefined);

  // Get group by fields
  const groupBy = dimensionConfigs.map(
    (config: DimensionConfig) => config.groupBy
  );

  // Aggregate all metrics using the same groupBy
  const rawMetricResults = await Promise.all(
    metricConfigs.map((metricConfig: MetricConfig) =>
      metricConfig.aggregate
        ? metricConfig.aggregate(
            baseDb,
            projectId,
            groupBy,
            { startDate, endDate, folderIncludeDescendants, dateGrouping },
            dimensions
          )
        : Promise.resolve([])
    )
  );

  // Apply per-dimension value filters on the group keys
  const resolvedDimensionFilters = await resolveDimensionFilterGroupKeys(
    dimensionConfigs,
    dimensionFilters,
    projectId
  );
  const metricResults = rawMetricResults.map((rows) =>
    filterRowsByDimensionValues(
      rows as Record<string, unknown>[],
      dimensionConfigs,
      resolvedDimensionFilters,
      dimensionFilterModes
    )
  );

  // Get all dimension values lookup for display formatting. Date dimensions
  // derive their buckets from the aggregated rows (special-cased in row
  // assembly), so their getValues — a full distinct-timestamp scan — would
  // never be consulted; skip it.
  const dimensionValues = await Promise.all(
    dimensionConfigs.map((config: DimensionConfig) =>
      config.groupBy === "executedAt" || config.groupBy === "createdAt"
        ? Promise.resolve([] as unknown[])
        : config.getValues(baseDb, projectId)
    )
  );

  // Create lookup maps for dimension values (PROJECT-SPECIFIC)
  const dimensionLookups = dimensionConfigs.map(
    (config: DimensionConfig, index: number) => {
      const values = dimensionValues[index];
      const lookup = new Map<string, unknown>();
      (values as unknown[]).forEach((value: unknown) => {
        const valueObj = value as Record<string, unknown>;
        // For dimensions ending in "Id", use the id as key
        // For other dimensions, try to use the groupBy field, then name, then id as fallback
        const key = config.groupBy.endsWith("Id")
          ? valueObj.id
          : valueObj[config.groupBy] || valueObj.name || valueObj.id;
        // Ensure consistent types for lookups (convert to string)
        lookup.set(String(key), value);
      });
      return lookup;
    }
  );

  // Merge results from all metrics based on matching keys
  const resultMap = new Map<string, ReportRow>();

  // Process each metric's results
  metricResults.forEach((currentMetricResults, metricIndex) => {
    const metricConfig = metricConfigs[metricIndex];
    // Type assertion: metric results should be Record<string, unknown>[]
    const typedResults = currentMetricResults as Record<string, unknown>[];

    typedResults.forEach((result: Record<string, unknown>) => {
      // Create a key for this result
      const resultKey = dimensionConfigs
        .map((config: DimensionConfig) =>
          dimensionKeyOf(config, result, dateGrouping)
        )
        .join("|");

      // Get or create the row for this key
      if (!resultMap.has(resultKey)) {
        const row: ReportRow = {};

        // Add dimension values with display formatting
        dimensionConfigs.forEach(
          (config: DimensionConfig, dimIndex: number) => {
            const resultObj = result as Record<string, unknown>;
            const dimValue = resultObj[config.groupBy];
            const lookup = dimensionLookups[dimIndex];

            if (config.groupBy === "executedAt") {
              // Date dimension: the row carries the period start
              if (!resultObj.executedAt) {
                row[config.id] = { executedAt: null, name: "None" };
              } else {
                row[config.id] = {
                  executedAt: bucketDateIso(
                    resultObj.executedAt as string,
                    dateGrouping
                  ),
                };
              }
            } else if (config.groupBy === "createdAt") {
              // Date dimension keyed on creation: same, on createdAt
              if (!resultObj.createdAt) {
                row[config.id] = { createdAt: null, name: "None" };
              } else {
                row[config.id] = {
                  createdAt: bucketDateIso(
                    resultObj.createdAt as string,
                    dateGrouping
                  ),
                };
              }
            } else {
              const fullDimValue = lookup.get(String(dimValue));

              if (fullDimValue) {
                const displayValue = config.display(fullDimValue);
                row[config.id] = displayValue;
              } else if (dimValue === null || dimValue === undefined) {
                // Handle null/undefined values
                row[config.id] =
                  config.id === "status"
                    ? { name: "None", id: null, color: "#6b7280" }
                    : { name: "None", id: null };
              } else {
                // Handle status dimension specially - check if status data is in result
                if (config.id === "status" && resultObj.status) {
                  const displayValue = config.display(resultObj.status);
                  row[config.id] = displayValue;
                } else {
                  // Handle other unknown values
                  row[config.id] = { name: "Unknown", id: dimValue };
                }
              }
            }
          }
        );

        // Initialize all metric values for this new row so every row has
        // every metric even when a metric has no data for it. Rates
        // initialize to null ("—" on screen): an absent rate is not 0%.
        metricConfigs.forEach((mc: MetricConfig) => {
          row[mc.label] = absentIsNull(mc) ? null : 0;
        });

        resultMap.set(resultKey, row);
      }

      // Add the metric value to the row
      const row = resultMap.get(resultKey);
      if (row && metricConfig) {
        row[metricConfig.label] = result[metricConfig.id];
      }
    });
  });

  // If no dimensions specified and no results found, return default zero values
  if (dimensions.length === 0 && resultMap.size === 0) {
    const defaultResult: ReportRow = {};
    metricConfigs.forEach((metricConfig: MetricConfig) => {
      defaultResult[metricConfig.label] = 0;
    });
    return Response.json({ results: [defaultResult] });
  }

  attachGroupTotals({
    dimensionConfigs,
    metricConfigs,
    metricResults,
    resultMap,
    dateGrouping,
  });

  // Convert result map to array
  const results = Array.from(resultMap.values());

  // Apply sorting if specified
  if (sortColumn && sortDirection) {
    sortReportRows(results, {
      dimensions,
      metricConfigs,
      sortColumn,
      sortDirection,
    });
  } else if (dimensions.includes("date") && !(sortColumn && sortDirection)) {
    // Default sort by date if date dimension is used (for backward compatibility)
    results.sort((a: ReportRow, b: ReportRow) => {
      // Try both executedAt and createdAt fields since different reports use different date fields
      const dateA = a.date as DimensionDisplayValue | undefined;
      const dateB = b.date as DimensionDisplayValue | undefined;
      const dateAValue = dateA?.executedAt || dateA?.createdAt;
      const dateBValue = dateB?.executedAt || dateB?.createdAt;

      if (!dateAValue && !dateBValue) return 0;
      if (!dateAValue) return 1;
      if (!dateBValue) return -1;

      return (
        new Date(dateAValue as string).getTime() -
        new Date(dateBValue as string).getTime()
      );
    });
  }

  // Apply pagination
  const totalCount = results.length;
  let paginatedResults = results;

  if (pageSize && pageSize !== "All") {
    const skip = (page - 1) * pageSize;
    const take = pageSize;
    paginatedResults = results.slice(skip, skip + take);
  }

  return Response.json({
    results: paginatedResults,
    // The full set for the chart, only when `results` is a page of it;
    // under "All" the two are the same rows and readers fall back to
    // `results`, so the payload is not sent twice.
    ...(paginatedResults !== results ? { allResults: results } : {}),
    totalCount,
    page,
    pageSize: pageSize || totalCount,
    // Echoed so the table, chart, CSV and shares label each date row by
    // the period it covers.
    ...(dimensions.includes("date") ? { dateGrouping } : {}),
    ...generatedMetricsMeta(metricConfigs),
  });
}
