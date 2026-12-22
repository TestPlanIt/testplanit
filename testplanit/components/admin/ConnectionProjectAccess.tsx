"use client";

import { ProjectIcon } from "@/components/ProjectIcon";
import { SwitchSetting } from "@/components/project-settings/SettingRow";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MultiAsyncCombobox } from "@/components/ui/multi-async-combobox";
import { Text } from "@/components/ui/typography";
import { useQueryClient } from "@tanstack/react-query";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "~/lib/basePath";
import { schema } from "~/zenstack/schema";

/** The two kinds of connection a system administrator can limit to projects. */
export type ConnectionKind = "integration" | "codeRepository";

export interface ConnectionAccessGrant {
  projectId: number;
  /** As typed: names or patterns separated by commas. Integrations only. */
  externalProjects: string;
}

export interface ConnectionAccessValue {
  limitToProjects: boolean;
  grants: ConnectionAccessGrant[];
}

/** What saving the list would switch off, by name, as the preview route answers. */
export interface ConnectionAccessImpact {
  /** Projects that lose the integration. */
  projectLinks?: { projectId: number; projectName: string }[];
  /** External projects that stop being linked, and in which project. */
  externalProjectLinks?: {
    projectId: number;
    projectName: string;
    externalProjectName: string;
  }[];
  /** QuickScript and Impact Analysis configurations that stop working. */
  projectConfigs?: {
    projectId: number;
    projectName: string;
    purpose: "QUICKSCRIPT" | "IMPACT";
  }[];
  /** Execution targets that are switched off. */
  executionTargets?: { projectId: number; projectName: string; name: string }[];
}

const OPEN_TO_ALL: ConnectionAccessValue = {
  limitToProjects: false,
  grants: [],
};

const ROUTE: Record<ConnectionKind, string> = {
  integration: "/api/admin/integrations",
  codeRepository: "/api/admin/code-repositories",
};

// Every model whose rows saving a list can change.
const MODELS_TO_REFRESH = new Set([
  "Integration",
  "IntegrationGrant",
  "ProjectIntegration",
  "IntegrationProject",
  "CodeRepository",
  "CodeRepositoryGrant",
  "ProjectCodeRepositoryConfig",
  "ExecutionTarget",
  "WebhookConfig",
]);

export function splitExternalProjects(text: string): string[] {
  return text
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function requestBody(kind: ConnectionKind, value: ConnectionAccessValue) {
  return kind === "integration"
    ? {
        limitToProjects: value.limitToProjects,
        grants: value.limitToProjects
          ? value.grants.map((grant) => ({
              projectId: grant.projectId,
              externalProjects: splitExternalProjects(grant.externalProjects),
            }))
          : [],
      }
    : {
        limitToProjects: value.limitToProjects,
        projectIds: value.limitToProjects
          ? value.grants.map((grant) => grant.projectId)
          : [],
      };
}

/**
 * The list of projects that may use a connection, for the connection's Add
 * and Edit dialogs: what is stored, what the administrator has changed, what
 * saving that would switch off, and the save itself.
 */
export function useConnectionProjectAccess(
  kind: ConnectionKind,
  connectionId: number | null | undefined,
  open: boolean
) {
  const queryClient = useQueryClient();
  const queries = useClientQueries(schema);
  const id = connectionId ?? 0;
  const isIntegration = kind === "integration";

  const { data: integration, isLoading: integrationLoading } =
    queries.integration.useFindUnique(
      {
        where: { id },
        select: {
          limitToProjects: true,
          grants: { select: { projectId: true, externalProjects: true } },
        },
      },
      { enabled: open && id > 0 && isIntegration }
    );
  const { data: repository, isLoading: repositoryLoading } =
    queries.codeRepository.useFindUnique(
      {
        where: { id },
        select: {
          limitToProjects: true,
          grants: { select: { projectId: true } },
        },
      },
      { enabled: open && id > 0 && !isIntegration }
    );

  const stored = useMemo<ConnectionAccessValue | null>(() => {
    if (id <= 0) return OPEN_TO_ALL;
    if (isIntegration) {
      return integration
        ? {
            limitToProjects: integration.limitToProjects,
            grants: integration.grants.map((grant) => ({
              projectId: grant.projectId,
              externalProjects: grant.externalProjects.join(", "),
            })),
          }
        : null;
    }
    return repository
      ? {
          limitToProjects: repository.limitToProjects,
          grants: repository.grants.map((grant) => ({
            projectId: grant.projectId,
            externalProjects: "",
          })),
        }
      : null;
  }, [id, isIntegration, integration, repository]);

  const [value, setValue] = useState<ConnectionAccessValue>(OPEN_TO_ALL);
  const [impact, setImpact] = useState<ConnectionAccessImpact | null>(null);

  // Start from what is stored each time the dialog opens on a connection.
  const loadedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      loadedFor.current = null;
      return;
    }
    const key = `${kind}:${id}`;
    if (stored && loadedFor.current !== key) {
      loadedFor.current = key;
      setValue(stored);
      setImpact(null);
    }
  }, [open, kind, id, stored]);

  const storedBody = stored ? JSON.stringify(requestBody(kind, stored)) : null;
  const body = JSON.stringify(requestBody(kind, value));
  const dirty = storedBody !== null && storedBody !== body;

  // Ask what a changed list would switch off, shortly after the last edit.
  useEffect(() => {
    if (!open || id <= 0 || !dirty) {
      setImpact(null);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    // One more try after a failed request, so a passing fault does not hide
    // what the save would switch off.
    const ask = async (attemptsLeft: number) => {
      try {
        const response = await apiFetch(
          `${ROUTE[kind]}/${id}/grants?preview=1`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body,
          }
        );
        if (cancelled) return;
        if (!response.ok)
          throw new Error(`preview answered ${response.status}`);
        const data = (await response.json()) as {
          switchedOff?: ConnectionAccessImpact;
        };
        if (!cancelled) setImpact(data.switchedOff ?? null);
      } catch {
        if (cancelled) return;
        if (attemptsLeft > 0) {
          timer = setTimeout(() => void ask(attemptsLeft - 1), 1500);
        } else {
          setImpact(null);
        }
      }
    };
    timer = setTimeout(() => void ask(1), 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, id, kind, dirty, body]);

  /**
   * Store the list for the connection, whose id is only known after a new
   * connection is created. Nothing is sent when nothing changed.
   */
  const save = useCallback(
    async (savedId: number): Promise<boolean> => {
      const unchanged =
        id > 0
          ? !dirty
          : body === JSON.stringify(requestBody(kind, OPEN_TO_ALL));
      if (unchanged) return true;
      const response = await apiFetch(`${ROUTE[kind]}/${savedId}/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body,
      });
      await queryClient.invalidateQueries({
        predicate: (query) =>
          Array.isArray(query.queryKey) &&
          query.queryKey[0] === "zenstack" &&
          MODELS_TO_REFRESH.has(query.queryKey[1] as string),
      });
      return response.ok;
    },
    [id, dirty, body, kind, queryClient]
  );

  return {
    value,
    setValue,
    impact,
    save,
    isLoading:
      id > 0 && (isIntegration ? integrationLoading : repositoryLoading),
  };
}

interface ConnectionProjectAccessFieldProps {
  kind: ConnectionKind;
  value: ConnectionAccessValue;
  onChange: (value: ConnectionAccessValue) => void;
  impact: ConnectionAccessImpact | null;
  disabled?: boolean;
  /**
   * False for an integration that has no external projects to choose from
   * (a Simple URL integration): only the projects are asked for.
   */
  externalProjects?: boolean;
}

type ProjectOption = { id: number; name: string; iconUrl: string | null };

const IMPACT_KEYS = [
  "projectLinks",
  "externalProjectLinks",
  "projectConfigs",
  "executionTargets",
] as const;

/**
 * "Limit to selected projects" with the Projects field the other
 * administration dialogs use. For an integration, each selected project can
 * also be held to some of the connection's external projects.
 */
export function ConnectionProjectAccessField({
  kind,
  value,
  onChange,
  impact,
  disabled,
  externalProjects = true,
}: ConnectionProjectAccessFieldProps) {
  const t = useTranslations("admin.connectionAccess");
  const tCommon = useTranslations("common");

  const { data: projects } = useClientQueries(schema).projects.useFindMany({
    orderBy: { name: "asc" },
    where: { isDeleted: false },
    select: { id: true, name: true, iconUrl: true },
  });

  const fetchProjectOptions = useCallback(
    (query: string, page: number, pageSize: number) => {
      const q = query.toLowerCase();
      const filtered = (projects ?? []).filter((project) =>
        project.name.toLowerCase().includes(q)
      );
      return Promise.resolve({
        results: filtered.slice(page * pageSize, page * pageSize + pageSize),
        total: filtered.length,
      });
    },
    [projects]
  );

  const granted = new Map(
    value.grants.map((grant) => [grant.projectId, grant.externalProjects])
  );
  const selectedProjects = (projects ?? []).filter((project) =>
    granted.has(project.id)
  );
  const impactLines = IMPACT_KEYS.filter(
    (key) => (impact?.[key]?.length ?? 0) > 0
  );
  const iconOf = (projectId: number) =>
    projects?.find((project) => project.id === projectId)?.iconUrl ?? null;
  const projectName = (projectId: number, name: string) => (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <ProjectIcon iconUrl={iconOf(projectId)} width={14} height={14} />
      <span className="break-words">{name}</span>
    </span>
  );
  // What each kind of entry is called, and whose it is.
  const impactEntries = (key: (typeof IMPACT_KEYS)[number]) => {
    switch (key) {
      case "projectLinks":
        return (impact?.projectLinks ?? []).map((entry) => ({
          key: `p${entry.projectId}`,
          node: projectName(entry.projectId, entry.projectName),
        }));
      case "externalProjectLinks":
        return (impact?.externalProjectLinks ?? []).map((entry) => ({
          key: `e${entry.projectId}:${entry.externalProjectName}`,
          node: (
            <>
              <span className="break-words">{entry.externalProjectName}</span>
              <span className="opacity-80">
                {projectName(entry.projectId, entry.projectName)}
              </span>
            </>
          ),
        }));
      case "projectConfigs":
        return (impact?.projectConfigs ?? []).map((entry) => ({
          key: `c${entry.projectId}:${entry.purpose}`,
          node: (
            <>
              {projectName(entry.projectId, entry.projectName)}
              <span className="opacity-80">
                {tCommon(
                  entry.purpose === "IMPACT"
                    ? "pageTitles.impact"
                    : "pageTitles.quickscript"
                )}
              </span>
            </>
          ),
        }));
      case "executionTargets":
        return (impact?.executionTargets ?? []).map((entry, index) => ({
          key: `t${entry.projectId}:${entry.name}:${index}`,
          node: (
            <>
              <span className="break-words">{entry.name}</span>
              <span className="opacity-80">
                {projectName(entry.projectId, entry.projectName)}
              </span>
            </>
          ),
        }));
    }
  };

  return (
    <SwitchSetting
      id={`${kind}-limit-to-projects`}
      data-testid="connection-limit-to-projects"
      checked={value.limitToProjects}
      onCheckedChange={(limitToProjects) =>
        onChange({ ...value, limitToProjects })
      }
      disabled={disabled}
      label={t("limitLabel")}
      description={t("limitDescription")}
    >
      {value.limitToProjects && (
        <div className="space-y-3" data-testid="connection-projects">
          <div className="space-y-2">
            <Label>{tCommon("fields.projects")}</Label>
            <MultiAsyncCombobox<ProjectOption>
              value={selectedProjects}
              ariaLabel={tCommon("fields.projects")}
              onValueChange={(selected) =>
                onChange({
                  ...value,
                  grants: selected.map((project) => ({
                    projectId: project.id,
                    externalProjects: granted.get(project.id) ?? "",
                  })),
                })
              }
              fetchOptions={fetchProjectOptions}
              renderOption={(project) => (
                <div className="flex min-w-0 items-center gap-2">
                  <ProjectIcon
                    iconUrl={project.iconUrl}
                    width={16}
                    height={16}
                  />
                  <span className="truncate">{project.name}</span>
                </div>
              )}
              renderSelectedOption={(project) => <span>{project.name}</span>}
              getOptionValue={(project) => project.id}
              getOptionLabel={(project) => project.name}
              placeholder={tCommon("fields.projects")}
              className="w-full"
              pageSize={20}
              showTotal
              disabled={disabled}
            />
            {value.grants.length === 0 && (
              <Text variant="muted" data-testid="connection-no-projects">
                {t("noProjects")}
              </Text>
            )}
          </div>

          {kind === "integration" &&
            externalProjects &&
            selectedProjects.length > 0 && (
              <div
                className="space-y-2"
                data-testid="connection-external-projects"
              >
                <Label>{t("externalProjectsLabel")}</Label>
                <Text variant="muted">
                  {t("externalProjectsHelp", { example: "mobile/*" })}
                </Text>
                <div className="space-y-2">
                  {selectedProjects.map((project) => (
                    <div
                      key={project.id}
                      className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)] items-center gap-3"
                    >
                      <div className="flex min-w-0 items-center gap-2 text-sm">
                        <ProjectIcon
                          iconUrl={project.iconUrl}
                          width={16}
                          height={16}
                        />
                        <span className="truncate">{project.name}</span>
                      </div>
                      <Input
                        value={granted.get(project.id) ?? ""}
                        aria-label={`${t("externalProjectsLabel")}: ${project.name}`}
                        placeholder={t("externalProjectsPlaceholder")}
                        data-testid={`connection-external-projects-${project.id}`}
                        disabled={disabled}
                        onChange={(event) =>
                          onChange({
                            ...value,
                            grants: value.grants.map((grant) =>
                              grant.projectId === project.id
                                ? {
                                    ...grant,
                                    externalProjects: event.target.value,
                                  }
                                : grant
                            ),
                          })
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

          {impactLines.length > 0 && (
            <div
              className="space-y-2 bg-destructive p-2 text-sm text-destructive-foreground"
              role="alert"
              data-testid="connection-access-impact"
            >
              {impactLines.map((key) => (
                <div key={key} data-testid={`connection-access-impact-${key}`}>
                  <div>
                    {t(`impact.${key}`, { count: impact?.[key]?.length ?? 0 })}
                  </div>
                  <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto ps-4">
                    {impactEntries(key).map((entry) => (
                      <li
                        key={entry.key}
                        className="flex min-w-0 flex-wrap items-center gap-x-2"
                      >
                        {entry.node}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </SwitchSetting>
  );
}
