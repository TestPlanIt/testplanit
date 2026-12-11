import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { DeleteRole } from "./DeleteRoles";

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}.${key}` : key,
}));

const { mockUpdateRole, mockUpdateManyUser, mockFindFirstDefaultRole } =
  vi.hoisted(() => ({
    mockUpdateRole: vi.fn().mockResolvedValue({}),
    mockUpdateManyUser: vi.fn().mockResolvedValue({}),
    mockFindFirstDefaultRole: vi.fn(),
  }));

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    roles: {
      useUpdate: () => ({ mutateAsync: mockUpdateRole }),
      useFindFirst: () => mockFindFirstDefaultRole(),
    },
    user: {
      useUpdateMany: () => ({ mutateAsync: mockUpdateManyUser }),
    },
  }),
}));

const role = { id: 5, name: "Tester", isDefault: false } as any;

const renderDialog = () => {
  const onClose = vi.fn();
  render(<DeleteRole role={role} open={true} onClose={onClose} />);
  return { onClose };
};

const confirmButton = () =>
  screen.getByRole("button", { name: "common.actions.confirmDelete" });

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateRole.mockResolvedValue({});
  mockUpdateManyUser.mockResolvedValue({});
});

describe("DeleteRole", () => {
  test("cannot be confirmed while the default role is still loading", () => {
    mockFindFirstDefaultRole.mockReturnValue({
      data: undefined,
      isLoading: true,
    });
    renderDialog();

    expect(confirmButton()).toBeDisabled();
  });

  test("moves the role's users to the default role, then deletes the role", async () => {
    mockFindFirstDefaultRole.mockReturnValue({
      data: { id: 1, isDefault: true },
      isLoading: false,
    });
    const { onClose } = renderDialog();

    expect(confirmButton()).toBeEnabled();
    fireEvent.click(confirmButton());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mockUpdateManyUser).toHaveBeenCalledWith({
      where: { roleId: 5 },
      data: { roleId: 1 },
    });
    expect(mockUpdateRole).toHaveBeenCalledWith({
      data: { isDeleted: true },
      where: { id: 5 },
    });
  });

  test("reports a missing default role without deleting anything", async () => {
    mockFindFirstDefaultRole.mockReturnValue({
      data: null,
      isLoading: false,
    });
    renderDialog();

    fireEvent.click(confirmButton());

    expect(
      await screen.findByText("common.errors.defaultNotFound")
    ).toBeInTheDocument();
    expect(mockUpdateManyUser).not.toHaveBeenCalled();
    expect(mockUpdateRole).not.toHaveBeenCalled();
  });
});
