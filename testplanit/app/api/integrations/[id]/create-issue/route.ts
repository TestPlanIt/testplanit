import { IntegrationManager } from "@/lib/integrations/IntegrationManager";
import { baseDb } from "@/lib/db";
import { getEnhancedDb } from "~/lib/auth/utils";
import {
  isProjectAdminFor,
  userHasAreaPermission,
} from "~/lib/services/areaPermission";
import {
  discardFormUploads,
  type FormAttachmentRef,
  resolveEditorMediaAttachments,
  resolveFormAttachments,
} from "@/lib/integrations/editorMediaAttachments";
import {
  issueFormAttachmentPrefix,
  MAX_ISSUE_FORM_ATTACHMENTS,
} from "@/lib/integrations/issueAttachmentProviders";
import { sanitizeKeyPrefix, UPLOAD_CONFIGS } from "~/lib/storageUploads";
import {
  integrationErrorBody,
  isIntegrationApiError,
  oauthReauthorizeUrl,
  reauthorizationBody,
  responseStatusForIntegrationError,
  toIntegrationError,
  trackerRefusalMessage,
} from "~/lib/integrations/errors";
import { upsertLinkedIssueShell } from "~/lib/services/linkedIssueUpsert";
import { EXTERNAL_PROJECT_NOT_LINKED_MESSAGE } from "~/lib/integrations/externalProjectScope";
import { hasRepositoryScopedIssueIds } from "~/lib/integrations/repositoryIssueId";
import {
  linkedExternalProjectNames,
  userHasProjectAccess,
} from "~/lib/services/projectAccess";
import { ISSUES_NOT_PERMITTED_MESSAGE } from "~/lib/issues/issuePermission";
import { userMayEditIssues } from "~/lib/services/issueAccess";
import { isStorageKeyInFolder, storageKeyForSrc } from "~/lib/storageKeys";
import type { JsonValue } from "@zenstackhq/orm";
import { getServerSession } from "next-auth/next";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { ApplicationArea } from "~/zenstack/models";

const createIssueSchema = z.object({
  title: z.string(),
  description: z
    .union([
      z.string(),
      z.object({
        type: z.literal("doc"),
        content: z.array(z.any()),
      }),
    ])
    .optional(),
  projectId: z.string(), // External project key (e.g., the repository name for GitHub, project key for Jira)
  externalProjectId: z.string().optional(), // Full external ID when it differs from the key (e.g., "owner/repo" for GitHub)
  testplanitProjectId: z.number().optional(), // Internal TestPlanIt project ID for database storage
  issueType: z.string().optional(),
  priority: z.string().optional(),
  assigneeId: z.string().optional(),
  assigneeIds: z.array(z.string()).max(10).optional(),
  labels: z.array(z.string()).optional(),
  milestone: z.string().optional(),
  customFields: z.record(z.string(), z.any()).optional(),
  // Files the create form uploaded to TestPlanIt storage, to attach to the
  // created issue.
  attachments: z
    .array(z.object({ url: z.string(), name: z.string() }))
    .max(MAX_ISSUE_FORM_ATTACHMENTS)
    .optional(),
  testCaseId: z.string().optional(),
  testRunId: z.string().optional(),
  sessionId: z.string().optional(),
  testRunResultId: z.string().optional(),
  testRunStepResultId: z.string().optional(),
  failureSignatureId: z.string().optional(),
});

/**
 * Whether a stored file embedded in the issue description may be copied to
 * the tracker. Images and videos added in the editor are stored under
 * uploads/document-images and are allowed. A file under uploads/attachments
 * is allowed when it belongs to an attachment in the issue's project. Nothing
 * else in storage (other projects' attachments, avatars, import files) is.
 */
async function canAttachStoredFile(
  key: string,
  projectId: number
): Promise<boolean> {
  if (isStorageKeyInFolder(key, "uploads/document-images")) return true;
  if (!isStorageKeyInFolder(key, "uploads/attachments")) return false;

  const fileName = key.slice(key.lastIndexOf("/") + 1);
  const rows = await baseDb.attachments.findMany({
    where: {
      url: { contains: fileName },
      OR: [
        { testCase: { projectId } },
        { testRuns: { projectId } },
        { session: { projectId } },
        { sessionResults: { session: { projectId } } },
        { testRunResults: { testRun: { projectId } } },
        { testRunStepResult: { testRunResult: { testRun: { projectId } } } },
        { junitTestResult: { testSuite: { testRun: { projectId } } } },
        { issue: { projectId } },
      ],
    },
    select: { url: true },
  });
  return rows.some((row) => storageKeyForSrc(row.url) === key);
}

type LinkArea =
  | typeof ApplicationArea.TestCaseRepository
  | typeof ApplicationArea.TestRuns
  | typeof ApplicationArea.Sessions
  | typeof ApplicationArea.TestRunResults;

/**
 * The project and area of every TestPlanIt item the request links, or null
 * when one of them does not exist or is in the trash.
 */
async function resolveLinkedItems(
  data: z.infer<typeof createIssueSchema>
): Promise<Array<{ projectId: number; area: LinkArea }> | null> {
  const id = (value: string) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : -1;
  };
  const items: Array<{ projectId: number; area: LinkArea }> = [];
  const add = (projectId: number | undefined, area: LinkArea) => {
    if (projectId === undefined) return false;
    items.push({ projectId, area });
    return true;
  };

  if (data.testCaseId !== undefined) {
    const row = await baseDb.repositoryCases.findFirst({
      where: { id: id(data.testCaseId), isDeleted: false },
      select: { projectId: true },
    });
    if (!add(row?.projectId, ApplicationArea.TestCaseRepository)) return null;
  }
  if (data.testRunId !== undefined) {
    const row = await baseDb.testRuns.findFirst({
      where: { id: id(data.testRunId), isDeleted: false },
      select: { projectId: true },
    });
    if (!add(row?.projectId, ApplicationArea.TestRuns)) return null;
  }
  if (data.sessionId !== undefined) {
    const row = await baseDb.sessions.findFirst({
      where: { id: id(data.sessionId), isDeleted: false },
      select: { projectId: true },
    });
    if (!add(row?.projectId, ApplicationArea.Sessions)) return null;
  }
  if (data.testRunResultId !== undefined) {
    const row = await baseDb.testRunResults.findFirst({
      where: {
        id: id(data.testRunResultId),
        isDeleted: false,
        testRun: { isDeleted: false },
      },
      select: { testRun: { select: { projectId: true } } },
    });
    if (!add(row?.testRun.projectId, ApplicationArea.TestRunResults))
      return null;
  }
  if (data.testRunStepResultId !== undefined) {
    const row = await baseDb.testRunStepResults.findFirst({
      where: {
        id: id(data.testRunStepResultId),
        isDeleted: false,
        testRunResult: { isDeleted: false, testRun: { isDeleted: false } },
      },
      select: {
        testRunResult: { select: { testRun: { select: { projectId: true } } } },
      },
    });
    if (
      !add(row?.testRunResult.testRun.projectId, ApplicationArea.TestRunResults)
    )
      return null;
  }
  return items;
}

async function handlePOST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // Re-authorization URL for OAuth integrations, resolved once the provider is
  // known. Surfaced on 401s so the client can prompt the user to re-authorize.
  let authUrl: string | undefined;
  let provider = "";
  // Files the form uploaded to storage for this request. They are only in
  // storage on their way to the tracker, so every way out of this handler
  // removes them.
  let formUploads: { files: FormAttachmentRef[]; keyPrefix: string } | null =
    null;
  try {
    // Check authentication
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;
    const integrationId = id;

    // console.log(`Creating issue for integration ${integrationId}`);

    // Parse and validate request body
    const body = await request.json();
    const validatedData = createIssueSchema.parse(body);
    if (validatedData.attachments?.length) {
      formUploads = {
        files: validatedData.attachments,
        keyPrefix: `${UPLOAD_CONFIGS.attachment.folder}/${sanitizeKeyPrefix(
          issueFormAttachmentPrefix(
            validatedData.testplanitProjectId ?? 0,
            session.user.id
          )
        )}_`,
      };
    }

    // First try to get user's integration auth
    const userIntegrationAuth = await baseDb.userIntegrationAuth.findFirst({
      where: {
        userId: session.user.id,
        integrationId: parseInt(integrationId),
        isActive: true,
        integration: {
          status: "ACTIVE",
        },
      },
      include: {
        integration: true,
      },
    });

    if (userIntegrationAuth) {
      provider = userIntegrationAuth.integration.provider;
      authUrl = oauthReauthorizeUrl(provider, integrationId);

      if (userIntegrationAuth.needsReauthAt) {
        return NextResponse.json(
          {
            error:
              "Integration authentication expired. Please re-authenticate.",
            authUrl,
            requiresAuth: true,
          },
          { status: 401 }
        );
      }
    }

    // If no user auth, check if the integration supports API key auth
    if (!userIntegrationAuth) {
      const integration = await baseDb.integration.findUnique({
        where: {
          id: parseInt(integrationId),
          status: "ACTIVE",
        },
      });

      if (!integration) {
        return NextResponse.json(
          { error: "Integration not found or inactive", integrationId },
          { status: 404 }
        );
      }

      provider = integration.provider;

      // For OAuth2 integrations, we need user-specific auth
      if (integration.authType === "OAUTH2") {
        return NextResponse.json(
          {
            error: "User authentication required",
            message:
              "This integration requires individual user authentication. Please authorize it in the integration settings.",
            authType: integration.authType,
            authUrl: oauthReauthorizeUrl(integration.provider, integrationId),
          },
          { status: 401 }
        );
      }

      // API_KEY and PERSONAL_ACCESS_TOKEN integrations can proceed
    }

    // An issue created from a failure pattern is linked to it. The pattern
    // decides the project, and linking needs the same right as linking from
    // the pattern page. Checked before anything is created in the tracker.
    let internalProjectId = 0;
    let failureSignatureId: number | null = null;
    if (validatedData.failureSignatureId !== undefined) {
      const rawId = validatedData.failureSignatureId.trim();
      failureSignatureId = Number(rawId);
      if (!/^[1-9]\d*$/.test(rawId) || failureSignatureId > 2147483647) {
        return NextResponse.json(
          { error: "Invalid failure pattern id" },
          { status: 400 }
        );
      }
      const db = await getEnhancedDb(session);
      const signature = await db.failureSignature.findFirst({
        where: { id: failureSignatureId },
        select: { projectId: true },
      });
      if (!signature) {
        return NextResponse.json(
          { error: "Failure pattern not found" },
          { status: 404 }
        );
      }
      if (
        validatedData.testplanitProjectId !== undefined &&
        validatedData.testplanitProjectId !== signature.projectId
      ) {
        return NextResponse.json(
          { error: "The failure pattern belongs to a different project" },
          { status: 400 }
        );
      }
      const allowed =
        (await isProjectAdminFor(session.user.id, signature.projectId)) ||
        (await userHasAreaPermission(
          session.user.id,
          signature.projectId,
          "FailurePatterns",
          "canAddEdit"
        ));
      if (!allowed) {
        return NextResponse.json(
          {
            error:
              "You do not have permission to link issues to this failure pattern",
          },
          { status: 403 }
        );
      }
      internalProjectId = signature.projectId;
    }

    // The issue belongs to one TestPlanIt project: the one the request names,
    // the failure pattern's, and every linked item's. The user has to be able
    // to open it and to add issues in it, the integration has to be its
    // active tracker, and linking an item needs Add/Edit where that item
    // lives. All of it is checked before anything is created in the tracker.
    const linked = await resolveLinkedItems(validatedData);
    if (linked === null) {
      return NextResponse.json(
        { error: "Linked item not found" },
        { status: 404 }
      );
    }
    const projectIds = new Set<number>(linked.map((item) => item.projectId));
    if (validatedData.testplanitProjectId !== undefined) {
      projectIds.add(validatedData.testplanitProjectId);
    }
    if (internalProjectId) projectIds.add(internalProjectId);
    if (projectIds.size === 0) {
      return NextResponse.json(
        { error: "testplanitProjectId is required" },
        { status: 400 }
      );
    }
    if (projectIds.size > 1) {
      return NextResponse.json(
        { error: "The linked items belong to different projects" },
        { status: 400 }
      );
    }
    internalProjectId = [...projectIds][0];

    if (!(await userHasProjectAccess(session.user, internalProjectId))) {
      return NextResponse.json(
        { error: "You do not have access to this project" },
        { status: 403 }
      );
    }
    if (!(await userMayEditIssues(session.user.id, internalProjectId))) {
      return NextResponse.json(
        { error: ISSUES_NOT_PERMITTED_MESSAGE },
        { status: 403 }
      );
    }
    const projectIntegration = await baseDb.projectIntegration.findFirst({
      where: {
        projectId: internalProjectId,
        integrationId: parseInt(integrationId),
        isActive: true,
      },
      select: { id: true },
    });
    if (!projectIntegration) {
      return NextResponse.json(
        { error: "This integration is not active on the project" },
        { status: 400 }
      );
    }
    // On the integration's own credentials an issue goes only to an external
    // project this project links, and a repository named without its owner
    // is the linked one. A user's own authorization is limited by the
    // tracker itself.
    let externalProjectId = validatedData.externalProjectId;
    if (!userIntegrationAuth && session.user.access !== "ADMIN") {
      const linkedNames = await linkedExternalProjectNames(
        internalProjectId,
        parseInt(integrationId),
        [validatedData.projectId, validatedData.externalProjectId].filter(
          (ref): ref is string => !!ref
        )
      );
      if (!linkedNames) {
        return NextResponse.json(
          { error: EXTERNAL_PROJECT_NOT_LINKED_MESSAGE },
          { status: 403 }
        );
      }
      if (!externalProjectId && validatedData.projectId) {
        externalProjectId =
          linkedNames[0] === validatedData.projectId
            ? undefined
            : linkedNames[0];
      }
    }
    for (const area of new Set(linked.map((item) => item.area))) {
      if (
        !(await userHasAreaPermission(
          session.user.id,
          internalProjectId,
          area,
          "canAddEdit"
        ))
      ) {
        return NextResponse.json(
          { error: "You do not have permission to link issues here" },
          { status: 403 }
        );
      }
    }

    // Initialize adapter through IntegrationManager. OAuth integrations carry a
    // per-user token, so the issue is reported as the user who created it.
    const manager = IntegrationManager.getInstance();
    const adapter = await manager.getAdapter(
      integrationId,
      undefined,
      userIntegrationAuth ? session.user.id : undefined
    );

    if (!adapter) {
      return NextResponse.json(
        { error: "Failed to initialize integration adapter" },
        { status: 500 }
      );
    }

    // Try to find the Jira user for the current TestPlanIt user
    let reporterId: string | undefined;

    // console.log(`[CREATE-ISSUE] Current TestPlanIt user: ${session.user.name} - ${session.user.email} (ID: ${session.user.id})`);
    // console.log(`[CREATE-ISSUE] Has userIntegrationAuth: ${!!userIntegrationAuth}`);
    // console.log(`[CREATE-ISSUE] Integration provider: ${integration?.provider || userIntegrationAuth?.integration?.provider}`);
    // console.log(`[CREATE-ISSUE] Integration auth type: ${integration?.authType || userIntegrationAuth?.integration?.authType}`);

    // Helper to normalize searchUsers response (handles both old array and new object format)
    const normalizeUsersResponse = (response: any) => {
      if (Array.isArray(response)) {
        return response;
      }
      return response?.users || [];
    };

    // For OAuth integrations with user auth, the reporter will be set automatically by Jira
    // For API key integrations, we need to find the user
    if (!userIntegrationAuth && adapter.searchUsers) {
      try {
        // console.log(`[CREATE-ISSUE] Using API key auth - searching for Jira user`);

        // First, get all assignable users for the project to have a complete list
        // console.log(`[CREATE-ISSUE] Getting all assignable users for project: ${validatedData.projectId}`);
        const allProjectUsersResponse = await adapter.searchUsers(
          "",
          validatedData.projectId
        );
        const allProjectUsers = normalizeUsersResponse(allProjectUsersResponse);
        // console.log(`[CREATE-ISSUE] Found ${allProjectUsers.length} total project users`);
        // allProjectUsers.forEach((user, index) => {
        //   console.log(`[CREATE-ISSUE] Project User ${index + 1}: ${user.displayName} - Email: ${user.emailAddress || 'NO EMAIL'} - AccountId: ${user.accountId}`);
        // });

        // Strategy 1: Try to find by email if available
        let matchingUser: any = null;
        if (session.user.email) {
          // console.log(`[CREATE-ISSUE] Looking for email match: ${session.user.email}`);

          // Check in all project users first
          matchingUser = allProjectUsers.find(
            (user: any) =>
              user.emailAddress &&
              user.emailAddress.toLowerCase() ===
                session.user.email?.toLowerCase()
          );

          if (matchingUser) {
            reporterId = matchingUser.accountId;
            // console.log(`[CREATE-ISSUE] ✅ Found by email match in project users: ${matchingUser.displayName} (${matchingUser.accountId}`);
          }
        }

        // Strategy 2: If no email match, try name matching
        if (!reporterId && session.user.name) {
          // console.log(`[CREATE-ISSUE] Attempting name match for: "${session.user.name}"`);

          const nameToMatch = session.user.name.toLowerCase().trim();

          // Try exact match first
          matchingUser = allProjectUsers.find(
            (user: any) =>
              user.displayName &&
              user.displayName.toLowerCase().trim() === nameToMatch
          );

          if (matchingUser) {
            reporterId = matchingUser.accountId;
            // console.log(`[CREATE-ISSUE] ✅ Found by exact name match: ${matchingUser.displayName} (${matchingUser.accountId}`);
          } else {
            // If the TestPlanIt user is just "brad" and there's a Jira user "brad", match them
            const singleNameMatch = allProjectUsers.find((user: any) => {
              if (!user.displayName) return false;
              const jiraName = user.displayName.toLowerCase().trim();
              // Match if Jira name is exactly the TestPlanIt name
              if (jiraName === nameToMatch) return true;
              // Also match if TestPlanIt name is first part of Jira name (e.g., "brad" matches "Brad DerManouelian")
              const jiraFirstName = jiraName.split(/\s+/)[0];
              return jiraFirstName === nameToMatch;
            });

            if (singleNameMatch) {
              reporterId = singleNameMatch.accountId;
              // console.log(`[CREATE-ISSUE] ✅ Found by first name match: ${singleNameMatch.displayName} (${singleNameMatch.accountId}`);
            }
          }
        }

        // Additional email search if we still don't have a match
        if (!reporterId && session.user.email) {
          // console.log(`[CREATE-ISSUE] Searching more broadly by email: ${session.user.email}`);
          const emailUsersResponse = await adapter.searchUsers(
            session.user.email,
            validatedData.projectId
          );
          const emailUsers = normalizeUsersResponse(emailUsersResponse);

          // console.log(`[CREATE-ISSUE] Found ${emailUsers.length} users from email search`);
          // emailUsers.forEach((user, index) => {
          //   console.log(`[CREATE-ISSUE] Email User ${index + 1}: ${user.displayName} - Email: ${user.emailAddress || 'NO EMAIL'} - AccountId: ${user.accountId}`);
          // });

          // Try to find match in the additional email search results
          if (emailUsers.length > 0) {
            // Try exact email match
            matchingUser = emailUsers.find(
              (user: any) =>
                user.emailAddress &&
                user.emailAddress.toLowerCase() ===
                  session.user.email?.toLowerCase()
            );

            if (matchingUser) {
              reporterId = matchingUser.accountId;
              // console.log(`[CREATE-ISSUE] ✅ Found by email match in search results: ${matchingUser.displayName} (${matchingUser.accountId}`);
            }
          }
        }

        if (!reporterId) {
          // console.log(`[CREATE-ISSUE] ❌ Could not find matching Jira user for: ${session.user.name} / ${session.user.email}`);

          // Fallback: Use the API key owner as reporter
          if (adapter.getCurrentUser) {
            // console.log(`[CREATE-ISSUE] Attempting to use API key owner as fallback reporter`);
            try {
              const apiKeyUser = await adapter.getCurrentUser();
              if (apiKeyUser) {
                reporterId = apiKeyUser.accountId;
                // console.log(`[CREATE-ISSUE] ⚠️ Using API key owner as fallback: ${apiKeyUser.displayName} (${apiKeyUser.accountId}`);
              }
            } catch (error) {
              console.error(
                "[CREATE-ISSUE] Failed to get API key owner:",
                error
              );
            }
          }
        }
      } catch (error) {
        console.error("[CREATE-ISSUE] Error searching for Jira user:", error);
        // Continue without setting reporter
      }
    } else {
      // console.log(`[CREATE-ISSUE] Skipping user search - OAuth auth or no adapter: userAuth=${!!userIntegrationAuth}, hasSearchUsers=${!!adapter.searchUsers}`);
    }

    // Create issue using the adapter
    const issueData = {
      title: validatedData.title,
      description: validatedData.description,
      projectId: validatedData.projectId,
      externalProjectId,
      issueType: validatedData.issueType,
      priority: validatedData.priority,
      assigneeId: validatedData.assigneeId,
      assigneeIds: validatedData.assigneeIds,
      labels: validatedData.labels,
      milestone: validatedData.milestone,
      customFields: validatedData.customFields,
    };

    // Add reporter to customFields if found
    if (reporterId) {
      // console.log(`[CREATE-ISSUE] Adding reporter to issue data: ${reporterId}`);
      issueData.customFields = {
        ...issueData.customFields,
        reporter: { accountId: reporterId },
      };
    } else {
      // console.log(`[CREATE-ISSUE] No reporter ID found - issue will be created with default reporter`);
    }

    // console.log(`[CREATE-ISSUE] Final issue data being sent:`, JSON.stringify(issueData, null, 2));
    const createdIssue = await adapter.createIssue(issueData);

    // Media embedded in the description editor (images/videos) lives in
    // TestPlanIt storage — the tracker only receives the converted description
    // text. Transfer it as attachments on the created issue. Failures are
    // non-fatal: the issue itself was created and linked.
    // Names of the form's files that did not reach the tracker, so the form
    // can say so.
    const attachmentFailures: string[] = [];
    if (adapter.uploadAttachment && adapter.getCapabilities().attachments) {
      const externalIssueId = createdIssue.key || createdIssue.id;
      const embeddedMedia = await resolveEditorMediaAttachments(
        validatedData.description,
        { canReadKey: (key) => canAttachStoredFile(key, internalProjectId) }
      );
      for (const { filename, buffer } of embeddedMedia) {
        try {
          await adapter.uploadAttachment(externalIssueId, buffer, filename);
        } catch (error) {
          console.error(
            `[CREATE-ISSUE] Failed to attach "${filename}" to ${externalIssueId}:`,
            error
          );
        }
      }

      if (formUploads) {
        const { attachments, unreadable } = await resolveFormAttachments(
          formUploads.files,
          formUploads.keyPrefix
        );
        attachmentFailures.push(...unreadable);
        for (const { filename, buffer } of attachments) {
          try {
            await adapter.uploadAttachment(externalIssueId, buffer, filename);
          } catch (error) {
            console.error(
              `[CREATE-ISSUE] Failed to attach "${filename}" to ${externalIssueId}:`,
              error
            );
            attachmentFailures.push(filename);
          }
        }
      }
    } else if (formUploads) {
      attachmentFailures.push(...formUploads.files.map((file) => file.name));
    }
    const attachmentReport =
      attachmentFailures.length > 0 ? { attachmentFailures } : {};

    // If linked to TestPlanit entities, create the link in our database
    if (
      validatedData.testCaseId ||
      validatedData.testRunId ||
      validatedData.sessionId ||
      validatedData.testRunResultId ||
      validatedData.testRunStepResultId ||
      failureSignatureId !== null
    ) {
      // Entity links to (re)connect on both create and update. The test-case
      // link is handled separately via the RepositoryCaseIssue join after the
      // upsert — the Issue model has no `repositoryCases` relation in v3.
      const linkConnects = {
        ...(validatedData.testRunId && {
          testRuns: {
            connect: { id: parseInt(validatedData.testRunId) },
          },
        }),
        ...(validatedData.sessionId && {
          sessions: {
            connect: { id: parseInt(validatedData.sessionId) },
          },
        }),
        ...(validatedData.testRunResultId && {
          testRunResults: {
            connect: { id: parseInt(validatedData.testRunResultId) },
          },
        }),
        ...(validatedData.testRunStepResultId && {
          testRunStepResults: {
            connect: { id: parseInt(validatedData.testRunStepResultId) },
          },
        }),
      };

      // Populate the same first-class columns a synced/webhooked issue gets
      // (mirrors SyncService's issueFields) so a created issue renders with its
      // key, Jira link, status, and hover details everywhere — not just as a
      // title with the key buried in the data blob.
      const trackerFields = {
        name: createdIssue.key || createdIssue.id,
        title: createdIssue.title,
        description: createdIssue.description ?? "",
        status: createdIssue.status,
        priority: createdIssue.priority ?? null,
        externalKey: createdIssue.key || createdIssue.id,
        externalUrl: createdIssue.url,
        externalStatus: createdIssue.status,
        externalPriority: createdIssue.priority ?? null,
        externalData: createdIssue.customFields || {},
        issueTypeId: createdIssue.issueType?.id,
        issueTypeName: createdIssue.issueType?.name,
        issueTypeIconUrl: createdIssue.issueType?.iconUrl,
        lastSyncedAt: new Date(),
        data: {
          id: createdIssue.id,
          key: createdIssue.key,
          url: createdIssue.url,
          status: createdIssue.status,
          priority: createdIssue.priority,
          assignee: createdIssue.assignee,
          reporter: createdIssue.reporter,
          labels: createdIssue.labels,
          customFields: createdIssue.customFields,
        } as JsonValue,
      };

      const externalId = hasRepositoryScopedIssueIds(provider)
        ? createdIssue.id
        : createdIssue.key || createdIssue.id;

      // Use upsert to handle cases where the issue already exists
      const issue = await upsertLinkedIssueShell(baseDb, {
        externalId,
        integrationId: parseInt(integrationId),
        create: {
          ...trackerFields,
          externalId,
          integrationId: parseInt(integrationId),
          // Use the internal TestPlanIt project ID (from request or derived from linked entities)
          projectId: internalProjectId,
          createdById: session.user.id,
          ...linkConnects,
        },
        update: {
          ...trackerFields,
          ...linkConnects,
        },
      });

      // Link the test case via the explicit RepositoryCaseIssue join — the
      // Issue model has no `repositoryCases` relation in v3. Idempotent so a
      // re-created/re-synced issue does not duplicate or error on the link.
      if (validatedData.testCaseId) {
        const caseId = parseInt(validatedData.testCaseId);
        await baseDb.repositoryCaseIssue.upsert({
          where: { caseId_issueId: { caseId, issueId: issue.id } },
          create: { caseId, issueId: issue.id },
          update: {},
        });
      }
      // An issue created from a failure pattern is its known issue. Same
      // explicit join, same idempotent upsert; authorized above.
      if (failureSignatureId !== null) {
        await baseDb.failureSignatureIssue.upsert({
          where: {
            signatureId_issueId: {
              signatureId: failureSignatureId,
              issueId: issue.id,
            },
          },
          create: { signatureId: failureSignatureId, issueId: issue.id },
          update: {},
        });
      }

      return NextResponse.json({
        ...createdIssue,
        ...attachmentReport,
        internalId: issue.id,
      });
    }

    return NextResponse.json({ ...createdIssue, ...attachmentReport });
  } catch (error) {
    console.error("Error creating issue:", error);

    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Invalid request data", details: error.issues },
        { status: 400 }
      );
    }

    const reauthorization = reauthorizationBody(error, provider, authUrl);
    if (reauthorization) {
      return NextResponse.json(reauthorization, { status: 401 });
    }

    const integrationError = toIntegrationError(error, provider);
    const { kind, status } = integrationError;
    const ownFailure = kind === "upstream" && status === 0;
    // The tracker answered the request by refusing this issue: a required
    // field, a missing permission, an unknown project. Its own message says
    // what to fix, where the typed message could only guess.
    const refusedByTracker =
      !isIntegrationApiError(error) &&
      status >= 400 &&
      status < 500 &&
      kind !== "auth" &&
      kind !== "rate_limited";

    if (ownFailure || refusedByTracker) {
      return NextResponse.json(
        {
          error: "Failed to create issue",
          details: refusedByTracker
            ? trackerRefusalMessage(error)
            : error instanceof Error
              ? error.message
              : String(error),
        },
        {
          status: ownFailure
            ? 500
            : responseStatusForIntegrationError(integrationError),
        }
      );
    }

    return NextResponse.json(integrationErrorBody(integrationError), {
      status: responseStatusForIntegrationError(integrationError),
    });
  } finally {
    if (formUploads) {
      // Cleanup must never replace the answer already chosen above.
      try {
        await discardFormUploads(formUploads.files, formUploads.keyPrefix);
      } catch (error) {
        console.error("[CREATE-ISSUE] Failed to remove form uploads:", error);
      }
    }
  }
}

export const POST = withRequestRouting(handlePOST);
