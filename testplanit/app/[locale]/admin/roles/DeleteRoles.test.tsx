import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { DeleteRole } from "./DeleteRoles";

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}.${key}` : key,
}));

const { mockAssigned, mockOthers, mockApiFetch, mockInvalidate } = vi.hoisted(
  () => ({
    mockAssigned: vi.fn(),
    mockOthers: vi.fn(),
    mockApiFetch: vi.fn(),
    mockInvalidate: vi.fn().mockResolvedValue(undefined),
  })
);

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    roles: {
      useFindUnique: (...args: unknown[]) => mockAssigned(...args),
      useFindMany: (...args: unknown[]) => mockOthers(...args),
    },
  }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));

vi.mock("~/lib/basePath", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: any) => (
    <div data-testid="select" data-value={value}>
      <button
        data-testid="pick-replacement"
        onClick={() => onValueChange("7")}
      />
      {children}
    </div>
  ),
  SelectTrigger: ({ children }: any) => <div>{children}</div>,
  SelectValue: ({ placeholder }: any) => <span>{placeholder}</span>,
  SelectContent: ({ children }: any) => <div>{children}</div>,
  SelectItem: ({ value, children }: any) => (
    <div data-testid={`option-${value}`}>{children}</div>
  ),
}));

const role = { id: 5, name: "Tester", isDefault: false } as any;

const counts = (overrides: Record<string, number> = {}) => ({
  data: {
    _count: {
      users: 0,
      userProjectPermissions: 0,
      groupProjectPermissions: 0,
      defaultForProjects: 0,
      reviewRequestAssignments: 0,
      ...overrides,
    },
  },
  isLoading: false,
});

const renderDialog = () => {
  const onClose = vi.fn();
  render(<DeleteRole role={role} open={true} onClose={onClose} />);
  return { onClose };
};

const confirmButton = () => screen.getByTestId("role-delete-confirm");

const sentBody = () => JSON.parse(mockApiFetch.mock.calls[0][1].body);

beforeEach(() => {
  vi.clearAllMocks();
  mockInvalidate.mockResolvedValue(undefined);
  mockApiFetch.mockResolvedValue({ ok: true, status: 200 });
  mockOthers.mockReturnValue({
    data: [
      { id: 1, name: "user" },
      { id: 7, name: "Lead" },
    ],
  });
});

describe("DeleteRole", () => {
  test("cannot be confirmed while the role's assignments are loading", () => {
    mockAssigned.mockReturnValue({ data: undefined, isLoading: true });
    renderDialog();

    expect(confirmButton()).toBeDisabled();
  });

  test("deletes a role that is not assigned without asking for a replacement", async () => {
    mockAssigned.mockReturnValue(counts());
    const { onClose } = renderDialog();

    expect(
      screen.queryByTestId("role-delete-in-use-warning")
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("select")).not.toBeInTheDocument();
    fireEvent.click(confirmButton());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/admin/roles/5/delete",
      expect.objectContaining({ method: "POST" })
    );
    expect(sentBody()).toEqual({ replacementRoleId: null });
    // The role list and each row's Users count are read again.
    const { predicate } = mockInvalidate.mock.calls[0][0];
    expect(predicate({ queryKey: ["zenstack", "Roles", "findMany"] })).toBe(
      true
    );
    expect(
      predicate({ queryKey: ["user-list-display-count", { roleId: 7 }] })
    ).toBe(true);
    expect(predicate({ queryKey: ["zenstack", "Tags", "findMany"] })).toBe(
      false
    );
  });

  test.each([
    ["a user's global role", { users: 2 }],
    ["a user's project role", { userProjectPermissions: 1 }],
    ["a group's project role", { groupProjectPermissions: 1 }],
    ["a project's default role", { defaultForProjects: 1 }],
    ["an open review request", { reviewRequestAssignments: 1 }],
  ])(
    "warns and needs a replacement when it is %s",
    async (_label, overrides) => {
      mockAssigned.mockReturnValue(counts(overrides));
      const { onClose } = renderDialog();

      expect(
        screen.getByText("admin.roles.delete.inUseWarning")
      ).toBeInTheDocument();
      // The other live roles are offered; the role itself is not asked for.
      expect(mockOthers.mock.calls[0][0].where).toEqual({
        isDeleted: false,
        id: { not: 5 },
      });
      expect(screen.getByTestId("option-1")).toHaveTextContent("user");
      expect(screen.getByTestId("option-7")).toHaveTextContent("Lead");
      expect(confirmButton()).toBeDisabled();

      fireEvent.click(screen.getByTestId("pick-replacement"));
      expect(confirmButton()).toBeEnabled();
      fireEvent.click(confirmButton());

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(sentBody()).toEqual({ replacementRoleId: 7 });
    }
  );

  test("reports a failed delete and stays open", async () => {
    mockAssigned.mockReturnValue(counts());
    mockApiFetch.mockResolvedValue({ ok: false, status: 409 });
    const { onClose } = renderDialog();

    fireEvent.click(confirmButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "common.errors.unknown"
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(mockInvalidate).not.toHaveBeenCalled();
  });
});
