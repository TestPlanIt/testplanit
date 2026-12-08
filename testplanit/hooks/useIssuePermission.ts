import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useMemo } from "react";
import { REQUIREMENT_SCOPE_WHERE } from "~/lib/services/issueRoleScope";
import { ApplicationArea } from "~/zenstack/models";
import { schema } from "~/zenstack/schema";
import { useProjectPermissions } from "./useProjectPermissions";

/**
 * Whether the signed-in user may create issues in a project and attach or
 * detach them there: Add/Edit on Issues. False until the answer has loaded,
 * so nothing is offered that the server would refuse.
 */
export function useCanEditIssues(projectId: number | string | undefined): {
  canEditIssues: boolean;
  isLoading: boolean;
} {
  const { permissions, isLoading } = useProjectPermissions(
    projectId ?? 0,
    ApplicationArea.Issues
  );
  return { canEditIssues: permissions?.canAddEdit === true, isLoading };
}

/**
 * The issues among `issueIds` that the signed-in user may attach to something
 * in the project: all of them with Add/Edit on Issues, and otherwise the
 * requirements, whose links follow the permission of what they are attached
 * to. For forms that open with issues already filled in, such as a duplicated
 * run or one started from a milestone.
 */
export function useLinkableIssueIds(
  projectId: number | string | undefined,
  issueIds: number[]
): number[] {
  const { canEditIssues, isLoading } = useCanEditIssues(projectId);
  const { data: requirements } = useClientQueries(schema).issue.useFindMany(
    {
      where: { id: { in: issueIds }, ...REQUIREMENT_SCOPE_WHERE },
      select: { id: true },
    },
    { enabled: !isLoading && !canEditIssues && issueIds.length > 0 }
  );
  return useMemo(() => {
    if (canEditIssues) return issueIds;
    const linkable = new Set((requirements ?? []).map((issue) => issue.id));
    return issueIds.filter((id) => linkable.has(id));
  }, [canEditIssues, issueIds, requirements]);
}
