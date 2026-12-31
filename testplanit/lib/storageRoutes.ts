import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest } from "~/lib/api-token-auth";
import { getPresignClient } from "~/lib/s3Client";
import {
  buildUploadKey,
  mayStoreUploads,
  putUpload,
  StorageNotConfiguredError,
  storedObjectHeaders,
  UPLOAD_CONFIGS,
  validateUpload,
  type UploadType,
} from "~/lib/storageUploads";
import { getServerAuthSession } from "~/server/auth";

// Allowance for multipart boundaries and the non-file form fields.
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

/**
 * Mints a short-lived presigned PUT URL for a browser upload. Browser-only, so
 * a session is required; API clients use the upload routes instead.
 *
 * The stored Content-Type (and, for a type not shown inline, a download
 * Content-Disposition) is signed into the URL, so the uploader cannot store a
 * file the browser would run as a page. The response lists the headers the
 * PUT has to send.
 */
export async function handlePresignRequest(
  req: NextRequest,
  uploadType: UploadType
): Promise<NextResponse> {
  const session = await getServerAuthSession();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!mayStoreUploads(session.user.access)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const bucketName = process.env.AWS_BUCKET_NAME;
  if (!bucketName) {
    return NextResponse.json(
      { error: "Storage bucket not configured" },
      { status: 500 }
    );
  }

  const prependString = req.nextUrl.searchParams.get("prependString");
  const stored = storedObjectHeaders(
    req.nextUrl.searchParams.get("contentType")
  );
  const putObjectCommand = new PutObjectCommand({
    Bucket: bucketName,
    Key: buildUploadKey(uploadType, prependString),
    ContentType: stored.contentType,
    ContentDisposition: stored.contentDisposition,
  });
  const headers: Record<string, string> = {
    "Content-Type": stored.contentType,
    ...(stored.contentDisposition
      ? { "Content-Disposition": stored.contentDisposition }
      : {}),
  };

  try {
    const signedUrl = await getSignedUrl(getPresignClient(), putObjectCommand, {
      expiresIn: 60,
      signableHeaders: new Set(["content-type", "content-disposition"]),
    });
    return NextResponse.json({ success: { url: signedUrl, headers } });
  } catch (error) {
    console.error("Error generating signed URL", error);
    return NextResponse.json(
      { error: "Error generating signed URL" },
      { status: 500 }
    );
  }
}

/**
 * Server-side multipart upload to S3/MinIO for instances whose storage is not
 * publicly reachable. Accepts a session or an API token.
 */
export async function handleUploadRequest(
  req: NextRequest,
  uploadType: UploadType
): Promise<NextResponse> {
  const auth = await authenticateRequest(req, await getServerAuthSession());
  if (!auth.authenticated) {
    return NextResponse.json(
      { error: auth.error, code: auth.errorCode },
      { status: auth.status }
    );
  }
  if (!mayStoreUploads(auth.user.access)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const contentLength = Number(req.headers.get("content-length"));
  if (
    Number.isFinite(contentLength) &&
    contentLength >
      UPLOAD_CONFIGS[uploadType].maxSize + MULTIPART_OVERHEAD_BYTES
  ) {
    return NextResponse.json({ error: "File is too large." }, { status: 413 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get("file");
    const prependString = formData.get("prependString");

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    const validationError = validateUpload(file, uploadType);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    return NextResponse.json({
      success: await putUpload(
        file,
        uploadType,
        typeof prependString === "string" ? prependString : null
      ),
    });
  } catch (error: unknown) {
    if (error instanceof StorageNotConfiguredError) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    console.error("Upload error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json(
      { error: `Failed to upload file: ${message}` },
      { status: 500 }
    );
  }
}
