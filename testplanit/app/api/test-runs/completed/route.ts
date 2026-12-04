import type { JsonValue } from "@zenstackhq/orm";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateApiTokenForMethod,
  extractBearerToken,
} from "~/lib/api-token-auth";
import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import {
  AUTOMATED_TEST_RUN_TYPES,
  MANUAL_TEST_RUN_TYPES,
} from "~/utils/testResultTypes";
import { withRequestRouting } from "~/lib/db/requestRouting";

export type CompletedTestRunsResponse = {
  runs: Array<{
    id: number;
    name: string;
    isCompleted: boolean;
    testRunType: string;
    completedAt: Date | null;
    createdAt: Date;
    note: JsonValue | null;
    docs: JsonValue | null;
    projectId: number;
    configId: number | null;
    milestoneId: number | null;
    stateId: number | null;
    forecastManual: number | null;
    forecastAutomated: number | null;
    configuration: {
      id: number;
      name: string;
    } | null;
    milestone: {
      id: number;
      name: string;
      milestoneType: {
        id: number;
        name: string;
        icon: {
          id: number;
          name: string;
        } | null;
      } | null;
      children: Array<{
        id: number;
        name: string;
        milestoneType: {
          id: number;
          name: string;
        } | null;
      }>;
    } | null;
    state: {
      id: number;
      name: string;
      icon: {
        id: number;
        name: string;
      } | null;
      color: {
        id: number;
        value: string;
      } | null;
    } | null;
    createdBy: {
      id: string;
      name: string;
      email: string;
      image: string | null;
    } | null;
    project: {
      id: number;
      name: string;
      note: string | null;
      iconUrl: string | null;
    };
    tags: Array<{
      id: number;
      name: string;
    }>;
    issues: Array<{
      id: number;
      name: string;
      externalId: string | null;
    }>;
    _count: {
      testCases: number;
      results: number;
    };
  }>;
  totalCount: number;
  pageCount: number;
};

async function handleGET(req: NextRequest) {
  try {
    // A browser session, or an API token: the API client lists runs through
    // this route.
    const session = await getServerSession(authOptions);
    let caller: { id: string } | null = session?.user?.id ? session.user : null;
    if (!caller && extractBearerToken(req)) {
      const apiAuth = await authenticateApiTokenForMethod(req);
      if (!apiAuth.authenticated) {
        return NextResponse.json(
          { error: apiAuth.error, code: apiAuth.errorCode },
          { status: apiAuth.errorCode === "READ_ONLY_TOKEN" ? 403 : 401 }
        );
      }
      caller = apiAuth.userId ? { id: apiAuth.userId } : null;
    }
    if (!caller) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const searchParams = req.nextUrl.searchParams;
    const projectId = Number(searchParams.get("projectId"));
    const page = Number(searchParams.get("page")) || 1;
    const pageSize = Number(searchParams.get("pageSize")) || 25;
    const search = searchParams.get("search") || "";
    const runType = searchParams.get("runType") || "both"; // both, manual, automated
    const participant = searchParams.get("participant") || "all"; // all, mine

    if (isNaN(projectId)) {
      return NextResponse.json(
        { error: "Invalid project ID" },
        { status: 400 }
      );
    }

    if (!(await userHasProjectAccess(caller, projectId))) {
      return NextResponse.json(
        { error: "Project not found or access denied" },
        { status: 404 }
      );
    }

    // Build where clause
    const where: any = {
      projectId,
      isCompleted: true,
      isDeleted: false,
    };

    // Add search filter
    if (search.trim()) {
      where.name = {
        contains: search,
        mode: "insensitive",
      };
    }

    // Add run type filter
    // A HYBRID run answers to both chips: it is a manual run that also holds
    // automated results.
    if (runType === "manual") {
      where.testRunType = { in: MANUAL_TEST_RUN_TYPES };
    } else if (runType === "automated") {
      where.testRunType = { in: [...AUTOMATED_TEST_RUN_TYPES, "HYBRID"] };
    }

    // "Runs I'm involved in": created the run, is assigned a case in it, or
    // recorded a result in it — the same three roles the row's contributor
    // avatars credit (see TestRunItem's MemberList).
    if (participant === "mine") {
      where.OR = [
        { createdById: caller.id },
        {
          testCases: {
            some: { isDeleted: false, assignedToId: caller.id },
          },
        },
        {
          results: {
            some: { isDeleted: false, executedById: caller.id },
          },
        },
      ];
    }

    // Get total count for pagination
    const totalCount = await baseDb.testRuns.count({ where });

    // Calculate pagination
    const skip = (page - 1) * pageSize;
    const pageCount = Math.ceil(totalCount / pageSize);

    // Fetch paginated runs with optimized select
    const runs = await baseDb.testRuns.findMany({
      where,
      orderBy: [{ completedAt: "desc" }],
      skip,
      take: pageSize,
      select: {
        id: true,
        name: true,
        isCompleted: true,
        testRunType: true,
        completedAt: true,
        createdAt: true,
        note: true,
        docs: true,
        projectId: true,
        configId: true,
        milestoneId: true,
        stateId: true,
        forecastManual: true,
        forecastAutomated: true,
        configuration: {
          select: {
            id: true,
            name: true,
          },
        },
        milestone: {
          select: {
            id: true,
            name: true,
            milestoneType: {
              select: {
                id: true,
                name: true,
                icon: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
            children: {
              select: {
                id: true,
                name: true,
                milestoneType: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
          },
        },
        state: {
          select: {
            id: true,
            name: true,
            icon: {
              select: {
                id: true,
                name: true,
              },
            },
            color: {
              select: {
                id: true,
                value: true,
              },
            },
          },
        },
        createdBy: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
          },
        },
        project: {
          select: {
            id: true,
            name: true,
            note: true,
            iconUrl: true,
          },
        },
        tags: {
          where: { isDeleted: false },
          select: {
            id: true,
            name: true,
          },
        },
        issues: {
          select: {
            id: true,
            name: true,
            externalId: true,
          },
        },
        _count: {
          select: {
            testCases: { where: { isDeleted: false } },
            results: { where: { isDeleted: false } },
          },
        },
      },
    });

    const response: CompletedTestRunsResponse = {
      runs,
      totalCount,
      pageCount,
    };

    return NextResponse.json(response);
  } catch (error) {
    console.error("Completed test runs error:", error);
    return NextResponse.json(
      { error: "Failed to fetch completed test runs" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
