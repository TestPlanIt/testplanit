export function buildSimpleUrlLink(
  baseUrl: string | null | undefined,
  externalId: string | null | undefined
): string | null {
  if (!baseUrl || !externalId) return null;
  return baseUrl.replace("{issueId}", externalId);
}

/**
 * Where an issue links to. A tracker issue carries its own URL. A Simple URL
 * issue stores none: its link is the integration's URL pattern with the
 * issue's id filled in, so a changed pattern applies to every issue already
 * linked. `settings` reaches the client untyped, so it is read as unknown.
 */
export function resolveIssueExternalUrl(issue: {
  externalUrl?: string | null;
  externalId?: string | null;
  integration?: { provider?: string | null; settings?: unknown } | null;
}): string | null {
  if (issue.integration?.provider !== "SIMPLE_URL") {
    return issue.externalUrl ?? null;
  }
  const { settings } = issue.integration;
  const baseUrl =
    settings && typeof settings === "object"
      ? (settings as Record<string, unknown>).baseUrl
      : undefined;
  return buildSimpleUrlLink(
    typeof baseUrl === "string" ? baseUrl : undefined,
    issue.externalId
  );
}
