/**
 * Test Run Attachments API Route
 *
 * Uploads attachment files and links them to a test run.
 * Used by the CLI to attach artifacts (test plans, docs, etc.) to test runs.
 *
 * Form fields:
 * - files: File[] - The attachment files to upload
 * - testRunId: string - The test run ID to attach files to
 */

import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getS3Client } from "~/lib/s3Client";
import { uniqueKeyPart } from "~/lib/storageUploads";
import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest } from "~/lib/api-token-auth";
import { updateAuditContext } from "~/lib/auditContext";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { ApplicationArea } from "~/zenstack/models";
import { getServerAuthSession } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

interface UploadResult {
  fileName: string;
  success: boolean;
  error?: string;
  attachmentId?: number;
  url?: string;
}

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
    const formData = await request.formData();
    const files = formData.getAll("files") as File[];
    const testRunIdStr = formData.get("testRunId") as string;

    if (!files || files.length === 0) {
      return NextResponse.json({ error: "No files provided" }, { status: 400 });
    }

    if (!testRunIdStr) {
      return NextResponse.json(
        { error: "testRunId is required" },
        { status: 400 }
      );
    }

    // Parse and validate testRunId
    const testRunId = parseInt(testRunIdStr, 10);
    if (isNaN(testRunId) || testRunId <= 0) {
      return NextResponse.json({ error: "Invalid testRunId" }, { status: 400 });
    }

    // The run must exist outside the trash, and attaching to it needs Add/Edit
    // on Test Runs in its project.
    const testRun = await baseDb.testRuns.findFirst({
      where: { id: testRunId, isDeleted: false, project: { isDeleted: false } },
      select: { id: true, projectId: true },
    });

    if (!testRun) {
      return NextResponse.json(
        { error: "Test run not found" },
        { status: 404 }
      );
    }

    if (
      !(await userHasAreaPermission(
        userId,
        testRun.projectId,
        ApplicationArea.TestRuns,
        "canAddEdit"
      ))
    ) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Initialize S3 client
    const bucketName = process.env.AWS_BUCKET_NAME;
    if (!bucketName) {
      return NextResponse.json(
        { error: "Storage bucket not configured" },
        { status: 500 }
      );
    }

    const s3Client = getS3Client();

    // Process each file
    const results: UploadResult[] = [];

    for (const file of files) {
      const fileName = file.name;

      try {
        // Generate unique object key
        const sanitizedName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
        const objectKey = `uploads/attachments/testrun_${testRunId}_${uniqueKeyPart()}_${sanitizedName}`;

        // Convert File to Buffer
        const buffer = Buffer.from(await file.arrayBuffer());

        // Upload to S3/MinIO
        const command = new PutObjectCommand({
          Bucket: bucketName,
          Key: objectKey,
          Body: buffer,
          ContentType: file.type || "application/octet-stream",
          ContentLength: buffer.length,
        });

        await s3Client.send(command);

        // Create the attachment record linked to test run
        const objectUrl = `/api/storage/${objectKey}`;
        const attachment = await baseDb.attachments.create({
          data: {
            url: objectUrl,
            name: fileName,
            mimeType: file.type || "application/octet-stream",
            size: BigInt(buffer.length),
            testRuns: {
              connect: { id: testRunId },
            },
            createdBy: {
              connect: { id: userId },
            },
          },
        });

        results.push({
          fileName,
          success: true,
          attachmentId: attachment.id,
          url: objectUrl,
        });
      } catch (err) {
        console.error(
          `[Test Run Attachments] Error uploading ${fileName}:`,
          err
        );
        results.push({
          fileName,
          success: false,
          error:
            err instanceof Error ? err.message : "Unknown error during upload",
        });
      }
    }

    // Return results summary
    const successCount = results.filter((r) => r.success).length;
    const failureCount = results.filter((r) => !r.success).length;

    return NextResponse.json({
      summary: {
        total: results.length,
        success: successCount,
        failed: failureCount,
      },
      results,
    });
  } catch (error) {
    console.error("[Test Run Attachments] Error:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to process attachments",
      },
      { status: 500 }
    );
  }
});

export const POST = withRequestRouting(handlePOST);
