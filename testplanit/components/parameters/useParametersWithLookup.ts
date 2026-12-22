import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useMemo } from "react";
import {
  lookupOptions,
  type LookupDatasetShape,
} from "~/lib/utils/lookupOptions";
import type { TestCaseParameter } from "~/zenstack/models";
import { schema } from "~/zenstack/schema";

export type ParameterWithLookup = TestCaseParameter & {
  /** The options of a SELECT that takes them from a lookup dataset. */
  lookupAllowedValues?: string[];
  lookupDataSetName?: string;
};

/** Adds to each parameter what its lookup dataset offers. */
export function useParametersWithLookup(
  parameters: TestCaseParameter[],
  enabled: boolean
): ParameterWithLookup[] {
  const ids = useMemo(
    () =>
      Array.from(
        new Set(
          parameters.flatMap((p) =>
            p.lookupDataSetId == null ? [] : [p.lookupDataSetId]
          )
        )
      ).sort((a, b) => a - b),
    [parameters]
  );
  const { data } = useClientQueries(schema).dataSet.useFindMany(
    {
      where: { id: { in: ids }, isDeleted: false },
      select: {
        id: true,
        name: true,
        rows: {
          where: { isDeleted: false },
          orderBy: { rowIndex: "asc" },
          select: { valuesJson: true },
        },
        versions: {
          orderBy: { version: "desc" },
          take: 1,
          select: { parametersJson: true },
        },
      },
    },
    { enabled: enabled && ids.length > 0 }
  );
  return useMemo(() => {
    if (ids.length === 0) return parameters;
    const datasets = new Map(
      (
        (data ?? []) as unknown as (LookupDatasetShape & {
          id: number;
          name: string;
        })[]
      ).map((dataset) => [dataset.id, dataset])
    );
    return parameters.map((p) => {
      const dataset =
        p.lookupDataSetId == null ? undefined : datasets.get(p.lookupDataSetId);
      return dataset
        ? {
            ...p,
            lookupAllowedValues: lookupOptions(p.name, dataset),
            lookupDataSetName: dataset.name,
          }
        : p;
    });
  }, [ids, data, parameters]);
}
