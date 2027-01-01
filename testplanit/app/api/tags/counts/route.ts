import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { resolveViewerProjectScope } from "~/lib/authContext";
import { baseDb } from "~/lib/db";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

async function handlePOST(request: Request) {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { tagIds } = body as { tagIds: number[] };

    if (!Array.isArray(tagIds) || tagIds.length === 0) {
      return NextResponse.json({ counts: {} });
    }

    // Links count only in projects the caller may open; a null scope opens
    // every project.
    const scope = await resolveViewerProjectScope(session.user.id);
    const projectAccessWhere =
      scope === null ? {} : { projectId: { in: scope } };

    // Fetch all requested tags with their linked entities in ONE tag-driven
    // query. Driving from the tag side (a small set of ids) makes the m2m
    // relation loads compile to join lookups keyed by the tag ids, instead of
    // the correlated EXISTS subqueries ZenStack v3 generates for
    // `tags: { some: { id } }` filters — those scanned the large
    // RepositoryCases / TestRuns tables once per tag. Counts are derived in
    // memory; each linked row is distinct per (entity, tag) so a plain
    // length is the distinct count.
    const tags = await baseDb.tags.findMany({
      where: { id: { in: tagIds } },
      select: {
        id: true,
        caseTags: {
          where: { case: { isDeleted: false, ...projectAccessWhere } },
          select: { caseId: true },
        },
        sessions: {
          where: { isDeleted: false, ...projectAccessWhere },
          select: { id: true },
        },
        testRuns: {
          where: { isDeleted: false, ...projectAccessWhere },
          select: { id: true },
        },
      },
    });

    const countsMap: Record<
      number,
      { repositoryCases: number; sessions: number; testRuns: number }
    > = {};

    for (const tag of tags) {
      countsMap[tag.id] = {
        repositoryCases: tag.caseTags.length,
        sessions: tag.sessions.length,
        testRuns: tag.testRuns.length,
      };
    }

    // Ensure every requested id has an entry (tag not found / no links).
    for (const id of tagIds) {
      if (!countsMap[id]) {
        countsMap[id] = { repositoryCases: 0, sessions: 0, testRuns: 0 };
      }
    }

    return NextResponse.json({ counts: countsMap });
  } catch (error) {
    console.error("Error fetching tag counts:", error);
    return NextResponse.json(
      { error: "Failed to fetch counts" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
