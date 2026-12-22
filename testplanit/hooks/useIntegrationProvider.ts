"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";

/**
 * The tracker type (`JIRA`, `OPENPROJECT`, ...) of an integration, looked up
 * by id. Every caller shares one cached list of the integrations, so a table
 * of rows costs a single request.
 *
 * Undefined while the list loads, and for a row with no integration.
 */
export function useIntegrationProvider(
  integrationId: number | null | undefined
): string | undefined {
  const { data } = useClientQueries(schema).integration.useFindMany(
    { select: { id: true, provider: true } },
    { enabled: integrationId != null, staleTime: 5 * 60 * 1000 }
  );
  if (integrationId == null) return undefined;
  return data?.find((row) => row.id === integrationId)?.provider;
}
