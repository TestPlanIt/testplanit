// lib/zenstack-plugins/sensitiveValuesPlugin.ts
//
// Dataset columns can be marked sensitive (a password, an account number). The
// screens and the dedicated routes mask those values for a viewer without the
// read-sensitive grant, but the same rows are also readable through the model
// API, whose access rules can only allow or refuse a whole row. This plugin
// applies the mask where every such read ends up: the result of a query made
// by a signed-in user.
//
// It acts only on a client bound to a user (the policy client). Server code
// that works through the unrestricted clients (creating a run's iterations,
// leasing a row to an automation, the importers) keeps reading real values.
//
// Four columns hold dataset values:
//   DataSetRow.valuesJson                 { column: value }
//   DataSetVersion.rowsJson               [{ label, valuesJson }]
//   TestRunCaseIteration.valuesJson       { parameter: value }
//   TestRunCaseDataSetSnapshot.rowsJson   [{ rowIndex, label, valuesJson }]
//
// Who may read: a system administrator, or a user whose role in the row's
// project carries Read Sensitive on the area (Test Case Restricted Fields for
// dataset rows and versions, Test Run Result Restricted Fields for a run's
// iterations and snapshots). The project is looked up per row, so one query
// can return clear values for one project and masked ones for another.
//
// Reads: sensitive values are replaced by the mask, wherever the row sits in
// the result (top level or under any relation). Which columns are sensitive
// is looked up by the row's id, so a query that selects one of the four
// columns without the id has the id added for the lookup and taken out of the
// result again. Should a row still arrive without one, every value in it is
// masked.
//
// Writes: a viewer who was shown the mask could send it back. A write of one
// of the four columns that contains the mask, by a user who would have been
// shown it, is refused, so a mask can never replace a stored value.
//
// A parameter's default value: `TestCaseParameter.defaultValue` of a parameter
// flagged sensitive is a fifth place a value sits. It is masked for the same
// viewers (Read Sensitive on Test Case Restricted Fields in the case's
// project), and so is the `defaultValue` a snapshot or a version keeps for a
// sensitive entry of its `parametersJson`. A mask sent back as a default value
// is left out of the write, which keeps the stored one.
//
// Filters: a query that filters, sorts or groups on one of the four columns
// tells its caller something about the values even when the rows come back
// masked (does a value start with "a"?). Such a query is refused unless the
// viewer may read sensitive values in every project it can reach.
import { definePlugin } from "@zenstackhq/orm";

import { noteModelApiWriteRejection } from "~/lib/modelApiWriteGate";
import {
  REDACTION_SENTINEL,
  SENSITIVE_VALUE_FILTER_CODE,
  SENSITIVE_VALUE_FILTER_MESSAGE,
  hasMaskedValue,
  type SensitiveValuesArea,
} from "~/lib/services/parameterRedaction";
import {
  sensitiveColumnsByDataSet,
  sensitiveNames,
  sensitiveNamesByRunCase,
} from "~/lib/services/sensitiveColumns";
import { userCanReadSensitiveInProject } from "~/lib/services/sensitiveValuesAccess";
import { schema } from "~/zenstack/schema";

type Shape = "values" | "rows";

interface Target {
  column: "valuesJson" | "rowsJson";
  shape: Shape;
  area: SensitiveValuesArea;
}

export const SENSITIVE_VALUE_TARGETS: Record<string, Target> = {
  DataSetRow: {
    column: "valuesJson",
    shape: "values",
    area: "TestCaseRestrictedFields",
  },
  DataSetVersion: {
    column: "rowsJson",
    shape: "rows",
    area: "TestCaseRestrictedFields",
  },
  TestRunCaseIteration: {
    column: "valuesJson",
    shape: "values",
    area: "TestRunResultRestrictedFields",
  },
  TestRunCaseDataSetSnapshot: {
    column: "rowsJson",
    shape: "rows",
    area: "TestRunResultRestrictedFields",
  },
};

/** The model and column of a sensitive parameter's default value. */
const PARAMETER_MODEL = "TestCaseParameter";
const PARAMETER_COLUMN = "defaultValue";

/** Every column that holds values: the four targets and the default value. */
const VALUE_COLUMNS: Record<
  string,
  { column: string; area: SensitiveValuesArea }
> = {
  ...SENSITIVE_VALUE_TARGETS,
  [PARAMETER_MODEL]: {
    column: PARAMETER_COLUMN,
    area: "TestCaseRestrictedFields",
  },
};

const WRITE_OPERATIONS = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
]);

/** Operations whose result is rows (or one row) of the queried model. */
const ROW_RESULT_OPERATIONS = new Set([
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
  "create",
  "createManyAndReturn",
  "update",
  "updateManyAndReturn",
  "upsert",
  "delete",
]);

type FieldMeta = { type: string; relation?: unknown };
const MODELS = schema.models as unknown as Record<
  string,
  { fields: Record<string, FieldMeta> }
>;

type Row = Record<string, unknown>;
type Found = { model: string; row: Row };

/** Thrown when a write would store the mask in place of a value. */
export class MaskedValueWriteError extends Error {
  readonly code = "SENSITIVE_VALUE_MASKED";
  constructor() {
    super(
      "A masked value cannot be saved. Enter the value, or leave the column out to keep the stored one."
    );
    this.name = "MaskedValueWriteError";
  }
}

const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Collects every row of a target model in a query result, at any depth. */
function collectTargets(model: string, value: unknown, found: Found[]): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectTargets(model, entry, found);
    return;
  }
  if (!isRow(value)) return;
  const fields = MODELS[model]?.fields;
  if (!fields) return;
  if (
    SENSITIVE_VALUE_TARGETS[model] ||
    (model === PARAMETER_MODEL && value[PARAMETER_COLUMN] != null)
  ) {
    found.push({ model, row: value });
  }
  for (const [key, child] of Object.entries(value)) {
    const field = fields[key];
    if (field?.relation && child !== null && typeof child === "object") {
      collectTargets(field.type, child, found);
    }
  }
}

/**
 * Returns `args` with `id` selected wherever one of the four columns is
 * selected without it, at any depth, and records the paths it was added at.
 */
function selectIds(
  model: string,
  args: unknown,
  path: string,
  added: string[]
): unknown {
  if (!isRow(args)) return args;
  const fields = MODELS[model]?.fields;
  if (!fields) return args;
  let out = args;
  for (const clause of ["select", "include"] as const) {
    const selection = args[clause];
    if (!isRow(selection)) continue;
    let next = selection;
    const target = VALUE_COLUMNS[model];
    if (
      clause === "select" &&
      target &&
      selection[target.column] &&
      !selection.id
    ) {
      next = { ...next, id: true };
      added.push(path);
    }
    for (const [key, child] of Object.entries(selection)) {
      const field = fields[key];
      if (!field?.relation || !isRow(child)) continue;
      const nested = selectIds(field.type, child, `${path}/${key}`, added);
      if (nested !== child) next = { ...next, [key]: nested };
    }
    if (next !== selection) out = { ...out, [clause]: next };
  }
  return out;
}

/** Removes the `id` that selectIds added at `path` from a result. */
function dropIds(value: unknown, keys: string[]): void {
  if (Array.isArray(value)) {
    for (const entry of value) dropIds(entry, keys);
    return;
  }
  if (!isRow(value)) return;
  if (keys.length === 0) {
    delete value.id;
    return;
  }
  dropIds(value[keys[0]], keys.slice(1));
}

function maskValues(values: unknown, names: Set<string> | null): unknown {
  if (!isRow(values)) return values;
  const out: Row = {};
  for (const [key, value] of Object.entries(values)) {
    out[key] = names === null || names.has(key) ? REDACTION_SENTINEL : value;
  }
  return out;
}

function maskRows(rows: unknown, names: Set<string> | null): unknown {
  if (!Array.isArray(rows)) return rows;
  return rows.map((row) => {
    if (!isRow(row)) return row;
    // A version row is { label, valuesJson }; older rows are the values map.
    return "valuesJson" in row
      ? { ...row, valuesJson: maskValues(row.valuesJson, names) }
      : maskValues(row, names);
  });
}

/** The signed-in user a policy client is bound to. */
type Viewer = {
  id?: string;
  access?: string | null;
  accessibleProjectIds?: number[];
};

/** The reads the lookups below make, on a client without plugins or policy. */
interface PlainClient {
  dataSet: { findMany(args: unknown): Promise<Row[]> };
  dataSetRow: { findMany(args: unknown): Promise<Row[]> };
  dataSetVersion: { findMany(args: unknown): Promise<Row[]> };
  testCaseParameter: { findMany(args: unknown): Promise<Row[]> };
  testRunCaseIteration: { findMany(args: unknown): Promise<Row[]> };
  testRunCaseDataSetSnapshot: { findMany(args: unknown): Promise<Row[]> };
  testRunCases: { findMany(args: unknown): Promise<Row[]> };
  caseSharedDataSetAssignment: { findMany(args: unknown): Promise<Row[]> };
  repositoryCases: { findMany(args: unknown): Promise<Row[]> };
}

const ids = (values: Iterable<unknown>): number[] => [
  ...new Set([...values].filter((v): v is number => typeof v === "number")),
];

/** The column that ties a row of each target model to its project. */
const PROJECT_LINK: Record<string, "dataSetId" | "testRunCaseId"> = {
  DataSetRow: "dataSetId",
  DataSetVersion: "dataSetId",
  TestRunCaseIteration: "testRunCaseId",
  TestRunCaseDataSetSnapshot: "testRunCaseId",
};

const PLAIN_ACCESSOR: Record<string, keyof PlainClient> = {
  DataSetRow: "dataSetRow",
  DataSetVersion: "dataSetVersion",
  TestRunCaseIteration: "testRunCaseIteration",
  TestRunCaseDataSetSnapshot: "testRunCaseDataSetSnapshot",
};

/** The projects of datasets and of run cases, by id. */
async function projectsOf(
  plain: PlainClient,
  dataSetIds: number[],
  runCaseIds: number[]
): Promise<{ ofDataSet: Map<number, number>; ofRunCase: Map<number, number> }> {
  const [dataSets, runCases] = await Promise.all([
    dataSetIds.length > 0
      ? plain.dataSet.findMany({
          where: { id: { in: dataSetIds } },
          select: { id: true, projectId: true },
        })
      : [],
    runCaseIds.length > 0
      ? plain.testRunCases.findMany({
          where: { id: { in: runCaseIds } },
          select: { id: true, testRun: { select: { projectId: true } } },
        })
      : [],
  ]);
  return {
    ofDataSet: new Map(
      dataSets.map((d) => [d.id as number, d.projectId as number])
    ),
    ofRunCase: new Map(
      runCases.map((rc) => [
        rc.id as number,
        (rc.testRun as Row | null)?.projectId as number,
      ])
    ),
  };
}

/**
 * The project each found row belongs to. A row that carries no id, or whose
 * parent is gone, has no entry: it is masked.
 */
async function projectOfEachRow(
  found: Found[],
  plain: PlainClient
): Promise<Map<Row, number>> {
  // The linking column of every row that did not come with it.
  const linkOf = new Map<Row, number>();
  for (const model of Object.keys(PROJECT_LINK)) {
    const column = PROJECT_LINK[model];
    const rows = found.filter((entry) => entry.model === model);
    const unknown: Row[] = [];
    for (const { row } of rows) {
      if (typeof row[column] === "number") linkOf.set(row, row[column]);
      else unknown.push(row);
    }
    const wanted = ids(unknown.map((row) => row.id));
    if (wanted.length === 0) continue;
    const stored = new Map<number, number>();
    for (const row of await plain[PLAIN_ACCESSOR[model]].findMany({
      where: { id: { in: wanted } },
      select: { id: true, [column]: true },
    })) {
      if (typeof row[column] === "number") {
        stored.set(row.id as number, row[column]);
      }
    }
    for (const row of unknown) {
      const link = stored.get(row.id as number);
      if (link !== undefined) linkOf.set(row, link);
    }
  }

  const linksFor = (column: string) =>
    ids(
      found
        .filter((entry) => PROJECT_LINK[entry.model] === column)
        .map((entry) => linkOf.get(entry.row))
    );
  const { ofDataSet, ofRunCase } = await projectsOf(
    plain,
    linksFor("dataSetId"),
    linksFor("testRunCaseId")
  );

  const projectOf = new Map<Row, number>();
  for (const { model, row } of found) {
    const link = linkOf.get(row);
    if (link === undefined) continue;
    const projectId =
      PROJECT_LINK[model] === "dataSetId"
        ? ofDataSet.get(link)
        : ofRunCase.get(link);
    if (typeof projectId === "number") projectOf.set(row, projectId);
  }
  return projectOf;
}

/** Answers "may this viewer read sensitive values of this area here?" once per project and area. */
function sensitiveAccess(viewer: Viewer, plain: PlainClient) {
  const answers = new Map<string, Promise<boolean>>();
  return (area: SensitiveValuesArea, projectId: number | undefined) => {
    if (projectId === undefined || !viewer.id) return Promise.resolve(false);
    const key = `${area}:${projectId}`;
    let answer = answers.get(key);
    if (!answer) {
      answer = userCanReadSensitiveInProject({
        userId: viewer.id,
        projectId,
        area,
        db: plain as never,
      });
      answers.set(key, answer);
    }
    return answer;
  };
}

/**
 * The projects a write of a target model touches: named by the payload, or,
 * for an update, those of the rows it reaches.
 */
async function projectsOfWrite(
  model: string,
  write: {
    data?: unknown;
    create?: unknown;
    update?: unknown;
    where?: unknown;
  },
  plain: PlainClient
): Promise<Array<number | undefined>> {
  const column = PROJECT_LINK[model];
  const relation = column === "dataSetId" ? "dataSet" : "testRunCase";
  const links = new Set<number>();
  let unresolved = false;
  for (const entry of [write.data, write.create].flatMap((payload) =>
    Array.isArray(payload) ? payload : payload ? [payload] : []
  )) {
    if (!isRow(entry)) continue;
    const connected = (entry[relation] as { connect?: { id?: unknown } })
      ?.connect?.id;
    const link = entry[column] ?? connected;
    if (typeof link === "number") links.add(link);
  }
  if (isRow(write.where)) {
    const rows = await plain[PLAIN_ACCESSOR[model]].findMany({
      where: write.where,
      select: { [column]: true },
    });
    for (const row of rows) {
      if (typeof row[column] === "number") links.add(row[column]);
      else unresolved = true;
    }
  }
  const { ofDataSet, ofRunCase } = await projectsOf(
    plain,
    column === "dataSetId" ? [...links] : [],
    column === "testRunCaseId" ? [...links] : []
  );
  const projects: Array<number | undefined> = [...links].map((link) =>
    column === "dataSetId" ? ofDataSet.get(link) : ofRunCase.get(link)
  );
  // Nothing to go by: treat the write as one the viewer would be masked on.
  if (unresolved || projects.length === 0) projects.push(undefined);
  return projects;
}

async function maskFound(found: Found[], plain: PlainClient): Promise<void> {
  const of = (model: string) =>
    found.filter((entry) => entry.model === model).map((entry) => entry.row);

  // Dataset rows: by their dataset.
  const rows = of("DataSetRow");
  if (rows.length > 0) {
    const missing = ids(
      rows.filter((row) => row.dataSetId == null).map((row) => row.id)
    );
    const dataSetOfRow = new Map<number, number>();
    if (missing.length > 0) {
      for (const row of await plain.dataSetRow.findMany({
        where: { id: { in: missing } },
        select: { id: true, dataSetId: true },
      })) {
        dataSetOfRow.set(row.id as number, row.dataSetId as number);
      }
    }
    const dataSetId = (row: Row) =>
      (row.dataSetId as number | undefined) ??
      dataSetOfRow.get(row.id as number);
    const byDataSet = await sensitiveColumnsByDataSet(
      plain,
      ids(rows.map(dataSetId))
    );
    for (const row of rows) {
      const id = dataSetId(row);
      row.valuesJson = maskValues(
        row.valuesJson,
        id === undefined ? null : (byDataSet.get(id) ?? null)
      );
    }
  }

  // Dataset versions: by their own column definitions and by what is
  // sensitive in their dataset now, so a column flagged in a later version is
  // masked in the earlier ones too.
  const versions = of("DataSetVersion");
  if (versions.length > 0) {
    const incomplete = ids(
      versions
        .filter(
          (version) =>
            !("parametersJson" in version) ||
            typeof version.dataSetId !== "number"
        )
        .map((version) => version.id)
    );
    const stored = new Map<number, Row>();
    if (incomplete.length > 0) {
      for (const version of await plain.dataSetVersion.findMany({
        where: { id: { in: incomplete } },
        select: { id: true, dataSetId: true, parametersJson: true },
      })) {
        stored.set(version.id as number, version);
      }
    }
    const dataSetOf = (version: Row) =>
      typeof version.dataSetId === "number"
        ? version.dataSetId
        : (stored.get(version.id as number)?.dataSetId as number | undefined);
    const byDataSet = await sensitiveColumnsByDataSet(
      plain,
      ids(versions.map(dataSetOf))
    );
    for (const version of versions) {
      const known =
        "parametersJson" in version || stored.has(version.id as number);
      const parametersJson =
        "parametersJson" in version
          ? version.parametersJson
          : stored.get(version.id as number)?.parametersJson;
      const dataSetId = dataSetOf(version);
      const names =
        known && dataSetId !== undefined
          ? new Set([
              ...sensitiveNames(parametersJson),
              ...(byDataSet.get(dataSetId) ?? []),
            ])
          : null;
      version.rowsJson = maskRows(version.rowsJson, names);
      if ("parametersJson" in version) {
        version.parametersJson = maskParameterEntries(
          version.parametersJson,
          names
        );
      }
    }
  }

  // Run-side snapshots and iterations: by what is sensitive for their run
  // case (the snapshot's own flags, the test case's parameters as they are
  // now, and the dataset the snapshot was taken from).
  const snapshots = of("TestRunCaseDataSetSnapshot");
  const iterations = of("TestRunCaseIteration");
  if (snapshots.length > 0 || iterations.length > 0) {
    const runCaseOf = new Map<Row, number>();
    const lookUp = async (rows: Row[], accessor: keyof PlainClient) => {
      const missing = ids(
        rows
          .filter((row) => typeof row.testRunCaseId !== "number")
          .map((row) => row.id)
      );
      const stored = new Map<number, number>();
      if (missing.length > 0) {
        for (const row of await plain[accessor].findMany({
          where: { id: { in: missing } },
          select: { id: true, testRunCaseId: true },
        })) {
          stored.set(row.id as number, row.testRunCaseId as number);
        }
      }
      for (const row of rows) {
        const runCaseId =
          typeof row.testRunCaseId === "number"
            ? row.testRunCaseId
            : stored.get(row.id as number);
        if (runCaseId !== undefined) runCaseOf.set(row, runCaseId);
      }
    };
    await Promise.all([
      lookUp(snapshots, "testRunCaseDataSetSnapshot"),
      lookUp(iterations, "testRunCaseIteration"),
    ]);
    const byRunCase = await sensitiveNamesByRunCase(
      plain,
      ids(runCaseOf.values())
    );
    // A row whose run case is unknown has every value masked.
    const namesOf = (row: Row) => {
      const runCaseId = runCaseOf.get(row);
      return runCaseId === undefined
        ? null
        : (byRunCase.get(runCaseId) ?? null);
    };
    for (const snapshot of snapshots) {
      const names = namesOf(snapshot);
      // Flags the query itself returned count too.
      const own = "parametersJson" in snapshot ? snapshot.parametersJson : [];
      const all =
        names === null ? null : new Set([...names, ...sensitiveNames(own)]);
      snapshot.rowsJson = maskRows(snapshot.rowsJson, all);
      if ("parametersJson" in snapshot) {
        snapshot.parametersJson = maskParameterEntries(
          snapshot.parametersJson,
          all
        );
      }
    }
    for (const iteration of iterations) {
      iteration.valuesJson = maskValues(
        iteration.valuesJson,
        namesOf(iteration)
      );
    }
  }
}

/**
 * Masks the default value of sensitive parameters the viewer may not read.
 * A row whose flag or project cannot be found is masked.
 */
async function maskParameterDefaults(
  rows: Row[],
  plain: PlainClient,
  mayRead: (
    area: SensitiveValuesArea,
    projectId: number | undefined
  ) => Promise<boolean>
): Promise<void> {
  if (rows.length === 0) return;
  const incomplete = ids(
    rows
      .filter(
        (row) =>
          typeof row.sensitive !== "boolean" ||
          typeof row.testCaseId !== "number"
      )
      .map((row) => row.id)
  );
  const stored = new Map<number, Row>();
  if (incomplete.length > 0) {
    for (const row of await plain.testCaseParameter.findMany({
      where: { id: { in: incomplete } },
      select: { id: true, sensitive: true, testCaseId: true },
    })) {
      stored.set(row.id as number, row);
    }
  }
  const known = (row: Row) =>
    typeof row.sensitive === "boolean" && typeof row.testCaseId === "number"
      ? row
      : stored.get(row.id as number);
  const cases = await plain.repositoryCases.findMany({
    where: { id: { in: ids(rows.map((row) => known(row)?.testCaseId)) } },
    select: { id: true, projectId: true },
  });
  const projectOfCase = new Map(
    cases.map((c) => [c.id as number, c.projectId as number])
  );
  for (const row of rows) {
    const facts = known(row);
    if (facts && facts.sensitive !== true) continue;
    const projectId = facts
      ? projectOfCase.get(facts.testCaseId as number)
      : undefined;
    if (!(await mayRead("TestCaseRestrictedFields", projectId))) {
      row[PARAMETER_COLUMN] = REDACTION_SENTINEL;
    }
  }
}

/** `parametersJson` with the default value of its sensitive entries masked. */
function maskParameterEntries(
  parametersJson: unknown,
  names: ReadonlySet<string> | null
): unknown {
  if (!Array.isArray(parametersJson)) return parametersJson;
  return parametersJson.map((entry) =>
    isRow(entry) &&
    entry.defaultValue != null &&
    (names === null ||
      entry.sensitive === true ||
      names.has(String(entry.name)))
      ? { ...entry, defaultValue: REDACTION_SENTINEL }
      : entry
  );
}

/** A write's payload without a default value that is the mask. */
function withoutMaskedDefault(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload.map(withoutMaskedDefault);
  if (!isRow(payload) || payload[PARAMETER_COLUMN] !== REDACTION_SENTINEL) {
    return payload;
  }
  const { [PARAMETER_COLUMN]: _mask, ...rest } = payload;
  return rest;
}

/** True when a write's payload for a target column carries the mask. */
function writesMask(target: Target, data: unknown): boolean {
  const entries = Array.isArray(data) ? data : [data];
  return entries.some((entry) => {
    if (!isRow(entry) || !(target.column in entry)) return false;
    const value = entry[target.column];
    if (target.shape === "values") return hasMaskedValue(value);
    return (
      Array.isArray(value) &&
      value.some((row) =>
        isRow(row) && "valuesJson" in row
          ? hasMaskedValue(row.valuesJson)
          : hasMaskedValue(row)
      )
    );
  });
}

/** Thrown when a query would reveal stored values through a filter, a sort or a grouping. */
export class SensitiveValueFilterError extends Error {
  readonly code = SENSITIVE_VALUE_FILTER_CODE;
  constructor() {
    super(SENSITIVE_VALUE_FILTER_MESSAGE);
    this.name = "SensitiveValueFilterError";
  }
}

/** A place where a query filters, sorts or groups on one of the four columns. */
type ValueReference = { model: string; topLevel: boolean };

const RELATION_FILTERS = ["some", "every", "none", "is", "isNot"];

function whereReferences(
  model: string,
  where: unknown,
  refs: ValueReference[],
  topLevel: boolean
): void {
  if (Array.isArray(where)) {
    for (const entry of where) whereReferences(model, entry, refs, topLevel);
    return;
  }
  if (!isRow(where)) return;
  const fields = MODELS[model]?.fields;
  if (!fields) return;
  const target = VALUE_COLUMNS[model];
  for (const [key, child] of Object.entries(where)) {
    if (key === "AND" || key === "OR" || key === "NOT") {
      whereReferences(model, child, refs, topLevel);
    } else if (target && key === target.column) {
      refs.push({ model, topLevel });
    } else if (fields[key]?.relation && isRow(child)) {
      const wrapped = RELATION_FILTERS.filter((name) => name in child);
      for (const inner of wrapped.length > 0
        ? wrapped.map((name) => child[name])
        : [child]) {
        whereReferences(fields[key].type, inner, refs, false);
      }
    }
  }
}

function orderReferences(
  model: string,
  orderBy: unknown,
  refs: ValueReference[],
  topLevel: boolean
): void {
  if (Array.isArray(orderBy)) {
    for (const entry of orderBy) orderReferences(model, entry, refs, topLevel);
    return;
  }
  if (!isRow(orderBy)) return;
  const fields = MODELS[model]?.fields;
  if (!fields) return;
  const target = VALUE_COLUMNS[model];
  for (const [key, child] of Object.entries(orderBy)) {
    if (target && key === target.column) refs.push({ model, topLevel });
    else if (fields[key]?.relation) {
      orderReferences(fields[key].type, child, refs, false);
    }
  }
}

/** Every filter, sort or grouping on one of the four columns in a query, at any depth. */
function valueReferences(
  model: string,
  args: unknown,
  refs: ValueReference[] = [],
  topLevel = true
): ValueReference[] {
  if (!isRow(args)) return refs;
  const fields = MODELS[model]?.fields;
  if (!fields) return refs;
  whereReferences(model, args.where, refs, topLevel);
  whereReferences(model, args.having, refs, topLevel);
  orderReferences(model, args.orderBy, refs, topLevel);
  const target = VALUE_COLUMNS[model];
  if (target) {
    const named = (list: unknown) =>
      list === target.column ||
      (Array.isArray(list) && list.includes(target.column));
    const picked = (selector: unknown) =>
      isRow(selector) && Boolean(selector[target.column]);
    if (
      named(args.by) ||
      named(args.distinct) ||
      picked(args._min) ||
      picked(args._max)
    ) {
      refs.push({ model, topLevel });
    }
  }
  for (const clause of ["select", "include"] as const) {
    const selection = args[clause];
    if (!isRow(selection)) continue;
    for (const [key, child] of Object.entries(selection)) {
      if (key === "_count" && isRow(child) && isRow(child.select)) {
        for (const [relation, counted] of Object.entries(child.select)) {
          if (fields[relation]?.relation && isRow(counted)) {
            whereReferences(fields[relation].type, counted.where, refs, false);
          }
        }
      } else if (fields[key]?.relation && isRow(child)) {
        valueReferences(fields[key].type, child, refs, false);
      }
    }
  }
  return refs;
}

/** `where` without its conditions on the model's value column. */
function withoutValueConditions(model: string, where: unknown): unknown {
  if (Array.isArray(where)) {
    return where.map((entry) => withoutValueConditions(model, entry));
  }
  if (!isRow(where)) return where;
  const column = VALUE_COLUMNS[model]?.column;
  const out: Row = {};
  for (const [key, child] of Object.entries(where)) {
    if (key === column) continue;
    out[key] =
      key === "AND" || key === "OR" || key === "NOT"
        ? withoutValueConditions(model, child)
        : child;
  }
  return out;
}

/**
 * The projects a query with value references can reach, among those the
 * viewer can open. A query on one of the four models that only filters at its
 * own level reaches the projects of the rows it would match with the value
 * conditions left out; any other reaches every project the viewer can open.
 */
async function projectsReached(
  model: string,
  args: unknown,
  refs: ValueReference[],
  viewer: Viewer,
  plain: PlainClient
): Promise<Array<number | undefined>> {
  const open = Array.isArray(viewer.accessibleProjectIds)
    ? viewer.accessibleProjectIds
    : null;
  if (refs.some((ref) => !ref.topLevel) || !PROJECT_LINK[model]) {
    return open ?? [undefined];
  }
  const column = PROJECT_LINK[model];
  const rows = await plain[PLAIN_ACCESSOR[model]].findMany({
    where: withoutValueConditions(model, isRow(args) ? args.where : undefined),
    select: { [column]: true },
    distinct: [column],
  });
  const links = ids(rows.map((row) => row[column]));
  const { ofDataSet, ofRunCase } = await projectsOf(
    plain,
    column === "dataSetId" ? links : [],
    column === "testRunCaseId" ? links : []
  );
  const reached = links.map((link) =>
    column === "dataSetId" ? ofDataSet.get(link) : ofRunCase.get(link)
  );
  return open === null
    ? reached
    : reached.filter(
        (projectId) => projectId === undefined || open.includes(projectId)
      );
}

export const sensitiveValuesPlugin = definePlugin(schema, {
  id: "testplanit-sensitive-values",

  onQuery: async ({ model, operation, args, proceed, client }) => {
    const viewer = (client as unknown as { $auth?: Viewer }).$auth;
    // No user: an unrestricted client, which server code reads real values
    // through. A system administrator may read every value.
    if (!viewer || viewer.access === "ADMIN") return proceed(args as never);

    // The plugin client has no model accessors; a derived client shares the
    // connection and, without plugins, neither re-enters this hook nor
    // subjects the lookups to the reader's policy.
    const plain = client.$unuseAll() as unknown as PlainClient;
    const mayRead = sensitiveAccess(viewer, plain);

    const refs = valueReferences(model, args);
    if (refs.length > 0) {
      const projects = await projectsReached(model, args, refs, viewer, plain);
      const areas = new Set(refs.map((ref) => VALUE_COLUMNS[ref.model].area));
      for (const area of areas) {
        for (const projectId of projects) {
          if (!(await mayRead(area, projectId))) {
            throw new SensitiveValueFilterError();
          }
        }
      }
    }

    if (model === PARAMETER_MODEL && WRITE_OPERATIONS.has(operation)) {
      // A viewer who was shown the mask sends it back with the rest of the
      // parameter; leaving it out keeps the stored default.
      const write = (args ?? {}) as Row;
      args = {
        ...write,
        ...("data" in write ? { data: withoutMaskedDefault(write.data) } : {}),
        ...("create" in write
          ? { create: withoutMaskedDefault(write.create) }
          : {}),
        ...("update" in write
          ? { update: withoutMaskedDefault(write.update) }
          : {}),
      } as typeof args;
    }

    const target = SENSITIVE_VALUE_TARGETS[model];
    if (target && WRITE_OPERATIONS.has(operation)) {
      const write = (args ?? {}) as {
        data?: unknown;
        create?: unknown;
        update?: unknown;
        where?: unknown;
      };
      if (
        writesMask(target, write.data) ||
        writesMask(target, write.create) ||
        writesMask(target, write.update)
      ) {
        // Only a viewer who would have been shown the mask can be sending it
        // back; one who reads the real values everywhere the write reaches
        // may store whatever they typed.
        const projects = await projectsOfWrite(model, write, plain);
        const allowed = await Promise.all(
          projects.map((projectId) => mayRead(target.area, projectId))
        );
        if (allowed.some((yes) => !yes)) {
          const error = new MaskedValueWriteError();
          noteModelApiWriteRejection({
            code: error.code,
            message: error.message,
          });
          throw error;
        }
      }
    }

    if (!ROW_RESULT_OPERATIONS.has(operation)) return proceed(args as never);

    // The id is needed to find each row's project and sensitive columns.
    const addedIds: string[] = [];
    const result = await proceed(selectIds(model, args, "", addedIds) as never);
    if (result == null) return result;

    const everything: Found[] = [];
    collectTargets(model, result, everything);
    await maskParameterDefaults(
      everything
        .filter((entry) => entry.model === PARAMETER_MODEL)
        .map((entry) => entry.row),
      plain,
      mayRead
    );
    const found = everything.filter((entry) => entry.model !== PARAMETER_MODEL);
    if (found.length > 0) {
      const projectOf = await projectOfEachRow(found, plain);
      const masked: Found[] = [];
      for (const entry of found) {
        const allowed = await mayRead(
          SENSITIVE_VALUE_TARGETS[entry.model].area,
          projectOf.get(entry.row)
        );
        if (!allowed) masked.push(entry);
      }
      if (masked.length > 0) await maskFound(masked, plain);
    }
    for (const path of addedIds) {
      dropIds(result, path.split("/").filter(Boolean));
    }
    return result;
  },
});
