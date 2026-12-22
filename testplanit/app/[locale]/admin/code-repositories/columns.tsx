"use client";

import { CodeRepositoryName } from "@/components/CodeRepositoryName";
import { DateFormatter } from "@/components/DateFormatter";
import {
  ConnectionAvailabilityDisplay,
  ConnectionAvailabilityHeader,
} from "@/components/tables/ConnectionAvailabilityDisplay";
import { ProjectListDisplay } from "@/components/tables/ProjectListDisplay";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ColumnDef } from "@/components/tables/tableFeatures";
import { Edit, Trash } from "lucide-react";
import { useTranslations } from "next-intl";

export interface CodeRepositoryRow {
  id: number;
  name: string;
  provider: string;
  settings: Record<string, string> | null;
  status: string;
  lastTestedAt: Date | string | null;
  createdAt: Date | string;
  projectConfigs?: { projectId: number }[];
  executionTargets?: { projectId: number }[];
  limitToProjects?: boolean;
  grants?: { projectId: number }[];
  [key: string]: any;
}

const providerLabel: Record<string, string> = {
  GITHUB: "GitHub",
  GITLAB: "GitLab",
  BITBUCKET: "Bitbucket",
  AZURE_DEVOPS: "Azure DevOps",
  GITEA: "Gitea / Forgejo / Gogs",
};

interface ColumnActions {
  onEdit: (repo: CodeRepositoryRow) => void;
  onDelete: (repo: CodeRepositoryRow) => void;
  onToggleStatus: (id: number, currentStatus: string) => void;
  tCommon: ReturnType<typeof useTranslations<"common">>;
  tGlobal: ReturnType<typeof useTranslations>;
  userPreferences?: {
    user: {
      preferences: { dateFormat?: string; timezone?: string };
    };
  };
}

export function getColumns({
  onEdit,
  onDelete,
  onToggleStatus,
  tCommon,
  tGlobal,
  userPreferences,
}: ColumnActions): ColumnDef<CodeRepositoryRow>[] {
  return [
    {
      id: "name",
      accessorKey: "name",
      header: () => (
        <div className="bg-primary-foreground">{tCommon("name")}</div>
      ),
      enableSorting: true,
      enableResizing: true,
      enableHiding: false,
      meta: { isPinned: "left" },
      size: 250,
      cell: ({ row }) => (
        <div className="flex items-center gap-2 bg-primary-foreground">
          <CodeRepositoryName
            name={row.original.name}
            nameClassName="font-medium"
          />
        </div>
      ),
    },
    {
      id: "provider",
      accessorKey: "provider",
      header: tCommon("fields.provider"),
      enableSorting: true,
      enableResizing: true,
      size: 150,
      cell: ({ row }) =>
        providerLabel[row.original.provider] ?? row.original.provider,
    },
    {
      id: "status",
      accessorKey: "status",
      header: tCommon("fields.isActive"),
      enableSorting: true,
      enableResizing: true,
      size: 120,
      cell: ({ row }) => {
        const status = row.original.status;
        if (status === "ERROR") {
          return (
            <div className="flex items-center gap-2">
              <Switch checked={false} disabled />
              <Badge variant="destructive">{tCommon("errors.error")}</Badge>
            </div>
          );
        }
        return (
          <Switch
            checked={status === "ACTIVE"}
            onCheckedChange={() => onToggleStatus(row.original.id, status)}
          />
        );
      },
    },
    {
      id: "projects",
      header: tCommon("fields.projects"),
      enableSorting: false,
      enableResizing: true,
      size: 75,
      cell: ({ row }) => {
        // A project connects to this repository through a QuickScript or
        // Impact configuration, or through an execution target that runs its
        // CI workflow. Merge and dedupe so a project counts once.
        const projectIds = new Set<number>();
        for (const { projectId } of row.original.projectConfigs || []) {
          projectIds.add(projectId);
        }
        for (const { projectId } of row.original.executionTargets || []) {
          projectIds.add(projectId);
        }

        if (projectIds.size === 0) {
          return null;
        }

        const projects = Array.from(projectIds, (projectId) => ({
          projectId,
        }));

        return <ProjectListDisplay projects={projects} usePopover={true} />;
      },
    },
    {
      id: "availableTo",
      header: () => <ConnectionAvailabilityHeader />,
      enableSorting: false,
      enableResizing: true,
      size: 170,
      cell: ({ row }) => (
        <ConnectionAvailabilityDisplay
          limitToProjects={row.original.limitToProjects}
          grants={row.original.grants}
        />
      ),
    },
    {
      id: "lastTestedAt",
      accessorKey: "lastTestedAt",
      header: tGlobal("repository.columns.testedOn"),
      enableSorting: true,
      enableResizing: true,
      size: 150,
      cell: ({ row }) => {
        const lastTestedAt = row.original.lastTestedAt;
        if (!lastTestedAt) {
          return (
            <span className="text-sm text-muted-foreground">
              {tCommon("never")}
            </span>
          );
        }
        return (
          <div className="whitespace-nowrap">
            <DateFormatter
              date={lastTestedAt}
              formatString={
                userPreferences?.user.preferences?.dateFormat ??
                "MM_DD_YYYY_DASH"
              }
              timezone={
                userPreferences?.user.preferences?.timezone ?? "Etc/UTC"
              }
            />
          </div>
        );
      },
    },
    {
      id: "createdAt",
      accessorKey: "createdAt",
      header: tCommon("fields.createdAt"),
      enableSorting: true,
      enableResizing: true,
      enableHiding: true,
      meta: { isVisible: false },
      size: 150,
      cell: ({ row }) => (
        <div className="whitespace-nowrap">
          <DateFormatter
            date={row.original.createdAt}
            formatString={
              userPreferences?.user.preferences?.dateFormat ?? "MM_DD_YYYY_DASH"
            }
            timezone={userPreferences?.user.preferences?.timezone ?? "Etc/UTC"}
          />
        </div>
      ),
    },
    {
      id: "actions",
      header: tCommon("actions.actionsLabel"),
      enableSorting: false,
      enableResizing: true,
      enableHiding: false,
      size: 100,
      meta: { isPinned: "right" },
      cell: ({ row }) => (
        <div className="flex justify-end gap-1 bg-primary-foreground whitespace-nowrap">
          <Button
            variant="outline"
            size="icon"
            className="h-auto px-2 py-1"
            onClick={() => onEdit(row.original)}
            aria-label={tCommon("actions.edit")}
          >
            <Edit className="h-4 w-4" />
          </Button>
          <Button
            variant="destructive"
            size="icon"
            className="h-auto px-2 py-1"
            onClick={() => onDelete(row.original)}
            aria-label={tCommon("actions.delete")}
          >
            <Trash className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];
}
