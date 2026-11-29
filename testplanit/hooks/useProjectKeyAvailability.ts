"use client";

import { useDebounce } from "@/components/Debounce";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";

// Live uniqueness check: as the user types a valid, changed code, ask whether
// another project already uses it. Codes are stored uppercase, so this is
// case-insensitive. Debounced to avoid a query per keystroke and scoped to
// projects the user can see; the DB unique index is the ultimate backstop.
export function useProjectKeyAvailability({
  key,
  enabled,
  excludeProjectId,
  currentKey,
}: {
  /** Normalized key (uppercase) or null when blank. */
  key: string | null;
  /** Only check when the feature is on and the key is valid. */
  enabled: boolean;
  /** The project being edited; omit when creating. */
  excludeProjectId?: number;
  /** The project's saved key; an unchanged key is never checked. Omit when creating. */
  currentKey?: string | null;
}): { taken: boolean; pending: boolean } {
  const debouncedKey = useDebounce(key ?? "", 300);
  const shouldCheck =
    enabled && debouncedKey !== "" && debouncedKey !== (currentKey ?? "");
  const { data: conflictingProject, isFetching } = useClientQueries(
    schema
  ).projects.useFindFirst(
    {
      where: {
        key: debouncedKey,
        ...(excludeProjectId !== undefined
          ? { id: { not: excludeProjectId } }
          : {}),
      },
      select: { id: true },
    },
    { enabled: shouldCheck }
  );
  const debounceCaughtUp = debouncedKey === (key ?? "");

  return {
    taken:
      shouldCheck && debounceCaughtUp && !isFetching && !!conflictingProject,
    pending: shouldCheck && (!debounceCaughtUp || isFetching),
  };
}
