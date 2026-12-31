import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import { ApplicationArea } from "~/zenstack/models";
import { authOptions } from "~/server/auth";
import { generateTestCasesForProject } from "./core";
import type {
  GenerationContext,
  IssueCaseLinkRef,
  IssueData,
  TemplateData,
} from "./shared";
import { withRequestRouting } from "~/lib/db/requestRouting";

async function handlePOST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const {
      projectId,
      issue,
      template,
      context,
      quantity,
      autoGenerateTags,
      includeParameters,
      issueRef,
    } = body as {
      projectId: number;
      issue: IssueData;
      template: TemplateData;
      context: GenerationContext;
      quantity?: string;
      autoGenerateTags?: boolean;
      includeParameters?: boolean;
      issueRef?: IssueCaseLinkRef;
    };

    if (!projectId || !issue || !template) {
      return NextResponse.json(
        { error: "Missing required parameters" },
        { status: 400 }
      );
    }

    const isAdmin = session.user.access === "ADMIN";

    // CR-03 (T-06-04-01): server-side admin gate on the
    // `includeParameters` flag. The wizard hides the toggle for
    // non-admins, but a crafted request body must still be rejected
    // here — the UI guard is defense-in-depth, not the authority.
    if (includeParameters === true && !isAdmin) {
      return NextResponse.json(
        {
          error: "Admin access required for includeParameters",
          code: "FORBIDDEN_PARAMETER_GENERATION",
        },
        { status: 403 }
      );
    }

    if (!(await userHasProjectAccess(session.user, projectId))) {
      return NextResponse.json(
        { error: "Project not found or access denied" },
        { status: 404 }
      );
    }
    if (
      !(await userCanAddEditArea(
        session.user.id,
        projectId,
        ApplicationArea.TestCaseRepository
      ))
    ) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const outcome = await generateTestCasesForProject({
      projectId,
      issue,
      template,
      context,
      quantity,
      autoGenerateTags,
      includeParameters,
      issueRef,
      userId: session.user.id,
    });

    if (!outcome.ok) {
      return NextResponse.json(outcome.body, { status: outcome.status });
    }

    return NextResponse.json({
      success: true,
      testCases: outcome.testCases,
      ...(outcome.warnings && outcome.warnings.length > 0
        ? { warnings: outcome.warnings }
        : {}),
      metadata: outcome.metadata,
    });
  } catch (error) {
    console.error("Error in POST /api/llm/generate-test-cases:", error);
    const errorMessage =
      error instanceof Error ? error.message : "Failed to generate test cases";

    return NextResponse.json(
      {
        error: "Failed to generate test cases",
        details: errorMessage,
      },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
