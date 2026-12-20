import { AiModelNameDisplay } from "@/components/AiModelNameDisplay";
import { CodeRepositoryName } from "@/components/CodeRepositoryName";
import { DateFormatter } from "@/components/DateFormatter";
import { IssueTrackerNameDisplay } from "@/components/IssueTrackerNameDisplay";
import { RelativeTimeTooltip } from "@/components/RelativeTimeTooltip";
import { ProjectIcon } from "@/components/ProjectIcon";
import { CasesListDisplay } from "@/components/tables/CaseListDisplay";
import { GroupListDisplay } from "@/components/tables/GroupListDisplay";
import type { MilestonesWithTypes } from "@/components/tables/MilestoneListDisplay";
import { MilestonesCountDisplay } from "@/components/tables/MilestonesCountDisplay";
import { MilestoneTypeListDisplay } from "@/components/tables/MilestoneTypeListDisplay";
import { ProjectDefaultAccessDisplay } from "@/components/tables/ProjectDefaultAccessDisplay";
import { ProjectFeaturesDisplay } from "@/components/tables/ProjectFeaturesDisplay";
import { ProjectNameCell } from "@/components/tables/ProjectNameCell";
import { SessionsListDisplay } from "@/components/tables/SessionListDisplay";
import { TestRunsListDisplay } from "@/components/tables/TestRunsListDisplay";
import { UserListDisplay } from "@/components/tables/UserListDisplay";
import { UserNameCell } from "@/components/tables/UserNameCell";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type {
  Integration,
  MilestoneTypesAssignment,
  ProjectIntegration,
  Projects,
  User,
} from "~/zenstack/models";
import { ColumnDef } from "@/components/tables/tableFeatures";
import { actionsColumnSize } from "@/components/tables/tableStyles";
import { SquarePen, Trash } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";

export interface ExtendedProjects extends Projects {
  creator: User;
  assignedUsers: {
    userId: string;
    projectId: number;
  }[];
  milestones: MilestonesWithTypes[];
  milestoneTypes: MilestoneTypesAssignment[];
  projectIntegrations?: (ProjectIntegration & {
    integration: Integration;
  })[];
  groupPermissions: {
    groupId: number;
  }[];
  codeRepositoryConfigs: {
    id: number;
    repository: { name: string };
  }[];
  projectLlmIntegrations: {
    isActive: boolean;
    llmIntegration: { name: string; provider: string };
  }[];
  defaultRole?: { id: number; name: string } | null;
  _count?: { repositoryCases: number; testRuns: number; sessions: number };
  effectiveUserIds: string[];
}

export const useColumns = (
  userPreferences: any,
  handleToggleCompleted: (id: number, isCompleted: boolean) => void,
  handleOpenEditModal: (project: ExtendedProjects) => void,
  tCommon: ReturnType<typeof useTranslations<"common">>,
  onDeleteProject?: (project: ExtendedProjects) => void
): ColumnDef<ExtendedProjects>[] => {
  const tAi = useTranslations("projects.settings.aiModels");
  const tWizard = useTranslations("admin.projects.wizard");

  return useMemo(
    () => [
      {
        id: "name",
        accessorKey: "name",
        header: tCommon("name"),
        enableSorting: true,
        enableResizing: true,
        enableHiding: false,
        meta: { isPinned: "left" },
        size: 500,
        cell: ({ row }) => (
          <div className="flex items-start gap-1.5">
            <span className="mt-0.5 shrink-0">
              <ProjectIcon
                iconUrl={row.original.iconUrl}
                width={16}
                height={16}
              />
            </span>
            <ProjectNameCell
              value={row.original.name}
              projectId={row.original.id}
              note={row.original.note}
              size="sm"
            />
          </div>
        ),
      },
      {
        id: "defaultAccessType",
        accessorKey: "defaultAccessType",
        header: tCommon("labels.defaultProjectAccess"),
        enableSorting: true,
        enableResizing: true,
        size: 230,
        cell: ({ row }) => (
          <ProjectDefaultAccessDisplay
            accessType={row.original.defaultAccessType}
            role={row.original.defaultRole}
          />
        ),
      },
      {
        id: "users",
        accessorKey: "users",
        header: tCommon("fields.members"),
        enableSorting: true,
        enableResizing: true,
        enableHiding: true,
        size: 100,
        cell: ({ row }) => (
          <div className="text-center">
            <UserListDisplay
              filter={{ id: { in: row.original.effectiveUserIds } }}
            />
          </div>
        ),
      },
      {
        id: "groups",
        accessorKey: "groups",
        accessorFn: (row) => row.groupPermissions,
        header: tCommon("fields.groups"),
        enableSorting: false,
        enableResizing: true,
        size: 100,
        meta: { isVisible: false },
        cell: ({ row }) => (
          <div className="text-center">
            <GroupListDisplay groups={row.original.groupPermissions} />
          </div>
        ),
      },
      {
        id: "repositoryCases",
        accessorKey: "repositoryCases",
        accessorFn: (row) => row._count?.repositoryCases ?? 0,
        header: tCommon("fields.testCases"),
        enableSorting: true,
        enableResizing: true,
        size: 140,
        meta: { isVisible: false },
        cell: ({ row }) => (
          <div className="text-center">
            <CasesListDisplay
              count={row.original._count?.repositoryCases ?? 0}
              filter={{ projectId: row.original.id }}
            />
          </div>
        ),
      },
      {
        id: "testRuns",
        accessorKey: "testRuns",
        accessorFn: (row) => row._count?.testRuns ?? 0,
        header: tCommon("fields.testRuns"),
        enableSorting: true,
        enableResizing: true,
        size: 140,
        meta: { isVisible: false },
        cell: ({ row }) => (
          <div className="text-center">
            <TestRunsListDisplay
              count={row.original._count?.testRuns ?? 0}
              filter={{ projectId: row.original.id }}
            />
          </div>
        ),
      },
      {
        id: "sessions",
        accessorKey: "sessions",
        accessorFn: (row) => row._count?.sessions ?? 0,
        header: tCommon("fields.sessions"),
        enableSorting: true,
        enableResizing: true,
        size: 140,
        meta: { isVisible: false },
        cell: ({ row }) => (
          <div className="text-center">
            <SessionsListDisplay
              count={row.original._count?.sessions ?? 0}
              filter={{ projectId: row.original.id }}
            />
          </div>
        ),
      },
      {
        id: "milestoneTypes",
        accessorKey: "milestoneTypes",
        header: tCommon("fields.milestoneTypes"),
        enableSorting: true,
        enableResizing: true,
        size: 100,
        meta: { isVisible: false },
        cell: ({ row }) => (
          <div className="text-center">
            <MilestoneTypeListDisplay
              milestoneTypes={row.original.milestoneTypes}
            />
          </div>
        ),
      },
      {
        id: "milestones",
        accessorKey: "milestones",
        header: tCommon("fields.milestones"),
        enableSorting: true,
        enableResizing: true,
        size: 100,
        meta: { isVisible: false },
        cell: ({ row }) => (
          <div className="text-center">
            <MilestonesCountDisplay
              filter={{ projectId: row.original.id, isDeleted: false }}
              count={row.original.milestones?.length ?? 0}
            />
          </div>
        ),
      },
      {
        id: "integration",
        accessorKey: "projectIntegrations",
        header: tCommon("fields.issueTracker"),
        enableSorting: true,
        enableResizing: true,
        size: 150,
        cell: ({ row }) => {
          const activeIntegration = row.original.projectIntegrations?.find(
            (pi) => pi.isActive
          );
          if (!activeIntegration) {
            return (
              <span className="text-sm text-muted-foreground">
                {tCommon("status.notApplicable")}
              </span>
            );
          }
          return (
            <div className="whitespace-nowrap">
              <IssueTrackerNameDisplay
                name={activeIntegration.integration.name}
                provider={activeIntegration.integration.provider}
                settings={activeIntegration.integration.settings}
              />
            </div>
          );
        },
      },
      {
        id: "codeRepository",
        accessorKey: "codeRepositoryConfigs",
        header: tCommon("fields.codeRepository"),
        enableSorting: false,
        enableResizing: true,
        size: 150,
        meta: { isVisible: false },
        cell: ({ row }) => {
          const config = row.original.codeRepositoryConfigs?.[0];
          return (
            <div
              className="flex items-center gap-1"
              data-testid="code-repo-indicator"
              data-active={!!config}
            >
              <CodeRepositoryName
                name={
                  config
                    ? config.repository.name
                    : tCommon("status.notApplicable")
                }
                iconClassName={config ? "text-primary" : "opacity-25"}
                nameClassName="whitespace-nowrap"
              />
            </div>
          );
        },
      },
      {
        id: "aiModels",
        accessorKey: "projectLlmIntegrations",
        accessorFn: (row) => row.projectLlmIntegrations,
        header: tAi("defaultModel"),
        enableSorting: false,
        enableResizing: true,
        size: 190,
        cell: ({ row }) => {
          const activeModels = row.original.projectLlmIntegrations?.filter(
            (i) => i.isActive
          );
          const hasActive = activeModels && activeModels.length > 0;
          if (!row.original.aiEnabled) {
            return (
              <span
                className="text-sm text-muted-foreground"
                data-testid="ai-model-indicator"
                data-active={false}
              >
                {tCommon("status.disabled")}
              </span>
            );
          }
          if (!hasActive && row.original.aiUseSystemDefault) {
            return (
              <Badge
                variant="outline"
                data-testid="ai-model-indicator"
                data-active={true}
              >
                {tAi("systemDefault")}
              </Badge>
            );
          }
          if (!hasActive) {
            return (
              <span
                className="text-sm text-muted-foreground"
                data-testid="ai-model-indicator"
                data-active={false}
              >
                {tCommon("status.notApplicable")}
              </span>
            );
          }
          return (
            <div
              className="flex flex-wrap gap-x-3 gap-y-1 whitespace-nowrap"
              data-testid="ai-model-indicator"
              data-active={true}
            >
              {activeModels.map((m) => (
                <AiModelNameDisplay
                  key={m.llmIntegration.name}
                  name={m.llmIntegration.name}
                  provider={m.llmIntegration.provider}
                />
              ))}
            </div>
          );
        },
      },
      {
        id: "features",
        accessorKey: "features",
        accessorFn: (row) => row.id,
        header: tWizard("sections.features"),
        enableSorting: false,
        enableResizing: true,
        size: 170,
        meta: { isVisible: false },
        cell: ({ row }) => <ProjectFeaturesDisplay project={row.original} />,
      },
      {
        id: "isCompleted",
        accessorKey: "isCompleted",
        header: tCommon("fields.completed"),
        enableSorting: true,
        enableResizing: true,
        size: 100,
        cell: ({ row }) => (
          <div className="text-center">
            <Switch
              aria-label={tCommon("fields.completed")}
              checked={row.original.isCompleted}
              onCheckedChange={(checked) =>
                handleToggleCompleted(row.original.id, checked)
              }
            />
          </div>
        ),
      },
      {
        id: "completedAt",
        accessorKey: "completedAt",
        header: tCommon("fields.completedOn"),
        enableSorting: true,
        enableResizing: true,
        size: 100,
        meta: { isVisible: false },
        cell: ({ getValue }) => (
          <div className="whitespace-nowrap">
            <DateFormatter
              date={getValue() as Date | string}
              formatString={
                userPreferences.user.preferences?.dateFormat ||
                "MM_DD_YYYY_DASH"
              }
              timezone={userPreferences.user.preferences?.timezone || "Etc/UTC"}
            />
          </div>
        ),
      },
      {
        id: "createdAt",
        accessorKey: "createdAt",
        header: tCommon("fields.created"),
        enableSorting: true,
        enableResizing: true,
        size: 100,
        meta: { isVisible: false },
        cell: ({ getValue }) => {
          const date = getValue() as Date | string;
          return date ? (
            <div className="whitespace-nowrap">
              <RelativeTimeTooltip date={date} />
            </div>
          ) : null;
        },
      },
      {
        id: "createdBy",
        accessorKey: "createdBy",
        header: tCommon("fields.createdBy"),
        enableSorting: true,
        enableResizing: true,
        size: 150,
        meta: { isVisible: false },
        cell: (info) => <UserNameCell userId={info.row.original.creator.id} />,
      },
      {
        id: "actions",
        header: tCommon("actions.actionsLabel"),
        enableSorting: false,
        enableResizing: true,
        enableHiding: false,
        meta: { isPinned: "right" },
        size: actionsColumnSize(2),
        cell: ({ row }) => (
          <div className="flex justify-end gap-1 bg-primary-foreground whitespace-nowrap">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => handleOpenEditModal(row.original)}
              className="h-auto px-2 py-1"
              aria-label={tCommon("actions.edit")}
            >
              <SquarePen className="h-4 w-4" />
            </Button>
            <Button
              variant="destructive"
              size="icon"
              className="h-auto px-2 py-1"
              onClick={() => onDeleteProject?.(row.original)}
              aria-label={tCommon("actions.delete")}
            >
              <Trash className="h-4 w-4" />
            </Button>
          </div>
        ),
      },
    ],
    [
      userPreferences,
      handleToggleCompleted,
      handleOpenEditModal,
      tCommon,
      tAi,
      tWizard,
      onDeleteProject,
    ]
  );
};
