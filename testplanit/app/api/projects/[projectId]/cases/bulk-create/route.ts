import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { ApplicationArea } from "~/zenstack/models";
import { authorizeProjectApiRequest } from "~/lib/api/authorizeProjectApiRequest";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { findProjectDefaultTemplateId } from "~/lib/defaultTemplate";
import { loadTemplateData } from "~/lib/services/jira-panel-generation";
import { ISSUES_NOT_PERMITTED_MESSAGE } from "~/lib/issues/issuePermission";
import { userMayEditIssues } from "~/lib/services/issueAccess";
import { DEFECT_SCOPE_WHERE } from "~/lib/services/issueRoleScope";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import { resolveTagByName } from "~/lib/services/tagResolution";
import { userMayCreateTags } from "~/lib/services/tagPermission";
import {
  IssueKeyResolutionError,
  resolveIssueKeys,
  type IssueKeyResolution,
} from "~/lib/services/resolveIssueKeys";
import { MAX_DATASET_ROWS } from "~/lib/schemas/datasetRowSchema";
import {
  InlineDatasetRowSchema,
  InlineParameterSchema,
  persistGeneratedTestCases,
  type ImportCaseResult,
  type ImportInput,
} from "~/lib/services/testCaseImport";
import { withRequestRouting } from "~/lib/db/requestRouting";

// Bulk case-creation endpoint reached by the MCP `testplanit_cases_create_many`
// tool (and any other programmatic caller). It resolves the shared context
// (repository / template / fieldMappings) once, groups the incoming cases by
// their effective (folder, state), and hands each group to the SAME
// transactional importer the in-app generation wizard and Jira panel use
// (persistGeneratedTestCases). That importer creates each case + its steps /
// tags / custom-field values in one transaction and — because it runs against
// the hooked `lib/db` client — drives Elasticsearch sync and per-case audit
// via the existing `$extends` hooks. This route therefore adds no ES/audit of
// its own; doing so would double-count.

const stepSchema = z.object({
  // Plain text, Markdown, HTML or a serialized Tiptap document.
  text: z.string().optional(),
  expectedResult: z.string().optional(),
  order: z.number().int().nonnegative().optional(),
  // A row that references a shared step group, as the Add Case form stores it.
  sharedStepGroupId: z.number().int().positive().optional(),
});

const caseSchema = z.object({
  name: z.string().min(1).max(2000),
  // Per-case overrides. When omitted the batch-level values are used; cases
  // are grouped by the resolved (folderId, stateName) so each distinct group
  // becomes one importer transaction (a single folder/state — the common
  // case — is exactly one transaction).
  folderId: z.number().int().positive().optional(),
  stateName: z.string().min(1).optional(),
  steps: z.array(stepSchema).optional(),
  tags: z
    .array(z.union([z.number().int().positive(), z.string().min(1)]))
    .optional(),
  customFields: z.record(z.string(), z.any()).optional(),
  automated: z.boolean().optional(),
  // Estimated duration in seconds.
  estimate: z.number().int().nonnegative().optional(),
  // Tracker issue keys ("PROJ-123") to attach to this case. Resolved
  // server-side against the project's issue-tracker integration, creating the
  // local Issue row when the key has never been seen here — so a script or an
  // agent no longer needs a human to open the ticket in the UI first. A key
  // that can't be resolved fails its own case, never the batch.
  issues: z.array(z.string().min(1).max(255)).max(50).optional(),
  // Ids of issues already linked to the project (the shape the Add Case
  // form holds), for callers inside the app such as the My Drafts list.
  issueIds: z.array(z.number().int().positive()).max(50).optional(),
  // The caller's staged case this case is created from (My Staged Cases).
  // The importer records when the case was staged and retires the staged
  // case; an id that is not the caller's own live staged case fails the case.
  stagedDraftId: z.string().min(1).max(64).optional(),
  // A data-driven case: its parameters, and one dataset row per iteration.
  parameters: z.array(InlineParameterSchema).max(100).optional(),
  datasetRows: z.array(InlineDatasetRowSchema).max(MAX_DATASET_ROWS).optional(),
});

const bulkCreateSchema = z.object({
  // Integration to resolve `issues` keys against. Optional — the project's
  // single active issue-tracker integration is used when it is unambiguous.
  integrationId: z.number().int().positive().optional(),
  // Batch-level template (optional — defaults to the template marked Default,
  // else the project's first enabled template).
  templateId: z.number().int().positive().optional(),
  // Batch-level default folder + state. Each case may override either.
  folderId: z.number().int().positive(),
  stateName: z.string().min(1).optional(),
  cases: z.array(caseSchema).min(1).max(200),
});

type BulkCreateRequest = z.infer<typeof bulkCreateSchema>;
type IndexedCase = BulkCreateRequest["cases"][number] & { __id: string };

const handlePOST = withAuditContext(
  async (
    request: NextRequest,
    { params }: { params: Promise<{ projectId: string }> }
  ) => {
    try {
      const { projectId: projectIdParam } = await params;
      const projectId = parseInt(projectIdParam);
      if (isNaN(projectId)) {
        return NextResponse.json(
          { error: "Invalid project ID" },
          { status: 400 }
        );
      }

      // ── Authentication + project access ───────────────────────────────────
      const auth = await authorizeProjectApiRequest(request, projectId);
      if (!auth.ok) {
        return NextResponse.json(auth.body, { status: auth.status });
      }
      const { userId, userName } = auth.actor;
      const project = auth.project;

      // The importer writes through the base client, so the policy that
      // requires add/edit on the repository for a single create has to be
      // checked here.
      const canAddEdit = await userCanAddEditArea(
        userId,
        projectId,
        ApplicationArea.TestCaseRepository,
        auth.actor.access
      );
      if (!canAddEdit) {
        return NextResponse.json(
          {
            error:
              "You do not have permission to add test cases to this project.",
          },
          { status: 403 }
        );
      }

      // ── Parse + validate body ─────────────────────────────────────────────
      const body = await request.json();
      const data: BulkCreateRequest = bulkCreateSchema.parse(body);

      // Data rows sent with a new case become a dataset.
      if (
        data.cases.some((c) => c.datasetRows?.length) &&
        !(await userCanAddEditArea(
          userId,
          projectId,
          ApplicationArea.Datasets,
          auth.actor.access
        ))
      ) {
        return NextResponse.json(
          {
            error:
              "You do not have permission to add dataset rows in this project.",
          },
          { status: 403 }
        );
      }

      // ── Resolve template once ─────────────────────────────────────────────
      let templateId = data.templateId;
      if (templateId != null) {
        const assigned = await baseDb.templates.findFirst({
          where: {
            id: templateId,
            isDeleted: false,
            isEnabled: true,
            projects: { some: { projectId } },
          },
          select: { id: true },
        });
        if (!assigned) {
          return NextResponse.json(
            {
              error: `Template ${templateId} is not an enabled template assigned to project ${projectId}.`,
            },
            { status: 400 }
          );
        }
      } else {
        const defaultTemplateId = await findProjectDefaultTemplateId(
          baseDb,
          projectId
        );
        if (defaultTemplateId == null) {
          return NextResponse.json(
            {
              error: `No enabled template assigned to project ${projectId}. Assign a template to the project first.`,
            },
            { status: 422 }
          );
        }
        templateId = defaultTemplateId;
      }

      const loaded = await loadTemplateData(templateId);
      if (!loaded) {
        return NextResponse.json(
          { error: `Template ${templateId} not found.` },
          { status: 400 }
        );
      }
      const templateName = loaded.template.name;
      const fieldMappings = loaded.fieldMappings;
      const canEditRestrictedFields = fieldMappings.some((m) => m.isRestricted)
        ? await userCanAddEditArea(
            userId,
            projectId,
            ApplicationArea.TestCaseRestrictedFields,
            auth.actor.access
          )
        : true;
      // Custom fields the agent may set: every mapped (non-Steps) field name.
      const validFieldNames = new Set(fieldMappings.map((m) => m.fieldName));

      // ── Index cases + validate custom fields against the template ─────────
      const indexed: IndexedCase[] = data.cases.map((c, i) => ({
        ...c,
        __id: String(i),
      }));
      const resultsById = new Map<string, ImportCaseResult>();
      const valid: IndexedCase[] = [];
      for (const c of indexed) {
        const unknownFields = Object.keys(c.customFields ?? {}).filter(
          (k) => !validFieldNames.has(k)
        );
        // The importer stores at most 255 characters; say so rather than
        // truncating the name.
        if (c.name.length > 255) {
          resultsById.set(c.__id, {
            id: c.__id,
            name: c.name,
            status: "error",
            error: `Name is ${c.name.length} characters; the limit is 255.`,
          });
        } else if (unknownFields.length > 0) {
          resultsById.set(c.__id, {
            id: c.__id,
            name: c.name,
            status: "error",
            error: `Custom field(s) not part of template "${templateName}": ${unknownFields.join(", ")}.`,
          });
        } else {
          valid.push(c);
        }
      }

      // ── Pre-resolve all string tags to ids once (mixed ids+names per case
      // are supported by collapsing everything to numeric ids before import).
      const tagNameToId = new Map<string, number>();
      const allTagNames = new Set<string>();
      for (const c of valid) {
        for (const t of c.tags ?? []) {
          if (typeof t === "string") allTagNames.add(t.trim());
        }
      }
      // Creating a tag takes Add/Edit on Tags; without it a name that
      // matches no existing tag is left off the cases.
      const mayCreateTags =
        allTagNames.size > 0 && (await userMayCreateTags(userId));
      for (const name of allTagNames) {
        const tag = await resolveTagByName(name, {
          createIfMissing: mayCreateTags,
        });
        if (tag) tagNameToId.set(name, tag.id);
      }

      // ── Pre-resolve all issue keys to ids once ───────────────────────────
      // Deduplicated across the batch, so fifty cases citing one ticket cost
      // one tracker lookup. A key that fails resolution takes only the cases
      // that cite it out of the batch — the rest still import.
      const issueKeyResults = new Map<string, IssueKeyResolution>();
      const allIssueKeys = valid.flatMap((c) => c.issues ?? []);
      // Linking an issue, or creating the local copy of a tracker issue,
      // takes Add/Edit on Issues. Without it nothing is looked up or
      // created, and the cases that name an issue fail below.
      const namesIssues = valid.some(
        (c) => (c.issues?.length ?? 0) > 0 || (c.issueIds?.length ?? 0) > 0
      );
      const mayEditIssues =
        !namesIssues || (await userMayEditIssues(userId, projectId));
      if (allIssueKeys.length > 0 && mayEditIssues) {
        try {
          const resolvedKeys = await resolveIssueKeys({
            projectId,
            keys: allIssueKeys,
            integrationId: data.integrationId,
          });
          for (const [key, resolution] of resolvedKeys) {
            issueKeyResults.set(key, resolution);
          }
        } catch (error) {
          // Integration-level failures (none configured, or ambiguous) doom
          // every key, so report them once per citing case rather than
          // failing cases that named no issue at all.
          const message =
            error instanceof IssueKeyResolutionError
              ? error.message
              : "Failed to resolve issue keys.";
          for (const key of allIssueKeys) {
            issueKeyResults.set(key, { key, error: message });
          }
        }
      }

      // ── Issue ids must name defects of this project ───────────────────
      // A case links to defects (the Add Case form's issue picker); a
      // requirement id, or an id from another project, fails its case.
      const givenIssueIds = new Set(valid.flatMap((c) => c.issueIds ?? []));
      const liveIssueIds = new Set(
        givenIssueIds.size > 0
          ? (
              await baseDb.issue.findMany({
                where: {
                  id: { in: [...givenIssueIds] },
                  projectId,
                  ...DEFECT_SCOPE_WHERE,
                },
                select: { id: true },
              })
            ).map((i) => i.id)
          : []
      );

      const withResolvableIssues: IndexedCase[] = [];
      const issueIdsByCase = new Map<string, number[]>();
      for (const c of valid) {
        const keys = c.issues ?? [];
        if (
          !mayEditIssues &&
          (keys.length > 0 || (c.issueIds?.length ?? 0) > 0)
        ) {
          resultsById.set(c.__id, {
            id: c.__id,
            name: c.name,
            status: "error",
            error: ISSUES_NOT_PERMITTED_MESSAGE,
          });
          continue;
        }
        const failures: string[] = [];
        const issueIds: number[] = [];
        for (const id of c.issueIds ?? []) {
          if (liveIssueIds.has(id)) issueIds.push(id);
          else failures.push(`Issue ${id} is not an issue of this project.`);
        }
        for (const key of keys) {
          const resolution = issueKeyResults.get(key);
          if (resolution?.issueId != null) {
            issueIds.push(resolution.issueId);
          } else {
            failures.push(
              `${key}: ${resolution?.error ?? "could not be resolved."}`
            );
          }
        }
        if (failures.length > 0) {
          resultsById.set(c.__id, {
            id: c.__id,
            name: c.name,
            status: "error",
            error: `Issue key(s) could not be linked — ${failures.join("; ")}`,
          });
          continue;
        }
        if (issueIds.length > 0) {
          issueIdsByCase.set(c.__id, [...new Set(issueIds)]);
        }
        withResolvableIssues.push(c);
      }

      // ── Numeric tag ids must name a live tag ──────────────────────────────
      // An unknown id failed the join insert; a deleted one was linked but
      // hidden in the UI while still showing in the version snapshot.
      const numericTagIds = new Set(
        withResolvableIssues.flatMap((c) =>
          (c.tags ?? []).filter((t): t is number => typeof t === "number")
        )
      );
      const liveTagIds = new Set(
        numericTagIds.size > 0
          ? (
              await baseDb.tags.findMany({
                where: { id: { in: [...numericTagIds] }, isDeleted: false },
                select: { id: true },
              })
            ).map((t) => t.id)
          : []
      );
      const withValidTags: IndexedCase[] = [];
      for (const c of withResolvableIssues) {
        const missing = (c.tags ?? []).filter(
          (t): t is number => typeof t === "number" && !liveTagIds.has(t)
        );
        if (missing.length > 0) {
          resultsById.set(c.__id, {
            id: c.__id,
            name: c.name,
            status: "error",
            error: `Tag id(s) not found: ${missing.join(", ")}.`,
          });
          continue;
        }
        withValidTags.push(c);
      }

      // ── Group consecutive cases by effective (folderId, stateName) ────────
      // Each run becomes one importer transaction. Runs rather than a full
      // partition so the cases land in the order they were sent: every run
      // reads the folder's max order before it writes, and a batch that
      // alternates states would otherwise be reordered by state.
      const groups: IndexedCase[][] = [];
      let lastKey: string | null = null;
      for (const c of withValidTags) {
        const folderId = c.folderId ?? data.folderId;
        const stateName = c.stateName ?? data.stateName ?? "";
        const key = `${folderId}::${stateName}`;
        if (key !== lastKey) {
          groups.push([]);
          lastKey = key;
        }
        groups[groups.length - 1].push(c);
      }

      for (const groupCases of groups) {
        const first = groupCases[0];
        const folderId = first.folderId ?? data.folderId;
        const stateName = first.stateName ?? data.stateName;

        const failGroup = (error: string) => {
          for (const c of groupCases) {
            resultsById.set(c.__id, {
              id: c.__id,
              name: c.name,
              status: "error",
              error,
            });
          }
        };

        // Folder: must belong to this project (carries its own repositoryId).
        const folder = await baseDb.repositoryFolders.findFirst({
          where: { id: folderId, projectId, isDeleted: false },
          select: { id: true, name: true, repositoryId: true },
        });
        if (!folder) {
          failGroup(`Folder ${folderId} not found in project ${projectId}.`);
          continue;
        }

        // CASES-scope workflow state: the named one, else the one marked
        // Default, else the first by order — the web UI's choice.
        const state = await baseDb.workflows.findFirst({
          where: {
            projects: { some: { projectId } },
            isEnabled: true,
            isDeleted: false,
            scope: "CASES",
            ...(stateName ? { name: stateName } : {}),
          },
          orderBy: [{ isDefault: "desc" }, { order: "asc" }],
          select: { id: true, name: true },
        });
        if (!state) {
          failGroup(
            stateName
              ? `No CASES-scope workflow state named "${stateName}" for project ${projectId}.`
              : `No CASES-scope workflow state found for project ${projectId}.`
          );
          continue;
        }

        const maxOrderRow = await baseDb.repositoryCases.findFirst({
          where: {
            projectId,
            folderId: folder.id,
            isDeleted: false,
            isArchived: false,
          },
          orderBy: { order: "desc" },
          select: { order: true },
        });

        const importCases: ImportInput["testCases"] = groupCases.map((c) => {
          const tagIds = new Set<number>();
          for (const t of c.tags ?? []) {
            const id = typeof t === "number" ? t : tagNameToId.get(t.trim());
            if (id != null) tagIds.add(id);
          }
          // Honor each step's `order`; the importer numbers steps by position.
          const steps = c.steps
            ?.map((s, index) => ({ s, at: s.order ?? index }))
            .sort((a, b) => a.at - b.at)
            .map(({ s }) => ({
              step: s.text,
              expectedResult: s.expectedResult,
              ...(s.sharedStepGroupId
                ? { sharedStepGroupId: s.sharedStepGroupId }
                : {}),
            }));
          const issueIds = issueIdsByCase.get(c.__id);
          return {
            id: c.__id,
            name: c.name,
            fieldValues: c.customFields ?? {},
            ...(tagIds.size > 0 ? { tagIds: [...tagIds] } : {}),
            ...(steps ? { steps } : {}),
            ...(issueIds?.length ? { issueIds } : {}),
            ...(c.automated !== undefined ? { automated: c.automated } : {}),
            ...(c.estimate !== undefined ? { estimate: c.estimate } : {}),
            ...(c.stagedDraftId ? { stagedDraftId: c.stagedDraftId } : {}),
            ...(c.parameters?.length
              ? { parameters: c.parameters, datasetRows: c.datasetRows }
              : {}),
          };
        });

        const importInput: ImportInput = {
          projectId,
          projectName: project.name,
          repositoryId: folder.repositoryId,
          folderId: folder.id,
          folderName: folder.name,
          templateId,
          templateName,
          stateId: state.id,
          stateName: state.name,
          maxOrder: maxOrderRow?.order ?? 0,
          autoGenerateTags: false,
          testCases: importCases,
          fieldMappings,
          strictFieldValues: true,
          source: "MANUAL",
        };

        const res = await persistGeneratedTestCases(importInput, {
          userId,
          userName: userName || "Unknown User",
          canEditRestrictedFields,
          access: auth.actor.access ?? null,
        });

        if (res.status === "error") {
          // A top-level transaction failure rolls back the whole group, so even
          // cases the importer's per-case loop marked "success" never landed.
          failGroup(res.message ?? "Bulk create transaction failed.");
          continue;
        }

        for (const r of res.results) {
          resultsById.set(r.id, r);
        }
        // Safety net: any case the importer didn't report on.
        for (const c of groupCases) {
          if (!resultsById.has(c.__id)) {
            resultsById.set(c.__id, {
              id: c.__id,
              name: c.name,
              status: "error",
              error: "Case was not processed by the importer.",
            });
          }
        }
      }

      const results = indexed.map(
        (c) =>
          resultsById.get(c.__id) ?? {
            id: c.__id,
            name: c.name,
            status: "error" as const,
            error: "Case was not processed.",
          }
      );
      const importedCount = results.filter(
        (r) => r.status === "success"
      ).length;

      return NextResponse.json({
        success: true,
        importedCount,
        failedCount: results.length - importedCount,
        results,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { error: "Invalid request data", details: error.issues },
          { status: 400 }
        );
      }
      console.error("Error performing bulk create:", error);
      return NextResponse.json(
        { error: "Failed to perform bulk create" },
        { status: 500 }
      );
    }
  }
);

export const POST = withRequestRouting(handlePOST);
