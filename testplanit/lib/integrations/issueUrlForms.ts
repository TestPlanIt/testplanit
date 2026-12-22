/**
 * GitLab serves one issue at two addresses: `<project>/-/issues/<iid>` and
 * `<project>/-/work_items/<iid>`. Which of the two its API returns depends
 * on the GitLab version, so the URL stored for an issue and the URL the
 * tracker returns later can differ while naming the same issue.
 */
const GITLAB_ISSUE_URL = /^([^?#]+\/-\/)(issues|work_items)(\/\d+)$/;

/**
 * Every address of the tracker issue at `url`, the given one first. One
 * entry for a URL that has a single form.
 */
export function issueUrlForms(url: string): string[] {
  const match = GITLAB_ISSUE_URL.exec(url);
  if (!match) return [url];
  const other = match[2] === "issues" ? "work_items" : "issues";
  return [url, `${match[1]}${other}${match[3]}`];
}

/** Whether two tracker URLs are addresses of the same issue. */
export function isSameIssueUrl(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  if (!a || !b) return false;
  return a === b || issueUrlForms(a).includes(b);
}
