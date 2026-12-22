import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useMemo } from "react";
import { REDACTION_SENTINEL } from "~/lib/services/parameterRedaction";
import type { ParameterChipMeta } from "~/lib/tiptap/parameterMentionExtension";
import { schema } from "~/zenstack/schema";

/**
 * A case's parameters with their default values, for showing its steps where
 * no dataset row gives a value. Undefined for a case without parameters.
 */
export function useParameterDefaults(
  caseId: number,
  enabled: boolean
): ParameterChipMeta[] | undefined {
  const { data } = useClientQueries(schema).testCaseParameter.useFindMany(
    {
      where: { testCaseId: caseId, isDeleted: false },
      orderBy: { order: "asc" },
      select: {
        id: true,
        name: true,
        type: true,
        sensitive: true,
        defaultValue: true,
      },
    },
    { enabled }
  );
  return useMemo(() => {
    if (!enabled || !data?.length) return undefined;
    return data.map(({ defaultValue, ...parameter }) => ({
      ...parameter,
      defaultValue:
        defaultValue == null || defaultValue === REDACTION_SENTINEL
          ? null
          : String(defaultValue),
    }));
  }, [data, enabled]);
}
