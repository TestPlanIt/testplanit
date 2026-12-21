import { JsonNull } from "@zenstackhq/orm";
import { Decimal } from "decimal.js";
import SuperJSON from "superjson";

/**
 * The model API handler (`@zenstackhq/server` RPC) decodes a request's args
 * with SuperJSON, using the `meta.serialization` the args carry, and drops
 * `meta`. The route decodes them the same way before its checks read them,
 * and sends the handler exactly what was checked, encoded again.
 *
 * The handler registers its serializers (Decimal, the JSON null values,
 * Buffer) on the SuperJSON it loads, and this module must use that same one:
 * with another copy those values would be read and sent on as plain objects.
 * Page rendering registers a Decimal serializer on it too, which replaces the
 * handler's, so both must build their Decimals from one copy of decimal.js.
 */

type Args = Record<string, unknown>;

let sharesHandlerSerializers = false;

function assertHandlerSerializers(): void {
  if (sharesHandlerSerializers) return;
  const { meta } = SuperJSON.serialize({ value: JsonNull });
  if (!JSON.stringify(meta?.values ?? null).includes('["custom","JsonNull"]')) {
    throw new Error(
      "The model API handler's SuperJSON serializers are not registered"
    );
  }
  const { value } = SuperJSON.deserialize<{ value: unknown }>({
    json: { value: "1" },
    meta: { values: { value: [["custom", "Decimal"]] } },
  });
  if (!(value instanceof Decimal)) {
    throw new Error(
      "The model API handler reads Decimals with another copy of decimal.js"
    );
  }
  sharesHandlerSerializers = true;
}

/** Throws where the handler's own decoding fails. */
export function decodeModelApiArgs(args: unknown): Args {
  assertHandlerSerializers();
  const { meta, ...rest } = (args ?? {}) as Args;
  const serialization = (meta as { serialization?: unknown } | undefined)
    ?.serialization;
  if (!serialization) return rest;
  return SuperJSON.deserialize({
    json: rest as never,
    meta: serialization as never,
  });
}

export function encodeModelApiArgs(args: Args): Args {
  assertHandlerSerializers();
  const { json, meta } = SuperJSON.serialize(args);
  return meta
    ? { ...(json as Args), meta: { serialization: meta } }
    : (json as Args);
}

function isRecord(value: unknown): value is Args {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The operations of a `$transaction/sequential` body, each decoded. */
export function decodeModelApiTransaction(body: unknown): unknown {
  if (!Array.isArray(body)) return body;
  return body.map((item) =>
    isRecord(item) && isRecord(item.args)
      ? { ...item, args: decodeModelApiArgs(item.args) }
      : item
  );
}

export function encodeModelApiTransaction(body: unknown): unknown {
  if (!Array.isArray(body)) return body;
  return body.map((item) =>
    isRecord(item) && isRecord(item.args)
      ? { ...item, args: encodeModelApiArgs(item.args) }
      : item
  );
}

/** The args of a `?q=` query (`delete`), read as the handler reads them. */
export function decodeModelApiQuery(q: string, meta: string | null): Args {
  let args: unknown = JSON.parse(q);
  if (meta) {
    const parsedMeta = JSON.parse(meta) as { serialization?: unknown };
    if (parsedMeta.serialization) {
      args = SuperJSON.deserialize({
        json: args as never,
        meta: parsedMeta.serialization as never,
      });
    }
  }
  return decodeModelApiArgs(args);
}

/**
 * A copy of decoded args whose plain objects and arrays can be changed
 * without touching the original. Dates, Decimals, BigInts and the other
 * values SuperJSON restores are kept as they are.
 */
export function cloneModelApiArgs<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => cloneModelApiArgs(item)) as T;
  }
  if (value !== null && typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, cloneModelApiArgs(item)])
    ) as T;
  }
  return value;
}
