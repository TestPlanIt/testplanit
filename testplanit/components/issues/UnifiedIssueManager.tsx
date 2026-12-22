"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { IntegrationProvider } from "~/zenstack/models";
import { AlertCircle, Settings } from "lucide-react";
import { useTranslations } from "next-intl";
import { IssuesDisplay } from "@/components/tables/IssuesDisplay";
import { useCanEditIssues } from "~/hooks/useIssuePermission";
import { Link } from "~/lib/navigation";
import { DeferredIssueManager } from "./DeferredIssueManager";
import { ManageExternalIssues } from "./ManageExternalIssues";
import { ManageSimpleUrlIssues } from "./ManageSimpleUrlIssues";
import { MilestoneIssueManager } from "./MilestoneIssueManager";

interface UnifiedIssueManagerProps {
  projectId: number;
  linkedIssueIds: number[];
  setLinkedIssueIds: (ids: number[]) => void;
  entityType?:
    | "testCase"
    | "testRun"
    | "session"
    | "testRunResult"
    | "testRunStepResult"
    | "sessionResult"
    | "milestone";
  entityId?: number;
  maxBadgeWidth?: string; // Tailwind max-width class for issue badges (e.g., "max-w-xs", "max-w-full")
  /**
   * INT-05: when the parent surface is Add Result on a parameterized
   * iteration, this carries the iteration identity so SearchIssuesDialog
   * can prefill Create New Issue with the iteration body builder's
   * output. Threaded through to ManageExternalIssues (committed entity)
   * or DeferredIssueManager (unsaved entity).
   */
  iterationContext?: {
    iterationId: number;
    testRunId: number;
    testRunCaseId: number;
  };
  /**
   * Issues can be linked but not unlinked: the linked issues of a completed
   * test run are add-only. Hides the remove control.
   */
  addOnly?: boolean;
}

/**
 * The linked issues without any control to add or remove one: what a user
 * without Add/Edit on Issues sees where the others get the issue picker.
 */
function LinkedIssuesReadOnly({
  projectId,
  issueIds,
}: {
  projectId: number;
  issueIds: number[];
}) {
  const t = useTranslations();
  const { data: issues, isLoading } = useClientQueries(
    schema
  ).issue.useFindMany(
    {
      where: { id: { in: issueIds } },
      include: { integration: true },
      orderBy: { name: "asc" },
    },
    { enabled: issueIds.length > 0 }
  );

  if (issueIds.length > 0 && isLoading) {
    return <div className="h-8 animate-pulse rounded bg-muted" />;
  }
  if (!issues || issues.length === 0) {
    return (
      <div
        className="text-sm text-muted-foreground"
        data-testid="linked-issues-read-only"
      >
        {t("common.access.none")}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2" data-testid="linked-issues-read-only">
      {issues.map((issue) => (
        <IssuesDisplay
          key={issue.id}
          id={issue.id}
          name={issue.name}
          externalId={issue.externalId}
          externalUrl={issue.externalUrl}
          title={issue.title}
          status={issue.externalStatus}
          projectIds={[projectId]}
          size="small"
          data={issue.data}
          integrationProvider={issue.integration?.provider}
          integrationId={
            issue.integration?.id ?? issue.integrationId ?? undefined
          }
          issueTypeName={issue.issueTypeName}
          issueTypeIconUrl={issue.issueTypeIconUrl}
        />
      ))}
    </div>
  );
}

export function UnifiedIssueManager({
  projectId,
  linkedIssueIds,
  setLinkedIssueIds,
  entityType = "testCase",
  entityId,
  maxBadgeWidth,
  iterationContext,
  addOnly = false,
}: UnifiedIssueManagerProps) {
  const t = useTranslations();
  const { canEditIssues, isLoading: isLoadingPermission } =
    useCanEditIssues(projectId);

  // Fetch project with both old and new issue tracking config
  const { data: project, isLoading } = useClientQueries(
    schema
  ).projects.useFindFirst({
    where: { id: projectId },
    include: {
      projectIntegrations: {
        where: { isActive: true },
        include: {
          integration: true,
        },
      },
    },
  });

  if (isLoading || isLoadingPermission) {
    return <div className="h-20 animate-pulse rounded bg-muted" />;
  }

  // Attaching and detaching an issue takes Add/Edit on Issues.
  if (!canEditIssues) {
    return (
      <LinkedIssuesReadOnly projectId={projectId} issueIds={linkedIssueIds} />
    );
  }

  // Check for new integration system first
  const activeIntegration = project?.projectIntegrations?.[0];

  // `MilestoneIssue` is an explicit join table with a `source` discriminator
  // (SYNCED|MANUAL) — route it to MilestoneIssueManager BEFORE the
  // ManageExternalIssues/ManageSimpleUrlIssues branches below, which write
  // via /api/integrations/jira/link-issue and are designed for the implicit
  // m2m relations on TestCase/TestRun/Session (D-09). `entityId` here is the
  // milestoneId.
  if (entityType === "milestone") {
    if (!entityId) {
      return null;
    }
    const integrationIdNum = activeIntegration?.integration
      ? typeof activeIntegration.integration.id === "string"
        ? parseInt(activeIntegration.integration.id)
        : activeIntegration.integration.id
      : undefined;
    return (
      <MilestoneIssueManager
        milestoneId={entityId}
        projectId={projectId}
        integrationId={integrationIdNum}
        linkedIssueIds={linkedIssueIds}
        onLinked={() => setLinkedIssueIds(linkedIssueIds)}
      />
    );
  }

  if (activeIntegration?.integration) {
    const integrationId =
      typeof activeIntegration.integration.id === "string"
        ? parseInt(activeIntegration.integration.id)
        : activeIntegration.integration.id;
    const projectIntegrationId =
      typeof activeIntegration.id === "string"
        ? parseInt(activeIntegration.id)
        : activeIntegration.id;

    // Handle SIMPLE_URL before the deferred branch — these issues carry a
    // manually entered externalId that the deferred create flow can't set,
    // and ManageSimpleUrlIssues already works for unsaved entities.
    if (
      activeIntegration.integration.provider === IntegrationProvider.SIMPLE_URL
    ) {
      // The URL template lives on Integration.settings, not ProjectIntegration.config
      const integrationSettings =
        (activeIntegration.integration.settings as Record<string, any>) || {};
      return (
        <ManageSimpleUrlIssues
          addOnly={addOnly}
          projectId={projectId}
          projectIntegrationId={projectIntegrationId}
          integrationId={integrationId}
          linkedIssueIds={linkedIssueIds}
          setLinkedIssueIds={setLinkedIssueIds}
          entityType={entityType}
          config={{
            baseUrl: integrationSettings.baseUrl as string | undefined,
          }}
        />
      );
    }

    // If entity doesn't exist yet (entityId is 0 or undefined), use deferred linking
    if (!entityId || entityId === 0) {
      return (
        <DeferredIssueManager
          projectId={projectId}
          selectedIssues={[]} // Not used anymore
          linkedIssueIds={linkedIssueIds}
          onIssuesChange={(issueIds) => {
            setLinkedIssueIds(issueIds);
          }}
          maxBadgeWidth={maxBadgeWidth}
          iterationContext={iterationContext}
        />
      );
    }

    // Use external integration system for other providers
    return (
      <ManageExternalIssues
        addOnly={addOnly}
        testCaseId={entityId}
        projectId={projectId}
        projectIntegrationId={projectIntegrationId}
        integrationId={integrationId}
        provider={activeIntegration.integration.provider}
        linkedIssueIds={linkedIssueIds}
        setLinkedIssueIds={setLinkedIssueIds}
        entityType={entityType}
        iterationContext={iterationContext}
      />
    );
  }

  // No issue tracking configured
  return (
    <Alert>
      <AlertCircle className="h-4 w-4" />
      <AlertDescription className="flex items-center justify-between">
        <span>{t("common.errors.issueTrackerNotConfigured")}</span>
        <Button variant="outline" size="sm" asChild>
          <Link href={`/projects/settings/${projectId}/integrations`}>
            <Settings className="h-4 w-4" />
            {t("common.actions.edit")}
          </Link>
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/**
 * Simplified component for use in forms where we already have project data
 */
interface SimpleUnifiedIssueManagerProps extends Omit<
  UnifiedIssueManagerProps,
  "projectId"
> {
  projectData: {
    projectIntegrations?: Array<{
      id: string | number;
      isActive: boolean;
      integration: {
        id: string | number;
        name: string;
        provider: string;
      };
    }>;
  };
  projectId: number;
}

export function SimpleUnifiedIssueManager({
  projectData,
  projectId,
  linkedIssueIds,
  setLinkedIssueIds,
  entityType = "testCase",
  entityId,
  addOnly = false,
}: SimpleUnifiedIssueManagerProps) {
  const t = useTranslations();
  const { canEditIssues, isLoading: isLoadingPermission } =
    useCanEditIssues(projectId);

  if (isLoadingPermission) {
    return <div className="h-20 animate-pulse rounded bg-muted" />;
  }
  if (!canEditIssues) {
    return (
      <LinkedIssuesReadOnly projectId={projectId} issueIds={linkedIssueIds} />
    );
  }

  // See UnifiedIssueManager's identical branch above — MilestoneIssue is an
  // explicit join table and must never fall through to ManageExternalIssues.
  if (entityType === "milestone") {
    if (!entityId) {
      return null;
    }
    const activeIntegration = projectData.projectIntegrations?.find(
      (pi) => pi.isActive
    );
    const integrationIdNum = activeIntegration
      ? typeof activeIntegration.integration.id === "string"
        ? parseInt(activeIntegration.integration.id)
        : activeIntegration.integration.id
      : undefined;
    return (
      <MilestoneIssueManager
        milestoneId={entityId}
        projectId={projectId}
        integrationId={integrationIdNum}
        linkedIssueIds={linkedIssueIds}
        onLinked={() => setLinkedIssueIds(linkedIssueIds)}
      />
    );
  }

  // Check for new integration system first
  const activeIntegration = projectData.projectIntegrations?.find(
    (pi) => pi.isActive
  );

  if (activeIntegration) {
    const integrationId =
      typeof activeIntegration.integration.id === "string"
        ? parseInt(activeIntegration.integration.id)
        : activeIntegration.integration.id;
    const projectIntegrationId =
      typeof activeIntegration.id === "string"
        ? parseInt(activeIntegration.id)
        : activeIntegration.id;

    // Handle SIMPLE_URL before the deferred branch — these issues carry a
    // manually entered externalId that the deferred create flow can't set,
    // and ManageSimpleUrlIssues already works for unsaved entities.
    if (
      activeIntegration.integration.provider === IntegrationProvider.SIMPLE_URL
    ) {
      const integrationSettings =
        ((activeIntegration as any).integration?.settings as Record<
          string,
          any
        >) || {};
      return (
        <ManageSimpleUrlIssues
          addOnly={addOnly}
          projectId={projectId}
          projectIntegrationId={projectIntegrationId}
          integrationId={integrationId}
          linkedIssueIds={linkedIssueIds}
          setLinkedIssueIds={setLinkedIssueIds}
          entityType={entityType}
          config={{
            baseUrl: integrationSettings.baseUrl as string | undefined,
          }}
        />
      );
    }

    // If entity doesn't exist yet (entityId is 0 or undefined), use deferred linking
    if (!entityId || entityId === 0) {
      return (
        <DeferredIssueManager
          projectId={projectId}
          selectedIssues={[]} // Not used anymore
          linkedIssueIds={linkedIssueIds}
          onIssuesChange={(issueIds) => {
            setLinkedIssueIds(issueIds);
          }}
        />
      );
    }

    // Use external integration system for other providers
    return (
      <ManageExternalIssues
        addOnly={addOnly}
        testCaseId={entityId}
        projectId={projectId}
        projectIntegrationId={projectIntegrationId}
        integrationId={integrationId}
        provider={activeIntegration.integration.provider}
        linkedIssueIds={linkedIssueIds}
        setLinkedIssueIds={setLinkedIssueIds}
        entityType={entityType}
      />
    );
  }

  // No issue tracking configured
  return (
    <Alert className="border-dashed">
      <AlertDescription className="text-sm text-muted-foreground">
        {t("common.errors.issueTrackerNotConfigured")}
      </AlertDescription>
    </Alert>
  );
}
