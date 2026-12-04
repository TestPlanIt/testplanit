import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

export type SessionSummaryData = {
  sessionId: number;
  estimate: number | null;
  totalElapsed: number;
  commentsCount: number;
  /** Earliest recorded result (ISO string), or null on a session nobody has
   *  logged a result against. The session's start date is derived from
   *  execution, not from when the session was created. */
  firstResultAt: string | null;
  /** Latest recorded result (ISO string). Callers show it as the session's
   *  end date only once the session is completed — on an open session the
   *  newest result is just the last thing that happened, not an ending. */
  lastResultAt: string | null;
  results: Array<{
    id: number;
    createdAt: Date;
    elapsed: number | null;
    statusId: number;
    statusName: string;
    statusColorValue: string;
    statusOrder: number;
    issueIds: number[];
  }>;
  sessionIssues: Array<{
    id: number;
    name: string;
    title: string;
    externalId: string | null;
    externalKey: string | null;
    externalUrl: string | null;
    externalStatus: string | null;
    data: any;
    integrationId: number | null;
    lastSyncedAt: Date | null;
    integration: {
      id: number;
      provider: string;
      name: string;
    } | null;
  }>;
  resultIssues: Array<{
    id: number;
    name: string;
    title: string;
    externalId: string | null;
    externalKey: string | null;
    externalUrl: string | null;
    externalStatus: string | null;
    data: any;
    integrationId: number | null;
    lastSyncedAt: Date | null;
    integration: {
      id: number;
      provider: string;
      name: string;
    } | null;
  }>;
};

async function handleGET(
  _req: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId: sessionIdParam } = await params;
  const sessionId = Number(sessionIdParam);

  if (isNaN(sessionId)) {
    return NextResponse.json({ error: "Invalid session ID" }, { status: 400 });
  }

  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Get session details
    const sessionData = await baseDb.sessions.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        projectId: true,
        estimate: true,
        issues: {
          select: {
            id: true,
            name: true,
            title: true,
            externalId: true,
            externalKey: true,
            externalUrl: true,
            externalStatus: true,
            data: true,
            integrationId: true,
            lastSyncedAt: true,
            integration: {
              select: {
                id: true,
                provider: true,
                name: true,
              },
            },
          },
        },
      },
    });

    if (
      !sessionData ||
      !(await userHasProjectAccess(session.user, sessionData.projectId))
    ) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // Get session results with optimized query
    const results = await baseDb.$queryRaw<
      Array<{
        id: number;
        createdAt: Date;
        elapsed: number | null;
        statusId: number;
        statusName: string;
        statusColorValue: string;
        statusOrder: number;
      }>
    >`
      SELECT
        sr.id,
        sr."createdAt",
        sr.elapsed,
        sr."statusId",
        s.name as "statusName",
        COALESCE(c.value, '#B1B2B3') as "statusColorValue",
        s.order as "statusOrder"
      FROM "SessionResults" sr
      JOIN "Status" s ON sr."statusId" = s.id
      LEFT JOIN "Color" c ON s."colorId" = c.id
      WHERE sr."sessionId" = ${sessionId}
        AND sr."isDeleted" = false
      ORDER BY sr."createdAt" ASC
    `;

    // Get all issues linked to these results
    const resultIssuesMap = new Map<number, number[]>();
    if (results.length > 0) {
      const resultIds = results.map((r) => r.id);
      const issueLinks = await baseDb.$queryRaw<
        Array<{
          sessionResultId: number;
          issueId: number;
        }>
      >`
        SELECT "A" as "sessionResultId", "B" as "issueId"
        FROM "_IssueToSessionResults"
        WHERE "A" = ANY(${resultIds}::int[])
      `;

      issueLinks.forEach((link) => {
        if (!resultIssuesMap.has(link.sessionResultId)) {
          resultIssuesMap.set(link.sessionResultId, []);
        }
        resultIssuesMap.get(link.sessionResultId)!.push(link.issueId);
      });
    }

    // Get unique issue IDs from all results
    const allResultIssueIds = new Set<number>();
    resultIssuesMap.forEach((issueIds) => {
      issueIds.forEach((id) => allResultIssueIds.add(id));
    });

    // Fetch all unique issues from results
    const resultIssues =
      allResultIssueIds.size > 0
        ? await baseDb.issue.findMany({
            where: {
              id: { in: Array.from(allResultIssueIds) },
            },
            select: {
              id: true,
              name: true,
              title: true,
              externalId: true,
              externalKey: true,
              externalUrl: true,
              externalStatus: true,
              data: true,
              integrationId: true,
              lastSyncedAt: true,
              integration: {
                select: {
                  id: true,
                  provider: true,
                  name: true,
                },
              },
            },
          })
        : [];

    // Calculate total elapsed time
    const totalElapsed = results.reduce((sum, r) => sum + (r.elapsed || 0), 0);

    // Get comments count for this session
    const commentsCountResult = await baseDb.$queryRaw<
      Array<{ count: bigint }>
    >`
      SELECT COUNT(*) as count
      FROM "Comment"
      WHERE "sessionId" = ${sessionId}
        AND "isDeleted" = false
    `;
    const commentsCount = Number(commentsCountResult[0]?.count || 0);

    // Map results with their issue IDs
    const resultsWithIssues = results.map((result) => ({
      ...result,
      issueIds: resultIssuesMap.get(result.id) || [],
    }));

    // `results` is ordered by createdAt ASC above, so the ends of the array
    // are the session's execution window.
    const response: SessionSummaryData = {
      sessionId: sessionData.id,
      estimate: sessionData.estimate,
      totalElapsed,
      commentsCount,
      firstResultAt: results[0]?.createdAt.toISOString() ?? null,
      lastResultAt:
        results[results.length - 1]?.createdAt.toISOString() ?? null,
      results: resultsWithIssues,
      sessionIssues: sessionData.issues,
      resultIssues,
    };

    return NextResponse.json(response);
  } catch (error) {
    console.error("Session summary error:", error);
    return NextResponse.json(
      { error: "Failed to fetch session summary" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
