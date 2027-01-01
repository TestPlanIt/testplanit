import { isStorageKeyInFolder } from "~/lib/storageKeys";

const TESTMO_UPLOAD_ROOT = "uploads/imports/testmo";

/**
 * Where an instance keeps an uploaded Testmo export until it is imported. A
 * tenant has a folder of its own, so it cannot name another tenant's export.
 */
export function testmoUploadFolder(tenantId?: string | null): string {
  return tenantId
    ? `${TESTMO_UPLOAD_ROOT}/${tenantId.replace(/[^A-Za-z0-9_-]/g, "_")}`
    : TESTMO_UPLOAD_ROOT;
}

/** Whether `key` is a file directly in that folder, as the upload route names it. */
export function isTestmoUploadKey(
  key: string,
  tenantId?: string | null
): boolean {
  const folder = testmoUploadFolder(tenantId);
  return (
    isStorageKeyInFolder(key, folder) &&
    !key.slice(folder.length + 1).includes("/")
  );
}
