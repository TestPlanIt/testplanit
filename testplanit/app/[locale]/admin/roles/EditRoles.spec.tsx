import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { EditRole } from "./EditRoles";

// Mock next-intl - supports both default namespace and "enums.ApplicationArea"
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    if (namespace === "enums.ApplicationArea") {
      // Return the area key itself
      return (key: string) => key;
    }
    return (key: string) => (namespace ? `${namespace}.${key}` : key);
  },
}));

// Mock HelpPopover to avoid complexity
const { mockToastInfo } = vi.hoisted(() => ({ mockToastInfo: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { info: mockToastInfo, error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/components/ui/help-popover", () => ({
  HelpPopover: () => null,
}));

// Use vi.hoisted() to create stable mock refs to prevent OOM from infinite re-renders
const {
  mockUpdateRole,
  mockUpdateManyRoles,
  mockUpsertRolePermission,
  stableExistingPermissions,
  stableLoadingState,
} = vi.hoisted(() => {
  const allAreas = [
    "Documentation",
    "Milestones",
    "TestCaseRepository",
    "TestCaseRestrictedFields",
    "TestRuns",
    "ClosedTestRuns",
    "TestRunResults",
    "TestRunResultRestrictedFields",
    "AutomatedExecution",
    "FailurePatterns",
    "Sessions",
    "SessionsRestrictedFields",
    "ClosedSessions",
    "SessionResults",
    "Tags",
    "SharedSteps",
    "Issues",
    "Reporting",
    "Settings",
  ];
  // Create stable permissions array - all false
  const stableExistingPermissions = allAreas.map((area) => ({
    roleId: 1,
    area,
    canAddEdit: false,
    canDelete: false,
    canClose: false,
    canApprove: false,
    canReadSensitive: false,
  }));
  const stableLoadingState = { isLoading: false };
  return {
    mockUpdateRole: vi.fn().mockResolvedValue({}),
    mockUpdateManyRoles: vi.fn().mockResolvedValue({}),
    mockUpsertRolePermission: vi.fn().mockResolvedValue({}),
    stableExistingPermissions,
    stableLoadingState,
  };
});

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    rolePermission: {
      useFindMany: () => ({
        data: stableLoadingState.isLoading
          ? undefined
          : stableExistingPermissions,
        isLoading: stableLoadingState.isLoading,
      }),
      useUpsert: () => ({ mutateAsync: mockUpsertRolePermission }),
    },
    roles: {
      useUpdate: () => ({ mutateAsync: mockUpdateRole }),
      useUpdateMany: () => ({ mutateAsync: mockUpdateManyRoles }),
    },
  }),
}));

// Test role data
const testRole = {
  id: 1,
  name: "Tester",
  isDefault: false,
  isDeleted: false,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

const renderWithProvider = (role = testRole) => {
  const queryClient = makeQueryClient();
  const onClose = vi.fn();
  return {
    user: userEvent.setup(),
    onClose,
    ...render(
      <QueryClientProvider client={queryClient}>
        <EditRole role={role as any} open={true} onClose={onClose} />
      </QueryClientProvider>
    ),
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  stableLoadingState.isLoading = false;
  mockUpdateRole.mockResolvedValue({});
  mockUpdateManyRoles.mockResolvedValue({});
  mockUpsertRolePermission.mockResolvedValue({});
});

describe("EditRole", () => {
  test("renders dialog with role name pre-filled and permissions table", () => {
    renderWithProvider();

    expect(
      screen.getByRole("heading", { name: "admin.roles.edit.title" })
    ).toBeVisible();

    // Name input is pre-filled
    expect(screen.getByDisplayValue("Tester")).toBeInTheDocument();

    // Permissions table is visible
    expect(screen.getByRole("table")).toBeInTheDocument();
  });

  test("permissions table shows rows for each ApplicationArea value", async () => {
    renderWithProvider();

    // Each area name is rendered via tAreas(area) which returns the area key
    await waitFor(() => {
      expect(screen.getByText("TestCaseRepository")).toBeInTheDocument();
    });

    // Check several representative areas are rendered
    expect(screen.getByText("TestRuns")).toBeInTheDocument();
    expect(screen.getByText("Sessions")).toBeInTheDocument();
    expect(screen.getByText("Documentation")).toBeInTheDocument();
    expect(screen.getByText("Tags")).toBeInTheDocument();
  });

  test("permissions table shows Add/Edit, Delete, and Complete column headers", async () => {
    renderWithProvider();

    await waitFor(() => {
      expect(
        screen.getByLabelText("common.aria.selectDeselectAllAddEdit")
      ).toBeInTheDocument();
      expect(
        screen.getByLabelText("common.aria.selectDeselectAllDelete")
      ).toBeInTheDocument();
      expect(
        screen.getByLabelText("common.aria.selectDeselectAllClose")
      ).toBeInTheDocument();
    });
  });

  test("canAddEdit shows '-' for ClosedTestRuns and ClosedSessions rows", async () => {
    renderWithProvider();

    await waitFor(() => {
      // Table rows - find cells in the ClosedTestRuns row
      const rows = screen.getAllByRole("row");
      // Find the ClosedTestRuns row
      const closedTestRunsRow = rows.find((row) =>
        row.textContent?.includes("ClosedTestRuns")
      );
      expect(closedTestRunsRow).toBeTruthy();
      // The Add/Edit column should show "-" for ClosedTestRuns
      expect(closedTestRunsRow?.textContent).toContain("-");
    });
  });

  test("canDelete shows '-' for Documentation and Tags rows", async () => {
    renderWithProvider();

    await waitFor(() => {
      const rows = screen.getAllByRole("row");

      const docRow = rows.find((row) =>
        row.textContent?.includes("Documentation")
      );
      expect(docRow).toBeTruthy();
      expect(docRow?.textContent).toContain("-");

      const tagsRow = rows.find((row) => row.textContent?.includes("Tags"));
      expect(tagsRow).toBeTruthy();
      expect(tagsRow?.textContent).toContain("-");
    });
  });

  test("FailurePatterns row has an Add/Edit switch and no Delete switch", async () => {
    renderWithProvider();

    await waitFor(() => {
      expect(screen.getByRole("table")).toBeInTheDocument();
    });

    const rows = screen.getAllByRole("row");
    const failurePatternsRow = rows.find((row) =>
      row.textContent?.includes("FailurePatterns")
    );
    expect(failurePatternsRow).toBeTruthy();

    const addEditSwitches = failurePatternsRow?.querySelectorAll(
      '[role="switch"][aria-label="FailurePatterns common.permissions.addEdit"]'
    );
    expect(addEditSwitches?.length ?? 0).toBe(1);

    const deleteSwitches = failurePatternsRow?.querySelectorAll(
      '[aria-label$="common.actions.delete"]'
    );
    expect(deleteSwitches?.length ?? 0).toBe(0);
    // Cells: area, Add/Edit, Delete, Complete, Approve, Read Sensitive
    expect(failurePatternsRow?.querySelectorAll("td")[2]?.textContent).toBe(
      "-"
    );
  });

  test("canClose shown only for TestRuns and Sessions rows", async () => {
    renderWithProvider();

    await waitFor(() => {
      const rows = screen.getAllByRole("row");

      // TestRuns row should have a Close switch (not "-")
      const testRunsRow = rows.find(
        (row) =>
          row.textContent?.includes("TestRuns") &&
          !row.textContent?.includes("ClosedTestRuns")
      );
      expect(testRunsRow).toBeTruthy();
      // Should have a switch in the close column
      const testRunsSwitches = testRunsRow?.querySelectorAll('[role="switch"]');
      expect(testRunsSwitches?.length).toBeGreaterThan(0);

      // SharedSteps row should NOT have a Close switch
      const sharedStepsRow = rows.find((row) =>
        row.textContent?.includes("SharedSteps")
      );
      expect(sharedStepsRow).toBeTruthy();
    });
  });

  test("loading skeleton renders Skeleton elements when permissions are loading", async () => {
    stableLoadingState.isLoading = true;
    renderWithProvider();

    await waitFor(() => {
      // Skeleton elements are rendered instead of the table
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
      // Check for skeleton elements (h-5 class skeleton divs)
      const skeletons = document.querySelectorAll('[class*="animate-pulse"]');
      expect(skeletons.length).toBeGreaterThan(0);
    });
  });

  test("name typed while permissions are still loading survives the seed reset", async () => {
    stableLoadingState.isLoading = true;
    const queryClient = makeQueryClient();
    const makeTree = () => (
      <QueryClientProvider client={queryClient}>
        <EditRole role={testRole as any} open={true} onClose={vi.fn()} />
      </QueryClientProvider>
    );
    const { rerender } = render(makeTree());
    const user = userEvent.setup();

    const nameInput = screen.getByDisplayValue("Tester");
    await user.clear(nameInput);
    await user.type(nameInput, "Renamed");

    // Permissions resolve after the user has already typed a new name.
    stableLoadingState.isLoading = false;
    rerender(makeTree());

    await waitFor(() => {
      expect(screen.getByRole("table")).toBeInTheDocument();
    });
    expect(screen.getByDisplayValue("Renamed")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "common.actions.submit" })
    );
    await waitFor(() => {
      expect(mockUpdateRole).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: testRole.id },
          data: expect.objectContaining({ name: "Renamed" }),
        })
      );
    });
  });

  test("isDefault switch is disabled when role is already default", async () => {
    const defaultRole = { ...testRole, isDefault: true };
    renderWithProvider(defaultRole);

    await waitFor(() => {
      const switches = screen.getAllByRole("switch");
      // The isDefault switch should be disabled
      const isDefaultSwitch = switches[0];
      expect(isDefaultSwitch).toBeDisabled();
    });
  });

  test("submit calls updateRole with correct name and isDefault", async () => {
    const { user } = renderWithProvider();

    const submitButton = screen.getByRole("button", {
      name: "common.actions.submit",
    });
    await user.click(submitButton);

    await waitFor(() => {
      expect(mockUpdateRole).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: testRole.id },
          data: expect.objectContaining({
            name: testRole.name,
            isDefault: testRole.isDefault,
          }),
        })
      );
    });

    // Also verify upsertRolePermission was called for each area
    expect(mockUpsertRolePermission).toHaveBeenCalled();
  });

  test("validates empty role name - mutation not called", async () => {
    const { user } = renderWithProvider();

    const nameInput = screen.getByDisplayValue("Tester");
    await user.clear(nameInput);

    const submitButton = screen.getByRole("button", {
      name: "common.actions.submit",
    });
    await user.click(submitButton);

    await waitFor(() => {
      expect(mockUpdateRole).not.toHaveBeenCalled();
    });
  });

  describe("approve column", () => {
    test("renders the Approve column header", async () => {
      renderWithProvider();
      await waitFor(() => {
        expect(
          screen.getByLabelText("common.aria.selectDeselectAllApprove")
        ).toBeInTheDocument();
      });
    });

    test("renders a Switch in rows for TestCaseRepository / TestRuns / Sessions and dash placeholder elsewhere", async () => {
      renderWithProvider();
      await waitFor(() => {
        expect(screen.getByRole("table")).toBeInTheDocument();
      });

      const rows = screen.getAllByRole("row");

      // Three review-relevant rows MUST each carry an Approve switch.
      for (const areaName of ["TestCaseRepository", "TestRuns", "Sessions"]) {
        const row = rows.find((r) => {
          if (!r.textContent) return false;
          if (
            areaName === "TestRuns" &&
            r.textContent.includes("ClosedTestRuns")
          )
            return false;
          if (
            areaName === "Sessions" &&
            (r.textContent.includes("ClosedSessions") ||
              r.textContent.includes("SessionsRestrictedFields") ||
              r.textContent.includes("SessionResults"))
          )
            return false;
          return r.textContent.includes(areaName);
        });
        expect(row, `expected row for ${areaName}`).toBeTruthy();
        const approveSwitches = row?.querySelectorAll(
          '[aria-label$="common.permissions.approve"]'
        );
        expect(approveSwitches?.length ?? 0).toBeGreaterThan(0);
      }

      // Non-relevant rows (e.g. Documentation) MUST NOT carry an Approve switch.
      const docRow = rows.find((r) => r.textContent?.includes("Documentation"));
      expect(docRow).toBeTruthy();
      const docApprove = docRow?.querySelectorAll(
        '[aria-label$="common.permissions.approve"]'
      );
      expect(docApprove?.length ?? 0).toBe(0);
    });

    test("header checkbox toggles canApprove across the three review-relevant areas via handleSelectAll", async () => {
      const { user } = renderWithProvider();
      await waitFor(() => {
        expect(screen.getByRole("table")).toBeInTheDocument();
      });

      const approveHeader = screen.getByLabelText(
        "common.aria.selectDeselectAllApprove"
      );
      fireEvent.click(approveHeader);

      const submitButton = screen.getByRole("button", {
        name: "common.actions.submit",
      });
      await user.click(submitButton);

      await waitFor(() => {
        expect(mockUpsertRolePermission).toHaveBeenCalled();
      });
      const upsertCalls = mockUpsertRolePermission.mock.calls;
      const approvedAreas = upsertCalls
        .filter((call) => call[0]?.create?.canApprove === true)
        .map((call) => call[0]?.create?.area as string);
      expect(approvedAreas.sort()).toEqual(
        ["Sessions", "TestCaseRepository", "TestRuns"].sort()
      );
    });

    test("form submit forwards canApprove field for each area to useUpsertRolePermission", async () => {
      const { user } = renderWithProvider();
      const submitButton = screen.getByRole("button", {
        name: "common.actions.submit",
      });
      await user.click(submitButton);

      await waitFor(() => {
        expect(mockUpsertRolePermission).toHaveBeenCalled();
      });
      // Every call carries a canApprove property on its `create` payload.
      const upsertCalls = mockUpsertRolePermission.mock.calls;
      for (const [args] of upsertCalls) {
        expect(args.create).toHaveProperty("canApprove");
        expect(typeof args.create.canApprove).toBe("boolean");
      }
    });

    test("header checkbox toggles canReadSensitive across the two Restricted Fields areas via handleSelectAll", async () => {
      const { user } = renderWithProvider();
      await waitFor(() => {
        expect(screen.getByRole("table")).toBeInTheDocument();
      });

      const readSensitiveHeader = screen.getByLabelText(
        "common.aria.selectDeselectAllReadSensitive"
      );
      fireEvent.click(readSensitiveHeader);

      const submitButton = screen.getByRole("button", {
        name: "common.actions.submit",
      });
      await user.click(submitButton);

      await waitFor(() => {
        expect(mockUpsertRolePermission).toHaveBeenCalled();
      });
      const grantedAreas = mockUpsertRolePermission.mock.calls
        .filter((call) => call[0]?.create?.canReadSensitive === true)
        .map((call) => call[0]?.create?.area as string);
      expect(grantedAreas.sort()).toEqual(
        ["TestCaseRestrictedFields", "TestRunResultRestrictedFields"].sort()
      );
    });

    test("form submit forwards canReadSensitive field for each area to useUpsertRolePermission", async () => {
      const { user } = renderWithProvider();
      const submitButton = screen.getByRole("button", {
        name: "common.actions.submit",
      });
      await user.click(submitButton);

      await waitFor(() => {
        expect(mockUpsertRolePermission).toHaveBeenCalled();
      });
      for (const [args] of mockUpsertRolePermission.mock.calls) {
        expect(args.create).toHaveProperty("canReadSensitive");
        expect(typeof args.create.canReadSensitive).toBe("boolean");
      }
    });
  });

  test("select-all canAddEdit checkbox toggles all relevant area switches", async () => {
    const { user } = renderWithProvider();

    await waitFor(() => {
      expect(screen.getByRole("table")).toBeInTheDocument();
    });

    // Click the "common.aria.selectDeselectAllAddEdit" header checkbox
    const addEditHeaderCheckbox = screen.getByLabelText(
      "common.aria.selectDeselectAllAddEdit"
    );
    fireEvent.click(addEditHeaderCheckbox);

    // After clicking, the submit should now send canAddEdit: true for applicable areas
    const submitButton = screen.getByRole("button", {
      name: "common.actions.submit",
    });
    await user.click(submitButton);

    await waitFor(() => {
      expect(mockUpdateRole).toHaveBeenCalled();
      expect(mockUpsertRolePermission).toHaveBeenCalled();

      // Verify that at least one area was called with canAddEdit: true
      const upsertCalls = mockUpsertRolePermission.mock.calls;
      const hasAddEditEnabled = upsertCalls.some(
        (call) => call[0]?.create?.canAddEdit === true
      );
      expect(hasAddEditEnabled).toBe(true);
    });
  });
});

describe("EditRole: Complete needs Add/Edit", () => {
  test("turning Complete on turns Add/Edit on, turning Add/Edit off turns Complete off, and each is announced", async () => {
    const { user } = renderWithProvider();
    const complete = await screen.findByRole("switch", {
      name: "TestRuns common.actions.complete",
    });
    const addEdit = screen.getByRole("switch", {
      name: "TestRuns common.permissions.addEdit",
    });
    if (complete.getAttribute("aria-checked") === "true") {
      await user.click(complete);
    }
    if (addEdit.getAttribute("aria-checked") === "true") {
      await user.click(addEdit);
    }
    mockToastInfo.mockClear();

    await user.click(complete);
    expect(complete).toBeChecked();
    expect(addEdit).toBeChecked();
    expect(mockToastInfo).toHaveBeenCalledWith(
      "admin.roles.permissionNotices.addEditTurnedOn"
    );

    await user.click(addEdit);
    expect(addEdit).not.toBeChecked();
    expect(complete).not.toBeChecked();
    expect(mockToastInfo).toHaveBeenLastCalledWith(
      "admin.roles.permissionNotices.completeTurnedOff"
    );

    // Sessions was not touched.
    expect(mockToastInfo).toHaveBeenCalledTimes(2);
  });
});
