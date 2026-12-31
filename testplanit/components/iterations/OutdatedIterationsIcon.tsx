"use client";

import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useIsRunCaseOutdated } from "~/hooks/useOutdatedRunIterations";

/**
 * Marks a parameterized case in a run's case table when the test case's
 * parameters or dataset rows were changed after the run copied them. The
 * case's panel says what changed (OutdatedIterationsNotice).
 */
export function OutdatedIterationsIcon({
  testRunId,
  testRunCaseId,
}: {
  testRunId?: number;
  testRunCaseId?: number;
}) {
  const t = useTranslations("parameters");
  const outdated = useIsRunCaseOutdated(testRunId, testRunCaseId, true);
  if (!outdated) return null;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className="ms-2 inline-flex shrink-0"
            aria-label={t("outdatedIterationsNotice")}
            data-testid="outdated-iterations-icon"
          >
            <TriangleAlert
              aria-hidden="true"
              className="h-4 w-4 text-warning-text"
            />
          </span>
        </TooltipTrigger>
        <TooltipContent>{t("outdatedIterationsNotice")}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export default OutdatedIterationsIcon;
