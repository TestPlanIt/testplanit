/** The answer for a lookup that names an external project outside the scope. */
export const EXTERNAL_PROJECT_NOT_LINKED_MESSAGE =
  "This external project is not linked to a project you can open.";

/**
 * What a user may read from a tracker over an integration's connection:
 * search its issues, list its users, sprints, issue types or fields.
 */
export interface ExternalProjectScope {
  /** A system admin: every external project the connection reaches. */
  unrestricted: boolean;
  /**
   * The ids and keys of the external projects linked to the projects the
   * user can open. Trackers differ in which of the two a lookup names.
   */
  refs: ReadonlySet<string>;
  /**
   * The external project a lookup that names none falls back to: the one an
   * older project configuration names, when there is one.
   */
  defaultRef: string | null;
  /**
   * For a repository a link names both ways, `owner/name` as its id and
   * `name` as its key: the short name to the full one. A tracker resolves a
   * short name by its own rules, and not always to the linked repository.
   */
  qualified?: ReadonlyMap<string, string>;
}

/** One linked external project, by the names a link stores for it. */
export interface LinkedExternalProject {
  id?: string | null;
  key?: string | null;
}

/** The external project an older project configuration names. */
export function configuredExternalProject(config: unknown): string[] {
  if (!config || typeof config !== "object") return [];
  const { externalProjectKey, externalProjectId, projectPath } =
    config as Record<string, unknown>;
  return [externalProjectKey, externalProjectId, projectPath].filter(
    (ref): ref is string => typeof ref === "string" && ref !== ""
  );
}

/** The external project an older project configuration names, as links. */
export function configuredLinks(config: unknown): LinkedExternalProject[] {
  if (!config || typeof config !== "object") return [];
  const { externalProjectKey, externalProjectId, projectPath } =
    config as Record<string, unknown>;
  const name = (value: unknown) =>
    typeof value === "string" && value !== "" ? value : undefined;
  return [
    { id: name(externalProjectId), key: name(externalProjectKey) },
    { id: name(projectPath) },
  ];
}

/** The scope of someone who reaches only the given linked external projects. */
export function scopeOfLinkedProjects(
  links: Iterable<LinkedExternalProject>,
  defaultRef: string | null = null
): ExternalProjectScope {
  const refs = new Set<string>();
  const qualified = new Map<string, string>();
  for (const { id, key } of links) {
    if (id) refs.add(id);
    if (key) refs.add(key);
    if (id && key && id.endsWith(`/${key}`) && !qualified.has(key)) {
      qualified.set(key, id);
    }
  }
  return { unrestricted: false, refs, defaultRef, qualified };
}

/**
 * The name to ask the tracker for when a lookup names an external project,
 * or null when the scope does not reach it. A repository named without its
 * owner becomes the linked `owner/name`, so the tracker cannot resolve the
 * short name to another owner's repository.
 */
export function reachableExternalProject(
  scope: ExternalProjectScope,
  externalProject: string
): string | null {
  if (scope.unrestricted) return externalProject;
  if (!scope.refs.has(externalProject)) return null;
  return scope.qualified?.get(externalProject) ?? externalProject;
}

/**
 * Whether a scope reaches an issue read from the tracker, by the project the
 * tracker says it belongs to. An issue whose project is unknown is out of
 * reach for anyone the scope restricts.
 */
export function scopeReachesIssue(
  scope: ExternalProjectScope,
  issue: { project?: { id?: string; key?: string } }
): boolean {
  if (scope.unrestricted) return true;
  const { id, key } = issue.project ?? {};
  return [id, key].some((ref) => !!ref && scope.refs.has(ref));
}
