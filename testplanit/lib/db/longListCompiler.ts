// lib/db/longListCompiler.ts
//
// PostgreSQL refuses a statement with more than 65,535 bind parameters, and
// the query builder binds every value of an `in` list on its own, so a filter
// on 70,000 ids cannot be sent at all. Here a long list of plain values
// travels as ONE array parameter instead: `id in ($1, $2, …)` is written
// `id = any($1)`. Both forms select the same rows and plan the same way.
//
// The ORM writes `notIn` as `not (… in …)`, so the same rewrite covers it;
// a `not in` operator from the query builder becomes `<> all($1)`.

import {
  type BinaryOperationNode,
  type Dialect,
  type OperationNode,
  OperatorNode,
  PostgresQueryCompiler,
  PrimitiveValueListNode,
  ValueListNode,
  ValueNode,
} from "kysely";

/** A list up to this length keeps one parameter per value. */
export const MAX_SEPARATE_LIST_VALUES = 1000;

function listValues(node: OperationNode): readonly unknown[] | null {
  if (PrimitiveValueListNode.is(node)) return node.values;
  if (!ValueListNode.is(node)) return null;
  const values: unknown[] = [];
  for (const item of node.values) {
    if (!ValueNode.is(item) || item.immediate) return null;
    values.push(item.value);
  }
  return values;
}

// An array parameter takes its element type from the column it is compared
// with, so only values the database reads the same way on their own and
// inside an array are sent that way: all numbers, or all strings.
function isPlainList(values: readonly unknown[]): boolean {
  const kind = typeof values[0];
  if (kind === "number" || kind === "bigint") {
    return values.every(
      (value) =>
        typeof value === "bigint" ||
        (typeof value === "number" && Number.isFinite(value))
    );
  }
  return (
    kind === "string" && values.every((value) => typeof value === "string")
  );
}

export class LongListQueryCompiler extends PostgresQueryCompiler {
  protected override visitBinaryOperation(node: BinaryOperationNode): void {
    const operator = OperatorNode.is(node.operator)
      ? node.operator.operator
      : null;
    const values =
      operator === "in" || operator === "not in"
        ? listValues(node.rightOperand)
        : null;
    if (
      !values ||
      values.length <= MAX_SEPARATE_LIST_VALUES ||
      !isPlainList(values)
    ) {
      super.visitBinaryOperation(node);
      return;
    }
    this.visitNode(node.leftOperand);
    this.append(operator === "in" ? " = any(" : " <> all(");
    this.appendValue(values);
    this.append(")");
  }
}

/** The same dialect, writing long lists as array parameters. */
export function withLongListParameters(dialect: Dialect): Dialect {
  return {
    createDriver: () => dialect.createDriver(),
    createAdapter: () => dialect.createAdapter(),
    createIntrospector: (db) => dialect.createIntrospector(db),
    createQueryCompiler: () => new LongListQueryCompiler(),
  };
}
