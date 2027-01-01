// A write through the base client returns the whole row, whatever the caller
// selected. This plugin takes the @omit fields the caller did not ask for out
// of that row. It has to be the base client's last plugin: the ones before it
// still get the whole row.
import { definePlugin } from "@zenstackhq/orm";
import { schema } from "~/zenstack/schema";

const ROW_RETURNING_WRITES = new Set([
  "create",
  "update",
  "upsert",
  "delete",
  "createManyAndReturn",
  "updateManyAndReturn",
]);

const MODELS = schema.models as unknown as Record<
  string,
  { fields: Record<string, { omit?: boolean }> }
>;

const OMITTED_FIELDS = new Map<string, string[]>();
for (const [model, definition] of Object.entries(MODELS)) {
  const omitted = Object.entries(definition.fields)
    .filter(([, field]) => field.omit === true)
    .map(([name]) => name);
  if (omitted.length > 0) OMITTED_FIELDS.set(model, omitted);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  Object.getPrototypeOf(value) === Object.prototype;

/** The @omit fields of `model` that `args` does not ask for. */
function fieldsNotAskedFor(model: string, args: unknown): string[] {
  const omitted = OMITTED_FIELDS.get(model);
  if (!omitted) return [];
  const select =
    isPlainObject(args) && isPlainObject(args.select) ? args.select : null;
  const omit =
    isPlainObject(args) && isPlainObject(args.omit) ? args.omit : null;
  return omitted.filter((field) =>
    select ? !select[field] : omit?.[field] !== false
  );
}

/** The result of a write without the @omit fields its caller did not ask for. */
export function withoutOmittedFields<T>(
  model: string,
  operation: string,
  args: unknown,
  result: T
): T {
  if (!ROW_RETURNING_WRITES.has(operation)) return result;
  const fields = fieldsNotAskedFor(model, args);
  if (fields.length === 0) return result;

  const clean = (row: unknown): unknown => {
    if (!isPlainObject(row) || !fields.some((field) => field in row)) {
      return row;
    }
    const copy = { ...row };
    for (const field of fields) delete copy[field];
    return copy;
  };
  return (Array.isArray(result) ? result.map(clean) : clean(result)) as T;
}

export const writeResultOmitPlugin = definePlugin(schema, {
  id: "testplanit-write-result-omit",
  onQuery: async ({ model, operation, args, proceed }) =>
    withoutOmittedFields(model, operation, args, await proceed(args)),
});
