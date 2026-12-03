import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationArea, ProjectAccessType } from "~/zenstack/models";

import type { EffectiveProjectAccess } from "~/lib/services/areaPermission";

const { mockResolve } = vi.hoisted(() => ({ mockResolve: vi.fn() }));

vi.mock("~/lib/services/areaPermission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/services/areaPermission")>()),
  resolveEffectiveProjectAccess: mockResolve,
}));

import { userCanAddEditArea, userCanAddEditAreas } from "./projectPermissions";

function role(
  grants: Partial<Record<ApplicationArea, boolean>>
): EffectiveProjectAccess["effectiveRole"] {
  return {
    id: 7,
    name: "Role",
    rolePermissions: Object.entries(grants).map(([area, canAddEdit]) => ({
      area: area as ApplicationArea,
      canAddEdit: Boolean(canAddEdit),
      canDelete: false,
      canClose: false,
    })),
  };
}

function resolution(
  overrides: Partial<EffectiveProjectAccess>
): EffectiveProjectAccess {
  return {
    isSystemAdmin: false,
    isSystemProjectAdmin: false,
    isProjectAdmin: false,
    accessDenied: false,
    effectiveRole: null,
    userAccessType: null,
    groupAccessType: null,
    projectDefaultAccessType: ProjectAccessType.GLOBAL_ROLE,
    resolved: true,
    ...overrides,
  };
}

const AREAS = [
  ApplicationArea.TestRunResults,
  ApplicationArea.AutomatedExecution,
] as const;

describe("userCanAddEditArea", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks the ladder the UI uses, for the given user and project", async () => {
    mockResolve.mockResolvedValue(resolution({ isSystemAdmin: true }));
    expect(
      await userCanAddEditArea("u1", 3, ApplicationArea.TestRuns, "USER")
    ).toBe(true);
    expect(mockResolve).toHaveBeenCalledWith("u1", 3);
  });

  it.each([
    ["a system admin", resolution({ isSystemAdmin: true })],
    [
      "a project admin with no role (creator, assigned Project Admin, Settings role)",
      resolution({ isProjectAdmin: true, accessDenied: true }),
    ],
    [
      "a user whose role grants the area",
      resolution({ effectiveRole: role({ TestRuns: true }) }),
    ],
  ])("allows %s", async (_label, r) => {
    mockResolve.mockResolvedValue(r);
    expect(
      await userCanAddEditArea("u1", 1, ApplicationArea.TestRuns, "USER")
    ).toBe(true);
  });

  it.each([
    [
      "a system Project Admin the project denies",
      resolution({ isSystemProjectAdmin: true, accessDenied: true }),
    ],
    [
      "a system Project Admin not assigned to the project, with no role there",
      resolution({ isSystemProjectAdmin: true }),
    ],
    [
      "a user whose role does not grant the area",
      resolution({ effectiveRole: role({ TestRuns: false, Sessions: true }) }),
    ],
    [
      "a user with a role but a No access entry",
      resolution({
        accessDenied: true,
        effectiveRole: role({ TestRuns: true }),
      }),
    ],
    ["a user with no role on the project", resolution({})],
    ["a user or project that does not exist", resolution({ resolved: false })],
  ])("refuses %s", async (_label, r) => {
    mockResolve.mockResolvedValue(r);
    expect(
      await userCanAddEditArea("u1", 1, ApplicationArea.TestRuns, "ADMIN")
    ).toBe(false);
  });
});

describe("userCanAddEditAreas", () => {
  beforeEach(() => vi.clearAllMocks());

  it("requires canAddEdit on every area, with one ladder walk", async () => {
    mockResolve.mockResolvedValue(
      resolution({
        effectiveRole: role({ TestRunResults: true, AutomatedExecution: true }),
      })
    );
    expect(await userCanAddEditAreas("u1", 1, AREAS, "USER")).toBe(true);
    expect(mockResolve).toHaveBeenCalledTimes(1);
  });

  it("refuses when one of the areas is missing or not granted", async () => {
    mockResolve.mockResolvedValue(
      resolution({
        effectiveRole: role({
          TestRunResults: true,
          AutomatedExecution: false,
        }),
      })
    );
    expect(await userCanAddEditAreas("u1", 1, AREAS, "USER")).toBe(false);

    mockResolve.mockResolvedValue(
      resolution({ effectiveRole: role({ TestRunResults: true }) })
    );
    expect(await userCanAddEditAreas("u1", 1, AREAS, "USER")).toBe(false);
  });

  it("ignores grants on areas that were not asked for", async () => {
    mockResolve.mockResolvedValue(
      resolution({ effectiveRole: role({ TestRuns: true }) })
    );
    expect(await userCanAddEditAreas("u1", 1, AREAS, "USER")).toBe(false);
  });

  it("refuses an empty area list without resolving anything", async () => {
    expect(await userCanAddEditAreas("u1", 1, [], "ADMIN")).toBe(false);
    expect(mockResolve).not.toHaveBeenCalled();
  });
});
