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
      return NextResponse.json({ projects: {} });
    }

    // The projects the caller may open; null opens every project.
    const scope = await resolveViewerProjectScope(session.user.id);

    // Fetch all requested tags with the project ids they touch, driven from
    // the tag side so the m2m relation loads are join lookups keyed by the tag
    // ids rather than ZenStack v3 correlated-EXISTS scans of the large
    // RepositoryCases / TestRuns tables (which previously ran once per tag).
    const tags = await baseDb.tags.findMany({
      where: { id: { in: tagIds } },
      select: {
        id: true,
        caseTags: {
          where: { case: { isDeleted: false } },
          select: { case: { select: { projectId: true } } },
        },
        sessions: {
          where: { isDeleted: false },
          select: { projectId: true },
        },
        testRuns: {
          where: { isDeleted: false },
          select: { projectId: true },
        },
      },
    });

    // Collect the distinct project ids each tag touches, plus the union.
    const projectIdsByTag = new Map<number, Set<number>>();
    const allProjectIds = new Set<number>();
    for (const tag of tags) {
      const ids = new Set<number>();
      for (const ct of tag.caseTags) {
        const pid = ct.case?.projectId;
        if (pid != null) ids.add(pid);
      }
      for (const s of tag.sessions) {
        if (s.projectId != null) ids.add(s.projectId);
      }
      for (const r of tag.testRuns) {
        if (r.projectId != null) ids.add(r.projectId);
      }
      projectIdsByTag.set(tag.id, ids);
      ids.forEach((id) => allProjectIds.add(id));
    }

    // Fetch the projects the caller may open, once.
    const openable = scope === null ? null : new Set(scope);
    const visibleProjectIds = Array.from(allProjectIds).filter(
      (id) => openable === null || openable.has(id)
    );
    const accessibleProjects =
      visibleProjectIds.length > 0
        ? await baseDb.projects.findMany({
            where: { id: { in: visibleProjectIds }, isDeleted: false },
            select: { id: true, name: true, iconUrl: true },
          })
        : [];
    const projectById = new Map(accessibleProjects.map((p) => [p.id, p]));

    // Build per-tag project lists (only accessible projects).
    const projectsMap: Record<
      number,
      Array<{ id: number; name: string; iconUrl: string | null }>
    > = {};
    for (const tagId of tagIds) {
      const ids = projectIdsByTag.get(tagId);
      projectsMap[tagId] = ids
        ? Array.from(ids)
            .map((id) => projectById.get(id))
            .filter(
              (p): p is { id: number; name: string; iconUrl: string | null } =>
                p != null
            )
        : [];
    }

    return NextResponse.json({ projects: projectsMap });
  } catch (error) {
    console.error("Error fetching tag projects:", error);
    return NextResponse.json(
      { error: "Failed to fetch projects" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
