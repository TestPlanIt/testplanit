import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockInvalidateQueries = vi.fn();
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries }),
}));

let mockAssignments: { userId: string }[] | undefined;
let mockGroupPermissions: {
  groupId: number;
  accessType: string;
  roleId: number | null;
  derivedFromMapping: boolean;
}[] = [];
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    projects: {
      useFindFirst: () => ({
        data: { id: 42, defaultAccessType: "NO_ACCESS", defaultRoleId: null },
      }),
    },
    roles: {
      useFindMany: () => ({
        data: [
          { id: 4, name: "Tester", rolePermissions: [] },
          {
            id: 5,
            name: "Lead",
            rolePermissions: [{ area: "Settings", canAddEdit: true }],
          },
        ],
      }),
    },
    userProjectPermission: {
      useFindMany: () => ({
        data: [{ userId: "u1", accessType: "SPECIFIC_ROLE", roleId: 4 }],
      }),
    },
    groupProjectPermission: {
      useFindMany: () => ({ data: mockGroupPermissions }),
    },
    projectAssignment: { useFindMany: () => ({ data: mockAssignments }) },
    user: {
      useFindMany: () => ({
        data: [
          { id: "u1", roleId: 1, access: "USER" },
          { id: "u3", roleId: 1, access: "PROJECTADMIN" },
        ],
      }),
    },
    groups: {
      useFindMany: () => ({ data: [{ id: 9, assignedUsers: [] }] }),
    },
  }),
}));

const mockSave = vi.fn();
vi.mock("~/hooks/useProjectAccessForm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useProjectAccessForm")>()),
  useSaveProjectAccess: () => mockSave,
}));

const mockToast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: mockToast }));

// The two editors have their own coverage; here each shows the state it was
// handed and offers one edit.
vi.mock("~/app/[locale]/admin/projects/ProjectUserPermissions", () => ({
  ProjectUserPermissions: ({
    watch,
    setValue,
    projectId,
    lockedUserIds,
    restrictedRoleIds,
  }: any) => (
    <div
      data-testid="user-editor"
      data-project-id={projectId}
      data-locked={[...(lockedUserIds ?? [])].join(",")}
      data-restricted-roles={[...(restrictedRoleIds ?? [])].join(",")}
    >
      {JSON.stringify(watch("userPermissions"))}
      <button
        data-testid="add-user"
        onClick={() =>
          setValue(
            "userPermissions.u2",
            { accessType: "GLOBAL_ROLE", roleId: "NONE" },
            { shouldDirty: true }
          )
        }
      />
    </div>
  ),
}));
vi.mock("~/app/[locale]/admin/projects/ProjectGroupPermissions", () => ({
  ProjectGroupPermissions: ({ watch, lockedGroupIds }: any) => (
    <div
      data-testid="group-editor"
      data-locked={[...(lockedGroupIds ?? [])].join(",")}
    >
      {JSON.stringify(watch("groupPermissions"))}
    </div>
  ),
}));

import { ManageAccessDialog } from "./ManageAccessDialog";

const DEFAULT = { accessType: "PROJECT_DEFAULT", roleId: "NONE" };
const initial = {
  userPermissions: { u1: { accessType: "SPECIFIC_ROLE", roleId: "4" } },
  groupPermissions: { "9": DEFAULT },
};

describe("ManageAccessDialog", () => {
  const onClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockAssignments = [{ userId: "u1" }];
    mockGroupPermissions = [];
    mockSave.mockResolvedValue(true);
  });

  it("waits for the stored access before offering Save", () => {
    mockAssignments = undefined;
    render(
      <ManageAccessDialog projectId={42} isSystemAdmin onClose={onClose} />
    );
    expect(screen.queryByTestId("user-editor")).toBeNull();
    expect(screen.getByTestId("project-access-save-button")).toBeDisabled();
  });

  it("fills the user and group editors from what is stored", () => {
    render(
      <ManageAccessDialog projectId={42} isSystemAdmin onClose={onClose} />
    );
    expect(screen.getByTestId("user-editor")).toHaveTextContent(
      JSON.stringify(initial.userPermissions)
    );
    expect(screen.getByTestId("user-editor")).toHaveAttribute(
      "data-project-id",
      "42"
    );
  });

  it("saves the edit against the stored state, refreshes the roster and closes", async () => {
    render(
      <ManageAccessDialog projectId={42} isSystemAdmin onClose={onClose} />
    );
    fireEvent.click(screen.getByTestId("add-user"));
    fireEvent.click(screen.getByTestId("project-access-save-button"));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mockSave).toHaveBeenCalledWith({
      initial,
      submitted: {
        userPermissions: {
          ...initial.userPermissions,
          u2: { accessType: "GLOBAL_ROLE", roleId: "NONE" },
        },
        groupPermissions: initial.groupPermissions,
      },
      assignedUserIds: ["u1"],
    });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({
      queryKey: ["projectAccessRoster", 42],
    });
    expect(mockToast.success).toHaveBeenCalledWith(
      "admin.groups.projectMappings.saved"
    );
  });

  it("stays open and says so when a change could not be saved", async () => {
    mockSave.mockResolvedValue(false);
    render(
      <ManageAccessDialog projectId={42} isSystemAdmin onClose={onClose} />
    );
    fireEvent.click(screen.getByTestId("project-access-save-button"));

    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        "projects.settings.access.saveError"
      )
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(mockInvalidateQueries).toHaveBeenCalled();
  });

  it("limits anyone but a system admin to what the server lets them hand out", () => {
    const { unmount } = render(
      <ManageAccessDialog
        projectId={42}
        isSystemAdmin={false}
        onClose={onClose}
      />
    );
    const editor = screen.getByTestId("user-editor");
    expect(editor).toHaveAttribute("data-restricted-roles", "5");
    expect(editor).toHaveAttribute("data-locked", "u3");
    unmount();

    render(
      <ManageAccessDialog projectId={42} isSystemAdmin onClose={onClose} />
    );
    const adminEditor = screen.getByTestId("user-editor");
    expect(adminEditor).toHaveAttribute("data-restricted-roles", "");
    expect(adminEditor).toHaveAttribute("data-locked", "");
  });

  it("locks SCIM-mapped group grants for anyone but a system admin", () => {
    mockGroupPermissions = [
      {
        groupId: 9,
        accessType: "GLOBAL_ROLE",
        roleId: null,
        derivedFromMapping: true,
      },
    ];
    const { unmount } = render(
      <ManageAccessDialog
        projectId={42}
        isSystemAdmin={false}
        onClose={onClose}
      />
    );
    fireEvent.mouseDown(screen.getByTestId("project-access-tab-groups"));
    expect(screen.getByTestId("group-editor")).toHaveAttribute(
      "data-locked",
      "9"
    );
    unmount();

    render(
      <ManageAccessDialog projectId={42} isSystemAdmin onClose={onClose} />
    );
    fireEvent.mouseDown(screen.getByTestId("project-access-tab-groups"));
    expect(screen.getByTestId("group-editor")).toHaveAttribute(
      "data-locked",
      ""
    );
  });

  it("closes without saving on Cancel", () => {
    render(
      <ManageAccessDialog projectId={42} isSystemAdmin onClose={onClose} />
    );
    fireEvent.click(screen.getByTestId("project-access-cancel-button"));
    expect(onClose).toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
  });
});
