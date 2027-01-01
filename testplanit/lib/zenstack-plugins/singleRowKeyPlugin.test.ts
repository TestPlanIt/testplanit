import { ORMError, ORMErrorReason } from "@zenstackhq/orm";
import { describe, expect, it } from "vitest";

import {
  assertFilterValues,
  assertSingleRowKey,
  strayFilterValue,
} from "./singleRowKeyPlugin";

// Comment has a single-field key (`id`); UserProjectPermission a compound one
// (`userId_projectId`); User a second unique field (`email`).
const refused = (model: string, operation: string, args: unknown) => {
  try {
    assertSingleRowKey(model, operation, args);
  } catch (error) {
    expect(error).toBeInstanceOf(ORMError);
    expect((error as ORMError).reason).toBe(ORMErrorReason.INVALID_INPUT);
    return true;
  }
  return false;
};

describe("assertSingleRowKey", () => {
  const SINGLE_ROW = [
    "findUnique",
    "findUniqueOrThrow",
    "update",
    "delete",
    "upsert",
  ];

  it.each(SINGLE_ROW)("lets %s name a row by its id", (operation) => {
    expect(refused("Comment", operation, { where: { id: "c1" } })).toBe(false);
    expect(refused("Projects", operation, { where: { id: 7 } })).toBe(false);
  });

  it.each([
    ["a list of ids", { in: ["c1", "c2"] }],
    ["a range", { gte: "c1" }],
    ["a negation", { not: "c1" }],
    ["an equals wrapper", { equals: "c1" }],
    ["an empty object", {}],
    ["an array", ["c1", "c2"]],
  ])("refuses %s where the id goes", (_label, id) => {
    for (const operation of SINGLE_ROW) {
      expect(refused("Comment", operation, { where: { id } })).toBe(true);
    }
  });

  it("refuses a filter on another unique field", () => {
    expect(
      refused("User", "findUnique", {
        where: { email: { contains: "@example.test" } },
      })
    ).toBe(true);
    expect(
      refused("User", "findUnique", { where: { email: "a@example.test" } })
    ).toBe(false);
  });

  it("takes a compound key of plain values and refuses a filter inside it", () => {
    expect(
      refused("UserProjectPermission", "findUnique", {
        where: { userId_projectId: { userId: "u1", projectId: 3 } },
      })
    ).toBe(false);
    expect(
      refused("UserProjectPermission", "findUnique", {
        where: {
          userId_projectId: { userId: "u1", projectId: { in: [3, 4] } },
        },
      })
    ).toBe(true);
    expect(
      refused("UserProjectPermission", "delete", {
        where: { userId_projectId: { userId: { not: "" }, projectId: 3 } },
      })
    ).toBe(true);
  });

  it("leaves ordinary filters next to the key alone", () => {
    expect(
      refused("ReviewRequest", "update", {
        where: { id: "r1", status: { in: ["PENDING"] } },
        data: { status: "CANCELLED" },
      })
    ).toBe(false);
  });

  it("takes null, and leaves a missing key to the ORM", () => {
    expect(refused("Comment", "findUnique", { where: { id: undefined } })).toBe(
      false
    );
    expect(refused("Comment", "findUnique", { where: { id: null } })).toBe(
      false
    );
  });

  it.each([
    ["a Date", new Date(0)],
    ["a Map", new Map()],
    ["a Set", new Set(["c1"])],
    ["a typed array", new Uint8Array(2)],
    ["a class instance", new (class Id {})()],
  ])(
    "refuses %s where the id goes: the ORM would match every row",
    (_label, id) => {
      for (const operation of SINGLE_ROW) {
        expect(refused("Comment", operation, { where: { id } })).toBe(true);
        expect(refused("Projects", operation, { where: { id } })).toBe(true);
      }
      expect(
        refused("UserProjectPermission", "delete", {
          where: { userId_projectId: { userId: id, projectId: 3 } },
        })
      ).toBe(true);
    }
  );

  it("takes plain values of every key type", () => {
    expect(refused("Comment", "update", { where: { id: "c1" } })).toBe(false);
    expect(refused("Projects", "update", { where: { id: 7 } })).toBe(false);
    expect(refused("Projects", "update", { where: { id: BigInt(7) } })).toBe(
      false
    );
  });

  it.each(["findMany", "findFirst", "updateMany", "deleteMany", "count"])(
    "does not look at %s, which takes a filter by design",
    (operation) => {
      expect(
        refused("Comment", operation, { where: { id: { in: ["c1", "c2"] } } })
      ).toBe(false);
    }
  );

  it("ignores a model or a where it does not know", () => {
    expect(refused("NoSuchModel", "update", { where: { id: {} } })).toBe(false);
    expect(refused("Comment", "update", undefined)).toBe(false);
    expect(refused("Comment", "update", { where: "c1" })).toBe(false);
  });
});

describe("assertFilterValues", () => {
  const refusedFilter = (model: string, operation: string, args: unknown) => {
    try {
      assertFilterValues(model, operation, args);
    } catch (error) {
      expect(error).toBeInstanceOf(ORMError);
      expect((error as ORMError).reason).toBe(ORMErrorReason.INVALID_INPUT);
      return true;
    }
    return false;
  };
  const OPERATIONS = [
    "findFirst",
    "findMany",
    "count",
    "updateMany",
    "deleteMany",
    "update",
    "delete",
  ];

  it.each([
    ["a Date on a text field", { name: new Date(0) }],
    ["a Map on a text field", { email: new Map() }],
    ["a Set on a number field", { roleId: new Set([1]) }],
    ["a Date as the id", { id: new Date(0) }],
    ["a Set where a relation filter goes", { role: new Set() }],
    ["a Map inside an operator", { name: { contains: new Map() } }],
    ["a Date in a list of ids", { id: { in: ["u1", new Date(0)] } }],
    ["one inside AND", { AND: [{ isActive: true }, { name: new Date(0) }] }],
    ["one inside OR", { OR: [{ name: "a" }, { email: new Set() }] }],
    ["one inside NOT", { NOT: { name: new Map() } }],
    ["one inside a relation filter", { role: { is: { name: new Date(0) } } }],
    [
      "one inside a list relation filter",
      { groups: { some: { group: { name: new Map() } } } },
    ],
  ])("refuses %s in every operation", (_label, where) => {
    for (const operation of OPERATIONS) {
      expect(refusedFilter("User", operation, { where }), operation).toBe(true);
    }
  });

  it("refuses a where that is itself such an object", () => {
    expect(refusedFilter("User", "findMany", { where: new Map() })).toBe(true);
  });

  it("takes the values and filters queries are written with", () => {
    for (const where of [
      undefined,
      {},
      { id: "u1", isActive: true, roleId: 3 },
      { name: { contains: "a", mode: "insensitive" } },
      { id: { in: ["u1", "u2"] }, NOT: { email: { endsWith: "@x.test" } } },
      { createdAt: new Date(0) },
      { createdAt: { gte: new Date(0), lt: new Date(1) } },
      { OR: [{ lockedUntil: null }, { lockedUntil: { lt: new Date() } }] },
      { role: { is: { name: "tester" } } },
      { groups: { some: { group: { isDeleted: false } } } },
      { role: null },
      Object.assign(Object.create(null), { name: "a" }),
    ]) {
      expect(refusedFilter("User", "findMany", { where })).toBe(false);
    }
  });

  it("leaves JSON fields alone, whose filters hold arbitrary values", () => {
    expect(
      refusedFilter("ShareLink", "findMany", {
        where: { entityConfig: { path: ["a"], equals: new Date(0) } },
      })
    ).toBe(false);
  });

  it("names where the object sits", () => {
    expect(
      strayFilterValue("User", { role: { is: { name: new Map() } } })
    ).toBe("role.name");
    expect(
      strayFilterValue("UserProjectPermission", {
        userId_projectId: { userId: new Date(0), projectId: 3 },
      })
    ).toBe("userId_projectId.userId");
    expect(strayFilterValue("User", { name: "a" })).toBeNull();
  });

  it("ignores a model it does not know and arguments without a where", () => {
    expect(refusedFilter("NoSuchModel", "findMany", { where: new Map() })).toBe(
      true
    );
    expect(
      refusedFilter("NoSuchModel", "findMany", { where: { a: new Map() } })
    ).toBe(false);
    expect(refusedFilter("User", "create", { data: { name: "a" } })).toBe(
      false
    );
    expect(refusedFilter("User", "findMany", undefined)).toBe(false);
  });
});
