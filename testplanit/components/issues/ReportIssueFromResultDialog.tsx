"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { apiFetch } from "~/lib/basePath";
import { schema } from "~/zenstack/schema";
import { CreateIssueDialog } from "./create-issue-dialog";
import { CreateIssueJiraForm } from "./create-issue-jira-form";
import type { TrackerMilestoneRef } from "./tracker-milestone";

interface ReportIssueFromResultDialogProps {
  projectId: number;
  /** The saved test run result the issue is reported from, and linked to. */
  resultId: number;
  /** Called once the form is closed, whether or not an issue was created. */
  onClose: () => void;
}

interface Prefill {
  title?: string;
  description?: unknown;
  trackerMilestone?: TrackerMilestoneRef | null;
}

/**
 * The Create Issue form for the project's tracker, filled in from a saved
 * test run result and linked to it. The form opens once the title and
 * description have been built from the result; if that fails it opens empty,
 * still linked to the result.
 */
export function ReportIssueFromResultDialog({
  projectId,
  resultId,
  onClose,
}: ReportIssueFromResultDialogProps) {
  const t = useTranslations();
  const [prefill, setPrefill] = useState<Prefill | null>(null);
  // The result is read once per result, whatever else re-renders; the
  // message for a failed read is kept current beside it.
  const failedMessage = useRef("");
  useEffect(() => {
    failedMessage.current = t("runs.resultIssue.prefillFailed");
  });

  const { data: projectIntegration } = useClientQueries(
    schema
  ).projectIntegration.useFindFirst({
    where: {
      projectId,
      isActive: true,
      integration: { status: "ACTIVE", isDeleted: false },
    },
    select: {
      id: true,
      integrationId: true,
      integration: { select: { provider: true } },
    },
  });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await apiFetch(
          `/api/test-runs/results/${resultId}/issue-body`
        );
        if (!response.ok) throw new Error(`answered ${response.status}`);
        const body = (await response.json()) as Prefill;
        if (!cancelled) setPrefill(body);
      } catch (error) {
        console.error("Could not fill in the issue from the result:", error);
        if (cancelled) return;
        toast.error(failedMessage.current);
        setPrefill({});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [resultId]);

  if (!prefill || !projectIntegration) return null;

  const trackerMilestone = prefill.trackerMilestone ?? undefined;
  const handleOpenChange = (open: boolean) => {
    if (!open) onClose();
  };

  if (projectIntegration.integration.provider === "JIRA") {
    return (
      <CreateIssueJiraForm
        open
        onOpenChange={handleOpenChange}
        projectId={projectId}
        integrationId={projectIntegration.integrationId}
        projectIntegrationId={projectIntegration.id}
        trackerMilestone={trackerMilestone}
        defaultValues={{
          title: prefill.title,
          description: prefill.description as
            string | Record<string, unknown> | null | undefined,
        }}
        onIssueCreated={(created) => {
          toast.success(t("issues.created"), {
            description: t("issues.issueCreatedDescription", {
              key: created.key,
            }),
          });
          // The Jira form creates the issue only; linking it to the result
          // is the same request the issue picker makes.
          void apiFetch("/api/integrations/jira/link-issue", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              testRunResultId: resultId,
              jiraIssueKey: created.key,
              jiraIssueId: String(created.id ?? created.key),
              integrationId: projectIntegration.integrationId,
              issueTitle: created.title ?? created.summary,
              issueUrl: created.url,
            }),
          })
            .then((response) => {
              if (!response.ok) throw new Error(`answered ${response.status}`);
            })
            .catch((error) => {
              console.error("Could not link the issue to the result:", error);
              toast.error(t("common.errors.issueManagement.linkError"));
            });
        }}
      />
    );
  }

  return (
    <CreateIssueDialog
      open
      onOpenChange={handleOpenChange}
      projectId={projectId}
      entityType="testRunResult"
      entityId={resultId}
      trackerMilestone={trackerMilestone}
      defaultValues={{
        title: prefill.title,
        description: prefill.description as never,
      }}
    />
  );
}
