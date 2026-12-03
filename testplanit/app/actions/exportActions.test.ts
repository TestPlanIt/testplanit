import { JsonNull } from "@zenstackhq/orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock dependencies
const mockFindMany = vi.fn();

vi.mock("~/lib/db", () => ({
  baseDb: {
    repositoryCases: {
      findMany: (...args: any[]) => mockFindMany(...args),
    },
  },
}));

// The caller's where runs on the policy client.
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: async () => ({
    repositoryCases: {
      findMany: (...args: any[]) => mockFindMany(...args),
    },
  }),
}));

const mockGetServerAuthSession = vi.fn();
vi.mock("~/server/auth", () => ({
  getServerAuthSession: () => mockGetServerAuthSession(),
}));

const mockUserHasProjectAccess = vi.fn();
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: (...args: any[]) => mockUserHasProjectAccess(...args),
}));

import { fetchAllCasesForExport } from "./exportActions";

describe("exportActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerAuthSession.mockResolvedValue({
      user: { id: "user-123" },
    });
    mockUserHasProjectAccess.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("fetchAllCasesForExport", () => {
    const baseArgs = {
      orderBy: { name: "asc" as const },
      where: { projectId: 1, isDeleted: false },
      projectId: 1,
    };

    describe("authentication", () => {
      it("should return error when not authenticated", async () => {
        mockGetServerAuthSession.mockResolvedValue(null);

        const result = await fetchAllCasesForExport(baseArgs);

        expect(result).toEqual({
          success: false,
          error: "User not authenticated",
          data: [],
        });
      });

      it("should return error when user has no id", async () => {
        mockGetServerAuthSession.mockResolvedValue({ user: {} });

        const result = await fetchAllCasesForExport(baseArgs);

        expect(result).toEqual({
          success: false,
          error: "User not authenticated",
          data: [],
        });
      });
    });

    describe("project access", () => {
      it("refuses a caller who cannot open the project and reads nothing", async () => {
        mockUserHasProjectAccess.mockResolvedValue(false);

        const result = await fetchAllCasesForExport(baseArgs);

        expect(result).toEqual({
          success: false,
          error: "Project not found",
          data: [],
        });
        expect(mockUserHasProjectAccess).toHaveBeenCalledWith(
          { id: "user-123" },
          1
        );
        expect(mockFindMany).not.toHaveBeenCalled();
      });

      it("refuses a filtered export without a project", async () => {
        const result = await fetchAllCasesForExport({
          ...baseArgs,
          projectId: undefined,
        });

        expect(result).toEqual({
          success: false,
          error: "projectId is required",
          data: [],
        });
        expect(mockFindMany).not.toHaveBeenCalled();
      });

      it("pins a where naming another project to the checked project", async () => {
        mockFindMany.mockResolvedValue([]);

        await fetchAllCasesForExport({
          ...baseArgs,
          where: { projectId: 99 },
          scope: "allFiltered",
          searchCaseIds: [5, 6],
        });

        expect(mockUserHasProjectAccess).toHaveBeenCalledWith(
          { id: "user-123" },
          1
        );
        expect(mockFindMany.mock.calls.at(-1)![0].where).toEqual({
          AND: [{ projectId: 99 }, { projectId: 1 }, { id: { in: [5, 6] } }],
        });
      });
    });

    describe("allFiltered scope", () => {
      it("should use provided where clause for filtered scope", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Test Case 1",
            linksFrom: [],
            linksTo: [],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport({
          ...baseArgs,
          scope: "allFiltered",
        });

        expect(result.success).toBe(true);
        expect(mockFindMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { AND: [baseArgs.where, { projectId: 1 }] },
          })
        );
      });

      it("rebuilds the Json-null sentinels the where arrives with", async () => {
        mockFindMany.mockResolvedValue([]);

        // React Flight cannot encode ZenStack's JsonNull instance, so the
        // client serializes it to this plain form. Left unrevived it reached
        // the ORM as an opaque temporary reference and the whole query was
        // rejected — every export with a custom-field filter came back empty.
        await fetchAllCasesForExport({
          ...baseArgs,
          scope: "allFiltered",
          where: {
            AND: [
              { projectId: 1 },
              {
                caseFieldValues: {
                  some: {
                    fieldId: 7,
                    AND: [{ value: { not: { __brand: "JsonNull" } } }],
                  },
                },
              },
            ],
          } as any,
        });

        const passedWhere = mockFindMany.mock.calls.at(-1)![0].where;
        expect(
          passedWhere.AND[0].AND[1].caseFieldValues.some.AND[0].value.not
        ).toBe(JsonNull);
      });

      it("should use provided where clause when scope is undefined", async () => {
        mockFindMany.mockResolvedValue([]);

        await fetchAllCasesForExport(baseArgs);

        expect(mockFindMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { AND: [baseArgs.where, { projectId: 1 }] },
          })
        );
      });
    });

    describe("allProject scope", () => {
      it("should return error when projectId is not provided for allProject scope", async () => {
        const consoleSpy = vi
          .spyOn(console, "error")
          .mockImplementation(() => {});

        const result = await fetchAllCasesForExport({
          ...baseArgs,
          scope: "allProject",
          projectId: undefined,
        });

        expect(result).toEqual({
          success: false,
          error: "projectId is required",
          data: [],
        });

        consoleSpy.mockRestore();
      });

      it("should override where clause for allProject scope", async () => {
        mockFindMany.mockResolvedValue([]);

        await fetchAllCasesForExport({
          ...baseArgs,
          scope: "allProject",
          projectId: 42,
        });

        expect(mockFindMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              projectId: 42,
              isDeleted: false,
              isArchived: false,
            },
          })
        );
      });
    });

    describe("successful queries", () => {
      it("should return cases with linkedCases field", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Test Case 1",
            linksFrom: [
              {
                isDeleted: false,
                caseB: { name: "Linked Case A", isDeleted: false },
              },
            ],
            linksTo: [
              {
                isDeleted: false,
                caseA: { name: "Linked Case B", isDeleted: false },
              },
            ],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport(baseArgs);

        expect(result.success).toBe(true);
        expect((result.data[0] as any).linkedCases).toBe(
          "Linked Case A, Linked Case B"
        );
      });

      it("should filter out deleted links", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Test Case 1",
            linksFrom: [
              {
                isDeleted: true,
                caseB: { name: "Deleted Link", isDeleted: false },
              },
              {
                isDeleted: false,
                caseB: { name: "Active Link", isDeleted: false },
              },
            ],
            linksTo: [],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport(baseArgs);

        expect((result.data[0] as any).linkedCases).toBe("Active Link");
      });

      it("should filter out links to deleted cases", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Test Case 1",
            linksFrom: [
              {
                isDeleted: false,
                caseB: { name: "Deleted Case", isDeleted: true },
              },
            ],
            linksTo: [
              {
                isDeleted: false,
                caseA: { name: "Active Case", isDeleted: false },
              },
            ],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport(baseArgs);

        expect((result.data[0] as any).linkedCases).toBe("Active Case");
      });

      it("should deduplicate linked case names", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Test Case 1",
            linksFrom: [
              {
                isDeleted: false,
                caseB: { name: "Same Name", isDeleted: false },
              },
            ],
            linksTo: [
              {
                isDeleted: false,
                caseA: { name: "Same Name", isDeleted: false },
              },
            ],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport(baseArgs);

        expect((result.data[0] as any).linkedCases).toBe("Same Name");
      });

      it("should return empty linkedCases for cases with no links", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Test Case 1",
            linksFrom: [],
            linksTo: [],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport(baseArgs);

        expect((result.data[0] as any).linkedCases).toBe("");
      });

      it("should handle null linksFrom/linksTo", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Test Case 1",
            linksFrom: null,
            linksTo: null,
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport(baseArgs);

        expect((result.data[0] as any).linkedCases).toBe("");
      });

      it("should use provided orderBy", async () => {
        mockFindMany.mockResolvedValue([]);

        await fetchAllCasesForExport({
          orderBy: { createdAt: "desc" },
          where: { projectId: 1 },
          projectId: 1,
        });

        expect(mockFindMany).toHaveBeenCalledWith(
          expect.objectContaining({
            orderBy: { createdAt: "desc" },
          })
        );
      });
    });

    describe("postFetchFilters", () => {
      const textFilter = {
        fieldId: 10,
        type: "text" as const,
        operator: "contains",
        value1: "hello",
      };

      it("should apply text filters to the exported row set", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Matching",
            caseFieldValues: [{ fieldId: 10, value: "hello world" }],
            linksFrom: [],
            linksTo: [],
          },
          {
            id: 2,
            name: "Not matching",
            caseFieldValues: [{ fieldId: 10, value: "goodbye" }],
            linksFrom: [],
            linksTo: [],
          },
          {
            id: 3,
            name: "No value",
            caseFieldValues: [],
            linksFrom: [],
            linksTo: [],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport({
          ...baseArgs,
          scope: "allFiltered",
          postFetchFilters: [textFilter],
        });

        expect(result.success).toBe(true);
        expect(result.data.map((c: any) => c.id)).toEqual([1]);
      });

      it("should apply steps filters against pre-expansion step rows", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Two steps",
            steps: [
              { id: 1, sharedStepGroupId: null },
              { id: 2, sharedStepGroupId: null },
            ],
            linksFrom: [],
            linksTo: [],
          },
          {
            id: 2,
            name: "One step",
            steps: [{ id: 3, sharedStepGroupId: null }],
            linksFrom: [],
            linksTo: [],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport({
          ...baseArgs,
          scope: "allFiltered",
          postFetchFilters: [
            { fieldId: 30, type: "steps", operator: "gte", value1: 2 },
          ],
        });

        expect(result.data.map((c: any) => c.id)).toEqual([1]);
      });

      it("should not let orphaned field values satisfy a filter", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Orphaned value",
            template: { caseFields: [{ caseField: { id: 99 } }] },
            caseFieldValues: [{ fieldId: 10, value: "hello world" }],
            linksFrom: [],
            linksTo: [],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport({
          ...baseArgs,
          scope: "allFiltered",
          postFetchFilters: [textFilter],
        });

        expect(result.data).toEqual([]);
      });

      it("should keep exported row content unfiltered (only the row set shrinks)", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Matching",
            template: { caseFields: [{ caseField: { id: 10 } }] },
            caseFieldValues: [
              { fieldId: 10, value: "hello world" },
              { fieldId: 99, value: "orphaned but exported" },
            ],
            linksFrom: [],
            linksTo: [],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport({
          ...baseArgs,
          scope: "allFiltered",
          postFetchFilters: [textFilter],
        });

        expect((result.data[0] as any).caseFieldValues).toHaveLength(2);
      });

      it("should ignore filters for allProject scope", async () => {
        const mockCases = [
          {
            id: 1,
            name: "Not matching",
            caseFieldValues: [{ fieldId: 10, value: "goodbye" }],
            linksFrom: [],
            linksTo: [],
          },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport({
          ...baseArgs,
          scope: "allProject",
          projectId: 42,
          postFetchFilters: [textFilter],
        });

        expect(result.data.map((c: any) => c.id)).toEqual([1]);
      });

      it("should export all rows when no filters are provided", async () => {
        const mockCases = [
          { id: 1, name: "A", linksFrom: [], linksTo: [] },
          { id: 2, name: "B", linksFrom: [], linksTo: [] },
        ];
        mockFindMany.mockResolvedValue(mockCases);

        const result = await fetchAllCasesForExport({
          ...baseArgs,
          scope: "allFiltered",
        });

        expect(result.data.map((c: any) => c.id)).toEqual([1, 2]);
      });
    });

    describe("error handling", () => {
      it("should return error on database failure", async () => {
        mockFindMany.mockRejectedValue(new Error("DB error"));
        const consoleSpy = vi
          .spyOn(console, "error")
          .mockImplementation(() => {});

        const result = await fetchAllCasesForExport(baseArgs);

        expect(result).toEqual({
          success: false,
          error: "Failed to fetch cases for export",
          data: [],
        });

        consoleSpy.mockRestore();
      });
    });

    describe("select clause", () => {
      it("should include required fields in select", async () => {
        mockFindMany.mockResolvedValue([]);

        await fetchAllCasesForExport(baseArgs);

        expect(mockFindMany).toHaveBeenCalledWith(
          expect.objectContaining({
            select: expect.objectContaining({
              id: true,
              name: true,
              projectId: true,
              source: true,
              steps: expect.any(Object),
              caseTags: expect.any(Object),
              caseIssues: expect.any(Object),
              attachments: expect.any(Object),
              template: expect.any(Object),
              state: expect.any(Object),
              linksFrom: expect.any(Object),
              linksTo: expect.any(Object),
            }),
          })
        );
      });
    });
  });
});
