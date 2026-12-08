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
import { definePlugin } from "@zenstackhq/orm";

import { noteModelApiWriteRejection } from "~/lib/modelApiWriteGate";
import {
  REDACTION_SENTINEL,
  hasMaskedValue,
  type SensitiveValuesArea,
} from "~/lib/services/parameterRedaction";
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
  if (SENSITIVE_VALUE_TARGETS[model]) found.push({ model, row: value });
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
    const target = SENSITIVE_VALUE_TARGETS[model];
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

/** The names flagged sensitive in a `parametersJson` column. */
function sensitiveNames(parametersJson: unknown): string[] {
  if (!Array.isArray(parametersJson)) return [];
  return parametersJson
    .filter(
      (entry) => isRow(entry) && entry.sensitive === true && entry.name != null
    )
    .map((entry) => String((entry as Row).name));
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
type Viewer = { id?: string; access?: string | null };

/** The reads the lookups below make, on a client without plugins or policy. */
interface PlainClient {
  dataSet: { findMany(args: unknown): Promise<Row[]> };
  dataSetRow: { findMany(args: unknown): Promise<Row[]> };
  dataSetVersion: { findMany(args: unknown): Promise<Row[]> };
  testCaseParameter: { findMany(args: unknown): Promise<Row[]> };
  testRunCaseIteration: { findMany(args: unknown): Promise<Row[]> };
  testRunCaseDataSetSnapshot: { findMany(args: unknown): Promise<Row[]> };
  testRunCases: { findMany(args: unknown): Promise<Row[]> };
}

const ids = (values: Iterable<unknown>): number[] => [
  ...new Set([...values].filter((v): v is number => typeof v === "number")),
];

async function sensitiveByCase(
  plain: PlainClient,
  caseIds: number[]
): Promise<Map<number, string[]>> {
  const byCase = new Map<number, string[]>();
  if (caseIds.length === 0) return byCase;
  const parameters = await plain.testCaseParameter.findMany({
    where: { testCaseId: { in: caseIds }, sensitive: true, isDeleted: false },
    select: { testCaseId: true, name: true },
  });
  for (const parameter of parameters) {
    const list = byCase.get(parameter.testCaseId as number) ?? [];
    list.push(String(parameter.name));
    byCase.set(parameter.testCaseId as number, list);
  }
  return byCase;
}

/**
 * The sensitive columns of each dataset: the sensitive parameters of the test
 * case that owns it, and the columns its newest version flags.
 */
async function sensitiveByDataSet(
  plain: PlainClient,
  dataSetIds: number[]
): Promise<Map<number, Set<string>>> {
  const byDataSet = new Map<number, Set<string>>();
  if (dataSetIds.length === 0) return byDataSet;
  const [dataSets, versions] = await Promise.all([
    plain.dataSet.findMany({
      where: { id: { in: dataSetIds } },
      select: { id: true, ownerCaseId: true },
    }),
    plain.dataSetVersion.findMany({
      where: { dataSetId: { in: dataSetIds } },
      orderBy: { version: "asc" },
      select: { dataSetId: true, parametersJson: true },
    }),
  ]);
  const byCase = await sensitiveByCase(
    plain,
    ids(dataSets.map((dataSet) => dataSet.ownerCaseId))
  );
  for (const dataSet of dataSets) {
    byDataSet.set(
      dataSet.id as number,
      new Set(byCase.get(dataSet.ownerCaseId as number) ?? [])
    );
  }
  // Ascending order: the newest version of each dataset is applied last.
  const newest = new Map<number, unknown>();
  for (const version of versions) {
    newest.set(version.dataSetId as number, version.parametersJson);
  }
  for (const [dataSetId, parametersJson] of newest) {
    const names = byDataSet.get(dataSetId) ?? new Set<string>();
    for (const name of sensitiveNames(parametersJson)) names.add(name);
    byDataSet.set(dataSetId, names);
  }
  return byDataSet;
}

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
    const byDataSet = await sensitiveByDataSet(plain, ids(rows.map(dataSetId)));
    for (const row of rows) {
      const id = dataSetId(row);
      row.valuesJson = maskValues(
        row.valuesJson,
        id === undefined ? null : (byDataSet.get(id) ?? null)
      );
    }
  }

  // Dataset versions: by their own column definitions.
  const versions = of("DataSetVersion");
  if (versions.length > 0) {
    const missing = ids(
      versions
        .filter((version) => !("parametersJson" in version))
        .map((version) => version.id)
    );
    const stored = new Map<number, unknown>();
    if (missing.length > 0) {
      for (const version of await plain.dataSetVersion.findMany({
        where: { id: { in: missing } },
        select: { id: true, parametersJson: true },
      })) {
        stored.set(version.id as number, version.parametersJson);
      }
    }
    for (const version of versions) {
      const known =
        "parametersJson" in version || stored.has(version.id as number);
      const parametersJson =
        "parametersJson" in version
          ? version.parametersJson
          : stored.get(version.id as number);
      version.rowsJson = maskRows(
        version.rowsJson,
        known ? new Set(sensitiveNames(parametersJson)) : null
      );
    }
  }

  // Run-side snapshots: by their own parameter definitions.
  const snapshots = of("TestRunCaseDataSetSnapshot");
  if (snapshots.length > 0) {
    const missing = ids(
      snapshots
        .filter((snapshot) => !("parametersJson" in snapshot))
        .map((snapshot) => snapshot.id)
    );
    const stored = new Map<number, unknown>();
    if (missing.length > 0) {
      for (const snapshot of await plain.testRunCaseDataSetSnapshot.findMany({
        where: { id: { in: missing } },
        select: { id: true, parametersJson: true },
      })) {
        stored.set(snapshot.id as number, snapshot.parametersJson);
      }
    }
    for (const snapshot of snapshots) {
      const known =
        "parametersJson" in snapshot || stored.has(snapshot.id as number);
      const parametersJson =
        "parametersJson" in snapshot
          ? snapshot.parametersJson
          : stored.get(snapshot.id as number);
      snapshot.rowsJson = maskRows(
        snapshot.rowsJson,
        known ? new Set(sensitiveNames(parametersJson)) : null
      );
    }
  }

  // Iterations: by their snapshot's parameters and the test case's own.
  const iterations = of("TestRunCaseIteration");
  if (iterations.length > 0) {
    const identified = ids(iterations.map((iteration) => iteration.id));
    const stored = new Map<number, Row>();
    if (identified.length > 0) {
      for (const iteration of await plain.testRunCaseIteration.findMany({
        where: { id: { in: identified } },
        select: { id: true, dataSetSnapshotId: true, testRunCaseId: true },
      })) {
        stored.set(iteration.id as number, iteration);
      }
    }
    const link = (iteration: Row) => stored.get(iteration.id as number);
    const [snapshotRows, runCases] = await Promise.all([
      plain.testRunCaseDataSetSnapshot.findMany({
        where: {
          id: {
            in: ids(iterations.map((i) => link(i)?.dataSetSnapshotId)),
          },
        },
        select: { id: true, parametersJson: true },
      }),
      plain.testRunCases.findMany({
        where: {
          id: { in: ids(iterations.map((i) => link(i)?.testRunCaseId)) },
        },
        select: { id: true, repositoryCaseId: true },
      }),
    ]);
    const bySnapshot = new Map(
      snapshotRows.map((s) => [
        s.id as number,
        sensitiveNames(s.parametersJson),
      ])
    );
    const caseOfRunCase = new Map(
      runCases.map((rc) => [rc.id as number, rc.repositoryCaseId as number])
    );
    const byCase = await sensitiveByCase(plain, ids(caseOfRunCase.values()));
    for (const iteration of iterations) {
      const linked = link(iteration);
      if (!linked) {
        iteration.valuesJson = maskValues(iteration.valuesJson, null);
        continue;
      }
      const names = new Set<string>([
        ...(bySnapshot.get(linked.dataSetSnapshotId as number) ?? []),
        ...(byCase.get(
          caseOfRunCase.get(linked.testRunCaseId as number) as number
        ) ?? []),
      ]);
      iteration.valuesJson = maskValues(iteration.valuesJson, names);
    }
  }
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

    const found: Found[] = [];
    collectTargets(model, result, found);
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
