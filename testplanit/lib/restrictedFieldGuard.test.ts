import { beforeEach, describe, expect, it, vi } from "vitest";

const permission = vi.hoisted(() => ({ allowed: false }));
vi.mock("~/lib/services/projectPermissions", () => ({
  userCanAddEditArea: vi.fn(async () => permission.allowed),
}));

import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import {
  assertRestrictedFieldWrite,
  assertRestrictedSessionResultFieldWrite,
  findRefusedRestrictedResultField,
  type RestrictedFieldReader,
  type SessionResultFieldReader,
} from "./restrictedFieldGuard";

const RESTRICTED = { id: 9, displayName: "Secret" };

function reader(
  stored: unknown,
  type = "Text String",
  restricted = true
): RestrictedFieldReader {
  return {
    caseFields: {
      findMany: vi.fn(async () =>
        restricted ? [{ ...RESTRICTED, type: { type } }] : []
      ),
    },
    caseFieldValues: {
      findFirst: vi.fn(async () => ({
        fieldId: RESTRICTED.id,
        testCaseId: 5,
        value: stored,
      })),
    },
    repositoryCases: {
      findUnique: vi.fn(async () => ({ projectId: 1 })),
    },
  } as unknown as RestrictedFieldReader;
}

const USER = { id: "u1", access: "USER" };

const update = (value: unknown, r: RestrictedFieldReader, actor = USER) =>
  assertRestrictedFieldWrite(
    "CaseFieldValues",
    "update",
    { where: { id: 3 }, data: { value } },
    actor,
    r
  );

describe("assertRestrictedFieldWrite", () => {
  beforeEach(() => {
    permission.allowed = false;
    vi.clearAllMocks();
  });

  it("refuses a change to a restricted field without permission", async () => {
    await expect(update("changed", reader("original"))).rejects.toThrow(
      "Custom field 'Secret' is restricted"
    );
  });

  it("allows the change with the restricted-fields permission", async () => {
    permission.allowed = true;
    await expect(
      update("changed", reader("original"))
    ).resolves.toBeUndefined();
    expect(userCanAddEditArea).toHaveBeenCalledWith(
      "u1",
      1,
      "TestCaseRestrictedFields",
      "USER"
    );
  });

  it("lets an unchanged value through, however it is serialized", async () => {
    const doc = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
    };
    // A document the editor re-serialized, a number sent as a string, the
    // same options in another order, and an empty value that stays empty.
    await update(JSON.stringify(doc), reader(doc, "Text Long"));
    await update("5", reader(5, "Integer"));
    await update([2, 1], reader([1, 2], "Multi-Select"));
    await update("", reader(null));
    expect(userCanAddEditArea).not.toHaveBeenCalled();
  });

  it("checks a new restricted value on create", async () => {
    await expect(
      assertRestrictedFieldWrite(
        "CaseFieldValues",
        "create",
        {
          data: {
            testCase: { connect: { id: 5 } },
            field: { connect: { id: 9 } },
            value: "x",
          },
        },
        USER,
        reader(undefined)
      )
    ).rejects.toThrow(/restricted/);
  });

  it("skips admins, server-side writes and unrestricted fields", async () => {
    await update("changed", reader("original"), { id: "a", access: "ADMIN" });
    await assertRestrictedFieldWrite(
      "CaseFieldValues",
      "update",
      { where: { id: 3 }, data: { value: "changed" } },
      undefined,
      reader("original")
    );
    await update("changed", reader("original", "Text String", false));
    expect(userCanAddEditArea).not.toHaveBeenCalled();
  });
});

/** A reader for result fields: field 9 is restricted, field 4 is not. */
function resultReader(
  options: {
    type?: string;
    defaultValue?: string | null;
    storedRows?: Array<{
      fieldId: number;
      value: unknown;
      sessionResultsId: number | null;
    }>;
  } = {}
): SessionResultFieldReader {
  return {
    resultFields: {
      findMany: vi.fn(async (args: { where: { id: { in: number[] } } }) =>
        args.where.id.in.includes(9)
          ? [
              {
                id: 9,
                displayName: "Severity",
                defaultValue: options.defaultValue ?? null,
                type: { type: options.type ?? "Text String" },
              },
            ]
          : []
      ),
    },
    resultFieldValues: {
      findMany: vi.fn(async () => options.storedRows ?? []),
    },
    sessionResults: {
      findFirst: vi.fn(async () => ({ id: 70, session: { projectId: 1 } })),
    },
    sessions: { findUnique: vi.fn(async () => ({ projectId: 1 })) },
  } as unknown as SessionResultFieldReader;
}

describe("findRefusedRestrictedResultField", () => {
  const find = (
    submitted: Array<{ fieldId: number; value?: unknown }>,
    options: Parameters<typeof resultReader>[0] = {},
    stored?: Map<number, unknown>,
    actor = USER
  ) =>
    findRefusedRestrictedResultField({
      reader: resultReader(options),
      actor,
      projectId: 1,
      area: "TestRunResultRestrictedFields",
      submitted,
      stored,
    });

  beforeEach(() => {
    permission.allowed = false;
    vi.mocked(userCanAddEditArea).mockClear();
  });

  it("names a restricted field given a value on a new result without permission", async () => {
    expect(await find([{ fieldId: 9, value: "High" }])).toBe("Severity");
    expect(userCanAddEditArea).toHaveBeenCalledWith(
      "u1",
      1,
      "TestRunResultRestrictedFields",
      "USER"
    );
  });

  it("lets the value through with the permission", async () => {
    permission.allowed = true;
    expect(await find([{ fieldId: 9, value: "High" }])).toBeNull();
  });

  it("lets what the form sends for an untouched field through without asking", async () => {
    // Nothing chosen, an unticked box, an empty list, or the field's default.
    expect(await find([{ fieldId: 9, value: "" }])).toBeNull();
    expect(await find([{ fieldId: 9, value: "false" }])).toBeNull();
    expect(await find([{ fieldId: 9, value: "[]" }])).toBeNull();
    expect(
      await find([{ fieldId: 9, value: "Medium" }], { defaultValue: "Medium" })
    ).toBeNull();
    // An unrestricted field is nobody's business here.
    expect(await find([{ fieldId: 4, value: "anything" }])).toBeNull();
    expect(userCanAddEditArea).not.toHaveBeenCalled();
  });

  it("on an edit compares with the stored value, not the default", async () => {
    // Unchanged, however it is serialized.
    expect(
      await find(
        [{ fieldId: 9, value: "[2,1]" }],
        { type: "Multi-Select" },
        new Map([[9, "[1,2]"]])
      )
    ).toBeNull();
    // Clearing a stored value is a change.
    expect(
      await find([{ fieldId: 9, value: "" }], {}, new Map([[9, "High"]]))
    ).toBe("Severity");
    // So is going back to the default.
    expect(
      await find(
        [{ fieldId: 9, value: "Medium" }],
        { defaultValue: "Medium" },
        new Map([[9, "High"]])
      )
    ).toBe("Severity");
  });

  it("skips system administrators", async () => {
    expect(
      await find([{ fieldId: 9, value: "High" }], {}, undefined, {
        id: "a1",
        access: "ADMIN",
      })
    ).toBeNull();
    expect(userCanAddEditArea).not.toHaveBeenCalled();
  });
});

describe("assertRestrictedSessionResultFieldWrite", () => {
  const guard = (
    model: string,
    operation: string,
    args: unknown,
    r: SessionResultFieldReader = resultReader(),
    actor: { id?: string; access?: string } | undefined = USER
  ) =>
    assertRestrictedSessionResultFieldWrite(model, operation, args, actor, r);

  beforeEach(() => {
    permission.allowed = false;
    vi.mocked(userCanAddEditArea).mockClear();
  });

  it("refuses a restricted value nested in a new session result", async () => {
    await expect(
      guard("SessionResults", "create", {
        data: {
          sessionId: 30,
          resultFieldValues: {
            create: [
              { fieldId: 4, value: "ok" },
              { fieldId: 9, value: "High" },
            ],
          },
        },
      })
    ).rejects.toThrow(/Result field 'Severity' is restricted/);
    expect(userCanAddEditArea).toHaveBeenCalledWith(
      "u1",
      1,
      "SessionsRestrictedFields",
      "USER"
    );
  });

  it("lets a new session result through when its restricted fields are left alone", async () => {
    await expect(
      guard("SessionResults", "create", {
        data: {
          session: { connect: { id: 30 } },
          resultFieldValues: {
            create: [
              { fieldId: 4, value: "ok" },
              { fieldId: 9, value: "" },
            ],
          },
        },
      })
    ).resolves.toBeUndefined();
    expect(userCanAddEditArea).not.toHaveBeenCalled();
  });

  it("refuses a new restricted value written on its own, and a changed stored one", async () => {
    await expect(
      guard("ResultFieldValues", "create", {
        data: { fieldId: 9, value: "High", sessionResultsId: 70 },
      })
    ).rejects.toThrow(/restricted/);

    await expect(
      guard(
        "ResultFieldValues",
        "update",
        { where: { id: 5 }, data: { value: "Low" } },
        resultReader({
          storedRows: [{ fieldId: 9, value: "High", sessionResultsId: 70 }],
        })
      )
    ).rejects.toThrow(/restricted/);
  });

  it("lets a stored restricted value be saved back unchanged", async () => {
    await expect(
      guard(
        "ResultFieldValues",
        "update",
        { where: { id: 5 }, data: { value: "High" } },
        resultReader({
          storedRows: [{ fieldId: 9, value: "High", sessionResultsId: 70 }],
        })
      )
    ).resolves.toBeUndefined();
  });

  it("checks field values changed through an update of the result", async () => {
    await expect(
      guard(
        "SessionResults",
        "update",
        {
          where: { id: 70 },
          data: {
            resultFieldValues: {
              update: [{ where: { id: 5 }, data: { value: "Low" } }],
            },
          },
        },
        resultReader({
          storedRows: [{ fieldId: 9, value: "High", sessionResultsId: 70 }],
        })
      )
    ).rejects.toThrow(/restricted/);
  });

  it("allows it all with the permission, and skips admins, server writes and run results", async () => {
    const restrictedCreate = {
      data: { fieldId: 9, value: "High", sessionResultsId: 70 },
    };
    permission.allowed = true;
    await expect(
      guard("ResultFieldValues", "create", restrictedCreate)
    ).resolves.toBeUndefined();

    permission.allowed = false;
    vi.mocked(userCanAddEditArea).mockClear();
    await guard(
      "ResultFieldValues",
      "create",
      restrictedCreate,
      resultReader(),
      {
        id: "a1",
        access: "ADMIN",
      }
    );
    // A server-side write carries no user.
    await guard(
      "ResultFieldValues",
      "create",
      restrictedCreate,
      resultReader(),
      {}
    );
    // A test run result's value is not written through this path.
    await guard("ResultFieldValues", "create", {
      data: { fieldId: 9, value: "High", testRunResultsId: 8 },
    });
    await guard("Sessions", "update", { where: { id: 1 }, data: {} });
    expect(userCanAddEditArea).not.toHaveBeenCalled();
  });
});
