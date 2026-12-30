"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import { AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { WarningAlert } from "@/components/ui/warning-alert";
import {
  OUTDATED_ITERATIONS_QUERY_ROOT,
  useOutdatedRunCase,
} from "~/hooks/useOutdatedRunIterations";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { apiFetch } from "~/lib/basePath";
import { schema } from "~/zenstack/schema";

export interface OutdatedIterationsNoticeProps {
  testRunId: number;
  testRunCaseId: number;
  projectId: number;
  /** Something was recorded on the case in this run. */
  hasResults: boolean;
  isRunCompleted: boolean;
}

/**
 * Shown in a run's case panel when the test case's parameters or dataset rows
 * were changed after the run copied them. Offers to copy them again while
 * nothing was recorded with the old ones and the run's cases are not locked.
 */
export function OutdatedIterationsNotice({
  testRunId,
  testRunCaseId,
  projectId,
  hasResults,
  isRunCompleted,
}: OutdatedIterationsNoticeProps) {
  const t = useTranslations("parameters");
  const tCommon = useTranslations("common");
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);

  const changes = useOutdatedRunCase(testRunId, testRunCaseId, !isRunCompleted);
  const { permissions } = useProjectPermissions(projectId, "TestRuns");
  const canUpdate = permissions?.canAddEdit ?? false;
  // Asked each time the case is opened: the run page's lock toggle refetches
  // its own copy of the run only.
  const { data: run } = useClientQueries(schema).testRuns.useFindFirst(
    { where: { id: testRunId }, select: { compositionLockedAt: true } },
    { enabled: !!changes, staleTime: 0 }
  );

  if (isRunCompleted || !changes) return null;

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: [OUTDATED_ITERATIONS_QUERY_ROOT, testRunId],
      }),
      ...[
        "TestRuns",
        "TestRunCases",
        "TestRunCaseIteration",
        "TestRunCaseDataSetSnapshot",
      ].map((model) =>
        queryClient.invalidateQueries({ queryKey: ["zenstack", model] })
      ),
    ]);

  const update = async () => {
    setIsUpdating(true);
    try {
      const res = await apiFetch(
        `/api/test-runs/${testRunId}/cases/${testRunCaseId}/refresh-iterations`,
        { method: "POST" }
      );
      if (res.ok) {
        toast.success(t("outdatedUpdatedToast"));
      } else {
        const refusal = await res.json().catch(() => null);
        toast.error(t("outdatedUpdateError"), {
          description: refusal?.error,
        });
      }
    } catch {
      toast.error(t("outdatedUpdateError"));
    }
    // Also after a refusal: the notice was showing something out of date.
    await refresh();
    setIsUpdating(false);
    setConfirmOpen(false);
  };

  const names = (list: string[]) => list.join(", ");
  const details = [
    changes.parametersAdded.length > 0 &&
      t("outdatedParametersAdded", { names: names(changes.parametersAdded) }),
    changes.parametersRemoved.length > 0 &&
      t("outdatedParametersRemoved", {
        names: names(changes.parametersRemoved),
      }),
    changes.parametersChanged.length > 0 &&
      t("outdatedParametersChanged", {
        names: names(changes.parametersChanged),
      }),
    changes.rowsBefore !== changes.rowsNow
      ? t("outdatedRowCount", {
          before: changes.rowsBefore,
          now: changes.rowsNow,
        })
      : changes.rowValuesChanged && t("outdatedRowValues"),
  ].filter((line): line is string => !!line);

  const blocked = hasResults
    ? t("outdatedBlockedResults")
    : run?.compositionLockedAt
      ? t("outdatedBlockedLocked")
      : null;

  return (
    <>
      <WarningAlert
        className="mx-4 my-2 w-auto"
        data-testid="outdated-iterations-notice"
      >
        <TriangleAlert className="h-4 w-4" />
        {/* The button sits inside the description: the alert pads every
            element that follows its icon. */}
        <AlertDescription className="flex items-start gap-3">
          <div className="flex-1">
            <p>{t("outdatedIterationsNotice")}</p>
            {details.length > 0 && (
              <p
                className="text-muted-foreground"
                data-testid="outdated-iterations-details"
              >
                {details.join(" · ")}
              </p>
            )}
            {blocked && (
              <p
                className="text-muted-foreground"
                data-testid="outdated-iterations-blocked"
              >
                {blocked}
              </p>
            )}
          </div>
          {!blocked && canUpdate && (
            <Button
              type="button"
              size="sm"
              className="shrink-0"
              onClick={() => setConfirmOpen(true)}
              data-testid="outdated-iterations-update"
            >
              <RefreshCw className="h-4 w-4" />
              {t("outdatedUpdate")}
            </Button>
          )}
        </AlertDescription>
      </WarningAlert>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(next) => !isUpdating && setConfirmOpen(next)}
      >
        <AlertDialogContent data-testid="outdated-iterations-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("outdatedConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("outdatedConfirmDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isUpdating}>
              {tCommon("cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={isUpdating}
              onClick={(event) => {
                event.preventDefault();
                void update();
              }}
              data-testid="outdated-iterations-confirm-update"
            >
              {isUpdating && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("outdatedUpdate")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default OutdatedIterationsNotice;
