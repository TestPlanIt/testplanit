import { getCurrentTenantId } from "@/lib/multiTenantDb";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { updateAuditContext } from "~/lib/auditContext";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { DuplicateScanService } from "~/lib/services/duplicateScanService";
import { authOptions } from "~/server/auth";
import { getElasticsearchClient } from "~/services/elasticsearchService";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { ApplicationArea } from "~/zenstack/models";

const checkNewSchema = z.object({
  projectId: z.number(),
  caseId: z.number().optional(),
  name: z.string().min(1),
  tags: z.array(z.string()).optional(),
});

const handlePOST = withAuditContext(async (request: NextRequest) => {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  updateAuditContext({ userId: session.user.id });

  const body = await request.json();
  const parsed = checkNewSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request", details: z.flattenError(parsed.error) },
      { status: 400 }
    );
  }

  const { projectId, caseId, name, tags } = parsed.data;

  // The check runs where cases are added, so it needs what adding one needs:
  // Add/Edit on the Test Case Repository in a project outside the trash. The
  // case it is run for has to be in that project.
  const project = await baseDb.projects.findFirst({
    where: { id: projectId, isDeleted: false },
    select: { id: true },
  });
  if (
    !project ||
    !(await userHasAreaPermission(
      session.user.id,
      projectId,
      ApplicationArea.TestCaseRepository,
      "canAddEdit"
    ))
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (caseId !== undefined) {
    const ownCase = await baseDb.repositoryCases.findFirst({
      where: { id: caseId, projectId, isDeleted: false },
      select: { id: true },
    });
    if (!ownCase) {
      return NextResponse.json({ error: "Case not found" }, { status: 404 });
    }
  }

  const esClient = getElasticsearchClient();

  if (!esClient) {
    return NextResponse.json({ cases: [] });
  }

  try {
    const tenantId = getCurrentTenantId();

    const service = new DuplicateScanService(baseDb, esClient);
    const pairs = await service.findSimilarCases(
      { id: caseId, name, tags: tags?.map((t) => ({ name: t })) },
      projectId,
      tenantId
    );

    const top3 = pairs.slice(0, 3);

    if (top3.length === 0) {
      return NextResponse.json({ cases: [] });
    }

    const caseIds = top3.map((pair) =>
      pair.caseAId === (caseId ?? 0) ? pair.caseBId : pair.caseAId
    );

    const caseRecords = await baseDb.repositoryCases.findMany({
      where: { id: { in: caseIds }, projectId },
      select: { id: true, name: true },
    });

    const caseNameMap = new Map(caseRecords.map((c) => [c.id, c.name]));

    const cases = top3.map((pair) => {
      const candidateId =
        pair.caseAId === (caseId ?? 0) ? pair.caseBId : pair.caseAId;
      return {
        id: candidateId,
        name: caseNameMap.get(candidateId) ?? "",
        score: pair.score,
        confidence: pair.confidence,
        matchedFields: pair.matchedFields,
      };
    });

    // Persist as DuplicateScanResult records so they appear on the duplicates page
    if (caseId && cases.length > 0) {
      try {
        for (const c of cases) {
          const [lowId, highId] = [
            Math.min(caseId, c.id),
            Math.max(caseId, c.id),
          ];
          await baseDb.duplicateScanResult.upsert({
            where: {
              caseAId_caseBId_scanJobId: {
                caseAId: lowId,
                caseBId: highId,
                scanJobId: "creation-check",
              },
            },
            update: {
              score: c.score,
              matchedFields: c.matchedFields,
              isDeleted: false,
              status: "PENDING",
            },
            create: {
              projectId,
              caseAId: lowId,
              caseBId: highId,
              score: c.score,
              matchedFields: c.matchedFields,
              detectionMethod: "creation-check",
              scanJobId: "creation-check",
            },
          });
        }
      } catch (e) {
        console.error("Failed to persist creation-check results:", e);
      }
    }

    return NextResponse.json({ cases });
  } catch (error) {
    console.error("Duplicate check-new error:", error);
    return NextResponse.json({ cases: [] });
  }
});

export const POST = withRequestRouting(handlePOST);
