"use client";

import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "~/lib/basePath";

const NO_COLORS: Record<string, string> = {};

/**
 * Distinct tracker labels on the issues of a project's Issues list, for its
 * Labels filter, with the colour last synced for each. `settled` tells
 * "no labels" from "not answered yet".
 */
export function useProjectIssueLabels(
  projectId: number | null,
  enabled: boolean
): { labels: string[]; colors: Record<string, string>; settled: boolean } {
  const { data, isSuccess } = useQuery<{
    labels: string[];
    colors?: Record<string, string>;
  }>({
    queryKey: ["projectIssueLabels", projectId],
    queryFn: async () => {
      const response = await apiFetch(
        `/api/projects/${projectId}/issues/labels`
      );
      if (!response.ok) {
        throw new Error("Failed to fetch issue labels");
      }
      return response.json();
    },
    enabled: enabled && projectId !== null,
    staleTime: 30000,
  });

  return {
    labels: data?.labels ?? [],
    colors: data?.colors ?? NO_COLORS,
    settled: isSuccess,
  };
}
