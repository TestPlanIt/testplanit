import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest"; // Import vitest functions
import {
  AllAreaPermissions,
  AreaPermissions,
  useProjectPermissions,
} from "./useProjectPermissions";
// Use the enum definition from your schema
enum ApplicationArea {
  Documentation = "Documentation",
  Milestones = "Milestones",
  TestCaseRepository = "TestCaseRepository",
  TestCaseRestrictedFields = "TestCaseRestrictedFields",
  TestRuns = "TestRuns",
  ClosedTestRuns = "ClosedTestRuns",
  TestRunResults = "TestRunResults",
  TestRunResultRestrictedFields = "TestRunResultRestrictedFields",
  AutomatedExecution = "AutomatedExecution",
  FailurePatterns = "FailurePatterns",
  Sessions = "Sessions",
  SessionsRestrictedFields = "SessionsRestrictedFields",
  ClosedSessions = "ClosedSessions",
  SessionResults = "SessionResults",
  Tags = "Tags",
  SharedSteps = "SharedSteps",
  Datasets = "Datasets",
  Issues = "Issues",
  Reporting = "Reporting",
  Settings = "Settings",
  Alerts = "Alerts",
  ProjectAccessControl = "ProjectAccessControl",
}

// Mock next-auth/react entirely within the factory
vi.mock("next-auth/react", () => {
  // Define the mock function inside the factory scope
  const mockUseSessionInside = vi.fn();
  return {
    useSession: mockUseSessionInside,
  };
});

// Get a reference to the mock function AFTER vi.mock has been hoisted and executed
// We need to dynamically import the mocked module to access the mock function.
// This is a bit more complex but ensures we get the correct mock reference.
let mockUseSession: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  // Dynamically import the mocked module to get the mock function reference
  const { useSession } = await import("next-auth/react");
  mockUseSession = useSession as ReturnType<typeof vi.fn>;

  // Reset mocks before each test
  mockUseSession.mockClear();
  mockFetch.mockClear();
  // Default session mock
  mockUseSession.mockReturnValue({
    data: { user: { id: mockUserId } },
    status: "authenticated",
  });
  // Default fetch mock (success)
  mockFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ ...mockSingleAreaPermissions }),
    text: async () => "",
  });
});

// Mock fetch using vi.fn and vi.stubGlobal
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

// Helper to create a QueryClient provider wrapper
const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false, // Disable retries for tests
        gcTime: Infinity, // Prevent garbage collection during tests
      },
    },
  });
  // Corrected wrapper component definition
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return Wrapper;
};

// Default mock data
const mockUserId = "user-123";
const mockProjectId = 1;
// Use correct enum member from schema
const mockArea: ApplicationArea = ApplicationArea.TestCaseRepository;

const mockSingleAreaPermissions: AreaPermissions = {
  canAddEdit: true,
  canDelete: false,
  canClose: true,
};

// Use correct enum members from schema for AllAreaPermissions
const mockAllAreaPermissions: AllAreaPermissions = {
  [ApplicationArea.Documentation]: {
    canAddEdit: true,
    canDelete: false,
    canClose: false,
  },
  [ApplicationArea.Milestones]: {
    canAddEdit: false,
    canDelete: true,
    canClose: true,
  },
  [ApplicationArea.TestCaseRepository]: {
    canAddEdit: true,
    canDelete: true,
    canClose: false,
  },
  [ApplicationArea.TestCaseRestrictedFields]: {
    canAddEdit: false,
    canDelete: false,
    canClose: true,
  },
  [ApplicationArea.TestRuns]: {
    canAddEdit: true,
    canDelete: true,
    canClose: true,
  },
  [ApplicationArea.ClosedTestRuns]: {
    canAddEdit: false,
    canDelete: false,
    canClose: false,
  },
  [ApplicationArea.TestRunResults]: {
    canAddEdit: true,
    canDelete: false,
    canClose: false,
  },
  [ApplicationArea.TestRunResultRestrictedFields]: {
    canAddEdit: false,
    canDelete: false,
    canClose: false,
  },
  [ApplicationArea.AutomatedExecution]: {
    canAddEdit: true,
    canDelete: false,
    canClose: false,
  },
  [ApplicationArea.FailurePatterns]: {
    canAddEdit: true,
    canDelete: false,
    canClose: false,
  },
  [ApplicationArea.Sessions]: {
    canAddEdit: true,
    canDelete: false,
    canClose: true,
  },
  [ApplicationArea.SessionsRestrictedFields]: {
    canAddEdit: false,
    canDelete: true,
    canClose: false,
  },
  [ApplicationArea.ClosedSessions]: {
    canAddEdit: true,
    canDelete: true,
    canClose: true,
  },
  [ApplicationArea.SessionResults]: {
    canAddEdit: false,
    canDelete: false,
    canClose: false,
  },
  [ApplicationArea.Tags]: { canAddEdit: true, canDelete: true, canClose: true },
  [ApplicationArea.SharedSteps]: {
    canAddEdit: true,
    canDelete: true,
    canClose: true,
  },
  [ApplicationArea.Datasets]: {
    canAddEdit: true,
    canDelete: true,
    canClose: false,
  },
  [ApplicationArea.Issues]: {
    canAddEdit: true,
    canDelete: false,
    canClose: true,
  },
  [ApplicationArea.Reporting]: {
    canAddEdit: false,
    canDelete: false,
    canClose: false,
  },
  [ApplicationArea.Settings]: {
    canAddEdit: true,
    canDelete: false,
    canClose: false,
  },
  [ApplicationArea.Alerts]: {
    canAddEdit: false,
    canDelete: false,
    canClose: false,
  },
  [ApplicationArea.ProjectAccessControl]: {
    canAddEdit: false,
    canDelete: false,
    canClose: false,
  },
};

const defaultFalseSingleAreaPermissions: AreaPermissions = {
  canAddEdit: false,
  canDelete: false,
  canClose: false,
};

// Use correct enum members from schema for default AllAreaPermissions
const defaultFalseAllAreaPermissions: AllAreaPermissions = Object.values(
  ApplicationArea
).reduce((acc, key) => {
  acc[key as ApplicationArea] = { ...defaultFalseSingleAreaPermissions }; // Use type assertion
  return acc;
}, {} as AllAreaPermissions);

describe("useProjectPermissions", () => {
  it("should return loading state initially", () => {
    const wrapper = createWrapper();
    const { result } = renderHook(
      () => useProjectPermissions(mockProjectId, mockArea),
      { wrapper }
    );
    expect(result.current.isLoading).toBe(true);
    expect(result.current.permissions).toBeNull();
    expect(result.current.isProjectAdmin).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("should return default permissions if userId is missing", async () => {
    mockUseSession.mockReturnValue({ data: null, status: "unauthenticated" });
    const wrapper = createWrapper();
    const { result } = renderHook(
      () => useProjectPermissions(mockProjectId, mockArea),
      { wrapper }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.permissions).toEqual(
      defaultFalseSingleAreaPermissions
    );
    expect(result.current.isProjectAdmin).toBe(false);
    expect(result.current.error).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("should return default permissions for all areas if userId is missing", async () => {
    mockUseSession.mockReturnValue({ data: null, status: "unauthenticated" });
    const wrapper = createWrapper();
    const { result } = renderHook(() => useProjectPermissions(mockProjectId), {
      wrapper,
    }); // No area specified

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.permissions).toEqual(defaultFalseAllAreaPermissions);
    expect(result.current.isProjectAdmin).toBe(false);
    expect(result.current.error).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("should return default permissions if projectId is invalid (NaN)", async () => {
    const wrapper = createWrapper();
    const { result } = renderHook(() => useProjectPermissions(NaN, mockArea), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.permissions).toEqual(
      defaultFalseSingleAreaPermissions
    );
    expect(result.current.isProjectAdmin).toBe(false);
    expect(result.current.error).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("should return default permissions if projectId is invalid (string that is NaN)", async () => {
    const wrapper = createWrapper();
    const { result } = renderHook(
      () => useProjectPermissions("invalid-project-id", mockArea),
      { wrapper }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.permissions).toEqual(
      defaultFalseSingleAreaPermissions
    );
    expect(result.current.isProjectAdmin).toBe(false);
    expect(result.current.error).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("should fetch and return permissions for a specific area", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...mockSingleAreaPermissions }),
      text: async () => "",
    });
    const wrapper = createWrapper();
    const { result } = renderHook(
      () => useProjectPermissions(mockProjectId, mockArea),
      { wrapper }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.permissions).toEqual(mockSingleAreaPermissions);
    expect(result.current.isProjectAdmin).toBe(false);
    expect(result.current.error).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith("/api/get-user-permissions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: mockUserId,
        projectId: mockProjectId,
        area: mockArea,
      }),
    });
  });

  it("should fetch and return permissions for all areas", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...mockAllAreaPermissions }),
      text: async () => "",
    });
    const wrapper = createWrapper();
    const { result } = renderHook(() => useProjectPermissions(mockProjectId), {
      wrapper,
    }); // No area specified

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.permissions).toEqual(mockAllAreaPermissions);
    expect(result.current.isProjectAdmin).toBe(false);
    expect(result.current.error).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith("/api/get-user-permissions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: mockUserId,
        projectId: mockProjectId,
        // No area property when fetching all
      }),
    });
  });

  it("should extract isProjectAdmin from the response envelope when present", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        hasAccess: true,
        effectiveRole: "Project Admin",
        permissions: mockSingleAreaPermissions,
        isProjectAdmin: true,
      }),
      text: async () => "",
    });
    const wrapper = createWrapper();
    const { result } = renderHook(
      () => useProjectPermissions(mockProjectId, mockArea),
      { wrapper }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.permissions).toEqual(mockSingleAreaPermissions);
    expect(result.current.isProjectAdmin).toBe(true);
  });

  it("should default isProjectAdmin to false when the response omits it (back-compat)", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...mockSingleAreaPermissions }),
      text: async () => "",
    });
    const wrapper = createWrapper();
    const { result } = renderHook(
      () => useProjectPermissions(mockProjectId, mockArea),
      { wrapper }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.permissions).toEqual(mockSingleAreaPermissions);
    expect(result.current.isProjectAdmin).toBe(false);
  });

  it("should handle fetch errors", async () => {
    const errorMessage = "Failed to fetch";

    // Explicitly clear any previous mock setup for fetch for this test
    mockFetch.mockClear();
    // Make fetch consistently fail for this test case
    mockFetch.mockImplementation(async () => {
      console.log("mockFetch called - failing implementation"); // Add log
      return {
        ok: false,
        status: 500,
        text: async () => errorMessage,
      };
    });

    const wrapper = createWrapper();
    const { result } = renderHook(
      () => useProjectPermissions(mockProjectId, mockArea),
      { wrapper }
    );

    // Wait until the error state is populated, increase timeout
    await waitFor(
      () => {
        console.log("Inside waitFor:", JSON.stringify(result.current)); // Log current state
        expect(result.current.error).not.toBeNull();
      },
      { timeout: 4000 }
    ); // Increased timeout to 4 seconds

    // Now check the final state
    expect(result.current.isLoading).toBe(false); // isLoading should be false after error
    expect(result.current.permissions).toBeNull();
    expect(result.current.error).toBeInstanceOf(Error);
    expect(result.current.error?.message).toContain(
      `Failed to fetch permissions: 500 ${errorMessage}`
    );
    expect(mockFetch).toHaveBeenCalledTimes(2); // Expect 2 calls due to retry: 1
  });

  it("should use string projectId and convert it", async () => {
    const stringProjectId = "123";
    const numericProjectId = 123;
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...mockSingleAreaPermissions }),
      text: async () => "",
    });
    const wrapper = createWrapper();
    const { result } = renderHook(
      () => useProjectPermissions(stringProjectId, mockArea),
      { wrapper }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.permissions).toEqual(mockSingleAreaPermissions);
    expect(result.current.error).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith("/api/get-user-permissions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: mockUserId,
        projectId: numericProjectId, // Ensure it was converted
        area: mockArea,
      }),
    });
  });

  // TODO: Add test cases for caching/staleTime/gcTime if needed
  // TODO: Add test cases for the `enabled` logic variations if needed

  // -----------------------------------------------------------------------
  // EXTENDED TESTS (PROJ-09) — new edge cases not covered above
  // -----------------------------------------------------------------------

  it("should return default permissions if projectId is 0 (edge case — zero is falsy)", async () => {
    const wrapper = createWrapper();
    const { result } = renderHook(() => useProjectPermissions(0, mockArea), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    // 0 is falsy → isEnabled = false → returns default permissions without fetching
    expect(result.current.permissions).toEqual(
      defaultFalseSingleAreaPermissions
    );
    expect(result.current.error).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("should refetch when projectId changes", async () => {
    const firstPermissions: AreaPermissions = {
      canAddEdit: true,
      canDelete: false,
      canClose: false,
    };
    const secondPermissions: AreaPermissions = {
      canAddEdit: false,
      canDelete: true,
      canClose: true,
    };

    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => firstPermissions,
        text: async () => "",
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => secondPermissions,
        text: async () => "",
      });

    const wrapper = createWrapper();
    let projectIdRef = { current: 1 };

    const { result, rerender } = renderHook(
      () => useProjectPermissions(projectIdRef.current, mockArea),
      { wrapper }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.permissions).toEqual(firstPermissions);

    // Change projectId and rerender
    projectIdRef.current = 2;
    rerender();

    await waitFor(() => {
      expect(result.current.permissions).toEqual(secondPermissions);
    });

    // Should have fetched twice — once per projectId
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      "/api/get-user-permissions",
      expect.objectContaining({
        body: JSON.stringify({
          userId: mockUserId,
          projectId: 1,
          area: mockArea,
        }),
      })
    );
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      "/api/get-user-permissions",
      expect.objectContaining({
        body: JSON.stringify({
          userId: mockUserId,
          projectId: 2,
          area: mockArea,
        }),
      })
    );
  });

  it("should refetch when area changes", async () => {
    const runsPermissions: AreaPermissions = {
      canAddEdit: true,
      canDelete: false,
      canClose: true,
    };
    const sessionPermissions: AreaPermissions = {
      canAddEdit: false,
      canDelete: true,
      canClose: false,
    };

    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => runsPermissions,
        text: async () => "",
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => sessionPermissions,
        text: async () => "",
      });

    const wrapper = createWrapper();
    let areaRef = { current: ApplicationArea.TestRuns as ApplicationArea };

    const { result, rerender } = renderHook(
      () => useProjectPermissions(mockProjectId, areaRef.current),
      { wrapper }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.permissions).toEqual(runsPermissions);

    // Change area and rerender
    areaRef.current = ApplicationArea.Sessions;
    rerender();

    await waitFor(() => {
      expect(result.current.permissions).toEqual(sessionPermissions);
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("should handle fetch throwing a network exception (not just non-ok response)", async () => {
    mockFetch.mockClear();
    mockFetch.mockRejectedValue(new TypeError("Failed to fetch"));

    const wrapper = createWrapper();
    const { result } = renderHook(
      () => useProjectPermissions(mockProjectId, mockArea),
      { wrapper }
    );

    await waitFor(
      () => {
        expect(result.current.error).not.toBeNull();
      },
      { timeout: 4000 }
    );

    expect(result.current.isLoading).toBe(false);
    expect(result.current.permissions).toBeNull();
    expect(result.current.error).toBeInstanceOf(TypeError);
    // retry: 1 means 2 total calls
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("should use the same cached result for a repeated call with the same args", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...mockSingleAreaPermissions }),
      text: async () => "",
    });

    const wrapper = createWrapper();

    // First render — fetches
    const { result: result1 } = renderHook(
      () => useProjectPermissions(mockProjectId, mockArea),
      { wrapper }
    );
    await waitFor(() => expect(result1.current.isLoading).toBe(false));
    expect(result1.current.permissions).toEqual(mockSingleAreaPermissions);
    const callCountAfterFirst = mockFetch.mock.calls.length;

    // Second render in the same wrapper reuses the query cache — no new fetch
    const { result: result2 } = renderHook(
      () => useProjectPermissions(mockProjectId, mockArea),
      { wrapper }
    );
    await waitFor(() => expect(result2.current.isLoading).toBe(false));
    expect(result2.current.permissions).toEqual(mockSingleAreaPermissions);

    // Cache hit: no additional fetch calls
    expect(mockFetch.mock.calls.length).toBe(callCountAfterFirst);
  });
});
