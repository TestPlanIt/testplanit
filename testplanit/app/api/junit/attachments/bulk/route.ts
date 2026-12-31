/**
 * Bulk JUnit Attachment Upload API Route
 *
 * Accepts multiple attachment files and links them to JUnit test results.
 * Used by the CLI to upload attachments after importing test results.
 *
 * Form fields:
 * - files: File[] - The attachment files to upload
 * - mappings: JSON string - Array of { fileName, junitTestResultId }
 */

import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getS3Client } from "~/lib/s3Client";
import { uniqueKeyPart } from "~/lib/storageUploads";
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

const mappingSchema = z.array(
  z.object({
    fileName: z.string().min(1),
    junitTestResultId: z.number().int().positive(),
  })
);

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
    const mappingsJson = formData.get("mappings") as string;

    if (!files || files.length === 0) {
      return NextResponse.json({ error: "No files provided" }, { status: 400 });
    }

    if (!mappingsJson) {
      return NextResponse.json(
        { error: "No mappings provided" },
        { status: 400 }
      );
    }

    // Parse and validate mappings
    let mappings: z.infer<typeof mappingSchema>;
    try {
      const parsed = JSON.parse(mappingsJson);
      mappings = mappingSchema.parse(parsed);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return NextResponse.json(
          { error: "Invalid mappings format", details: err.issues },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { error: "Failed to parse mappings JSON" },
        { status: 400 }
      );
    }

    // Create a map of fileName -> junitTestResultId for quick lookup
    const fileToResultMap = new Map<string, number>();
    for (const mapping of mappings) {
      fileToResultMap.set(mapping.fileName, mapping.junitTestResultId);
    }

    // Results whose run is in the trash count as missing. Attaching needs
    // Add/Edit on Test Runs in every project the remaining results belong to,
    // checked before anything is uploaded.
    const resultIds = [...new Set(mappings.map((m) => m.junitTestResultId))];
    const existingResults = await baseDb.jUnitTestResult.findMany({
      where: {
        id: { in: resultIds },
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
    // A completed run is frozen with its results and their attachments. This
    // route writes through the unrestricted client, so it applies the lock
    // the access rules apply everywhere else. Nothing is uploaded.
    if (existingResults.some((r) => r.testSuite.testRun.isCompleted)) {
      return NextResponse.json(
        {
          error: "This test run is completed and can no longer be modified",
          code: "RUN_COMPLETED",
        },
        { status: 409 }
      );
    }
    const existingIds = new Set(existingResults.map((r) => r.id));
    const projectIds = new Set(
      existingResults.map((r) => r.testSuite.testRun.projectId)
    );
    for (const projectId of projectIds) {
      if (
        !(await userHasAreaPermission(
          userId,
          projectId,
          ApplicationArea.TestRuns,
          "canAddEdit"
        ))
      ) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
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
      const junitTestResultId = fileToResultMap.get(fileName);

      // Check if we have a mapping for this file
      if (junitTestResultId === undefined) {
        results.push({
          fileName,
          success: false,
          error: "No mapping found for this file",
        });
        continue;
      }

      // Check if the JUnit test result exists
      if (!existingIds.has(junitTestResultId)) {
        results.push({
          fileName,
          success: false,
          error: `JUnit test result ${junitTestResultId} not found`,
        });
        continue;
      }

      try {
        // Generate unique object key
        const sanitizedName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
        const objectKey = `uploads/attachments/junit_${junitTestResultId}_${uniqueKeyPart()}_${sanitizedName}`;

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

        // Create the attachment record
        const objectUrl = `/api/storage/${objectKey}`;
        const attachment = await baseDb.attachments.create({
          data: {
            url: objectUrl,
            name: fileName,
            mimeType: file.type || "application/octet-stream",
            size: BigInt(buffer.length),
            junitTestResult: {
              connect: { id: junitTestResultId },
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
        console.error(`[Bulk Upload] Error uploading ${fileName}:`, err);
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
    console.error("[Bulk Attachment Upload] Error:", error);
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
