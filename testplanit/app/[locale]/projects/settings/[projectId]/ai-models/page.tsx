"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { Loading } from "@/components/Loading";
import { SwitchSetting } from "@/components/project-settings/SettingRow";
import { ProjectIcon } from "@/components/ProjectIcon";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { PageTitle, SectionHeader } from "@/components/ui/typography";
import { HelpPopover } from "@/components/ui/help-popover";
import { Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { notFound, useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ApplicationArea } from "~/zenstack/models";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { useRequireAuth } from "~/hooks/useRequireAuth";
import { FeatureOverrides } from "./feature-overrides";
import { ProjectAiModelSetting } from "./project-ai-model-setting";

export default function ProjectAiModelsPage() {
  const params = useParams();
  const projectId = parseInt(params.projectId as string);
  const { session, status, isLoading: isAuthLoading } = useRequireAuth();
  const t = useTranslations("projects.settings.aiModels");
  const tCommon = useTranslations("common");

  // Fetch project data (allow global admin access or project assignment)
  const { data: project, isLoading: projectLoading } = useClientQueries(
    schema
  ).projects.useFindFirst(
    {
      where: {
        id: projectId,
      },
      select: {
        id: true,
        name: true,
        iconUrl: true,
        promptConfigId: true,
        aiEnabled: true,
        aiUseSystemDefault: true,
        assignedUsers: {
          where: {
            user: {
              id: session?.user?.id || "",
            },
          },
          select: {
            user: {
              select: {
                access: true,
              },
            },
          },
        },
      },
    },
    {
      enabled: status === "authenticated", // Only query when session is authenticated
      retry: 3, // Retry a few times in case of race conditions
      retryDelay: 1000, // Wait 1 second between retries
    }
  );

  // Fetch available LLM integrations
  const { data: llmIntegrations, isLoading: integrationsLoading } =
    useClientQueries(schema).llmIntegration.useFindMany({
      where: {
        isDeleted: false,
        status: "ACTIVE",
      },
      include: {
        llmProviderConfig: true,
      },
      orderBy: {
        name: "asc",
      },
    });

  // Fetch project LLM integrations
  const {
    data: projectLlmIntegrations,
    isLoading: projectIntegrationsLoading,
  } = useClientQueries(schema).projectLlmIntegration.useFindMany({
    where: {
      projectId,
      isActive: true,
    },
    include: {
      llmIntegration: {
        include: {
          llmProviderConfig: true,
        },
      },
    },
  });

  const currentIntegration = projectLlmIntegrations?.[0];

  // Fetch available prompt configurations
  const { data: promptConfigs } = useClientQueries(
    schema
  ).promptConfig.useFindMany({
    where: { isDeleted: false, isActive: true },
    orderBy: { name: "asc" },
  });

  const { mutateAsync: updateProject } =
    useClientQueries(schema).projects.useUpdate();
  const [updatingPromptConfig, setUpdatingPromptConfig] = useState(false);
  const [updatingAiEnabled, setUpdatingAiEnabled] = useState(false);

  const handleAiEnabledChange = async (aiEnabled: boolean) => {
    setUpdatingAiEnabled(true);
    try {
      await updateProject({ where: { id: projectId }, data: { aiEnabled } });
      toast.success(
        t(aiEnabled ? "aiFeatures.turnedOn" : "aiFeatures.turnedOff")
      );
    } catch (error: any) {
      console.error("Error updating the project AI switch:", error);
      toast.error(tCommon("errors.error"), {
        description: error?.info?.message || error?.message,
      });
    } finally {
      setUpdatingAiEnabled(false);
    }
  };

  const handlePromptConfigChange = async (value: string) => {
    setUpdatingPromptConfig(true);
    try {
      await updateProject({
        where: { id: projectId },
        data: {
          promptConfigId: value === "system-default" ? null : value,
        },
      });
      toast.success(t("promptConfigChanged"));
    } catch (error: any) {
      console.error("Error updating prompt config:", error);
      toast.error(tCommon("errors.error"), {
        description: error?.info?.message || error?.message,
      });
    } finally {
      setUpdatingPromptConfig(false);
    }
  };

  // Check access to settings. `isProjectAdmin` resolves the full ladder that
  // `authorizeProjectAdminForProject` enforces server-side:
  // 1. System ADMIN users always have access
  // 2. System PROJECTADMIN users, on projects they are assigned to
  // 3. Users with a role with Settings canAddEdit on this specific project
  // 4. The project's creator
  // Tiers 3 and 4 were the standing TODO here, and 404'd until now.
  const { isProjectAdmin, isLoading: permissionsLoading } =
    useProjectPermissions(projectId, ApplicationArea.Settings);

  useEffect(() => {
    if (projectLoading || permissionsLoading || !session?.user) return;

    if (!project || !isProjectAdmin) {
      notFound();
    }
  }, [project, projectLoading, permissionsLoading, isProjectAdmin, session]);

  // Wait for session to load
  if (isAuthLoading) {
    return <Loading />;
  }

  // Wait for all data to load - this prevents the flash
  if (
    projectLoading ||
    permissionsLoading ||
    integrationsLoading ||
    projectIntegrationsLoading
  ) {
    return <Loading />;
  }

  // NOW check if project exists - only after loading is complete
  if (!project) {
    return (
      <Card className="flex h-full w-full min-w-[400px] flex-col">
        <CardContent className="flex h-full flex-col items-center justify-center">
          <PageTitle className="mb-2">
            {tCommon("errors.projectNotFound")}
          </PageTitle>
          <p className="text-muted-foreground">
            {tCommon("errors.projectNotFoundDescription")}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <main>
      <Card>
        <CardHeader className="w-full">
          <SectionHeader className="flex items-center gap-2">
            <CardTitle>{tCommon("pageTitles.aiModels")}</CardTitle>
            <HelpPopover helpKey="projectAiModels" />
          </SectionHeader>
          <CardDescription>
            <span className="flex items-center gap-2">
              <ProjectIcon iconUrl={project.iconUrl} />
              {project.name}
            </span>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <SwitchSetting
            id="project-ai-enabled"
            data-testid="project-ai-enabled-switch"
            checked={project.aiEnabled}
            onCheckedChange={handleAiEnabledChange}
            disabled={updatingAiEnabled}
            label={t("aiFeatures.label")}
            description={t("aiFeatures.description")}
          />

          <Card>
            <CardHeader>
              <CardTitle>{tCommon("labels.access.projectDefault")}</CardTitle>
              <CardDescription>
                {t("availableModelsDescription")}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {llmIntegrations && llmIntegrations.length > 0 ? (
                <ProjectAiModelSetting
                  projectId={projectId}
                  models={llmIntegrations.map((integration) => ({
                    id: integration.id,
                    name: integration.name,
                    provider: integration.provider,
                    isSystemDefault:
                      integration.llmProviderConfig?.isDefault ?? false,
                  }))}
                  currentModel={currentIntegration}
                  usesSystemDefault={project.aiUseSystemDefault}
                  disabled={!project.aiEnabled}
                />
              ) : (
                <div className="py-8 text-center text-muted-foreground">
                  {t("noModelsAvailable")}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t("promptConfig")}</CardTitle>
              <CardDescription>{t("promptConfigDescription")}</CardDescription>
            </CardHeader>
            <CardContent>
              <Select
                value={project.promptConfigId || "system-default"}
                onValueChange={handlePromptConfigChange}
                disabled={updatingPromptConfig || !project.aiEnabled}
              >
                <SelectTrigger
                  className="w-full md:w-100"
                  aria-label={t("promptConfig")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="system-default">
                    {t("useSystemDefault")}
                  </SelectItem>
                  {promptConfigs?.map((config) => (
                    <SelectItem key={config.id} value={config.id}>
                      {config.name}
                      {config.isDefault && (
                        <Tooltip>
                          <TooltipTrigger className="ms-1" asChild>
                            <Badge variant="secondary">
                              <Star className="h-3 w-3 fill-current" />
                            </Badge>
                          </TooltipTrigger>
                          <TooltipContent>
                            {tCommon("defaultOption")}
                          </TooltipContent>
                        </Tooltip>
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </CardContent>
          </Card>

          <FeatureOverrides
            projectId={projectId}
            integrations={llmIntegrations ?? []}
            projectDefaultIntegration={currentIntegration}
            systemDefaultIntegration={
              project.aiUseSystemDefault
                ? (llmIntegrations?.find(
                    (integration) => integration.llmProviderConfig?.isDefault
                  ) ?? null)
                : null
            }
            aiEnabled={project.aiEnabled}
            promptConfigId={project.promptConfigId ?? null}
          />
        </CardContent>
      </Card>
    </main>
  );
}
