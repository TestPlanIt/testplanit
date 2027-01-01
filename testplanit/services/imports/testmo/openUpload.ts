import {
  GetObjectCommand,
  type GetObjectCommandOutput,
  type S3Client,
} from "@aws-sdk/client-s3";
import { isTestmoUploadKey } from "./uploadFolder";

/**
 * Open the uploaded export of an analysis. The key comes from a job row an
 * administrator can rewrite, so it is checked here, where the object is read.
 */
export async function openTestmoUpload(
  s3Client: S3Client,
  upload: { bucket: string; key: string; tenantId?: string | null }
): Promise<GetObjectCommandOutput> {
  if (!isTestmoUploadKey(upload.key, upload.tenantId)) {
    throw new Error(
      "Storage key is not a Testmo import upload of this instance"
    );
  }
  return s3Client.send(
    new GetObjectCommand({ Bucket: upload.bucket, Key: upload.key })
  );
}
