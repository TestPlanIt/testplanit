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

import { getServerSession } from "next-auth";
import { auditedEnhancedTransaction } from "~/lib/audit/auditedTransaction";
import { getEnhancedDb } from "~/lib/auth/utils";
import { baseDb } from "~/lib/db";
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
