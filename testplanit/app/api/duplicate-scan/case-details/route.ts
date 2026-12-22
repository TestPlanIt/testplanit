import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { baseDb } from "~/lib/db";
import { getCaseLatestResultRuns } from "~/lib/services/latestCaseResults";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

const querySchema = z.object({
  caseAId: z.coerce.number().int().positive(),
  caseBId: z.coerce.number().int().positive(),
});

async function fetchCaseDetails(caseId: number) {
  const result = await baseDb.repositoryCases.findUnique({
    where: { id: caseId },
    select: {
      id: true,
      name: true,
      createdAt: true,
      source: true,
      automated: true,
      creator: { select: { id: true, name: true, image: true } },
      folder: { select: { id: true, name: true } },
      steps: {
        where: { isDeleted: false },
        orderBy: { order: "asc" },
        select: { id: true, step: true, expectedResult: true, order: true },
      },
      caseTags: { select: { tag: { select: { id: true, name: true } } } },
      template: {
        select: {
          caseFields: {
            where: { caseField: { isEnabled: true, isDeleted: false } },
            orderBy: { order: "asc" },
            select: {
              caseFieldId: true,
              order: true,
              caseField: {
                select: {
                  type: { select: { type: true } },
                },
              },
            },
          },
        },
      },
      caseFieldValues: {
        select: {
          id: true,
          value: true,
          field: {
            select: {
              id: true,
              displayName: true,
              type: { select: { type: true } },
              fieldOptions: {
                select: {
                  fieldOption: {
                    select: {
                      id: true,
                      name: true,
                      icon: { select: { name: true } },
                      iconColor: { select: { value: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      _count: { select: { attachments: true } },
    },
  });

  if (!result) {
    return result;
  }

  // The run where the case last had a result, tester or CI. A deleted result
  // or one recorded as Untested does not count.
  const lastResult = (await getCaseLatestResultRuns([caseId])).get(caseId);

  // Remap the explicit join (caseTags) back to the prior tags shape so the
  // API response shape stays identical for consumers.
  const { caseTags, ...rest } = result;
  return {
    ...rest,
    tags: caseTags.map((ct) => ct.tag),
    lastResult: lastResult ?? null,
  };
}

async function handleGET(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const url = new URL(request.url);
    const parsed = querySchema.safeParse({
      caseAId: url.searchParams.get("caseAId"),
      caseBId: url.searchParams.get("caseBId"),
    });

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid query parameters",
          details: z.flattenError(parsed.error),
        },
        { status: 400 }
      );
    }

    const { caseAId, caseBId } = parsed.data;

    // Both cases are read in full with an unrestricted client, so the user
    // has to be able to open the project each one is in. A case they cannot
    // open is answered the same as one that does not exist.
    const caseProjects = await baseDb.repositoryCases.findMany({
      where: { id: { in: [caseAId, caseBId] } },
      select: { projectId: true },
    });
    const projectIds = [...new Set(caseProjects.map((row) => row.projectId))];
    let canOpenBoth = caseProjects.length === new Set([caseAId, caseBId]).size;
    for (const projectId of projectIds) {
      if (!canOpenBoth) break;
      canOpenBoth = await userHasProjectAccess(session.user, projectId);
    }
    if (!canOpenBoth) {
      return NextResponse.json(
        { error: "One or both cases not found" },
        { status: 404 }
      );
    }

    const [caseA, caseB] = await Promise.all([
      fetchCaseDetails(caseAId),
      fetchCaseDetails(caseBId),
    ]);

    if (!caseA || !caseB) {
      return NextResponse.json(
        { error: "One or both cases not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({ caseA, caseB });
  } catch (error) {
    console.error("Duplicate scan case-details error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
