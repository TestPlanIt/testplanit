import { NextRequest, NextResponse } from "next/server";
import {
  authenticateForgeWrite,
  forgeUserHasProjectAccess,
  forgeUserMayGenerateCases,
  FORGE_CORS_HEADERS,
  type ForgeSourceIssue,
  type ForgeUser,
} from "@/lib/services/forge-jira-auth";
import {
  getProjectReadiness,
  listGenerationProjects,
  listProjectFolders,
  listProjectTemplates,
  suggestFolderForIssue,
  type GenerationProject,
} from "@/lib/services/jira-panel-generation";
import { withRequestRouting } from "~/lib/db/requestRouting";

/** Derive the Jira project key ("PROJ") from an issue key ("PROJ-123"). */
function projectKeyFromIssueKey(issueKey: string | null): string | null {
  if (!issueKey) return null;
  const dash = issueKey.lastIndexOf("-");
  return dash > 0 ? issueKey.slice(0, dash) : issueKey;
}

/**
 * The projects the user could save cases generated for the issue into: the
 * ones they can open and may add test cases and link issues in. The panel
 * offers generation only for these.
 */
async function usableProjects(
  user: ForgeUser,
  integrationId: number,
  source: ForgeSourceIssue,
  projects: GenerationProject[]
): Promise<GenerationProject[]> {
  const checks = await Promise.all(
    projects.map(
      async (p) =>
        (await forgeUserHasProjectAccess(user, p.id)) &&
        (await forgeUserMayGenerateCases(user, p.id, integrationId, source))
    )
  );
  return projects.filter((_, i) => checks[i]);
}

async function handleGET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const issueKey = searchParams.get("issueKey");
  const issueId = searchParams.get("issueId");
  const projectIdParam = searchParams.get("projectId");

  const auth = await authenticateForgeWrite(request);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      { status: auth.status, headers: FORGE_CORS_HEADERS }
    );
  }

  try {
    const all = await listGenerationProjects(
      auth.integrationId,
      projectKeyFromIssueKey(issueKey)
    );
    const projects = await usableProjects(
      auth.user,
      auth.integrationId,
      { issueId, issueKey },
      all
    );

    if (projects.length === 0) {
      return NextResponse.json(
        {
          projects: [],
          selectedProjectId: null,
          templates: [],
          readiness: null,
        },
        { headers: FORGE_CORS_HEADERS }
      );
    }

    // Resolve the selected project: explicit param (if usable) → the
    // issue's mapped project → first usable project.
    const requestedId = projectIdParam ? Number(projectIdParam) : NaN;
    const selected =
      (Number.isFinite(requestedId) &&
        projects.find((p) => p.id === requestedId)) ||
      projects.find((p) => p.isDefaultForIssue) ||
      projects[0];

    const [templates, readiness, folders, suggestedFolderId] =
      await Promise.all([
        listProjectTemplates(selected.id),
        getProjectReadiness(selected.id),
        listProjectFolders(selected.id),
        suggestFolderForIssue(selected.id, { issueKey, issueId }),
      ]);

    return NextResponse.json(
      {
        projects,
        selectedProjectId: selected.id,
        templates,
        readiness,
        folders,
        suggestedFolderId,
        issueKey,
      },
      { headers: FORGE_CORS_HEADERS }
    );
  } catch (error) {
    console.error(
      "Error in GET /api/integrations/jira/generate-context:",
      error
    );
    return NextResponse.json(
      { error: "Failed to load generation context" },
      { status: 500, headers: FORGE_CORS_HEADERS }
    );
  }
}

export const GET = withRequestRouting(handleGET);

async function handleOPTIONS() {
  return new Response(null, { status: 200, headers: FORGE_CORS_HEADERS });
}

export const OPTIONS = withRequestRouting(handleOPTIONS);
