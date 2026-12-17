import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { toast } from "sonner";
import { iterationProgressBus } from "~/lib/services/iterationProgressBus";
import { generateRunIterations } from "~/lib/runs/generateRunIterations";

/**
 * Generates the iterations of a run's data-driven cases and tells the user
 * when that fails or goes on in the background.
 */
export function useGenerateRunIterations() {
  const t = useTranslations("parameters");
  const queryClient = useQueryClient();
  return useCallback(
    async (run: { id: number; name: string }) => {
      const result = await generateRunIterations(run.id);
      if (result.state === "refused") {
        toast.error(t("runHardRefuseTitle"), {
          description: t("runHardRefuseDescription", {
            count: result.iterationCount,
            cap: result.cap,
          }),
        });
      } else if (result.state === "failed") {
        toast.error(t("runProgressFailed"), { description: result.message });
      } else if (result.state === "started") {
        iterationProgressBus.start({
          jobId: result.jobId,
          runId: run.id,
          runName: run.name,
          total: result.iterationCount,
        });
      } else {
        await Promise.all(
          ["TestRuns", "TestRunCases", "TestRunCaseIteration"].map((model) =>
            queryClient.invalidateQueries({ queryKey: ["zenstack", model] })
          )
        );
      }
      return result;
    },
    [queryClient, t]
  );
}
