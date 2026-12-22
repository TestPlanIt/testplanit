import { render, renderHook, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ExtendedRoles, roleProjects, useColumns } from "./columns";

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}.${key}` : key,
}));

vi.mock("~/components/tables/RoleNameCell", () => ({
  RoleNameCell: ({ roleId }: { roleId: string }) => <span>{roleId}</span>,
}));

vi.mock("~/components/tables/UserListDisplay", () => ({
  UserListDisplay: ({ filter }: { filter: { roleId: number } }) => (
    <span data-testid="users">{filter.roleId}</span>
  ),
}));

vi.mock("~/components/tables/GroupListDisplay", () => ({
  GroupListDisplay: ({ groups }: { groups: { groupId: number }[] }) => (
    <span data-testid="groups">
      {groups.map((group) => group.groupId).join(",")}
    </span>
  ),
}));

vi.mock("~/components/tables/ProjectListDisplay", () => ({
  ProjectListDisplay: ({ projects }: { projects: { projectId: number }[] }) => (
    <span data-testid="projects">
      {projects.map((project) => project.projectId).join(",")}
    </span>
  ),
}));

const tCommon = ((key: string) => `common.${key}`) as any;

const role = (overrides: Partial<ExtendedRoles> = {}) =>
  ({
    id: 5,
    name: "Lead",
    isDefault: false,
    users: [],
    groupProjectPermissions: [],
    userProjectPermissions: [],
    defaultForProjects: [],
    ...overrides,
  }) as ExtendedRoles;

const columns = () =>
  renderHook(() => useColumns(vi.fn(), tCommon)).result.current;

const renderCell = (id: string, row: ExtendedRoles) => {
  const column = columns().find((candidate) => candidate.id === id)!;
  render(<>{(column.cell as any)({ row: { original: row } })}</>);
};

describe("roles table columns", () => {
  test("lists users, groups and projects before the actions", () => {
    expect(columns().map((column) => column.id)).toEqual([
      "name",
      "isDefault",
      "assignedUsers",
      "assignedGroups",
      "assignedProjects",
      "actions",
    ]);
    expect(
      columns()
        .filter((column) => String(column.id).startsWith("assigned"))
        .map((column) => column.header)
    ).toEqual([
      "common.fields.users",
      "common.fields.groups",
      "common.fields.projects",
    ]);
  });

  test("shows the groups that hold the role in a project", () => {
    renderCell(
      "assignedGroups",
      role({
        groupProjectPermissions: [
          { groupId: 3, projectId: 10 },
          { groupId: 4, projectId: 11 },
        ],
      })
    );

    expect(screen.getByTestId("groups")).toHaveTextContent("3,4");
  });

  test("shows each project the role is used in once", () => {
    renderCell(
      "assignedProjects",
      role({
        defaultForProjects: [{ id: 10 }],
        userProjectPermissions: [{ projectId: 10 }, { projectId: 12 }],
        groupProjectPermissions: [{ groupId: 3, projectId: 11 }],
      })
    );

    expect(screen.getByTestId("projects")).toHaveTextContent("10,12,11");
  });

  test("a role used nowhere has no projects", () => {
    expect(roleProjects(role())).toEqual([]);
  });
});
