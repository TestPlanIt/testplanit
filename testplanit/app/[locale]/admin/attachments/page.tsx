import { isTenantDeployment } from "~/lib/tenantDeployment";

import { AttachmentsAdmin } from "./AttachmentsAdmin";

export default function AdminAttachmentsPage() {
  // A tenant's instance shares the storage bucket with the other tenants.
  return <AttachmentsAdmin storageAvailable={!isTenantDeployment()} />;
}
