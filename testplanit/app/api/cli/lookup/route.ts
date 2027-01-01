/**
 * CLI Lookup API Route
 *
 * Allows the CLI to look up entities by name and get their IDs.
 * Supports: projects, workflow states, configurations, milestones, tags, folders, test runs
 */

import { baseDb } from "@/lib/db";
import { WorkflowScope } from "~/zenstack/models";
import { NextRequest, NextResponse } from "next/server";
import { authenticateApiToken, isReadOnly } from "~/lib/api-token-auth";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { resolveTagByName } from "~/lib/services/tagResolution";
import { userMayCreateTags } from "~/lib/services/tagPermission";
import { getServerAuthSession } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

interface LookupRequest {
  projectId?: number; // Not required for project lookup
  type:
    "project" | "state" | "config" | "milestone" | "tag" | "folder" | "testRun";
  name: string;
  createIfMissing?: boolean; // Only applicable for tags
}

interface LookupResponse {
  id: number;
  name: string;
  created?: boolean;
}

const LOOKUP_TYPES: ReadonlyArray<LookupRequest["type"]> = [
  "project",
  "state",
  "config",
  "milestone",
  "tag",
  "folder",
  "testRun",
];

async function handlePOST(request: NextRequest) {
  // Authenticate
  const session = await getServerAuthSession();
  let userId: string | undefined = session?.user?.id;
  // A read-only token may look things up but not create a tag.
  let readOnlyToken = false;

  if (!userId) {
    const apiAuth = await authenticateApiToken(request);
    if (!apiAuth.authenticated) {
      return NextResponse.json(
        { error: apiAuth.error, code: apiAuth.errorCode },
        { status: 401 }
      );
    }
    userId = apiAuth.userId;
    readOnlyToken = isReadOnly(apiAuth.scopes);
  }

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: LookupRequest;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { projectId, type, name, createIfMissing } = body;

  if (!type || !name) {
    return NextResponse.json(
      { error: "Missing required fields: type, name" },
      { status: 400 }
    );
  }

  // The body is whatever the client sent: a name is text and a project is
  // one id, never a filter.
  if (
    typeof name !== "string" ||
    !LOOKUP_TYPES.includes(type) ||
    (projectId != null && !Number.isInteger(projectId))
  ) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  // Configurations and tags are looked up without a project; an account with
  // no access level gets neither.
  const caller = await baseDb.user.findUnique({
    where: { id: userId },
    select: { access: true },
  });
  if (!caller || caller.access === "NONE") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // projectId is required for all types except project, config, and tag
  if (!projectId && !["project", "config", "tag"].includes(type)) {
    return NextResponse.json(
      { error: "projectId is required for this lookup type" },
      { status: 400 }
    );
  }

  // Lookups inside a project need the caller to be able to open it, the same
  // as the lists the web UI shows.
  if (
    projectId &&
    type !== "project" &&
    !(await userHasProjectAccess({ id: userId }, projectId))
  ) {
    return NextResponse.json(
      { error: `Project ${projectId} not found`, code: "NOT_FOUND" },
      { status: 404 }
    );
  }

  try {
    let result: LookupResponse | null = null;

    switch (type) {
      case "project": {
        // Look up project by name
        const project = await baseDb.projects.findFirst({
          where: {
            name: name,
            isDeleted: false,
          },
          select: { id: true, name: true },
        });

        if (
          !project ||
          !(await userHasProjectAccess({ id: userId }, project.id))
        ) {
          return NextResponse.json(
            { error: `Project "${name}" not found`, code: "NOT_FOUND" },
            { status: 404 }
          );
        }
        result = { id: project.id, name: project.name };
        break;
      }

      case "state": {
        // Look up workflow state by name (scoped to RUNS for test runs)
        const state = await baseDb.workflows.findFirst({
          where: {
            name: name,
            scope: WorkflowScope.RUNS,
            isDeleted: false,
            isEnabled: true,
            projects: {
              some: {
                projectId: projectId,
              },
            },
          },
          select: { id: true, name: true },
        });

        if (!state) {
          return NextResponse.json(
            {
              error: `Workflow state "${name}" not found for project ${projectId}`,
              code: "NOT_FOUND",
            },
            { status: 404 }
          );
        }
        result = { id: state.id, name: state.name };
        break;
      }

      case "config": {
        // Look up configuration by name. When a projectId is supplied, scope to
        // configurations assigned to that project (configurations are
        // project-scoped); otherwise fall back to a global lookup.
        const config = await baseDb.configurations.findFirst({
          where: {
            name: name,
            isDeleted: false,
            isEnabled: true,
            ...(projectId ? { projects: { some: { projectId } } } : {}),
          },
          select: { id: true, name: true },
        });

        if (!config) {
          return NextResponse.json(
            { error: `Configuration "${name}" not found`, code: "NOT_FOUND" },
            { status: 404 }
          );
        }
        result = { id: config.id, name: config.name };
        break;
      }

      case "milestone": {
        // Look up milestone by name within the project
        const milestone = await baseDb.milestones.findFirst({
          where: {
            projectId: projectId,
            name: name,
            isDeleted: false,
          },
          select: { id: true, name: true },
        });

        if (!milestone) {
          return NextResponse.json(
            {
              error: `Milestone "${name}" not found in project ${projectId}`,
              code: "NOT_FOUND",
            },
            { status: 404 }
          );
        }
        result = { id: milestone.id, name: milestone.name };
        break;
      }

      case "tag": {
        // Tags are global. Resolution (case-insensitive match, cleaned name,
        // restoring a deleted variant) is shared with bulk-create and matches
        // the web UI's tag manager.
        // Creating a tag takes Add/Edit on Tags in at least one project.
        const mayCreateTags =
          Boolean(createIfMissing) &&
          !readOnlyToken &&
          (await userMayCreateTags(userId));
        const tag = await resolveTagByName(name, {
          createIfMissing: mayCreateTags,
        });
        if (!tag && createIfMissing && readOnlyToken) {
          return NextResponse.json(
            {
              error: "Token is read-only; write operations are not permitted.",
              code: "READ_ONLY_TOKEN",
            },
            { status: 403 }
          );
        }
        if (!tag && createIfMissing && !mayCreateTags) {
          return NextResponse.json(
            {
              error:
                "Creating a tag takes Add/Edit on Tags in at least one project.",
              code: "PERMISSION_DENIED",
            },
            { status: 403 }
          );
        }
        if (!tag) {
          return NextResponse.json(
            { error: `Tag "${name}" not found`, code: "NOT_FOUND" },
            { status: 404 }
          );
        }
        result = tag.created
          ? { id: tag.id, name: tag.name, created: true }
          : { id: tag.id, name: tag.name };
        break;
      }

      case "folder": {
        // Look up folder by name within the project
        // First, get the active repository for the project
        const repository = await baseDb.repositories.findFirst({
          where: {
            projectId: projectId,
            isActive: true,
            isArchived: false,
            isDeleted: false,
          },
        });

        if (!repository) {
          return NextResponse.json(
            {
              error: `No active repository found for project ${projectId}`,
              code: "NOT_FOUND",
            },
            { status: 404 }
          );
        }

        const folder = await baseDb.repositoryFolders.findFirst({
          where: {
            projectId: projectId,
            repositoryId: repository.id,
            name: name,
            isDeleted: false,
          },
          select: { id: true, name: true },
        });

        if (!folder) {
          return NextResponse.json(
            {
              error: `Folder "${name}" not found in project ${projectId}`,
              code: "NOT_FOUND",
            },
            { status: 404 }
          );
        }
        result = { id: folder.id, name: folder.name };
        break;
      }

      case "testRun": {
        // Look up test run by name within the project
        const testRun = await baseDb.testRuns.findFirst({
          where: {
            projectId: projectId,
            name: name,
            isDeleted: false,
          },
          orderBy: { createdAt: "desc" }, // Get the most recent if multiple exist
          select: { id: true, name: true },
        });

        if (!testRun) {
          return NextResponse.json(
            {
              error: `Test run "${name}" not found in project ${projectId}`,
              code: "NOT_FOUND",
            },
            { status: 404 }
          );
        }
        result = { id: testRun.id, name: testRun.name };
        break;
      }

      default:
        return NextResponse.json(
          {
            error: `Invalid lookup type: ${type}. Valid types: project, state, config, milestone, tag, folder, testRun`,
          },
          { status: 400 }
        );
    }

    return NextResponse.json(result);
  } catch (error) {
    console.error("CLI lookup error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
