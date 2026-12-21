import { createRequire } from "node:module";
import { JsonNull } from "@zenstackhq/orm";
import { RPCApiHandler } from "@zenstackhq/server/api";
import { Decimal } from "decimal.js";
import SuperJSON from "superjson";
import { describe, expect, it, vi } from "vitest";

import { schema } from "~/zenstack/schema";
import {
  cloneModelApiArgs,
  decodeModelApiArgs,
  decodeModelApiQuery,
  decodeModelApiTransaction,
  encodeModelApiArgs,
  encodeModelApiTransaction,
} from "./modelApiArgs";

const handler = new RPCApiHandler({ schema });

/** The args the handler would run for a request body. */
async function handlerReads(payload: unknown) {
  const { result, error } = await (
    handler as unknown as {
      processRequestPayload(
        args: unknown
      ): Promise<{ result: unknown; error?: string }>;
    }
  ).processRequestPayload(payload);
  if (error) throw new Error(error);
  return result;
}

const withMeta = (args: Record<string, unknown>) => {
  const { json, meta } = SuperJSON.serialize(args);
  return { ...(json as object), meta: { serialization: meta } };
};

describe("modelApiArgs", () => {
  it("uses the same SuperJSON as the model API handler", () => {
    const fromApp = createRequire(import.meta.url);
    const fromHandler = createRequire(
      fromApp.resolve("@zenstackhq/server/api")
    );
    expect(fromApp.resolve("superjson")).toBe(fromHandler.resolve("superjson"));
  });

  it.each([
    [
      "a field the serialization metadata adds",
      {
        data: { name: "x", issues: { connect: [{ id: 1 }] } },
        meta: {
          serialization: {
            referentialEqualities: { "data.issues": ["data.tags"] },
          },
        },
      },
    ],
    [
      "a field the serialization metadata blanks",
      {
        where: { id: 5 },
        data: { isDeleted: true },
        meta: { serialization: { values: { "where.id": ["undefined"] } } },
      },
    ],
    [
      "Dates, BigInts, Decimals and JSON null",
      withMeta({
        data: {
          executedAt: new Date("2026-01-02T03:04:05.000Z"),
          size: BigInt(12),
          cost: new Decimal("1.25"),
          notes: JsonNull,
        },
      }),
    ],
    ["args with no metadata", { where: { id: 1 }, data: { a: 1 }, meta: {} }],
  ])("reads %s as the handler does", async (_label, payload) => {
    const decoded = decodeModelApiArgs(payload);
    expect(decoded).toEqual(await handlerReads(payload));
    expect(await handlerReads(encodeModelApiArgs(decoded))).toEqual(decoded);
  });

  it("shows the checks what the metadata changed", () => {
    expect(
      decodeModelApiArgs({
        where: { id: 5 },
        meta: { serialization: { values: { "where.id": ["undefined"] } } },
      })
    ).toEqual({ where: { id: undefined } });

    const added = decodeModelApiArgs({
      data: { a: { delete: true } },
      meta: {
        serialization: { referentialEqualities: { "data.a": ["data.b"] } },
      },
    }) as { data: Record<string, unknown> };
    expect(added.data.b).toEqual({ delete: true });
  });

  it("throws where the handler refuses the metadata", async () => {
    const payload = {
      data: { a: 1 },
      meta: { serialization: { values: { "data.a": ["no-such-type"] } } },
    };
    await expect(handlerReads(payload)).rejects.toThrow();
    expect(() => decodeModelApiArgs(payload)).toThrow();
  });

  it("decodes and encodes each operation of a transaction", async () => {
    const body = [
      {
        model: "Issue",
        op: "update",
        args: {
          where: { id: 1 },
          data: { a: {} },
          meta: {
            serialization: { referentialEqualities: { "data.a": ["data.b"] } },
          },
        },
      },
      { model: "Tags", op: "findMany" },
    ];
    const decoded = decodeModelApiTransaction(body) as Array<{
      args?: Record<string, unknown>;
    }>;
    expect(decoded[0].args).toEqual({
      where: { id: 1 },
      data: { a: {}, b: {} },
    });
    expect(decoded[1]).toEqual({ model: "Tags", op: "findMany" });
    const encoded = encodeModelApiTransaction(decoded) as Array<{
      args?: unknown;
    }>;
    expect(await handlerReads(encoded[0].args)).toEqual(decoded[0].args);
  });

  it("reads a delete's q and meta parameters as the handler does", () => {
    const { json, meta } = SuperJSON.serialize({
      where: { createdAt: new Date(0) },
    });
    expect(
      decodeModelApiQuery(
        JSON.stringify(json),
        JSON.stringify({ serialization: meta })
      )
    ).toEqual({ where: { createdAt: new Date(0) } });
    expect(
      decodeModelApiQuery(
        JSON.stringify({
          where: { id: 3 },
          meta: { serialization: { values: { "where.id": ["undefined"] } } },
        }),
        null
      )
    ).toEqual({ where: { id: undefined } });
  });

  it("copies plain objects and arrays and keeps every other value", () => {
    const when = new Date(0);
    const cost = new Decimal("2.5");
    const original = {
      data: { when, cost, notes: JsonNull, list: [{ a: 1 }] },
    };
    const copy = cloneModelApiArgs(original);

    copy.data.list[0].a = 2;
    expect(original.data.list[0].a).toBe(1);
    expect(copy.data.when).toBe(when);
    expect(copy.data.cost).toBe(cost);
    expect(copy.data.notes).toBe(JsonNull);

    const hostile = cloneModelApiArgs(JSON.parse('{"__proto__": {"x": 1}}'));
    expect(Object.getPrototypeOf(hostile)).toBe(Object.prototype);
    expect(Object.hasOwn(hostile, "__proto__")).toBe(true);
  });

  it("refuses a Decimal serializer built on another copy of decimal.js", async () => {
    const registerDecimal = (DecimalClass: typeof Decimal) =>
      SuperJSON.registerCustom<Decimal, string>(
        {
          isApplicable: (value): value is Decimal => Decimal.isDecimal(value),
          serialize: (value) => value.toJSON(),
          deserialize: (value) => new DecimalClass(value),
        },
        "Decimal"
      );

    const { Decimal: OtherDecimal } = createRequire(import.meta.url)(
      "decimal.js"
    ) as { Decimal: typeof Decimal };
    expect(new OtherDecimal(1)).not.toBeInstanceOf(Decimal);

    registerDecimal(OtherDecimal);
    try {
      vi.resetModules();
      const loadedFresh = await import("./modelApiArgs");
      expect(() => loadedFresh.decodeModelApiArgs({ data: {} })).toThrow(
        "another copy of decimal.js"
      );
    } finally {
      registerDecimal(Decimal);
    }

    vi.resetModules();
    const loadedAgain = await import("./modelApiArgs");
    expect(loadedAgain.decodeModelApiArgs({ data: {} })).toEqual({ data: {} });
  });
});
