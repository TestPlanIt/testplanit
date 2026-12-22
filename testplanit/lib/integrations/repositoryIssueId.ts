/**
 * GitHub, GitLab and Gitea number issues inside each repository, and one
 * integration serves many repositories. Their issues are stored under
 * `<repository path>#<number>`. The path is lower-cased because the three
 * trackers treat it as case-insensitive, and callers, webhook payloads and
 * stored rows do not agree on its spelling.
 */
export const REPOSITORY_SCOPED_ISSUE_PROVIDERS = [
  "GITHUB",
  "GITLAB",
  "GITEA",
] as const;

export function hasRepositoryScopedIssueIds(
  provider: string | null | undefined
): boolean {
  return (REPOSITORY_SCOPED_ISSUE_PROVIDERS as readonly string[]).includes(
    provider ?? ""
  );
}

export function repositoryIssueId(
  repository: string,
  number: string | number
): string {
  return `${repository.trim().toLowerCase()}#${number}`;
}

const QUALIFIED_ISSUE_REF = /^([^#\s]+\/[^#\s]+)#(\d+)$/;

export function parseRepositoryIssueId(
  value: unknown
): { repository: string; number: string } | null {
  if (typeof value !== "string") return null;
  const match = QUALIFIED_ISSUE_REF.exec(value.trim());
  return match ? { repository: match[1], number: match[2] } : null;
}

/** The stored id for a `path#number` reference in any spelling, else null. */
export function canonicalRepositoryIssueId(value: unknown): string | null {
  const parsed = parseRepositoryIssueId(value);
  return parsed ? repositoryIssueId(parsed.repository, parsed.number) : null;
}
