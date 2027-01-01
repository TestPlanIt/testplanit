import { NextResponse } from "next/server";
import { STORAGE_SCAN_UNAVAILABLE } from "~/lib/services/storageScanRules";
import { isTenantDeployment } from "~/lib/tenantDeployment";

/**
 * The answer of every storage scan route where tenants share the bucket: a
 * scan there lists the other tenants' files as orphans. Null elsewhere.
 */
export function storageScanRefusal(): NextResponse | null {
  if (!isTenantDeployment()) return null;
  return NextResponse.json(
    { error: STORAGE_SCAN_UNAVAILABLE },
    { status: 403 }
  );
}
