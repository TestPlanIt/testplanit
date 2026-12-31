import { linkParameterReferences } from "~/lib/tiptap/parameterReferenceText";
import { ensureTipTapJSON } from "~/utils/tiptapConversion";

/**
 * The reads needed. The first runs the write's own `where`, so for a user's
 * write they are made on the user's client, where they find only rows the
 * user can read.
 */
export interface StepReferenceReader {
  steps: {
    findMany(args: unknown): Promise<{ testCaseId: number }[]>;
  };
  testCaseParameter: {
    findMany(args: unknown): Promise<{ testCaseId: number; name: string }[]>;
  };
}

const FIELDS = ["step", "expectedResult"] as const;

type Row = Record<string, unknown>;

/** Text with an `@` in it. A serialized document says itself what is a reference. */
const isTextWithReference = (value: unknown): value is string =>
  typeof value === "string" &&
  value.includes("@") &&
  !/^\s*\{\s*"type"\s*:/.test(value);

const caseIdOf = (row: Row): number | undefined => {
  const id =
    row.testCaseId ??
    (row.testCase as { connect?: { id?: unknown } } | undefined)?.connect?.id;
  return typeof id === "number" ? id : undefined;
};

/**
 * Rewrites, in place, step text that names parameters of its test case into a
 * document that refers to them. API clients and AI models read a reference as
 * `@name` and write it back as that text.
 */
export async function linkStepReferencesOnWrite(
  args: unknown,
  reader: StepReferenceReader
): Promise<void> {
  const payload = (args ?? {}) as {
    where?: unknown;
    data?: unknown;
    create?: unknown;
    update?: unknown;
  };
  const rows = [payload.data, payload.create, payload.update]
    .flat()
    .filter(
      (row): row is Row =>
        !!row &&
        typeof row === "object" &&
        FIELDS.some((field) => isTextWithReference((row as Row)[field]))
    );
  if (rows.length === 0) return;

  let fallback: number | undefined;
  if (rows.some((row) => caseIdOf(row) === undefined) && payload.where) {
    const targets = await reader.steps.findMany({
      where: payload.where,
      select: { testCaseId: true },
      distinct: ["testCaseId"],
      take: 2,
    });
    // An update across cases has no one set of parameters to go by.
    if (targets.length === 1) fallback = targets[0].testCaseId;
  }
  const caseIds = new Set(
    rows.flatMap((row) => caseIdOf(row) ?? fallback ?? [])
  );
  if (caseIds.size === 0) return;
  const parameters = await reader.testCaseParameter.findMany({
    where: { testCaseId: { in: [...caseIds] }, isDeleted: false },
    select: { testCaseId: true, name: true },
  });
  if (parameters.length === 0) return;

  for (const row of rows) {
    const caseId = caseIdOf(row) ?? fallback;
    const names = parameters
      .filter((parameter) => parameter.testCaseId === caseId)
      .map((parameter) => parameter.name);
    for (const field of FIELDS) {
      const value = row[field];
      if (names.length > 0 && isTextWithReference(value)) {
        row[field] = linkParameterReferences(ensureTipTapJSON(value), names);
      }
    }
  }
}
