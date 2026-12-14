import { NextRequest } from "next/server";
import { handleReportGET, handleReportPOST } from "~/utils/reportApiUtils";
import {
  createResultFieldMetricSource,
  createTestExecutionDimensionRegistry,
  createTestExecutionMetricRegistry,
} from "~/utils/reportUtils";
import { withReplicaRoute } from "~/lib/db/replicaRoute";

const config = {
  reportType: "cross-project-test-execution",
  requiresProjectId: false,
  requiresAdmin: true,
  createDimensionRegistry: createTestExecutionDimensionRegistry,
  createMetricRegistry: createTestExecutionMetricRegistry,
  createDynamicMetricSource: createResultFieldMetricSource,
};

async function reportGet(req: NextRequest) {
  return handleReportGET(req, config);
}

async function reportPost(req: NextRequest) {
  return handleReportPOST(req, config);
}

export const GET = withReplicaRoute(reportGet);
export const POST = withReplicaRoute(reportPost);
