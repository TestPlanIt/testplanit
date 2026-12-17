"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useTranslations } from "next-intl";
import { schema } from "~/zenstack/schema";

/** Picks the shared dataset that a SELECT parameter takes its options from. */
export function LookupDatasetSelect({
  id,
  projectId,
  value,
  onChange,
}: {
  id: string;
  projectId: number;
  value: number | null;
  onChange: (dataSetId: number) => void;
}) {
  const t = useTranslations("parameters");
  const { data, isLoading } = useClientQueries(schema).dataSet.useFindMany({
    where: { projectId, isShared: true, isDeleted: false },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  const datasets = data ?? [];
  if (!isLoading && datasets.length === 0) {
    return (
      <p className="text-xs text-muted-foreground" data-testid={`${id}-empty`}>
        {t("assignSharedNoDatasets")}
      </p>
    );
  }
  return (
    <Select
      value={value === null ? "" : String(value)}
      onValueChange={(v) => onChange(Number(v))}
    >
      <SelectTrigger id={id} data-testid={id}>
        <SelectValue placeholder={t("assignSharedDatasetPlaceholder")} />
      </SelectTrigger>
      <SelectContent>
        {datasets.map((dataset) => (
          <SelectItem key={dataset.id} value={String(dataset.id)}>
            {dataset.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
