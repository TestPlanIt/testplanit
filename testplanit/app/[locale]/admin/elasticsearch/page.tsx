import { ElasticsearchAdmin } from "@/components/admin/ElasticsearchAdmin";
import { isTenantDeployment } from "~/lib/tenantDeployment";

export default function ElasticsearchAdminPage() {
  // A tenant's instance shares the search cluster with the other tenants.
  const isMultiTenantMode = isTenantDeployment();

  return (
    <div className="container mx-auto py-8">
      <ElasticsearchAdmin isMultiTenantMode={isMultiTenantMode} />
    </div>
  );
}
