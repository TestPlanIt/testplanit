import {
  authenticateForgeWrite,
  FORGE_CORS_HEADERS,
} from "@/lib/services/forge-jira-auth";
import {
  loadTemplateData,
  resolveImportTarget,
  templateBelongsToProject,
  toImportCases,
} from "@/lib/services/jira-panel-generation";
import {
  persistGeneratedTestCases,
  type ImportInput,
} from "@/lib/services/testCaseImport";
import { runWithAuditContext } from "@/lib/auditContext";
import { userMayEditIssues } from "~/lib/services/issueAccess";
import { userMayCreateTags } from "~/lib/services/tagPermission";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { ApplicationArea } from "~/zenstack/models";
import { NextRequest, NextResponse } from "next/server";
import { withRequestRouting } from "~/lib/db/requestRouting";

interface IncomingCase {
  id: string;
  name: string;
  fieldValues?: Record<string, unknown>;
  tags?: string[];
}

/**
 * Forge (Jira panel) test-case import. Persists the cases the user confirmed
 * in the panel preview and links them to the Jira issue, attributed to the
 * mapped TestPlanIt user. Reuses the same persistence core as the in-app
 * wizard's import server action.
 */
async function handlePOST(request: NextRequest) {
  let body: {
    projectId?: number;
    templateId?: number;
    issueKey?: string;
    issueId?: string;
    issueTitle?: string;
    issueUrl?: string;
    autoGenerateTags?: boolean;
    testCases?: IncomingCase[];
    folderId?: number;
    newFolderName?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid request body" },
      { status: 400, headers: FORGE_CORS_HEADERS }
    );
  }

  const {
    projectId,
    templateId,
    issueKey,
    issueId,
    issueTitle,
    issueUrl,
    autoGenerateTags,
    testCases,
    folderId,
    newFolderName,
  } = body;

  if (
    !projectId ||
    !templateId ||
    (!issueKey && !issueId) ||
    !Array.isArray(testCases) ||
    testCases.length === 0
  ) {
    return NextResponse.json(
      {
        error:
          "projectId, templateId, an issue key/id, and a non-empty testCases array are required",
      },
      { status: 400, headers: FORGE_CORS_HEADERS }
    );
  }

  const auth = await authenticateForgeWrite(request, {
    projectId,
    generatesCasesFor: { issueId, issueKey },
  });
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      { status: auth.status, headers: FORGE_CORS_HEADERS }
    );
  }

  try {
    if (!(await templateBelongsToProject(templateId, projectId))) {
      return NextResponse.json(
        { error: "Template is not available for this project" },
        { status: 400, headers: FORGE_CORS_HEADERS }
      );
    }

    const loaded = await loadTemplateData(templateId);
    if (!loaded) {
      return NextResponse.json(
        { error: "Template not found" },
        { status: 400, headers: FORGE_CORS_HEADERS }
      );
    }

    const target = await resolveImportTarget(projectId, auth.user.id, {
      folderId,
      newFolderName,
    });
    if (!target) {
      return NextResponse.json(
        {
          error:
            "This project isn't set up for generated cases — it needs a repository and a default workflow state.",
        },
        { status: 400, headers: FORGE_CORS_HEADERS }
      );
    }

    // The LLM emits steps inside the Steps field of fieldValues; the
    // persistence core wants them as a top-level `steps` array. The shared
    // mapping lifts them out using the template definition.
    const inputCases = toImportCases(loaded.template, testCases);

    const externalId = issueId || issueKey!;
    const input: ImportInput = {
      projectId,
      projectName: target.projectName,
      repositoryId: target.repositoryId,
      folderId: target.folderId,
      folderName: target.folderName,
      templateId,
      templateName: loaded.template.name,
      stateId: target.stateId,
      stateName: target.stateName,
      maxOrder: target.maxOrder,
      autoGenerateTags: autoGenerateTags === true,
      testCases: inputCases,
      fieldMappings: loaded.fieldMappings,
      issue: {
        externalId,
        integrationId: auth.integrationId,
        issueKey: issueKey || externalId,
        title: issueTitle || issueKey || externalId,
        ...(issueUrl ? { externalUrl: issueUrl } : {}),
      },
    };

    // Tags named on the cases are created as needed, which takes its own
    // permission; without it only existing tags are used.
    const mayCreateTags = await userMayCreateTags(auth.user.id);
    // The gate above let a user without Add/Edit on Issues through only for
    // an issue kept as a requirement, which the import still links.
    const mayEditIssues = await userMayEditIssues(auth.user.id, projectId);

    // A restricted field takes Add/Edit on Test Case Restricted Fields;
    // without it such a field keeps the value a new case starts with.
    const canEditRestrictedFields = await userHasAreaPermission(
      auth.user.id,
      projectId,
      ApplicationArea.TestCaseRestrictedFields,
      "canAddEdit"
    );

    const result = await runWithAuditContext(
      {
        userId: auth.user.id,
        userName: auth.user.name ?? undefined,
        userEmail: auth.user.email ?? undefined,
      },
      () =>
        persistGeneratedTestCases(input, {
          userId: auth.user.id,
          userName: auth.user.name,
          mayCreateTags,
          mayEditIssues,
          canEditRestrictedFields,
        })
    );

    return NextResponse.json(result, {
      status: result.status === "error" ? 500 : 200,
      headers: FORGE_CORS_HEADERS,
    });
  } catch (error) {
    console.error(
      "Error in POST /api/integrations/jira/import-test-cases:",
      error
    );
    const details =
      error instanceof Error ? error.message : "Failed to import test cases";
    return NextResponse.json(
      { error: "Failed to import test cases", details },
      { status: 500, headers: FORGE_CORS_HEADERS }
    );
  }
}

export const POST = withRequestRouting(handlePOST);

async function handleOPTIONS() {
  return new Response(null, { status: 200, headers: FORGE_CORS_HEADERS });
}

export const OPTIONS = withRequestRouting(handleOPTIONS);
