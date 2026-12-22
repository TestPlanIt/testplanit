// lib/connectionGrantFilter.ts
/**
 * The connections a project may use: the ones open to every project, and the
 * limited ones a system administrator granted to it. A `where` condition for
 * issue integrations and for code repository connections alike.
 */
export function availableToProject(projectId: number) {
  return {
    OR: [{ limitToProjects: false }, { grants: { some: { projectId } } }],
  };
}

/**
 * What to select on a connection to tell whether a project may still use it:
 * whether it is limited, and the project's own grant if it has one.
 */
export function grantStateSelect(projectId: number) {
  return {
    limitToProjects: true,
    grants: { where: { projectId }, select: { projectId: true } },
  } as const;
}

/**
 * True when a system administrator limited the connection to other projects.
 * A project keeps what it configured, and cannot use it.
 */
export function withdrawnFromProject(
  connection:
    | { limitToProjects?: boolean; grants?: readonly unknown[] }
    | null
    | undefined
): boolean {
  return (
    connection?.limitToProjects === true &&
    (connection.grants?.length ?? 0) === 0
  );
}
