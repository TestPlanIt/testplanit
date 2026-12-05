import { DateFormatter } from "@/components/DateFormatter";
import { ProjectListDisplay } from "@/components/tables/ProjectListDisplay";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import type { LlmIntegration, LlmProviderConfig } from "~/zenstack/models";
import { ColumnDef } from "@/components/tables/tableFeatures";
import { CheckCircle, Edit, Sparkles, Trash, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { createContext, useContext, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { LlmProviderBadge } from "~/lib/llm/provider-styles";
import { TestLlmIntegration } from "./TestLlmIntegration";

export interface ExtendedLlmIntegration extends LlmIntegration {
  llmProviderConfig?: LlmProviderConfig | null;
  isConnected?: boolean;
  projectLlmIntegrations?: { projectId: number }[];
  llmFeatureConfigs?: { projectId: number }[];
}

/** Current spend per integration id, for the Budget Usage column. */
export const LlmSpendContext = createContext<Map<number, number>>(new Map());

function BudgetUsageCell({
  integrationId,
  budget,
}: {
  integrationId: number;
  budget: LlmProviderConfig["monthlyBudget"] | undefined;
}) {
  const usage = useContext(LlmSpendContext).get(integrationId) ?? 0;

  if (!budget || Number(budget) === 0) {
    return (
      <span className="text-sm text-muted-foreground">
        {`$${usage.toFixed(4)}`}
      </span>
    );
  }

  const percentage = (usage / Number(budget)) * 100;
  const isOverBudget = percentage > 100;

  return (
    <div className="space-y-1">
      <div className="text-sm" data-testid="llm-budget-usage">
        {`$${usage.toFixed(4)} / $${Number(budget).toFixed(2)}`}
      </div>
      <div className="w-24 h-2 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
        <div
          className={`h-full transition-all ${
            isOverBudget
              ? "bg-destructive"
              : percentage > 80
                ? "bg-warning"
                : "bg-success"
          }`}
          style={{ width: `${Math.min(percentage, 100)}%` }}
        />
      </div>
    </div>
  );
}

export const useColumns = (
  userPreferences: any,
  handleToggle: (
    id: number,
    key: string,
    value: boolean,
    llmProviderConfigId?: number
  ) => void,
  tCommon: ReturnType<typeof useTranslations<"common">>,
  t: ReturnType<typeof useTranslations<"admin.llm">>,
  totalIntegrations: number = 0,
  onEditIntegration?: (integration: ExtendedLlmIntegration) => void,
  onDeleteIntegration?: (integration: ExtendedLlmIntegration) => void
): ColumnDef<ExtendedLlmIntegration>[] => {
  return useMemo(
    () => [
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
        size: 190,
        cell: ({ row }) => (
          <div className="bg-primary-foreground flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-muted-foreground shrink-0" />
            <span className="font-medium">{row.original.name}</span>
          </div>
        ),
      },
      {
        id: "provider",
        accessorKey: "provider",
        header: tCommon("fields.provider"),
        enableSorting: true,
        enableResizing: true,
        size: 120,
        cell: ({ row }) => (
          <LlmProviderBadge provider={row.original.provider} />
        ),
      },
      {
        id: "status",
        accessorKey: "status",
        header: tCommon("actions.status"),
        enableSorting: true,
        enableResizing: true,
        size: 120,
        cell: ({ row }) => {
          const isActive = row.original.status === "ACTIVE";
          const isConnected = row.original.isConnected;

          return (
            <div className="flex items-center gap-2">
              <Badge variant={isActive ? "default" : "secondary"}>
                {row.original.status}
              </Badge>
              {isConnected !== undefined &&
                (isConnected ? (
                  <CheckCircle className="h-4 w-4 text-success" />
                ) : (
                  <XCircle className="h-4 w-4 text-destructive" />
                ))}
            </div>
          );
        },
      },

      {
        id: "projects",
        accessorKey: "projectLlmIntegrations",
        header: tCommon("fields.projects"),
        enableSorting: false,
        enableResizing: true,
        size: 75,
        cell: ({ row }) => {
          // A project connects to this LLM either by setting it as the project
          // default (projectLlmIntegrations) or by overriding a feature to use
          // it (llmFeatureConfigs). Merge and dedupe so a project counts once.
          const projectIds = new Set<number>();
          for (const { projectId } of row.original.projectLlmIntegrations ||
            []) {
            projectIds.add(projectId);
          }
          for (const { projectId } of row.original.llmFeatureConfigs || []) {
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
        id: "defaultModel",
        accessorKey: "llmProviderConfig.defaultModel",
        header: t("defaultModel"),
        enableSorting: false,
        enableResizing: true,
        size: 170,
        cell: ({ row }) => (
          <span className="text-sm text-muted-foreground">
            {row.original.llmProviderConfig?.defaultModel || t("notConfigured")}
          </span>
        ),
      },
      {
        id: "monthlyBudget",
        accessorKey: "llmProviderConfig.monthlyBudget",
        header: t("budgetUsage"),
        enableSorting: false,
        enableResizing: true,
        size: 180,
        cell: ({ row }) => (
          <BudgetUsageCell
            integrationId={row.original.id}
            budget={row.original.llmProviderConfig?.monthlyBudget}
          />
        ),
      },
      {
        id: "streamingEnabled",
        accessorKey: "llmProviderConfig.streamingEnabled",
        header: t("streaming"),
        enableSorting: false,
        enableResizing: true,
        enableHiding: true,
        meta: { isVisible: false },
        size: 100,
        cell: ({ row }) => (
          <div className="text-center">
            <Switch
              checked={
                row.original.llmProviderConfig?.streamingEnabled || false
              }
              onCheckedChange={(checked) =>
                handleToggle(
                  row.original.id,
                  "streamingEnabled",
                  checked,
                  row.original.llmProviderConfig?.id
                )
              }
            />
          </div>
        ),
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
        cell: ({ getValue, row: _row }) => (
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
        id: "updatedAt",
        accessorKey: "updatedAt",
        header: tCommon("fields.updatedAt"),
        enableSorting: true,
        enableResizing: true,
        enableHiding: true,
        meta: { isVisible: false },
        size: 150,
        cell: ({ getValue, row: _row }) => (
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
        id: "isDefault",
        accessorKey: "llmProviderConfig.isDefault",
        header: tCommon("fields.default"),
        enableSorting: false,
        enableResizing: true,
        size: 90,
        cell: ({ row }) => (
          <div className="text-center">
            <Switch
              checked={row.original.llmProviderConfig?.isDefault || false}
              disabled={row.original.llmProviderConfig?.isDefault}
              onCheckedChange={(checked) =>
                handleToggle(
                  row.original.id,
                  "isDefault",
                  checked,
                  row.original.llmProviderConfig?.id
                )
              }
            />
          </div>
        ),
      },
      {
        id: "actions",
        header: tCommon("actions.actionsLabel"),
        enableResizing: true,
        enableSorting: false,
        enableHiding: false,
        size: 150,
        meta: { isPinned: "right" },
        cell: ({ row }) => (
          <div className="bg-primary-foreground whitespace-nowrap flex justify-end gap-1">
            <TestLlmIntegration
              key={`test-${row.original.id}`}
              integration={row.original}
            />
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onEditIntegration?.(row.original)}
              className="px-2 py-1 h-auto"
              data-testid="llm-edit-button"
              aria-label={tCommon("actions.edit")}
            >
              <Edit className="h-4 w-4" />
            </Button>
            <Button
              variant="destructive"
              size="icon"
              onClick={() => onDeleteIntegration?.(row.original)}
              className="px-2 py-1 h-auto"
              disabled={
                row.original.llmProviderConfig?.isDefault &&
                totalIntegrations > 1
              }
              title={
                row.original.llmProviderConfig?.isDefault &&
                totalIntegrations > 1
                  ? t("delete.cannotDeleteDefault")
                  : undefined
              }
              data-testid="llm-delete-button"
              aria-label={tCommon("actions.delete")}
            >
              <Trash className="h-8 w-8 shrink-0" />
            </Button>
          </div>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      userPreferences,
      handleToggle,
      tCommon,
      t,
      totalIntegrations,
      onEditIntegration,
      onDeleteIntegration,
    ]
  );
};
