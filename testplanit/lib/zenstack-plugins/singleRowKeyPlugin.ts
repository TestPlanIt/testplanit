// lib/zenstack-plugins/singleRowKeyPlugin.ts
//
// Two checks on the `where` of a query, made before the query is built. A
// server action receives whatever its caller sends, typed or not:
//
// - findUnique, update, delete and upsert name one row: their key takes one
//   plain value, never a filter (`{ id: { in: [...] } }`).
// - the `where` of a query takes no object that is neither a filter nor a
//   value of the field's type (a Date on a text field, a Map, a Set), in a
//   key or in any other condition.
//
// Not covered: a plain filter or a missing value in findFirst, findMany,
// updateMany and deleteMany, a `where` inside `include` or `select`, JSON
// fields, and nested writes. Code that takes input from a caller checks its
// type itself.
//
// Installed by lib/zenstackClientFactory.ts on every client the app builds.
import { definePlugin, ORMError, ORMErrorReason } from "@zenstackhq/orm";
import { schema } from "~/zenstack/schema";

const SINGLE_ROW_OPERATIONS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "update",
  "delete",
  "upsert",
]);

type FieldKey = { type: string };
type KeyMeta = FieldKey | Record<string, FieldKey>;

const MODELS = schema.models as unknown as Record<
  string,
  {
    fields: Record<string, FieldKey>;
    uniqueFields?: Record<string, KeyMeta>;
  }
>;

const LOGICAL_OPERATORS = new Set(["AND", "OR", "NOT"]);
const RELATION_FILTERS = ["some", "every", "none", "is", "isNot"];
const MAX_DEPTH = 24;

/** Objects that are a value of a scalar type. */
const SCALAR_OBJECTS: Record<string, (value: object) => boolean> = {
  DateTime: (value) => value instanceof Date,
  Bytes: (value) => value instanceof Uint8Array,
  Decimal: (value) =>
    typeof (value as { toFixed?: unknown }).toFixed === "function",
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** An object the ORM reads as no condition at all. */
const isStrayObject = (value: unknown, type: string): boolean =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !isPlainObject(value) &&
  !SCALAR_OBJECTS[type]?.(value);

const isOneValue = (value: unknown, type: string): boolean =>
  value === null ||
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "bigint" ||
  typeof value === "boolean" ||
  (typeof value === "object" &&
    !Array.isArray(value) &&
    !isPlainObject(value) &&
    !isStrayObject(value, type));

const isFieldKey = (meta: KeyMeta): meta is FieldKey =>
  typeof (meta as FieldKey).type === "string";

function invalidInput(model: string, message: string): ORMError {
  const error = new ORMError(ORMErrorReason.INVALID_INPUT, message);
  error.model = model;
  return error;
}

function scalarFilterHasStray(
  value: unknown,
  type: string,
  depth: number
): boolean {
  if (isStrayObject(value, type)) return true;
  if (depth > MAX_DEPTH) return false;
  if (Array.isArray(value)) {
    return value.some((item) => scalarFilterHasStray(item, type, depth + 1));
  }
  if (isPlainObject(value)) {
    return Object.values(value).some((item) =>
      scalarFilterHasStray(item, type, depth + 1)
    );
  }
  return false;
}

/**
 * Where in `where` the ORM would drop a value without saying so, as a path
 * for the error message, or null.
 */
export function strayFilterValue(
  model: string,
  where: unknown,
  depth = 0
): string | null {
  if (where === undefined || where === null) return null;
  if (!isPlainObject(where)) return typeof where === "object" ? "where" : null;
  const meta = MODELS[model];
  if (!meta || depth > MAX_DEPTH) return null;

  for (const [key, value] of Object.entries(where)) {
    if (LOGICAL_OPERATORS.has(key)) {
      for (const part of Array.isArray(value) ? value : [value]) {
        const found = strayFilterValue(model, part, depth + 1);
        if (found) return found;
      }
      continue;
    }

    const field = meta.fields[key];
    if (!field) {
      const compound = meta.uniqueFields?.[key];
      if (compound && !isFieldKey(compound) && isPlainObject(value)) {
        for (const [member, memberValue] of Object.entries(value)) {
          if (isStrayObject(memberValue, compound[member]?.type ?? "")) {
            return `${key}.${member}`;
          }
        }
      } else if (isStrayObject(value, "")) {
        return key;
      }
      continue;
    }
    if (field.type === "Json") continue;

    if (MODELS[field.type]) {
      if (isStrayObject(value, "")) return key;
      if (isPlainObject(value)) {
        const operators = RELATION_FILTERS.filter((name) => name in value);
        const parts =
          operators.length > 0 ? operators.map((name) => value[name]) : [value];
        for (const part of parts) {
          const found = strayFilterValue(field.type, part, depth + 1);
          if (found) return `${key}.${found}`;
        }
      }
      continue;
    }

    if (scalarFilterHasStray(value, field.type, depth + 1)) return key;
  }
  return null;
}

/**
 * Throws when `args.where` of any operation holds an object the ORM would
 * drop.
 */
export function assertFilterValues(
  model: string,
  operation: string,
  args: unknown
): void {
  if (!isPlainObject(args)) return;
  const stray = strayFilterValue(model, args.where);
  if (stray) {
    throw invalidInput(
      model,
      `Invalid ${operation} on ${model}: "${stray}" is not a value or a filter`
    );
  }
}

/**
 * Throws when `args.where` of a single-row operation gives one of the model's
 * keys anything but one plain value per key field.
 */
export function assertSingleRowKey(
  model: string,
  operation: string,
  args: unknown
): void {
  if (!SINGLE_ROW_OPERATIONS.has(operation) || !isPlainObject(args)) return;
  const where = args.where;
  if (!isPlainObject(where)) return;

  for (const [key, meta] of Object.entries(MODELS[model]?.uniqueFields ?? {})) {
    const value = where[key];
    if (value === undefined) continue;
    const oneValue = isFieldKey(meta)
      ? isOneValue(value, meta.type)
      : isPlainObject(value) &&
        Object.entries(value).every(
          ([member, memberValue]) =>
            memberValue === undefined ||
            isOneValue(memberValue, meta[member]?.type ?? "")
        );
    if (!oneValue) {
      throw invalidInput(
        model,
        `Invalid ${operation} on ${model}: "${key}" takes one value`
      );
    }
  }
}

export const singleRowKeyPlugin = definePlugin(schema, {
  id: "testplanit-single-row-key",
  onQuery: async ({ model, operation, args, proceed }) => {
    assertSingleRowKey(model, operation, args);
    assertFilterValues(model, operation, args);
    return proceed(args);
  },
});
