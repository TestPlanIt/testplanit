import { NextRequest, NextResponse } from "next/server";
import { authenticateApiToken } from "~/lib/api-token-auth";
import { resolveViewerProjectScope } from "~/lib/authContext";
import { getServerAuthSession } from "~/server/auth";

/**
 * Who is searching and which projects they may search: `null` for every
 * project (system administrators), otherwise the projects the caller can open.
 */
export async function resolveSearchScope(
  request: NextRequest
): Promise<
  | { ok: true; projectIds: number[] | null }
  | { ok: false; response: NextResponse }
> {
  const session = await getServerAuthSession();
  let userId = session?.user?.id;

  if (!userId) {
    const apiAuth = await authenticateApiToken(request);
    if (!apiAuth.authenticated || !apiAuth.userId) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: apiAuth.error, code: apiAuth.errorCode },
          { status: 401 }
        ),
      };
    }
    userId = apiAuth.userId;
  }

  return { ok: true, projectIds: await resolveViewerProjectScope(userId) };
}

/**
 * The project filter to search with: the caller's own, cut down to the
 * projects they may search. The system project's id stands in for "none": it
 * is never indexed, and an empty list would lift the filter.
 */
export function searchableProjectIds(
  requested: number[] | undefined,
  allowed: number[] | null
): number[] | undefined {
  if (allowed === null) return requested;
  const open = new Set(allowed);
  const ids = requested?.length
    ? requested.filter((id) => open.has(id))
    : allowed;
  return ids.length > 0 ? ids : [-1];
}
