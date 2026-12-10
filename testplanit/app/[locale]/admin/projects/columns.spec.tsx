import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ExtendedProjects, useColumns } from "./columns";

// Mock next-intl
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}.${key}` : key,
}));

// Mock navigation (Link used by ProjectNameCell etc.)
vi.mock("~/lib/navigation", () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  useRouter: () => ({ push: vi.fn() }),
}));

// Mock ProjectIcon
vi.mock("@/components/ProjectIcon", () => ({
  ProjectIcon: () => <span data-testid="project-icon" />,
}));

// Mock ProjectNameCell
vi.mock("@/components/tables/ProjectNameCell", () => ({
  ProjectNameCell: ({ projectId }: { projectId: number }) => (
    <span data-testid={`project-name-cell-${projectId}`}>{projectId}</span>
  ),
}));

// Mock UserListDisplay
vi.mock("@/components/tables/UserListDisplay", () => ({
  UserListDisplay: () => <span data-testid="user-list-display" />,
}));

// Mock GroupListDisplay
vi.mock("@/components/tables/GroupListDisplay", () => ({
  GroupListDisplay: ({ groups }: { groups: { groupId: number }[] }) => (
    <span data-testid="group-list-display">{groups.length} groups</span>
  ),
}));

// Mock MilestonesCountDisplay
vi.mock("@/components/tables/MilestonesCountDisplay", () => ({
  MilestonesCountDisplay: () => <span data-testid="milestone-list-display" />,
}));
vi.mock("@/components/tables/MilestoneListDisplay", () => ({
  MilestonesWithTypes: {},
}));

// Mock MilestoneTypeListDisplay
vi.mock("@/components/tables/MilestoneTypeListDisplay", () => ({
  MilestoneTypeListDisplay: () => (
    <span data-testid="milestone-type-list-display" />
  ),
}));

vi.mock("@/components/tables/ProjectDefaultAccessDisplay", () => ({
  ProjectDefaultAccessDisplay: ({
    accessType,
    role,
  }: {
    accessType: string;
    role?: { name?: string } | null;
  }) => (
    <span data-testid="project-default-access">
      {accessType}:{role?.name ?? ""}
    </span>
  ),
}));

vi.mock("@/components/tables/ProjectFeaturesDisplay", () => ({
  ProjectFeaturesDisplay: ({
    project,
  }: {
    project: { requirementsEnabled: boolean; riskScoringEnabled: boolean };
  }) => (
    <span
      data-testid="project-features"
      data-requirements={String(project.requirementsEnabled)}
      data-risk={String(project.riskScoringEnabled)}
    />
  ),
}));

vi.mock("@/components/tables/CaseListDisplay", () => ({
  CasesListDisplay: ({
    count,
    filter,
  }: {
    count: number;
    filter: { projectId: number };
  }) => (
    <span data-testid="cases-count">
      {count} @{filter.projectId}
    </span>
  ),
}));

vi.mock("@/components/tables/TestRunsListDisplay", () => ({
  TestRunsListDisplay: ({
    count,
    filter,
  }: {
    count: number;
    filter: { projectId: number };
  }) => (
    <span data-testid="runs-count">
      {count} @{filter.projectId}
    </span>
  ),
}));

vi.mock("@/components/tables/SessionListDisplay", () => ({
  SessionsListDisplay: ({
    count,
    filter,
  }: {
    count: number;
    filter: { projectId: number };
  }) => (
    <span data-testid="sessions-count">
      {count} @{filter.projectId}
    </span>
  ),
}));

vi.mock("@/components/IssueTrackerNameDisplay", () => ({
  IssueTrackerNameDisplay: ({
    name,
    provider,
  }: {
    name: string;
    provider: string;
  }) => (
    <span data-testid="issue-tracker-name">
      {provider}:{name}
    </span>
  ),
}));

// Mock UserNameCell
vi.mock("@/components/tables/UserNameCell", () => ({
  UserNameCell: ({ userId }: { userId: string }) => (
    <span data-testid={`user-name-cell-${userId}`}>{userId}</span>
  ),
}));

// Mock DateFormatter
vi.mock("@/components/DateFormatter", () => ({
  DateFormatter: () => <span data-testid="date-formatter" />,
}));

// Mock Switch
vi.mock("@/components/ui/switch", () => ({
  Switch: ({ checked }: { checked: boolean }) => (
    <input type="checkbox" data-testid="switch" defaultChecked={checked} />
  ),
}));

vi.mock("@/components/AiModelNameDisplay", () => ({
  AiModelNameDisplay: ({
    name,
    provider,
  }: {
    name: string;
    provider?: string;
  }) => <span data-testid={`ai-model-${provider}`}>{name}</span>,
}));

const mockTranslations = ((key: string) => key) as ReturnType<
  typeof import("next-intl").useTranslations<"common">
>;
const mockUserPreferences = {
  user: { preferences: { dateFormat: "MM_DD_YYYY_DASH", timezone: "Etc/UTC" } },
};
const mockToggleCompleted = vi.fn();
const mockOpenEditModal = vi.fn();

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

function renderCell(
  columns: ReturnType<typeof useColumns>,
  columnId: string,
  row: ExtendedProjects
) {
  const column = columns.find((c) => c.id === columnId);
  if (!column || !column.cell) {
    throw new Error(`Column "${columnId}" not found or has no cell renderer`);
  }

  const cellFn = column.cell as (info: any) => React.ReactNode;
  const queryClient = makeQueryClient();

  return render(
    <QueryClientProvider client={queryClient}>
      {cellFn({
        row: { original: row },
        getValue: () =>
          row[(column as any).accessorKey as keyof ExtendedProjects],
      })}
    </QueryClientProvider>
  );
}

const testProject: ExtendedProjects = {
  id: 1,
  name: "Test Project",
  riskScoringEnabled: true,
  riskWeights: null,
  riskPriorityWeights: null,
  riskCriticalityFieldId: null,
  key: null,
  note: null,
  iconUrl: null,
  isDeleted: false,
  deletedAt: null,
  deletedById: null,
  isCompleted: false,
  isDemo: false,
  completedAt: null,
  createdAt: new Date(),
  createdBy: "user-1",
  defaultRoleId: null,
  defaultAccessType: "DEFAULT",
  docs: null,
  promptConfigId: null,
  defaultCaseExportTemplateId: null,
  defaultTemplateId: null,
  quickScriptEnabled: false,
  impactEnabled: false,
  aiEnabled: true,
  aiUseSystemDefault: false,
  failureTriageEnabled: true,
  failureTriageAutoClassify: true,
  quarantineAutoRelease: true,
  quarantineAutoReleasePasses: 5,
  junitIterationPropertyNames: [],
  reviewWorkflowEnabled: true,
  requireResultFlipJustification: false,
  editResultsDurationSeconds: null,
  revertDecisionDurationSeconds: null,
  requireIssueOnFailure: false,
  excludeNotStartedFromRuns: false,
  requirementsEnabled: false,
  autoLockCompositionOnInProgress: false,
  enforceCaseDependencies: false,
  abandonedRunIdleMinutes: null,
  abandonedRunStateId: null,
  creator: {
    id: "user-1",
    name: "Test User",
    email: "test@example.com",
  } as any,
  assignedUsers: [
    { userId: "user-1", projectId: 1 },
    { userId: "user-2", projectId: 1 },
  ],
  groupPermissions: [{ groupId: 10 }, { groupId: 20 }],
  codeRepositoryConfigs: [{ id: 1, repository: { name: "my-github-repo" } }],
  projectLlmIntegrations: [
    { isActive: true, llmIntegration: { name: "GPT-4o", provider: "OPENAI" } },
  ],
  milestones: [],
  milestoneTypes: [],
  projectIntegrations: [],
  effectiveUserIds: ["user-1", "user-2"],
};

const projectWithNoGroups: ExtendedProjects = {
  ...testProject,
  id: 2,
  name: "No Groups Project",
  groupPermissions: [],
};

const projectWithNoIntegrations: ExtendedProjects = {
  ...testProject,
  id: 3,
  name: "No Integrations Project",
  codeRepositoryConfigs: [],
  projectLlmIntegrations: [],
};

describe("Projects columns", () => {
  const { result } = renderHook(() =>
    useColumns(
      mockUserPreferences,
      mockToggleCompleted,
      mockOpenEditModal,
      mockTranslations
    )
  );
  const columns = result.current;

  describe("column definitions", () => {
    test("includes groups column", () => {
      const columnIds = columns.map((c) => c.id);
      expect(columnIds).toContain("groups");
    });

    test("shows the lean set by default and keeps the rest one click away", () => {
      const shownByDefault = columns
        .filter((c) => (c.meta as any)?.isVisible !== false)
        .map((c) => c.id);
      expect(shownByDefault).toEqual([
        "name",
        "defaultAccessType",
        "users",
        "integration",
        "aiModels",
        "isCompleted",
        "actions",
      ]);

      const hiddenByDefault = columns
        .filter((c) => (c.meta as any)?.isVisible === false)
        .map((c) => c.id);
      expect(hiddenByDefault).toEqual([
        "groups",
        "repositoryCases",
        "testRuns",
        "sessions",
        "milestoneTypes",
        "milestones",
        "codeRepository",
        "features",
        "completedAt",
        "createdAt",
        "createdBy",
      ]);
      for (const id of hiddenByDefault) {
        expect(columns.find((c) => c.id === id)!.enableHiding).not.toBe(false);
      }
    });

    test("groups column appears after users and before the content counts", () => {
      const columnIds = columns.map((c) => c.id);
      const usersIndex = columnIds.indexOf("users");
      const groupsIndex = columnIds.indexOf("groups");
      const casesIndex = columnIds.indexOf("repositoryCases");

      expect(groupsIndex).toBe(usersIndex + 1);
      expect(groupsIndex).toBe(casesIndex - 1);
    });

    test("groups column is not sortable", () => {
      const groupsCol = columns.find((c) => c.id === "groups")!;
      expect(groupsCol.enableSorting).toBe(false);
    });

    test("name column is pinned left and not hideable", () => {
      const nameCol = columns.find((c) => c.id === "name")!;
      expect(nameCol.enableHiding).toBe(false);
      expect((nameCol.meta as any)?.isPinned).toBe("left");
    });

    test("actions column is pinned right and not hideable", () => {
      const actionsCol = columns.find((c) => c.id === "actions")!;
      expect(actionsCol.enableHiding).toBe(false);
      expect((actionsCol.meta as any)?.isPinned).toBe("right");
    });
  });

  describe("groups column cell", () => {
    test("renders GroupListDisplay with group permissions", () => {
      renderCell(columns, "groups", testProject);

      const display = screen.getByTestId("group-list-display");
      expect(display).toBeInTheDocument();
      expect(display).toHaveTextContent("2 groups");
    });

    test("renders GroupListDisplay with empty permissions", () => {
      renderCell(columns, "groups", projectWithNoGroups);

      const display = screen.getByTestId("group-list-display");
      expect(display).toBeInTheDocument();
      expect(display).toHaveTextContent("0 groups");
    });
  });

  describe("column definitions - new indicator columns", () => {
    test("includes codeRepository and aiModels columns", () => {
      const columnIds = columns.map((c) => c.id);
      expect(columnIds).toContain("codeRepository");
      expect(columnIds).toContain("aiModels");
    });

    test("codeRepository and aiModels columns are not sortable", () => {
      const codeRepoCol = columns.find((c) => c.id === "codeRepository")!;
      const aiModelsCol = columns.find((c) => c.id === "aiModels")!;
      expect(codeRepoCol.enableSorting).toBe(false);
      expect(aiModelsCol.enableSorting).toBe(false);
    });
  });

  describe("codeRepository column cell", () => {
    test("renders active indicator with repo name when configured", () => {
      renderCell(columns, "codeRepository", testProject);

      const indicator = screen.getByTestId("code-repo-indicator");
      expect(indicator).toHaveAttribute("data-active", "true");
      expect(screen.getByText("my-github-repo")).toBeInTheDocument();
    });

    test("renders inactive indicator with N/A when no repo configured", () => {
      renderCell(columns, "codeRepository", projectWithNoIntegrations);

      const indicator = screen.getByTestId("code-repo-indicator");
      expect(indicator).toHaveAttribute("data-active", "false");
      expect(screen.getByText("status.notApplicable")).toBeInTheDocument();
    });
  });

  describe("aiModels column cell", () => {
    test("renders active indicator when LLM integration is active", () => {
      renderCell(columns, "aiModels", testProject);

      const indicator = screen.getByTestId("ai-model-indicator");
      expect(indicator).toBeInTheDocument();
      expect(indicator).toHaveAttribute("data-active", "true");
    });

    test("renders inactive indicator when no LLM integrations exist", () => {
      renderCell(columns, "aiModels", projectWithNoIntegrations);

      const indicator = screen.getByTestId("ai-model-indicator");
      expect(indicator).toBeInTheDocument();
      expect(indicator).toHaveAttribute("data-active", "false");
    });

    test("renders inactive indicator when LLM integrations exist but none active", () => {
      const projectInactiveLlm: ExtendedProjects = {
        ...testProject,
        projectLlmIntegrations: [
          {
            isActive: false,
            llmIntegration: { name: "Claude", provider: "ANTHROPIC" },
          },
        ],
      };
      renderCell(columns, "aiModels", projectInactiveLlm);

      const indicator = screen.getByTestId("ai-model-indicator");
      expect(indicator).toHaveAttribute("data-active", "false");
    });

    test("shows a project with AI switched off as disabled, whatever model it has", () => {
      renderCell(columns, "aiModels", { ...testProject, aiEnabled: false });

      const indicator = screen.getByTestId("ai-model-indicator");
      expect(indicator).toHaveAttribute("data-active", "false");
      expect(indicator).toHaveTextContent("status.disabled");
      expect(screen.queryByTestId("ai-model-OPENAI")).not.toBeInTheDocument();
    });

    test("shows a project that uses the system default model", () => {
      renderCell(columns, "aiModels", {
        ...projectWithNoIntegrations,
        aiUseSystemDefault: true,
      });

      const indicator = screen.getByTestId("ai-model-indicator");
      expect(indicator).toHaveAttribute("data-active", "true");
      expect(indicator).toHaveTextContent("systemDefault");
    });

    test("shows the model by name behind its provider when active", () => {
      renderCell(columns, "aiModels", testProject);

      expect(screen.getByTestId("ai-model-OPENAI")).toHaveTextContent("GPT-4o");
    });

    test("shows every active model and leaves inactive ones out", () => {
      const projectMultiLlm: ExtendedProjects = {
        ...testProject,
        projectLlmIntegrations: [
          {
            isActive: true,
            llmIntegration: { name: "GPT-4o", provider: "OPENAI" },
          },
          {
            isActive: true,
            llmIntegration: { name: "Claude", provider: "ANTHROPIC" },
          },
          {
            isActive: false,
            llmIntegration: { name: "Inactive Model", provider: "OLLAMA" },
          },
        ],
      };
      renderCell(columns, "aiModels", projectMultiLlm);

      expect(screen.getByTestId("ai-model-OPENAI")).toHaveTextContent("GPT-4o");
      expect(screen.getByTestId("ai-model-ANTHROPIC")).toHaveTextContent(
        "Claude"
      );
      expect(screen.queryByTestId("ai-model-OLLAMA")).not.toBeInTheDocument();
    });

    test("shows N/A when no AI model configured", () => {
      renderCell(columns, "aiModels", projectWithNoIntegrations);

      expect(screen.getByText("status.notApplicable")).toBeInTheDocument();
    });
  });

  describe("defaultAccessType column cell", () => {
    test("names the role when the project gives everyone a specific role", () => {
      renderCell(columns, "defaultAccessType", {
        ...testProject,
        defaultAccessType: "SPECIFIC_ROLE",
        defaultRole: { id: 7, name: "Tester" },
      } as ExtendedProjects);

      expect(screen.getByTestId("project-default-access")).toHaveTextContent(
        "SPECIFIC_ROLE:Tester"
      );
    });

    test("passes the access type through for a project without a role", () => {
      renderCell(columns, "defaultAccessType", {
        ...testProject,
        defaultAccessType: "NO_ACCESS",
        defaultRole: null,
      } as ExtendedProjects);

      expect(screen.getByTestId("project-default-access")).toHaveTextContent(
        "NO_ACCESS:"
      );
    });
  });

  describe("content count column cells", () => {
    const counted = {
      ...testProject,
      _count: { repositoryCases: 12, testRuns: 3, sessions: 0 },
    } as ExtendedProjects;

    test("show each count and scope its list to the project", () => {
      renderCell(columns, "repositoryCases", counted);
      expect(screen.getByTestId("cases-count")).toHaveTextContent("12 @1");
      renderCell(columns, "testRuns", counted);
      expect(screen.getByTestId("runs-count")).toHaveTextContent("3 @1");
      renderCell(columns, "sessions", counted);
      expect(screen.getByTestId("sessions-count")).toHaveTextContent("0 @1");
    });

    test("sort by the count, and read it as zero when it was not loaded", () => {
      for (const id of ["repositoryCases", "testRuns", "sessions"]) {
        const column = columns.find((c) => c.id === id)! as any;
        expect(column.enableSorting).toBe(true);
        expect(column.accessorFn(testProject)).toBe(0);
      }
      const cases = columns.find((c) => c.id === "repositoryCases")! as any;
      expect(cases.accessorFn(counted)).toBe(12);
    });
  });

  describe("features column cell", () => {
    test("hands the project's switches to the features display", () => {
      renderCell(columns, "features", {
        ...testProject,
        requirementsEnabled: true,
        riskScoringEnabled: false,
      } as ExtendedProjects);

      const display = screen.getByTestId("project-features");
      expect(display).toHaveAttribute("data-requirements", "true");
      expect(display).toHaveAttribute("data-risk", "false");
    });
  });

  describe("integration column cell", () => {
    test("shows the active tracker by name with its own type", () => {
      renderCell(columns, "integration", {
        ...testProject,
        projectIntegrations: [
          {
            isActive: false,
            integration: { name: "Old Jira", provider: "JIRA", settings: null },
          },
          {
            isActive: true,
            integration: {
              name: "Team GitLab",
              provider: "GITLAB",
              settings: { platform: "gitlab" },
            },
          },
        ],
      } as unknown as ExtendedProjects);

      expect(screen.getByTestId("issue-tracker-name")).toHaveTextContent(
        "GITLAB:Team GitLab"
      );
    });

    test("shows N/A for a project with no active tracker", () => {
      renderCell(columns, "integration", {
        ...testProject,
        projectIntegrations: [],
      } as ExtendedProjects);

      expect(screen.queryByTestId("issue-tracker-name")).toBeNull();
      expect(screen.getByText("status.notApplicable")).toBeInTheDocument();
    });
  });

  describe("accessorFn", () => {
    test("groups accessorFn returns groupPermissions array", () => {
      const groupsCol = columns.find((c) => c.id === "groups")!;
      const accessorFn = (groupsCol as any).accessorFn;
      expect(accessorFn(testProject)).toBe(testProject.groupPermissions);
    });

    test("aiModels accessorFn returns projectLlmIntegrations array", () => {
      const aiCol = columns.find((c) => c.id === "aiModels")!;
      const accessorFn = (aiCol as any).accessorFn;
      expect(accessorFn(testProject)).toBe(testProject.projectLlmIntegrations);
    });
  });
});
