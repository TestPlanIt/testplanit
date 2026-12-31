import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import {
  resolveAccessibleProjectIds,
  resolveViewerProjectScope,
} from "~/lib/authContext";
import { baseDb } from "~/lib/db";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

export type UserDashboardData = {
  untestedStatusId: number | null;
  testRunCasesAssigned: Array<{
    id: number;
    repositoryCaseId: number;
    testRunId: number;
    latestResultStatusId: number | null;
    latestResultIsCompleted: boolean | null;
    caseName: string;
    caseEstimate: number | null;
    caseForecastManual: number | null;
    caseForecastAutomated: number | null;
    runName: string;
    runIsCompleted: boolean;
    runForecastManual: number | null;
    runForecastAutomated: number | null;
    projectId: number;
    projectName: string;
    projectIconUrl: string | null;
  }>;
  assignedSessions: Array<{
    id: number;
    name: string;
    estimate: number | null;
    forecastManual: number | null;
    forecastAutomated: number | null;
    projectId: number;
    projectName: string;
    projectIconUrl: string | null;
    totalElapsed: number;
  }>;
};

async function handleGET(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const { userId } = await params;

  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Assignments are private to the user, with two exceptions: ADMIN sees
    // them in full, PROJECTADMIN sees them filtered to projects the viewer
    // can read. `scopeProjectIds === null` means unscoped.
    let scopeProjectIds: number[] | null = null;
    if (session.user.id === userId) {
      scopeProjectIds = await resolveViewerProjectScope(userId);
    } else {
      const viewer = await baseDb.user.findUnique({
        where: { id: session.user.id },
        select: { access: true, roleId: true },
      });
      if (viewer?.access === "PROJECTADMIN") {
        scopeProjectIds = await resolveAccessibleProjectIds({
          id: session.user.id,
          access: viewer.access,
          roleId: viewer.roleId,
        });
      } else if (viewer?.access !== "ADMIN") {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    // Get untested status ID
    const untestedStatus = await baseDb.status.findFirst({
      where: {
        systemName: "untested",
        isDeleted: false,
      },
      select: { id: true },
    });

    // Get assigned test run cases with optimized query
    const testRunCases = await baseDb.$queryRaw<
      Array<{
        id: number;
        repositoryCaseId: number;
        testRunId: number;
        latestResultStatusId: number | null;
        latestResultIsCompleted: boolean | null;
        caseName: string;
        caseEstimate: number | null;
        caseForecastManual: number | null;
        caseForecastAutomated: number | null;
        runName: string;
        runIsCompleted: boolean;
        runForecastManual: number | null;
        runForecastAutomated: number | null;
        projectId: number;
        projectName: string;
        projectIconUrl: string | null;
      }>
    >`
      SELECT
        trc.id,
        trc."repositoryCaseId",
        trc."testRunId",
        latest_result."statusId" as "latestResultStatusId",
        latest_result_status."isCompleted" as "latestResultIsCompleted",
        rc.name as "caseName",
        rc.estimate as "caseEstimate",
        rc."forecastManual" as "caseForecastManual",
        rc."forecastAutomated" as "caseForecastAutomated",
        tr.name as "runName",
        tr."isCompleted" as "runIsCompleted",
        tr."forecastManual" as "runForecastManual",
        tr."forecastAutomated" as "runForecastAutomated",
        p.id as "projectId",
        p.name as "projectName",
        p."iconUrl" as "projectIconUrl"
      FROM "TestRunCases" trc
      JOIN "RepositoryCases" rc ON trc."repositoryCaseId" = rc.id
      JOIN "TestRuns" tr ON trc."testRunId" = tr.id
      JOIN "Projects" p ON tr."projectId" = p.id
      LEFT JOIN LATERAL (
        SELECT trr."statusId"
        FROM "TestRunResults" trr
        WHERE trr."testRunCaseId" = trc.id
          AND trr."isDeleted" = false
        ORDER BY trr."executedAt" DESC
        LIMIT 1
      ) latest_result ON true
      LEFT JOIN "Status" latest_result_status ON latest_result."statusId" = latest_result_status.id
      LEFT JOIN "EffectiveCaseStatus" ecs ON ecs."testRunCaseId" = trc.id
      WHERE trc."assignedToId" = ${userId}
        -- A hybrid run marks a case completed when a result lands on it. A
        -- case recorded as Untested, or left with nothing recorded once that
        -- result is deleted, is still to do whatever the flag says.
        AND (
          trc."isCompleted" = false
          OR ecs."statusId" IS NULL
          OR ecs."statusId" = ${untestedStatus?.id ?? null}
        )
        -- Removing a case from a run soft-deletes its TestRunCases row rather
        -- than dropping it, so without this the assignee keeps seeing work that
        -- is no longer part of any run.
        AND trc."isDeleted" = false
        AND tr."isDeleted" = false
        AND p."isDeleted" = false
      ORDER BY tr.id, trc.id
    `;

    // Get assigned sessions with aggregated elapsed time
    const sessions = await baseDb.$queryRaw<
      Array<{
        id: number;
        name: string;
        estimate: number | null;
        forecastManual: number | null;
        forecastAutomated: number | null;
        projectId: number;
        projectName: string;
        projectIconUrl: string | null;
        totalElapsed: number | null;
      }>
    >`
      SELECT
        s.id,
        s.name,
        s.estimate,
        s."forecastManual",
        s."forecastAutomated",
        p.id as "projectId",
        p.name as "projectName",
        p."iconUrl" as "projectIconUrl",
        COALESCE(elapsed_sum.total, 0) as "totalElapsed"
      FROM "Sessions" s
      JOIN "Projects" p ON s."projectId" = p.id
      LEFT JOIN LATERAL (
        SELECT SUM(COALESCE(sr.elapsed, 0)) as total
        FROM "SessionResults" sr
        WHERE sr."sessionId" = s.id
          AND sr."isDeleted" = false
      ) elapsed_sum ON true
      WHERE s."assignedToId" = ${userId}
        AND s."isCompleted" = false
        AND s."isDeleted" = false
        AND p."isDeleted" = false
      ORDER BY s.id
    `;

    const scope = scopeProjectIds === null ? null : new Set(scopeProjectIds);
    const response: UserDashboardData = {
      untestedStatusId: untestedStatus?.id || null,
      testRunCasesAssigned: scope
        ? testRunCases.filter((tc) => scope.has(tc.projectId))
        : testRunCases,
      assignedSessions: (scope
        ? sessions.filter((s) => scope.has(s.projectId))
        : sessions
      ).map((s) => ({
        ...s,
        totalElapsed: Number(s.totalElapsed || 0),
      })),
    };

    return NextResponse.json(response);
  } catch (error) {
    console.error("User dashboard error:", error);
    return NextResponse.json(
      { error: "Failed to fetch user dashboard data" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
