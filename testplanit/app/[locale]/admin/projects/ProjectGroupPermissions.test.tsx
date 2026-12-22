import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/tables/GroupNameCell", () => ({
  GroupNameCell: ({ groupId }: { groupId: string }) => (
    <span>{`group ${groupId}`}</span>
  ),
}));
vi.mock("@/components/tables/RoleNameCell", () => ({
  RoleNameCell: ({ roleId }: { roleId: string }) => (
    <span>{`role ${roleId}`}</span>
  ),
}));
vi.mock("@/components/tables/UserListDisplay", () => ({
  UserListDisplay: () => null,
}));

// Radix Select doesn't open in jsdom; render each item as a clickable option
// that reports whether it is the selected value.
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  const SelectContext = React.createContext<{
    value?: string;
    onValueChange?: (value: string) => void;
  }>({});
  return {
    Select: ({ value, onValueChange, children }: any) => (
      <SelectContext.Provider value={{ value, onValueChange }}>
        {children}
      </SelectContext.Provider>
    ),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectSeparator: () => <hr />,
    SelectContent: ({ children }: any) => <div>{children}</div>,
    SelectItem: ({ value, children }: any) => {
      const select = React.useContext(SelectContext);
      return (
        <button
          type="button"
          role="option"
          aria-selected={select.value === value}
          data-value={value}
          onClick={() => select.onValueChange?.(value)}
        >
          {children}
        </button>
      );
    },
  };
});

import { ProjectGroupPermissions } from "./ProjectGroupPermissions";

const group = (id: number) => ({ id, name: `Group ${id}`, users: [] }) as any;
const role = (id: number, name: string) =>
  ({ id, name, isDefault: false }) as any;

function renderEditor(
  groupPermissions: Record<
    string,
    { accessType: string; roleId: string | null }
  >,
  props: Partial<Parameters<typeof ProjectGroupPermissions>[0]> = {}
) {
  const setValue = vi.fn();
  render(
    <ProjectGroupPermissions
      projectId={42}
      allGroups={Object.keys(groupPermissions).map((id) => group(Number(id)))}
      roles={[role(3, "Tester"), role(4, "Manager")]}
      control={{} as any}
      setValue={setValue}
      watch={(() => groupPermissions) as any}
      getValues={(() => groupPermissions) as any}
      defaultProjectAccessType={"GLOBAL_ROLE" as any}
      defaultProjectRoleId={null}
      {...props}
    />
  );
  return { setValue };
}

const choices = (groupId: string) =>
  within(screen.getByTestId(`project-group-access-row-${groupId}`))
    .getAllByRole("option")
    .map((option) => option.getAttribute("data-value"));

describe("ProjectGroupPermissions", () => {
  it("does not offer No Access, which a group cannot enforce", () => {
    renderEditor({
      "9": { accessType: "PROJECT_DEFAULT", roleId: "NONE" },
      "10": { accessType: "SPECIFIC_ROLE", roleId: "3" },
    });

    expect(choices("9")).toEqual([
      "PROJECT_DEFAULT",
      "GLOBAL_ROLE",
      "ROLE_3",
      "ROLE_4",
    ]);
    expect(choices("10")).toEqual(choices("9"));
  });

  it("keeps No Access listed for a group that already has it, so it can be changed", () => {
    const { setValue } = renderEditor({
      "9": { accessType: "NO_ACCESS", roleId: "NONE" },
    });

    const row = within(screen.getByTestId("project-group-access-row-9"));
    expect(choices("9")).toContain("NO_ACCESS");
    expect(
      row.getByRole("option", { selected: true }).getAttribute("data-value")
    ).toBe("NO_ACCESS");
    expect(row.getByText(/noAccessFromGroup$/)).toBeInTheDocument();

    fireEvent.click(
      row
        .getAllByRole("option")
        .find((o) => o.getAttribute("data-value") === "PROJECT_DEFAULT")!
    );
    expect(setValue).toHaveBeenCalledWith(
      "groupPermissions.9.accessType",
      "PROJECT_DEFAULT",
      { shouldDirty: true }
    );
  });

  it("leaves out the global role and restricted roles the viewer may not hand out", () => {
    renderEditor(
      {
        "9": { accessType: "PROJECT_DEFAULT", roleId: "NONE" },
        "10": { accessType: "SPECIFIC_ROLE", roleId: "4" },
      },
      {
        noGlobalRoleGroupIds: new Set(["9", "10"]),
        restrictedRoleIds: new Set([4]),
      }
    );

    expect(choices("9")).toEqual(["PROJECT_DEFAULT", "ROLE_3"]);
    // A group that already holds a restricted role still shows it.
    expect(choices("10")).toEqual(["PROJECT_DEFAULT", "ROLE_3", "ROLE_4"]);
  });
});
