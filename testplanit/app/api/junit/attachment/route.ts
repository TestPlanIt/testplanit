/**
 * JUnit Attachment API Route
 *
 * Creates an attachment linked to a JUnit test result.
 * This endpoint handles BigInt conversion for the size field since JSON doesn't support BigInt.
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { authenticateRequest } from "~/lib/api-token-auth";
import { updateAuditContext } from "~/lib/auditContext";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { ApplicationArea } from "~/zenstack/models";
import { getServerAuthSession } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

const attachmentSchema = z.object({
  junitTestResultId: z.number().int().positive(),
  // URL can be a full URL or a relative path (e.g., /api/storage/...)
  url: z.string().min(1),
  name: z.string().min(1),
  mimeType: z.string().default("application/octet-stream"),
  size: z.union([z.number(), z.string()]).transform((val) => BigInt(val)),
  note: z.string().optional(),
});

const handlePOST = withAuditContext(async (request: NextRequest) => {
  // Session or API token; a read-only token is refused (403).
  const auth = await authenticateRequest(request, await getServerAuthSession());
  if (!auth.authenticated) {
    return NextResponse.json(
      {
        error: auth.status === 401 ? "Authentication required" : auth.error,
        code: auth.errorCode,
      },
      { status: auth.status }
    );
  }
  const userId = auth.user.userId;

  updateAuditContext({ userId });

  try {
    const body = await request.json();
    const validatedData = attachmentSchema.parse(body);

    // The result's run must be outside the trash, and attaching needs Add/Edit
    // on Test Runs in the run's project.
    const junitResult = await baseDb.jUnitTestResult.findFirst({
      where: {
        id: validatedData.junitTestResultId,
        testSuite: {
          testRun: { isDeleted: false, project: { isDeleted: false } },
        },
      },
      select: {
        id: true,
        testSuite: {
          select: {
            testRun: { select: { projectId: true, isCompleted: true } },
          },
        },
      },
    });

    if (!junitResult) {
      return NextResponse.json(
        { error: "JUnit test result not found" },
        { status: 404 }
      );
    }

    // A completed run is frozen with its results and their attachments. This
    // route writes through the unrestricted client, so it applies the lock
    // the access rules apply everywhere else.
    if (junitResult.testSuite.testRun.isCompleted) {
      return NextResponse.json(
        {
          error: "This test run is completed and can no longer be modified",
          code: "RUN_COMPLETED",
        },
        { status: 409 }
      );
    }

    if (
      !(await userHasAreaPermission(
        userId,
        junitResult.testSuite.testRun.projectId,
        ApplicationArea.TestRuns,
        "canAddEdit"
      ))
    ) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Create the attachment with BigInt size
    const attachment = await baseDb.attachments.create({
      data: {
        url: validatedData.url,
        name: validatedData.name,
        mimeType: validatedData.mimeType,
        size: validatedData.size,
        note: validatedData.note || null,
        junitTestResult: {
          connect: { id: validatedData.junitTestResultId },
        },
        createdBy: {
          connect: { id: userId },
        },
      },
    });

    // Convert BigInt to string for JSON response
    return NextResponse.json({
      data: {
        ...attachment,
        size: attachment.size.toString(),
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Validation error", details: error.issues },
        { status: 400 }
      );
    }

    console.error("[JUnit Attachment] Error creating attachment:", error);
    return NextResponse.json(
      { error: "Failed to create attachment" },
      { status: 500 }
    );
  }
});

export const POST = withRequestRouting(handlePOST);
