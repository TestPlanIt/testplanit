// lib/services/sensitiveColumns.ts
//
// The one definition of "which value names are sensitive", for a dataset and
// for the values a run case was executed with. Every reader that masks values
// asks here, so a flag set in one place holds in all of them: the model API
// mask, the matrix, webhooks, audit entries, issue bodies and the lease API.
//
// A name is sensitive for a DATASET when the test case that owns the dataset
// flags that parameter, or when the newest version of the dataset that has the
// column flags it.
//
// A name is sensitive for a RUN CASE when any of these says so:
//   - the snapshot taken when the run was created (its `parametersJson`);
//   - the test case's parameters as they are now (a parameter flagged after
//     the run was created is masked in that run too);
//   - the dataset the snapshot was taken from, with a shared dataset's column
//     names translated to parameter names through the case's column mapping.
//
// Reads go through the client it is given, which must be one without access
// rules (the base client, or a plugin's plain client): the flags of a row are
// not themselves restricted, and a reader's own view of them may be partial.

type Row = Record<string, unknown>;
type Finder = { findMany(args: unknown): Promise<Row[]> };

/** The reads these lookups make. The base client fits. */
export interface SensitiveColumnsReader {
  dataSet: Finder;
  dataSetVersion: Finder;
  testCaseParameter: Finder;
  testRunCaseDataSetSnapshot: Finder;
  testRunCases: Finder;
  caseSharedDataSetAssignment: Finder;
}

const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const numbers = (values: Iterable<unknown>): number[] => [
  ...new Set([...values].filter((v): v is number => typeof v === "number")),
];

/** The names flagged sensitive in a `parametersJson` column. */
export function sensitiveNames(parametersJson: unknown): string[] {
  if (!Array.isArray(parametersJson)) return [];
  return parametersJson
    .filter(
      (entry) => isRow(entry) && entry.sensitive === true && entry.name != null
    )
    .map((entry) => String((entry as Row).name));
}

/**
 * The sensitive parameters of each test case, as they are now. Deleted ones
 * count: their values are still in the dataset rows, for when the parameter is
 * restored. No other parameter of the case can have the name meanwhile.
 */
export async function sensitiveParametersByCase(
  db: Pick<SensitiveColumnsReader, "testCaseParameter">,
  caseIds: number[]
): Promise<Map<number, string[]>> {
  const byCase = new Map<number, string[]>();
  if (caseIds.length === 0) return byCase;
  const parameters = await db.testCaseParameter.findMany({
    where: { testCaseId: { in: caseIds }, sensitive: true },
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
 * case that owns it, and the columns flagged by the newest version that has
 * them. A column deleted since keeps its flag, as rows may still hold its
 * values. Every dataset asked for has an entry, empty when nothing is flagged.
 */
export async function sensitiveColumnsByDataSet(
  db: Pick<
    SensitiveColumnsReader,
    "dataSet" | "dataSetVersion" | "testCaseParameter"
  >,
  dataSetIds: number[]
): Promise<Map<number, Set<string>>> {
  const byDataSet = new Map<number, Set<string>>();
  if (dataSetIds.length === 0) return byDataSet;
  const [dataSets, versions] = await Promise.all([
    db.dataSet.findMany({
      where: { id: { in: dataSetIds } },
      select: { id: true, ownerCaseId: true },
    }),
    db.dataSetVersion.findMany({
      where: { dataSetId: { in: dataSetIds } },
      orderBy: { version: "asc" },
      select: { dataSetId: true, parametersJson: true },
    }),
  ]);
  const byCase = await sensitiveParametersByCase(
    db,
    numbers(dataSets.map((dataSet) => dataSet.ownerCaseId))
  );
  for (const dataSet of dataSets) {
    byDataSet.set(
      dataSet.id as number,
      new Set(byCase.get(dataSet.ownerCaseId as number) ?? [])
    );
  }
  // Ascending order: the newest version that has a column is applied last.
  const flags = new Map<number, Map<string, boolean>>();
  for (const version of versions) {
    const dataSetId = version.dataSetId as number;
    const byName = flags.get(dataSetId) ?? new Map<string, boolean>();
    flags.set(dataSetId, byName);
    if (!Array.isArray(version.parametersJson)) continue;
    for (const column of version.parametersJson) {
      if (isRow(column) && column.name != null) {
        byName.set(String(column.name), column.sensitive === true);
      }
    }
  }
  for (const [dataSetId, byName] of flags) {
    const names = byDataSet.get(dataSetId) ?? new Set<string>();
    for (const [name, sensitive] of byName) if (sensitive) names.add(name);
    byDataSet.set(dataSetId, names);
  }
  return byDataSet;
}

/**
 * The parameter names a dataset's sensitive columns reach in a test case:
 * each column under its own name, and under the parameter the case's column
 * mapping gives it.
 */
export function parameterNamesOfColumns(
  columns: Iterable<string>,
  mappingJson: unknown
): string[] {
  const mapping = isRow(mappingJson) ? mappingJson : {};
  const names: string[] = [];
  for (const column of columns) {
    names.push(column);
    const mapped = Object.prototype.hasOwnProperty.call(mapping, column)
      ? mapping[column]
      : undefined;
    if (typeof mapped === "string" && mapped !== "") names.push(mapped);
  }
  return names;
}

/**
 * The sensitive value names of each run case. Every run case asked for has an
 * entry, empty when nothing is flagged.
 */
export async function sensitiveNamesByRunCase(
  db: SensitiveColumnsReader,
  runCaseIds: number[]
): Promise<Map<number, Set<string>>> {
  const byRunCase = new Map<number, Set<string>>();
  if (runCaseIds.length === 0) return byRunCase;
  for (const id of runCaseIds) byRunCase.set(id, new Set());

  const [runCases, snapshots] = await Promise.all([
    db.testRunCases.findMany({
      where: { id: { in: runCaseIds } },
      select: { id: true, repositoryCaseId: true },
    }),
    db.testRunCaseDataSetSnapshot.findMany({
      where: { testRunCaseId: { in: runCaseIds } },
      select: {
        testRunCaseId: true,
        parametersJson: true,
        sourceDataSetId: true,
      },
    }),
  ]);
  const caseOfRunCase = new Map(
    runCases.map((rc) => [rc.id as number, rc.repositoryCaseId as number])
  );
  const caseIds = numbers(caseOfRunCase.values());
  const sourceIds = numbers(snapshots.map((s) => s.sourceDataSetId));

  const [byCase, bySource, assignments] = await Promise.all([
    sensitiveParametersByCase(db, caseIds),
    sensitiveColumnsByDataSet(db, sourceIds),
    caseIds.length > 0 && sourceIds.length > 0
      ? db.caseSharedDataSetAssignment.findMany({
          where: { caseId: { in: caseIds } },
          select: { caseId: true, sharedDataSetId: true, mappingJson: true },
        })
      : Promise.resolve([] as Row[]),
  ]);
  const assignmentOfCase = new Map(
    assignments.map((a) => [a.caseId as number, a])
  );

  for (const [runCaseId, caseId] of caseOfRunCase) {
    const names = byRunCase.get(runCaseId) ?? new Set<string>();
    for (const name of byCase.get(caseId) ?? []) names.add(name);
    byRunCase.set(runCaseId, names);
  }
  for (const snapshot of snapshots) {
    const runCaseId = snapshot.testRunCaseId as number;
    const names = byRunCase.get(runCaseId) ?? new Set<string>();
    for (const name of sensitiveNames(snapshot.parametersJson)) names.add(name);
    const sourceId = snapshot.sourceDataSetId;
    if (typeof sourceId === "number") {
      const assignment = assignmentOfCase.get(
        caseOfRunCase.get(runCaseId) as number
      );
      const mapping =
        assignment?.sharedDataSetId === sourceId
          ? assignment.mappingJson
          : undefined;
      for (const name of parameterNamesOfColumns(
        bySource.get(sourceId) ?? [],
        mapping
      )) {
        names.add(name);
      }
    }
    byRunCase.set(runCaseId, names);
  }
  return byRunCase;
}

/**
 * A snapshot's `parametersJson` with `sensitive: true` on every entry whose
 * name is in `names`. For readers that redact with the snapshot's own list.
 */
export function withSensitiveNames(
  parametersJson: unknown,
  names: ReadonlySet<string>
): Array<{ name: string; sensitive: boolean } & Row> {
  const entries = Array.isArray(parametersJson) ? parametersJson : [];
  const out: Array<{ name: string; sensitive: boolean } & Row> = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!isRow(entry) || entry.name == null) continue;
    const name = String(entry.name);
    seen.add(name);
    out.push({
      ...entry,
      name,
      sensitive: entry.sensitive === true || names.has(name),
    });
  }
  // A name the snapshot does not list (a parameter added later) still masks.
  for (const name of names) {
    if (!seen.has(name)) out.push({ name, sensitive: true });
  }
  return out;
}
