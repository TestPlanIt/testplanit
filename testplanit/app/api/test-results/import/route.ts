/**
 * Test Results Import API Route
 *
 * Supports importing test results from multiple formats:
 * - JUnit XML
 * - TestNG XML
 * - xUnit XML
 * - NUnit XML
 * - MSTest TRX
 * - Mocha JSON
 * - Cucumber JSON
 */

import { auditedTransaction } from "@/lib/audit/auditedTransaction";
import { baseDb } from "@/lib/db";
import { ApplicationArea, JUnitResultType, RepositoryCaseSource, TestRunType, WorkflowScope } from "~/zenstack/models";
import { NextRequest } from "next/server";
import { MANUAL_TEST_RUN_TYPES } from "~/utils/testResultTypes";
import { completionStamp } from "~/utils/untestedStatus";
import { promoteRunToHybrid } from "~/lib/services/hybridRunProjection";
import { markExecutionResultsReceived } from "~/lib/execution/service";
import { authenticateApiTokenForMethod } from "~/lib/api-token-auth";
import {
  enrichFromApiAuth,
  withAuditContext,
} from "~/lib/auditContextWrappers";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { auditBulkCreate } from "~/lib/services/auditLog";
import { DuplicateScanService } from "~/lib/services/duplicateScanService";
import { resolveCreateStateRemap } from "~/lib/services/reviewGate";
import type { RollupStatus } from "~/lib/services/iterationRollup";
import {
  extractIterationIndex,
  IterationCapExceededError,
  ITERATION_INDEX_CAP,
  routeToIteration,
  validateIterationCaps,
} from "~/lib/services/junitIterationRouter";
import {
  parseCaseMatcher,
  parseCaseIdFormat,
  resolveCaseIdRefs,
  type CaseMatcher,
  type CaseIdFormat,
} from "~/lib/services/automationCaseId";
import { stripEphemeralHash } from "~/lib/services/automatedTestName";
import { getCurrentTenantId } from "~/lib/multiTenantDb";
import {
  countTotalTestCases,
  detectFormat,
  extractClassName,
  FORMAT_TO_RUN_TYPE,
  FORMAT_TO_SOURCE,
  getExtendedDataKey,
  isValidFormat,
  normalizeStatus,
  parseExtendedTestCaseData,
  parseTestResults,
  TestResultFormat,
  TEST_RESULT_FORMATS,
  type ExtendedTestCaseDataMap,
} from "~/lib/services/testResultsParser";
import { resolveImportedResultStatus } from "~/lib/services/importedResultStatus";
import { getServerAuthSession } from "~/server/auth";
import { getElasticsearchClient } from "~/services/elasticsearchService";
import { adaptTestSteps } from "~/lib/services/automationStepAdapter";
import {
  automationStepsToCaseSteps,
  deriveCaseStepsIfFresh,
  tipTapDoc,
} from "@testplanit/api";
import {
  enqueueDeriveCaseSteps,
  isLlmStepDerivationEligible,
} from "~/lib/services/llmStepDerivation";
import type { DeriveCaseStepsJobData } from "~/workers/deriveCaseStepsWorker";
import { progressMessages } from "./progress-messages";
import { withRequestRouting } from "~/lib/db/requestRouting";

// Helper to safely parse duration values to numbers
// The test-results-parser library sometimes returns duration as a string
// (especially for MSTest where it can be a concatenated string like "0456.0000234.0000...")
function parseDuration(duration: unknown): number {
  if (typeof duration === "number") {
    return isNaN(duration) ? 0 : duration;
  }
  if (typeof duration === "string") {
    // Try to parse as a simple number first
    const parsed = parseFloat(duration);
    if (!isNaN(parsed)) {
      return parsed;
    }
  }
  return 0;
}

const handlePOST = withAuditContext(async (request: NextRequest) => {
  // Try session-based auth first, then fall back to API token auth
  const session = await getServerAuthSession();
  let userId: string | undefined = session?.user?.id;

  if (!userId) {
    const apiAuth = await authenticateApiTokenForMethod(request);
    if (!apiAuth.authenticated) {
      return new Response(
        JSON.stringify({ error: apiAuth.error, code: apiAuth.errorCode }),
        {
          status: apiAuth.errorCode === "READ_ONLY_TOKEN" ? 403 : 401,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
    userId = apiAuth.userId;

    if (apiAuth.userId) {
      // Scopes included so the audit rows carry source "api", not "web".
      enrichFromApiAuth({
          userId: apiAuth.userId,
          userName: apiAuth.userName,
          userEmail: apiAuth.userEmail,
          scopes: apiAuth.scopes,
        });
    }
  }

  if (!userId) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid form data" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const projectId = formData.get("projectId")
    ? parseInt(formData.get("projectId") as string)
    : undefined;

  if (projectId) {
    const project = await baseDb.projects.findUnique({
      where: { id: projectId, isDeleted: false },
      select: { id: true },
    });
    if (
      !project ||
      !(await userHasAreaPermission(
        userId,
        projectId,
        ApplicationArea.TestRuns,
        "canAddEdit"
      ))
    ) {
      return new Response(
        JSON.stringify({ error: "Insufficient permissions" }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const sendProgress = (progress: number, status: string) => {
        const data = JSON.stringify({ progress, status });
        controller.enqueue(encoder.encode(`data: ${data}\n\n`));
      };

      try {
        const files = formData.getAll("files") as File[];
        let format = (formData.get("format") as string) || "auto";
        let testRunId = parseInt(formData.get("testRunId") as string);
        const name = formData.get("name") as string;
        const configId = formData.get("configId")
          ? parseInt(formData.get("configId") as string)
          : undefined;
        const milestoneId = formData.get("milestoneId")
          ? parseInt(formData.get("milestoneId") as string)
          : undefined;
        const stateIdFromForm = formData.get("stateId")
          ? parseInt(formData.get("stateId") as string)
          : undefined;
        let parentFolderId = formData.get("parentFolderId")
          ? parseInt(formData.get("parentFolderId") as string)
          : undefined;
        const newFolderName = formData.get("newFolderName") as string | null;
        const tagIds = formData
          .getAll("tagIds")
          .map((id) => parseInt(id as string))
          .filter(Boolean);
        const templateId = formData.get("templateId")
          ? parseInt(formData.get("templateId") as string)
          : undefined;
        // Optional case-ID linking: when active, results link to an existing
        // case by an ID parsed from the test name (preset) or a `test_id`
        // property, instead of matching on name+className. Defaults to off,
        // so unconfigured imports behave exactly as before.
        const caseMatcher: CaseMatcher = parseCaseMatcher(
          formData.get("caseMatcher") as string | null
        );
        const caseIdFormat: CaseIdFormat = parseCaseIdFormat(
          formData.get("caseIdFormat") as string | null
        );
        // Opt-in, destructive: when on, re-derived steps replace a case's
        // existing steps every import (soft-delete + rewrite), mirroring the
        // Playwright reporter's `overwriteSteps`. Off by default — the default
        // path never overwrites existing (possibly human-edited) steps
        // (CORE-01). A stepless import never clears existing steps (safeguard).
        const overwriteSteps =
          (formData.get("overwriteSteps") as string | null) === "true";

        const foreignReference =
          milestoneId &&
          !(await baseDb.milestones.findFirst({
            where: { id: milestoneId, projectId, isDeleted: false },
            select: { id: true },
          }))
            ? "Milestone not found"
            : parentFolderId &&
                !(await baseDb.repositoryFolders.findFirst({
                  where: { id: parentFolderId, projectId, isDeleted: false },
                  select: { id: true },
                }))
              ? "Folder not found"
              : null;
        if (foreignReference) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ error: foreignReference })}\n\n`
            )
          );
          controller.close();
          return;
        }

        sendProgress(5, progressMessages.validating);

        // Per-file format detection map (file index -> format)
        const fileFormatMap = new Map<number, TestResultFormat>();

        // Auto-detect format if not specified or set to "auto"
        if (format === "auto" || !format) {
          sendProgress(6, progressMessages.detectingFormat);

          // Detect each file's format individually
          const undetected: string[] = [];
          for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const content = await file.text();
            const detected = detectFormat(content, file.name);
            if (detected) {
              fileFormatMap.set(i, detected);
            } else {
              undetected.push(file.name);
            }
          }

          if (undetected.length > 0) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ error: `Unable to auto-detect format for: ${undetected.join(", ")}. Please select the format manually.` })}\n\n`
              )
            );
            controller.close();
            return;
          }

          // All files detected — check if single or mixed formats
          const uniqueFormats = new Set(fileFormatMap.values());
          if (uniqueFormats.size === 1) {
            format = [...uniqueFormats][0];
            sendProgress(
              8,
              progressMessages.formatDetected(
                TEST_RESULT_FORMATS[format as TestResultFormat].label
              )
            );
          } else {
            const labels = [...uniqueFormats]
              .map((f) => TEST_RESULT_FORMATS[f].label)
              .join(", ");
            sendProgress(8, `Detected mixed formats: ${labels}`);
          }
        }

        // For explicit (non-auto) format, validate it
        if (format !== "auto" && fileFormatMap.size === 0) {
          if (!isValidFormat(format)) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ error: `Unsupported format: ${format}` })}\n\n`
              )
            );
            controller.close();
            return;
          }
          // Assign the explicit format to all files
          for (let i = 0; i < files.length; i++) {
            fileFormatMap.set(i, format as TestResultFormat);
          }
        }

        // Determine the primary format (most common, used for test run type)
        const formatCounts = new Map<TestResultFormat, number>();
        for (const fmt of fileFormatMap.values()) {
          formatCounts.set(fmt, (formatCounts.get(fmt) || 0) + 1);
        }
        const primaryFormat = [...formatCounts.entries()].sort(
          (a, b) => b[1] - a[1]
        )[0][0];

        // Get the case workflow state (DONE) for imported test cases
        const caseWorkflow = await baseDb.workflows.findFirst({
          where: {
            isEnabled: true,
            isDeleted: false,
            workflowType: "DONE",
            scope: "CASES",
            projects: {
              some: { projectId: projectId },
            },
          },
          orderBy: { order: "asc" },
        });
        const defaultCaseStateId = caseWorkflow?.id;

        // Get the default test run workflow state (first RUNS workflow) for the test run
        const runWorkflow = await baseDb.workflows.findFirst({
          where: {
            isEnabled: true,
            isDeleted: false,
            workflowType: "DONE",
            scope: "RUNS",
            projects: {
              some: { projectId: projectId },
            },
          },
          orderBy: { order: "asc" },
        });
        const defaultRunStateId = runWorkflow?.id;

        // Name is required when creating a new test run, but optional when appending to existing
        const nameRequired = !testRunId;
        if (
          !files.length ||
          (nameRequired && !name) ||
          !projectId ||
          !defaultCaseStateId ||
          !defaultRunStateId
        ) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ error: "Missing required fields" })}\n\n`
            )
          );
          controller.close();
          return;
        }

        sendProgress(10, progressMessages.parsing(primaryFormat));

        // Group files by detected format for parsing
        const filesByFormat = new Map<TestResultFormat, File[]>();
        for (let i = 0; i < files.length; i++) {
          const fmt = fileFormatMap.get(i)!;
          const group = filesByFormat.get(fmt) || [];
          group.push(files[i]);
          filesByFormat.set(fmt, group);
        }

        // Parse each format group and merge results
        // Track which format each suite belongs to for per-suite caseSource
        let result: any = null;
        const errors: string[] = [];
        const allFileContentsForExtended: string[] = [];
        const suiteFormatMap: TestResultFormat[] = [];

        for (const [fmt, fmtFiles] of filesByFormat) {
          try {
            const parsed = await parseTestResults(fmtFiles, fmt);
            if (!result) {
              result = parsed.result;
              // Tag initial suites with their format
              for (let s = 0; s < (parsed.result.suites?.length || 0); s++) {
                suiteFormatMap.push(fmt);
              }
            } else {
              // Merge suites into the first result
              result.total += parsed.result.total;
              result.passed += parsed.result.passed;
              result.failed += parsed.result.failed;
              result.errors += parsed.result.errors;
              result.skipped += parsed.result.skipped;
              result.duration += parsed.result.duration;
              for (let s = 0; s < (parsed.result.suites?.length || 0); s++) {
                suiteFormatMap.push(fmt);
              }
              result.suites = result.suites.concat(parsed.result.suites);
            }
            errors.push(...parsed.errors);
          } catch (parseError: unknown) {
            const message =
              parseError instanceof Error
                ? parseError.message
                : "Unknown parse error";
            errors.push(message);
          }
        }

        if (!result || !result.suites || result.suites.length === 0) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ error: progressMessages.errorParsing(errors.join("; ") || "No test results found") })}\n\n`
            )
          );
          controller.close();
          return;
        }

        // Read file contents for extended data parsing (system-out/err, assertions)
        for (const file of files) {
          allFileContentsForExtended.push(await file.text());
        }

        console.log(
          `[TestResultsImport] Parsed ${files.length} file(s): ${files.map((f) => f.name).join(", ")}`
        );
        console.log(
          `[TestResultsImport] Result: ${result.suites?.length ?? 0} suites, ${result.total} total test cases`
        );
        if (errors.length > 0) {
          console.log(`[TestResultsImport] Parse errors: ${errors.join("; ")}`);
        }

        // Parse extended data (system-out, system-err, assertions) that the main parser doesn't expose
        let extendedDataMap: ExtendedTestCaseDataMap = new Map();
        try {
          extendedDataMap = parseExtendedTestCaseData(
            allFileContentsForExtended,
            primaryFormat
          );
        } catch {
          // Non-fatal - extended data is supplementary
          console.warn("Failed to parse extended test case data");
        }

        if (errors.length > 0) {
          sendProgress(12, progressMessages.parseWarnings(errors.length));
        }

        sendProgress(15, progressMessages.creatingRun);

        // Set when appending to a composition-locked run: results for cases
        // that are not in the run are still recorded, but the case is not
        // added (the DB trigger would refuse) and the caller is told.
        let targetCompositionLocked = false;

        // Map primary format to run type; caseSource is determined per-suite
        const testRunType = FORMAT_TO_RUN_TYPE[primaryFormat] as TestRunType;

        // Create or verify test run
        if (!testRunId) {
          const candidateRunStateId = stateIdFromForm || defaultRunStateId;
          const effectiveRunStateId =
            (await resolveCreateStateRemap(
              baseDb,
              projectId,
              WorkflowScope.RUNS,
              candidateRunStateId
            )) ?? candidateRunStateId;
          const testRun = await baseDb.testRuns.create({
            data: {
              name,
              projectId,
              stateId: effectiveRunStateId,
              configId: configId || null,
              milestoneId: milestoneId || null,
              testRunType: testRunType,
              createdById: userId,
              tags:
                tagIds.length > 0
                  ? { connect: tagIds.map((id) => ({ id })) }
                  : undefined,
            },
          });
          testRunId = testRun.id;
        } else {
          const existingTestRun = await baseDb.testRuns.findUnique({
            where: { id: testRunId },
            select: {
              testRunType: true,
              compositionLockedAt: true,
              projectId: true,
              isDeleted: true,
              isCompleted: true,
            },
          });

          if (
            !existingTestRun ||
            existingTestRun.isDeleted ||
            existingTestRun.projectId !== projectId
          ) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ error: "Test run not found" })}\n\n`
              )
            );
            controller.close();
            return;
          }

          // A completed run is frozen: an import adds results, so it is
          // refused like every other way of recording one.
          if (existingTestRun.isCompleted) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  error:
                    "This test run is completed and can no longer be modified",
                  code: "RUN_COMPLETED",
                })}\n\n`
              )
            );
            controller.close();
            return;
          }

          // A manual run (REGULAR/HYBRID) accepts any automated format: the
          // results attach to its cases and the run becomes HYBRID. Pure
          // automated runs still refuse a different format.
          const targetIsManualRun = MANUAL_TEST_RUN_TYPES.includes(
            existingTestRun.testRunType
          );
          if (existingTestRun.testRunType !== testRunType && !targetIsManualRun) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ error: `Test run is not of type ${testRunType}` })}\n\n`
              )
            );
            controller.close();
            return;
          }
          if (existingTestRun.testRunType === "REGULAR") {
            await promoteRunToHybrid(baseDb, testRunId);
          }
          targetCompositionLocked = existingTestRun.compositionLockedAt != null;
          // A dispatched execution is alive once its results start landing.
          await markExecutionResultsReceived(baseDb, testRunId);
        }

        sendProgress(20, progressMessages.fetchingTemplate);

        // Use provided templateId or fall back to the project's default
        // template, then the system default
        let template;
        if (templateId) {
          template = await baseDb.templates.findUnique({
            where: { id: templateId },
          });
        }
        if (!template) {
          const project = await baseDb.projects.findUnique({
            where: { id: projectId },
            select: { defaultTemplateId: true },
          });
          if (project?.defaultTemplateId != null) {
            template = await baseDb.templates.findFirst({
              where: {
                id: project.defaultTemplateId,
                isDeleted: false,
                isEnabled: true,
                projects: { some: { projectId } },
              },
            });
          }
        }
        if (!template) {
          template = await baseDb.templates.findFirst({
            where: { isDefault: true, isDeleted: false, isEnabled: true },
          });
        }

        if (!template) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ error: "No template found. Please select a template or configure a default template before importing test results." })}\n\n`
            )
          );
          controller.close();
          return;
        }

        // INT-02: Load the project's iteration-property config + the full
        // status set ONCE per import, before the per-case loop. The status
        // map is consumed by routeToIteration to recompute the worst-of
        // rollup after each iteration write; loading it per-case would
        // multiply DB roundtrips by the case count. Pattern mirrors
        // submit-result/route.ts:528-551.
        //
        // The legacy (non-parameterized) path is unchanged when the project
        // is null or `junitIterationPropertyNames` is empty — `routeToIteration`
        // is only called when extractIterationIndex returns a non-null index.
        const projectRow = await baseDb.projects.findUnique({
          where: { id: projectId },
          select: { junitIterationPropertyNames: true },
        });
        const junitIterationPropertyNames: string[] =
          projectRow?.junitIterationPropertyNames ?? [];

        // Pre-flight iteration-cap validation. Walk the parsed suites once
        // before any DB writes. If any case requests an iteration index
        // above the cap, refuse the whole import with a 422 listing every
        // offender so the user fixes all of them in one round-trip rather
        // than fix-one-then-fail-on-next. Pre-flight here eliminates the
        // mid-loop partial-commit scenario without holding a long-running
        // transaction across the entire import.
        const capViolators = validateIterationCaps(
          result.suites,
          junitIterationPropertyNames
        );
        if (capViolators.length > 0) {
          const first = capViolators[0]!;
          const summary =
            capViolators.length === 1
              ? `Iteration index ${first.requestedIndex} exceeds the maximum supported value of ${first.cap}. Reduce the iteration count or split the run.`
              : `${capViolators.length} test cases request iteration indexes above the maximum supported value of ${ITERATION_INDEX_CAP}. Reduce the iteration count or split the run.`;
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                error: summary,
                status: 422,
                code: "ITERATION_CAP_EXCEEDED",
                cap: ITERATION_INDEX_CAP,
                violatorCount: capViolators.length,
                violators: capViolators,
                i18nKey:
                  capViolators.length === 1
                    ? "api.testResults.import.iterationCapExceeded"
                    : "api.testResults.import.iterationCapExceededMulti",
              })}\n\n`
            )
          );
          controller.close();
          return;
        }

        const allStatuses = await baseDb.status.findMany({
          where: { isDeleted: false },
          select: {
            id: true,
            systemName: true,
            isSuccess: true,
            isFailure: true,
            isCompleted: true,
            order: true,
          },
        });
        const statusMap = new Map<number, RollupStatus>(
          allStatuses.map((s) => [s.id, s])
        );
        const importStatuses = await baseDb.status.findMany({
          where: {
            isEnabled: true,
            isDeleted: false,
            projects: { some: { projectId } },
            scope: { some: { scope: { name: "Automation" } } },
          },
          select: {
            id: true,
            name: true,
            systemName: true,
            aliases: true,
            isSuccess: true,
            isFailure: true,
            isCompleted: true,
          },
          orderBy: [{ order: "asc" }, { id: "asc" }],
        });

        // Count total test cases for progress
        const totalTestCases = countTotalTestCases(result);
        let processedTestCases = 0;
        let caseOrder = 1;
        // Set when the cap-exceeded error short-circuits the per-case loop;
        // the post-loop block emits the 422-coded error event and bails.
        let iterationCapError: IterationCapExceededError | null = null;

        // Track attachment mappings for CLI upload
        const attachmentMappings: Array<{
          suiteName: string;
          testName: string;
          className: string;
          junitTestResultId: number;
          attachments: Array<{ name: string; path: string }>;
        }> = [];

        // Track case-ID references that could not be linked (unknown id, or
        // not in this project). Surfaced as advisory warnings; never blocks.
        const notInRun: Array<{
          testName: string;
          className: string;
          repositoryCaseId: number;
        }> = [];
        const caseIdWarnings: Array<{
          testName: string;
          className: string | null;
          requestedCaseId: number;
        }> = [];

        // Track per-case step-derivation failures (Phase 2). Advisory only —
        // step derivation is best-effort enrichment and never fails the import.
        const stepDerivationWarnings: Array<{
          testName: string;
          className: string | null;
          error: string;
        }> = [];

        // Phase 4: low-structure stepless cases collected across all suites for
        // opt-in, background LLM step derivation (one job enqueued after the loop).
        const llmEligibleCases: DeriveCaseStepsJobData["cases"] = [];

        sendProgress(
          25,
          progressMessages.countingTests(totalTestCases, files.length)
        );

        // Create or reuse a root-level folder if requested
        if (newFolderName && !parentFolderId) {
          const sanitizedFolderName = newFolderName.trim();
          if (sanitizedFolderName.length === 0) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ error: "Folder name cannot be empty" })}\n\n`
              )
            );
            controller.close();
            return;
          }

          let repository = await baseDb.repositories.findFirst({
            where: {
              projectId: projectId,
              isActive: true,
              isDeleted: false,
              isArchived: false,
            },
            orderBy: { id: "asc" },
          });
          if (!repository) {
            repository = await baseDb.repositories.create({
              data: {
                projectId: projectId,
                isActive: true,
                isDeleted: false,
                isArchived: false,
              },
            });
          }
          // Reuse existing root folder with the same name, or create new
          let folder = await baseDb.repositoryFolders.findFirst({
            where: {
              projectId: projectId,
              repositoryId: repository.id,
              parentId: null,
              name: sanitizedFolderName,
              isDeleted: false,
            },
          });
          if (!folder) {
            folder = await baseDb.repositoryFolders.create({
              data: {
                projectId: projectId,
                repositoryId: repository.id,
                name: sanitizedFolderName,
                parentId: null,
                creatorId: userId,
              },
            });
          }
          parentFolderId = folder.id;
        }

        // Process each suite
        for (
          let suiteIndex = 0;
          suiteIndex < (result.suites?.length || 0);
          suiteIndex++
        ) {
          const suite = result.suites[suiteIndex];
          const suiteFormat = suiteFormatMap[suiteIndex] || primaryFormat;
          const caseSource = FORMAT_TO_SOURCE[
            suiteFormat
          ] as RepositoryCaseSource;
          const suiteProgress =
            25 + (suiteIndex / (result.suites?.length || 1)) * 60;

          sendProgress(
            suiteProgress,
            progressMessages.processingSuite(suite.name || "Test Suite")
          );

          // Skip empty suites
          if (!suite.cases || suite.cases.length === 0) {
            continue;
          }

          try {
            // Create the test suite record (using JUnitTestSuite for all formats)
            const dbSuite = await baseDb.jUnitTestSuite.create({
              data: {
                name: suite.name || "Test Suite",
                time: parseDuration(suite.duration),
                tests: suite.total || suite.cases.length,
                failures: suite.failed || 0,
                errors: suite.errors || 0,
                skipped: suite.skipped || 0,
                timestamp: new Date(),
                testRunId: testRunId,
                createdById: userId,
              },
            });

            // Get or create repository and folder
            let repository = await baseDb.repositories.findFirst({
              where: {
                projectId: projectId,
                isActive: true,
                isDeleted: false,
                isArchived: false,
              },
              orderBy: { id: "asc" },
            });
            if (!repository) {
              repository = await baseDb.repositories.create({
                data: {
                  projectId: projectId,
                  isActive: true,
                  isDeleted: false,
                  isArchived: false,
                },
              });
            }

            // Lazily resolve the folder for new test cases in this suite.
            // Folders are only created when a test case doesn't match an existing record,
            // avoiding empty folder trees on re-imports.
            let _suiteFolder: { id: number } | undefined = undefined;
            const getFolderForNewCase = async () => {
              if (_suiteFolder) return _suiteFolder;

              // Build sub-folder hierarchy from suite name
              if (parentFolderId) {
                const suiteName = suite.name || "Test Suite";
                const pathParts = suiteName
                  .split(/[./]/)
                  .filter((part: string) => part.length > 0);

                let currentParentId = parentFolderId;

                for (let i = 0; i < pathParts.length; i++) {
                  const folderName = pathParts[i];

                  const f = await baseDb.repositoryFolders.upsert({
                    where: {
                      projectId_repositoryId_parentId_name_isDeleted: {
                        projectId: projectId,
                        repositoryId: repository.id,
                        parentId: currentParentId,
                        name: folderName,
                        isDeleted: false,
                      },
                    },
                    update: {},
                    create: {
                      projectId: projectId,
                      repositoryId: repository.id,
                      parentId: currentParentId,
                      name: folderName,
                      creatorId: userId,
                    },
                  });

                  currentParentId = f.id;

                  if (i === pathParts.length - 1) {
                    _suiteFolder = f;
                  }
                }
              }

              // Fallback: use first existing folder or create a generic one
              if (!_suiteFolder) {
                const existing = await baseDb.repositoryFolders.findFirst({
                  where: {
                    projectId: projectId,
                    repositoryId: repository.id,
                    isDeleted: false,
                  },
                  orderBy: { id: "asc" },
                });
                _suiteFolder =
                  existing ??
                  (await baseDb.repositoryFolders.create({
                    data: {
                      projectId: projectId,
                      repositoryId: repository.id,
                      name: `${primaryFormat.toUpperCase()} Imports`,
                      creatorId: userId,
                    },
                  }));
              }

              return _suiteFolder;
            };

            // Process each test case
            for (
              let caseIndex = 0;
              caseIndex < suite.cases.length;
              caseIndex++
            ) {
              const testCase = suite.cases[caseIndex];
              processedTestCases++;

              if (
                processedTestCases % 10 === 0 ||
                processedTestCases === totalTestCases
              ) {
                const overallProgress =
                  25 + (processedTestCases / totalTestCases) * 60;
                sendProgress(
                  overallProgress,
                  progressMessages.processingCase(
                    processedTestCases,
                    totalTestCases
                  )
                );
              }

              const testCaseTime = parseDuration(testCase.duration);
              const className = extractClassName(testCase, suite);
              const normalizedStatus = normalizeStatus(testCase.status);

              // Case identity: strip any ephemeral object-hash (e.g. TestNG's
              // `(org.testng.TestRunner@41738d)`) that changes every run, so the
              // same test doesn't fork into a new case per upload.
              const caseName = stripEphemeralHash(testCase.name);

              // Look up extended data (system-out, system-err, assertions) for this test case
              const extendedDataKey = getExtendedDataKey(
                suite.name || "Test Suite",
                testCase.name,
                className
              );
              const extendedData = extendedDataMap.get(extendedDataKey);

              // Resolve the target case(s) for this result.
              //
              // When case-ID matching is active and the test carries one or
              // more IDs (parsed from the test name preset, or a `test_id`
              // property), link to those existing cases by id (scoped to this
              // project) and skip name+className matching entirely. Unknown
              // ids are recorded as advisory warnings.
              //
              // Otherwise match by (projectId, name, className) ignoring
              // source so re-imports with a different detected format reuse
              // the existing case instead of creating duplicates, creating it
              // when absent. Existing-case updates intentionally do NOT change
              // folderId, preserving the user's folder organization.
              const testCaseMetadata =
                (testCase as { metadata?: Record<string, string> }).metadata ??
                undefined;
              const caseIdRefs = resolveCaseIdRefs(
                { name: testCase.name, metadata: testCaseMetadata },
                { matcher: caseMatcher, format: caseIdFormat }
              );

              const casesToProcess: Awaited<
                ReturnType<typeof baseDb.repositoryCases.create>
              >[] = [];

              if (caseIdRefs.ids.length > 0) {
                for (const refId of caseIdRefs.ids) {
                  const existing = await baseDb.repositoryCases.findFirst({
                    where: { id: refId, projectId: projectId },
                  });
                  if (!existing) {
                    caseIdWarnings.push({
                      testName: testCase.name,
                      className: className,
                      requestedCaseId: refId,
                    });
                    continue;
                  }
                  // Minimal, non-destructive update: ensure the referenced
                  // case is linkable without overwriting the user's curated
                  // fields (name, className, template, state, estimate,
                  // folder, order). A manual→automated flip here is
                  // snapshotted by the ORM side-effects hook (baseDb is the
                  // hooked client), so Automation Trends sees the change.
                  const linkable = await baseDb.repositoryCases.update({
                    where: { id: existing.id },
                    data: {
                      automated: true,
                      isDeleted: false,
                      isArchived: false,
                    },
                  });
                  casesToProcess.push(linkable);
                }
                // Every referenced id was unknown to this project: skip the
                // result rather than creating a duplicate. The warnings above
                // explain why.
                if (casesToProcess.length === 0) {
                  continue;
                }
              } else {
                let repositoryCase = await baseDb.repositoryCases.findFirst({
                  where: {
                    projectId: projectId,
                    name: caseName,
                    className: className,
                    isDeleted: false,
                  },
                });

                if (repositoryCase) {
                  // A manual→automated flip is snapshotted by the ORM
                  // side-effects hook; an already-automated case gets no
                  // extra version.
                  repositoryCase = await baseDb.repositoryCases.update({
                    where: { id: repositoryCase.id },
                    data: {
                      automated: true,
                      isDeleted: false,
                      isArchived: false,
                      stateId: defaultCaseStateId,
                      templateId: template.id,
                      repositoryId: repository.id,
                      creatorId: userId,
                      order: caseOrder,
                      estimate: Math.max(1, Math.round(testCaseTime)),
                      forecastManual: Math.max(1, Math.round(testCaseTime)),
                    },
                  });
                } else {
                  const folder = await getFolderForNewCase();
                  repositoryCase = await baseDb.repositoryCases.create({
                    data: {
                      projectId: projectId,
                      repositoryId: repository.id,
                      folderId: folder.id,
                      templateId: template.id,
                      name: caseName,
                      className: className,
                      source: caseSource,
                      stateId: defaultCaseStateId,
                      automated: true,
                      creatorId: userId,
                      order: caseOrder,
                      estimate: Math.max(1, Math.round(testCaseTime)),
                      forecastManual: Math.max(1, Math.round(testCaseTime)),
                    },
                  });
                }
                casesToProcess.push(repositoryCase);
              }

              for (const repositoryCase of casesToProcess) {
                // Upsert TestRunCases. On a composition-locked run the
                // tpl_composition_lock_guard trigger refuses the INSERT, which
                // used to abort the whole suite silently; check membership
                // first, keep the result, and report the case instead.
                const alreadyInRun = targetCompositionLocked
                  ? await baseDb.testRunCases.findFirst({
                      where: {
                        testRunId: testRunId,
                        repositoryCaseId: repositoryCase.id,
                        isDeleted: false,
                      },
                      select: { id: true },
                    })
                  : null;
                if (targetCompositionLocked && !alreadyInRun) {
                  notInRun.push({
                    testName: testCase.name,
                    className: className,
                    repositoryCaseId: repositoryCase.id,
                  });
                } else {
                  await baseDb.testRunCases.upsert({
                    where: {
                      testRunId_repositoryCaseId: {
                        testRunId: testRunId,
                        repositoryCaseId: repositoryCase.id,
                      },
                    },
                    update: {},
                    create: {
                      testRunId: testRunId,
                      repositoryCaseId: repositoryCase.id,
                      order: caseOrder,
                    },
                  });
                }

                try {
                // Map status to result type and find matching project status
                let resultType: JUnitResultType;

                switch (normalizedStatus) {
                  case "failed":
                    resultType = JUnitResultType.FAILURE;
                    break;
                  case "error":
                    resultType = JUnitResultType.ERROR;
                    break;
                  case "skipped":
                    resultType = JUnitResultType.SKIPPED;
                    break;
                  default:
                    resultType = JUnitResultType.PASSED;
                }

                const matchingStatus = resolveImportedResultStatus(
                  importStatuses,
                  normalizedStatus
                );

                // Create the test result (using JUnitTestResult for all formats)
                const junitTestResult = await baseDb.jUnitTestResult.create({
                  data: {
                    type: resultType,
                    message: testCase.failure || undefined,
                    content: testCase.stack_trace || undefined,
                    // Store raw system-out and system-err from extended data
                    systemOut: extendedData?.systemOut || undefined,
                    systemErr: extendedData?.systemErr || undefined,
                    // Store assertions count from extended data
                    assertions: extendedData?.assertions,
                    repositoryCase: { connect: { id: repositoryCase.id } },
                    createdBy: { connect: { id: userId } },
                    status: matchingStatus
                      ? { connect: { id: matchingStatus.id } }
                      : undefined,
                    executedAt: new Date(),
                    testSuite: { connect: { id: dbSuite.id } },
                    time: testCaseTime,
                  },
                });

                // Track attachments for CLI upload (if any)
                if (testCase.attachments && testCase.attachments.length > 0) {
                  attachmentMappings.push({
                    suiteName: suite.name || "Test Suite",
                    testName: testCase.name,
                    className: className,
                    junitTestResultId: junitTestResult.id,
                    attachments: testCase.attachments.map(
                      (att: { name: string; path: string }) => ({
                        name: att.name,
                        path: att.path,
                      })
                    ),
                  });
                }

                // INT-02: branch on the JUnit `<property name="iteration">`
                // child. Resolve the iteration index from the parsed metadata
                // map (case-insensitive lookup against the project's
                // configured names, defaulting to ['iteration']). When a
                // valid 1-indexed value is present, route the imported status
                // to the matching TestRunCaseIteration row instead of the
                // case-level status update below.
                //
                // PARAM-07 invariant: when extractIterationIndex returns null
                // (no property, or unparseable), the legacy path runs
                // unchanged — bit-identical to today.
                const iterationIndex = extractIterationIndex(
                  testCaseMetadata,
                  junitIterationPropertyNames
                );

                if (iterationIndex !== null && matchingStatus) {
                  // ─── INT-02 iteration-routing branch ───────────────────
                  // Resolve the TestRunCase id once so routeToIteration can
                  // target the right composite-unique-key pair.
                  const testRunCaseForIter =
                    await baseDb.testRunCases.findFirst({
                      where: {
                        testRunId: testRunId,
                        repositoryCaseId: repositoryCase.id,
                        isDeleted: false,
                      },
                      select: { id: true },
                    });
                  if (testRunCaseForIter) {
                    try {
                      // CR-01: wrap the router call in a $transaction so
                      // the upsert → findMany → update sequence inside
                      // `routeToIteration` commits atomically. Without
                      // this, two concurrent CI imports for the same
                      // TestRunCases row interleave the rollup re-read
                      // and write, corrupting `statusId` /
                      // `passedIterations` / `failedIterations` /
                      // `skippedIterations` (and the INT-03 webhook
                      // payload that reads off those columns).
                      //
                      // The router owns the upsert (Pitfall 2
                      // race-safety on the iteration row itself), the
                      // iteration status write, AND the case-level
                      // worst-of rollup + counter recompute. The legacy
                      // TestRunCases.update is intentionally NOT called
                      // on this path — routeToIteration owns the
                      // rollup.
                      //
                      // The cap check inside routeToIteration still
                      // fires before any DB I/O, so T-06-01-03
                      // mitigation is preserved — IterationCapExceeded
                      // is thrown out of the $transaction callback and
                      // re-thrown to the outer catch below.
                      await auditedTransaction(async (tx) => {
                        const { iterationId } = await routeToIteration(tx, {
                          testRunCaseId: testRunCaseForIter.id,
                          iterationIndex,
                          statusId: matchingStatus.id,
                          statusMap,
                        });
                        // Lets a later edit or delete of a tester's result
                        // on this iteration see that CI reported it too.
                        await tx.jUnitTestResult.update({
                          where: { id: junitTestResult.id },
                          data: { iterationId },
                        });
                      });
                    } catch (err) {
                      if (err instanceof IterationCapExceededError) {
                        // T-06-01-03: stop the loop and surface the cap
                        // error to the post-loop block which emits the
                        // 422-coded SSE error event. No partial-row state
                        // exists for this case (the cap check fires before
                        // any DB write in routeToIteration, and the
                        // surrounding $transaction rolls back if it ever
                        // managed to throw after a write).
                        iterationCapError = err;
                        break;
                      }
                      throw err;
                    }
                  }
                } else if (matchingStatus) {
                  // ─── Legacy branch (no iteration property) ─────────────
                  // PARAM-07: unchanged behavior — direct case-level status
                  // write, no rollup, no iteration counters. Guarded by an
                  // explicit `iterationIndex === null` so a future bug in
                  // the iteration branch cannot leak into this path.
                  const testRunCase = await baseDb.testRunCases.findFirst({
                    where: {
                      testRunId: testRunId,
                      repositoryCaseId: repositoryCase.id,
                      isDeleted: false,
                    },
                  });

                  if (testRunCase) {
                    await baseDb.testRunCases.update({
                      where: { id: testRunCase.id },
                      data: {
                        statusId: matchingStatus.id,
                        ...completionStamp(matchingStatus),
                      },
                    });
                  }
                }

                // Process test steps if available
                if (testCase.steps && testCase.steps.length > 0) {
                  for (const step of testCase.steps) {
                    const stepStatus = normalizeStatus(step.status);
                    let stepStatusId: number | undefined = undefined;

                    if (stepStatus !== "passed") {
                      stepStatusId = resolveImportedResultStatus(
                        importStatuses,
                        stepStatus
                      )?.id;
                    }

                    const stepData: any = {
                      name: step.name,
                      content: step.failure || null,
                      repositoryCase: { connect: { id: repositoryCase.id } },
                      createdBy: { connect: { id: userId } },
                    };
                    if (typeof stepStatusId === "number") {
                      stepData.statusId = stepStatusId;
                    }
                    await baseDb.jUnitTestStep.create({
                      data: stepData,
                    });
                  }
                }

                // Derive readable case Steps from the parsed automation
                // structure (Phase 2, IMPORT-01/02/03/04). Cucumber
                // Given/When/Then map to deterministic steps; Playwright-JUnit,
                // Mocha and plain JUnit carry no step data so testCase.steps is
                // empty and this is a graceful no-op (use the Playwright
                // reporter or the opt-in LLM path for those). Best-effort
                // enrichment isolated in its own try/catch — a derivation error
                // is recorded as an advisory warning and never fails the import.
                try {
                  const automationSteps = adaptTestSteps(
                    testCase.steps ?? [],
                    suiteFormat
                  );
                  const existingStepCount = await baseDb.steps.count({
                    where: {
                      testCaseId: repositoryCase.id,
                      isDeleted: false,
                    },
                  });

                  // Phase 4 (D-02): a case the deterministic path can't help —
                  // low-structure (no parsed automation steps) AND stepless — is
                  // eligible for opt-in background LLM derivation. Collect now;
                  // one job is enqueued after the suite loop.
                  if (
                    isLlmStepDerivationEligible(
                      automationSteps.length,
                      existingStepCount
                    )
                  ) {
                    llmEligibleCases.push({
                      testCaseId: repositoryCase.id,
                      name: testCase.name,
                      className: className ?? null,
                      failure: testCase.failure ?? null,
                      systemOut: extendedData?.systemOut ?? null,
                    });
                  }

                  let derivedRows;
                  if (overwriteSteps) {
                    // Destructive opt-in (Phase 2.1): re-derive and replace.
                    // Safeguard: a stepless import never clears existing steps.
                    const mapped = automationStepsToCaseSteps(automationSteps);
                    if (mapped.length > 0 && existingStepCount > 0) {
                      await baseDb.steps.updateMany({
                        where: {
                          testCaseId: repositoryCase.id,
                          isDeleted: false,
                        },
                        data: { isDeleted: true },
                      });
                    }
                    derivedRows = mapped;
                  } else {
                    // Default: never-overwrite guard (CORE-01).
                    derivedRows = deriveCaseStepsIfFresh(
                      automationSteps,
                      existingStepCount
                    );
                  }
                  if (derivedRows.length > 0) {
                    await baseDb.steps.createMany({
                      data: derivedRows.map((row) => ({
                        testCaseId: repositoryCase.id,
                        order: row.order,
                        step: tipTapDoc(row.step),
                        expectedResult: row.expectedResult
                          ? tipTapDoc(row.expectedResult)
                          : undefined,
                      })),
                    });
                  }
                } catch (stepErr) {
                  stepDerivationWarnings.push({
                    testName: testCase.name,
                    className: className ?? null,
                    error:
                      stepErr instanceof Error
                        ? stepErr.message
                        : String(stepErr),
                  });
                }

                // Note: Attachments from JUnit XML are tracked in attachmentMappings
                // and uploaded via CLI to the Attachments table (linked to junitTestResultId).
                // We no longer create JUnitAttachment records here to avoid showing
                // text paths on the test case page - actual files appear on the test result.
              } catch (error) {
                console.error(
                  "Error processing test case:",
                  error,
                  testCase.name
                );
                // Continue with next test case
              }

                caseOrder++;

                // Stop linking further matched cases for this test once the
                // cap-exceeded error is set by routeToIteration.
                if (iterationCapError !== null) {
                  break;
                }
              }

              // INT-02 T-06-01-03: break the case loop when the cap-exceeded
              // error was set. The outer suite loop also breaks below; the
              // post-loop block emits the 422 error event.
              if (iterationCapError !== null) {
                break;
              }
            }
          } catch (error) {
            console.error("Error processing test suite:", error);
            // Continue with next test suite
          }

          // INT-02 T-06-01-03: also break the suite loop on cap-exceeded.
          if (iterationCapError !== null) {
            break;
          }
        }

        // Defense-in-depth. The pre-flight `validateIterationCaps` above
        // refuses any import with a cap violator before the per-suite loop
        // begins, so this branch is effectively unreachable. Kept so any
        // future change that bypasses pre-flight (e.g. a concurrent
        // `junitIterationPropertyNames` change racing with the import)
        // still surfaces the cap as a 422 instead of a 500.
        if (iterationCapError !== null) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                error: `Iteration index ${iterationCapError.iterationIndex} exceeds the maximum supported value of ${iterationCapError.cap}. Reduce the iteration count or split the run.`,
                status: 422,
                code: "ITERATION_CAP_EXCEEDED",
                iterationIndex: iterationCapError.iterationIndex,
                cap: iterationCapError.cap,
                i18nKey: "api.testResults.import.iterationCapExceeded",
              })}\n\n`
            )
          );
          controller.close();
          return;
        }

        sendProgress(90, progressMessages.finalizing);

        // Audit the import
        const importedCount = caseOrder - 1;
        if (importedCount > 0) {
          await auditBulkCreate("JUnitTestResult", importedCount, projectId, {
            source: `${primaryFormat.toUpperCase()} Import`,
            testRunId,
            fileCount: files.length,
          });
        }

        // Phase 4 (D-03/D-06/LLM-01..03): enqueue ONE background LLM step-derivation
        // job per import for the collected low-structure stepless cases — but only
        // when an LLM provider is configured for the project (provider-config IS the
        // opt-in; resolve once, inert when null). Never inline (no chat() here) and
        // wrapped so a queue/LLM hiccup can never fail an already-successful import.
        if (llmEligibleCases.length > 0 && userId) {
          try {
            await enqueueDeriveCaseSteps({
              baseDb,
              projectId,
              testRunId,
              userId,
              cases: llmEligibleCases,
            });
          } catch (enqueueErr) {
            console.error(
              "Failed to enqueue derive-case-steps job (non-blocking):",
              enqueueErr
            );
          }
        }

        // Advisory duplicate warnings — never blocks import
        let duplicateWarnings: Array<{
          caseName: string;
          className: string | null;
          similarTo: Array<{ id: number; name: string; confidence: string }>;
        }> = [];
        try {
          const esClient = getElasticsearchClient();
          if (esClient) {
            const scanService = new DuplicateScanService(baseDb, esClient);
            const tenantId = getCurrentTenantId();

            // Collect unique case names from the import (limit 50)
            const caseNames = new Set<string>();
            const caseNameToClassName = new Map<string, string | null>();
            for (const suite of result.suites || []) {
              for (const tc of suite.cases || []) {
                if (caseNames.size >= 50) break;
                caseNames.add(tc.name);
                caseNameToClassName.set(tc.name, extractClassName(tc, suite));
              }
            }

            for (const name of caseNames) {
              const similar = await scanService.findSimilarCases(
                { name },
                projectId,
                tenantId
              );
              if (similar.length > 0) {
                const caseIds = similar
                  .slice(0, 3)
                  .map((s) => (s.caseAId === 0 ? s.caseBId : s.caseAId));
                const cases = await baseDb.repositoryCases.findMany({
                  where: { id: { in: caseIds } },
                  select: { id: true, name: true },
                });
                duplicateWarnings.push({
                  caseName: name,
                  className: caseNameToClassName.get(name) || null,
                  similarTo: similar.slice(0, 3).map((s) => {
                    const caseId = s.caseAId === 0 ? s.caseBId : s.caseAId;
                    const found = cases.find((c) => c.id === caseId);
                    return {
                      id: caseId,
                      name: found?.name || `Case #${caseId}`,
                      confidence: s.confidence,
                    };
                  }),
                });
              }
            }
          }
        } catch (e) {
          console.warn(
            "Duplicate check during test-results import failed (non-blocking):",
            e
          );
        }

        sendProgress(100, progressMessages.completed);

        // Include attachment mappings and advisory warnings in response for CLI
        const responseData: {
          complete: true;
          testRunId: number;
          attachmentMappings?: typeof attachmentMappings;
          duplicateWarnings?: typeof duplicateWarnings;
          caseIdWarnings?: typeof caseIdWarnings;
          stepDerivationWarnings?: typeof stepDerivationWarnings;
          notInRun?: typeof notInRun;
        } = { complete: true, testRunId };

        // Only include mappings if there are attachments to upload
        if (attachmentMappings.length > 0) {
          responseData.attachmentMappings = attachmentMappings;
        }
        if (duplicateWarnings.length > 0) {
          responseData.duplicateWarnings = duplicateWarnings;
        }
        if (caseIdWarnings.length > 0) {
          responseData.caseIdWarnings = caseIdWarnings;
        }
        if (stepDerivationWarnings.length > 0) {
          responseData.stepDerivationWarnings = stepDerivationWarnings;
        }
        if (notInRun.length > 0) {
          responseData.notInRun = notInRun;
        }

        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(responseData)}\n\n`)
        );
        controller.close();
      } catch (error: unknown) {
        console.error("Error importing test results:", error);
        const message =
          error instanceof Error
            ? error.message
            : "Failed to import test results";
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ error: message })}\n\n`)
        );
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
});

export const POST = withRequestRouting(handlePOST);
