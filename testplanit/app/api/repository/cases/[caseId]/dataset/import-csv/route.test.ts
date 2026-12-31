import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/lib/auth/utils", () => ({ getEnhancedDb: vi.fn() }));
vi.mock("~/lib/db", () => ({
  baseDb: {
    dataSetRow: { findMany: vi.fn() },
    dataSetVersion: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedEnhancedTransaction: vi.fn(),
}));
vi.mock("~/lib/services/auditLog", () => ({ captureAuditEvent: vi.fn() }));
vi.mock("~/lib/services/parameterMaintenance", () => ({
  updateHasParameters: vi.fn(),
}));
vi.mock("~/lib/services/projectPermissions", () => ({
  userCanAddEditArea: vi.fn(),
}));
vi.mock("~/lib/services/sensitiveValuesAccess", () => ({
  userCanReadSensitiveInProject: vi.fn(),
}));
vi.mock("~/lib/services/sensitiveColumns", () => ({
  sensitiveColumnsByDataSet: vi.fn(),
}));

import { getServerSession } from "next-auth";
import { auditedEnhancedTransaction } from "~/lib/audit/auditedTransaction";
import { getEnhancedDb } from "~/lib/auth/utils";
import { baseDb } from "~/lib/db";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import { sensitiveColumnsByDataSet } from "~/lib/services/sensitiveColumns";
import { userCanReadSensitiveInProject } from "~/lib/services/sensitiveValuesAccess";
import { POST } from "./route";

const post = (body: unknown) =>
  POST(
    new NextRequest(
      "http://localhost/api/repository/cases/5/dataset/import-csv",
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    ),
    { params: Promise.resolve({ caseId: "5" }) }
  );

const parameters = [
  {
    name: "account",
    type: "SELECT",
    required: true,
    allowedValuesJson: null,
    lookupDataSetId: 9,
  },
  {
    name: "region",
    type: "SELECT",
    required: true,
    allowedValuesJson: ["emea", "apac"],
    lookupDataSetId: null,
  },
];

describe("POST /api/repository/cases/[caseId]/dataset/import-csv", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "user-1" },
    } as never);
    vi.mocked(getEnhancedDb).mockResolvedValue({
      repositoryCases: {
        findFirst: vi
          .fn()
          .mockResolvedValue({ id: 5, projectId: 1, name: "Case" }),
      },
      testCaseParameter: { findMany: vi.fn().mockResolvedValue(parameters) },
      dataSet: { findFirst: vi.fn().mockResolvedValue({ id: 9 }) },
    } as never);
    vi.mocked(baseDb.dataSetRow.findMany).mockResolvedValue([
      { valuesJson: { account: "svc-secret-1" } },
      { valuesJson: { account: "svc-secret-2" } },
    ] as never);
    vi.mocked(userCanAddEditArea).mockResolvedValue(true);
    vi.mocked(userCanReadSensitiveInProject).mockResolvedValue(false);
    vi.mocked(sensitiveColumnsByDataSet).mockResolvedValue(
      new Map([[9, new Set<string>()]])
    );
    vi.mocked(auditedEnhancedTransaction).mockResolvedValue({
      datasetId: 3,
      created: 1,
    } as never);
  });

  it("answers nothing about the rows to a caller who cannot edit datasets", async () => {
    vi.mocked(userCanAddEditArea).mockResolvedValue(false);

    const response = await post({
      mode: "append",
      mapping: { Account: "account", Region: "region" },
      rows: [{ Account: "guess", Region: "emea" }],
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "You do not have permission to edit this dataset.",
      code: "FORBIDDEN",
    });
    expect(userCanAddEditArea).toHaveBeenCalledWith("user-1", 1, "Datasets");
    expect(baseDb.dataSetRow.findMany).not.toHaveBeenCalled();
    expect(auditedEnhancedTransaction).not.toHaveBeenCalled();
  });

  describe("with a lookup column that is sensitive", () => {
    const guess = {
      mode: "append",
      mapping: { Account: "account", Region: "region" },
      rows: [{ Account: "guess", Region: "emea" }],
    };

    beforeEach(() => {
      vi.mocked(sensitiveColumnsByDataSet).mockResolvedValue(
        new Map([[9, new Set(["account"])]])
      );
    });

    it("does not say whether a cell is one of its values to a caller who is not shown them", async () => {
      const response = await post(guess);

      expect(response.status).toBe(200);
      expect(userCanReadSensitiveInProject).toHaveBeenCalledWith({
        userId: "user-1",
        projectId: 1,
        area: "TestCaseRestrictedFields",
      });
      expect(auditedEnhancedTransaction).toHaveBeenCalledTimes(1);
    });

    it("still checks the cells of a caller who is shown them", async () => {
      vi.mocked(userCanReadSensitiveInProject).mockResolvedValue(true);

      const response = await post(guess);

      expect(response.status).toBe(400);
      expect((await response.json()).errors[0].issues[0].path).toEqual([
        "account",
      ]);
    });
  });

  it("reports a cell that is not a lookup value without listing the lookup's values", async () => {
    const response = await post({
      mode: "append",
      mapping: { Account: "account", Region: "region" },
      rows: [{ Account: "guess", Region: "emea" }],
    });

    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).not.toContain("svc-secret-1");
    expect(text).not.toContain("svc-secret-2");
    expect(JSON.parse(text).errors).toEqual([
      {
        rowIndex: 0,
        issues: [
          {
            code: "invalid_value",
            path: ["account"],
            message: "Not one of the lookup dataset's values",
          },
        ],
      },
    ]);
    expect(auditedEnhancedTransaction).not.toHaveBeenCalled();
  });

  it("still names the allowed values of a parameter that declares its own list", async () => {
    const response = await post({
      mode: "append",
      mapping: { Account: "account", Region: "region" },
      rows: [{ Account: "svc-secret-1", Region: "mars" }],
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0].issues[0].path).toEqual(["region"]);
    expect(JSON.stringify(body.errors[0].issues[0])).toContain("emea");
  });
});
