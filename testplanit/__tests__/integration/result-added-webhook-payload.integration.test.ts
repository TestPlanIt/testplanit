// What the `test_run.result_added` event carries about a result, on a real
// database: the issues linked to the result, to its steps and to its case,
// the notes entered with it, and a link to the run.
//
// The event is written by the ORM plugin when the result row appears, and a
// result's issue links and step results are written after that row. Only a
// live run shows that holding the event until the end of the transaction
// makes the payload complete; the mocked unit tests cannot.
//
// Run via (scratch DB only):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/result-added-webhook-payload.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { createRawDbClient } from "~/lib/rawDbClient";
import { createStepResults } from "~/lib/services/stepResultWrites";
import {
  emitHeldTestRunResultAdded,
  holdTestRunResultAdded,
} from "~/lib/webhooks/event-emitters/testRunEvents";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `raw-${Date.now().toString(36)}`;

const NOTES = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Login button does nothing." }],
    },
    {
      type: "paragraph",
      content: [{ type: "text", text: "Console shows a 500 from /session." }],
    },
  ],
};

describeIntegration("test_run.result_added payload (live DB)", () => {
  let adminUserId: string;
  let projectId: number;
  let integrationId: number;
  let repositoryId: number;
  let folderId: number;
  let caseId: number;
  let stepId: number;
  let runId: number;
  let runCaseId: number;
  let statusId: number;
  const issueIds: Record<string, number> = {};

  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (dbName !== "tpi_test" && !dbName.startsWith("tpi_")) {
      throw new Error(
        `refusing to run against database "${dbName}" — this suite hard-deletes fixtures and only runs against a tpi_* scratch DB (or tpi_test in CI)`
      );
    }

    const role = await db.roles.findFirst({
      where: { isDefault: true, isDeleted: false },
      select: { id: true },
    });
    const template = await db.templates.findFirst({
      where: { isDeleted: false },
      select: { id: true },
    });
    const caseState = await db.workflows.findFirst({
      where: { scope: "CASES", isDeleted: false, isEnabled: true },
      select: { id: true },
    });
    const runState = await db.workflows.findFirst({
      where: { scope: "RUNS", isDeleted: false, isEnabled: true },
      select: { id: true },
    });
    const status = await db.status.findFirst({
      where: { isDeleted: false, isFailure: true },
      select: { id: true },
    });
    if (!role || !template || !caseState || !runState || !status) {
      throw new Error(
        "Test prerequisite: a default role, a template, CASES and RUNS workflows and a failure status"
      );
    }
    statusId = status.id;

    const admin = await db.user.create({
      data: {
        email: `${STAMP}-admin@example.com`,
        name: `Result Event Admin ${STAMP}`,
        authMethod: "INTERNAL",
        access: "ADMIN",
        accessSource: "MANUAL",
        roleId: role.id,
        password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
      },
      select: { id: true },
    });
    adminUserId = admin.id;

    const integration = await db.integration.create({
      data: {
        name: `${STAMP}-jira`,
        provider: "JIRA",
        authType: "API_KEY",
        status: "ACTIVE",
        credentials: {},
        settings: {},
      },
      select: { id: true },
    });
    integrationId = integration.id;

    const project = await db.projects.create({
      data: { name: `${STAMP}-project`, createdBy: adminUserId },
      select: { id: true },
    });
    projectId = project.id;
    const repository = await db.repositories.create({
      data: { projectId },
      select: { id: true },
    });
    repositoryId = repository.id;
    const folder = await db.repositoryFolders.create({
      data: {
        name: `${STAMP}-folder`,
        repositoryId,
        projectId,
        creatorId: adminUserId,
      },
      select: { id: true },
    });
    folderId = folder.id;
    const testCase = await db.repositoryCases.create({
      data: {
        projectId,
        repositoryId,
        folderId,
        templateId: template.id,
        name: `${STAMP}-case`,
        stateId: caseState.id,
        creatorId: adminUserId,
      },
      select: { id: true },
    });
    caseId = testCase.id;
    const step = await db.steps.create({
      data: { testCaseId: caseId, order: 0 },
      select: { id: true },
    });
    stepId = step.id;
    const run = await db.testRuns.create({
      data: {
        projectId,
        name: `${STAMP}-run`,
        stateId: runState.id,
        createdById: adminUserId,
      },
      select: { id: true },
    });
    runId = run.id;
    const runCase = await db.testRunCases.create({
      data: { testRunId: runId, repositoryCaseId: caseId },
      select: { id: true },
    });
    runCaseId = runCase.id;

    for (const [name, extra] of [
      ["onCase", {}],
      ["requirement", { isRequirement: true }],
      ["onResult", {}],
      ["onStep", {}],
      ["onBoth", {}],
      ["deleted", { isDeleted: true }],
    ] as const) {
      const issue = await db.issue.create({
        data: {
          name: `${STAMP}-${name}`,
          title: `Title of ${name}`,
          createdById: adminUserId,
          projectId,
          integrationId,
          externalId: `${STAMP}-${name}-id`,
          externalKey: `${STAMP}-${name}`.toUpperCase(),
          externalUrl: `https://tracker.example.com/browse/${name}`,
          externalStatus: "Open",
          ...extra,
        },
        select: { id: true },
      });
      issueIds[name] = issue.id;
    }
    await db.repositoryCaseIssue.createMany({
      data: [issueIds.onCase, issueIds.requirement, issueIds.deleted].map(
        (issueId) => ({ caseId, issueId })
      ),
    });
  });

  afterAll(async () => {
    await db.$executeRaw`DELETE FROM "WebhookOutboxEvent" WHERE "projectId" = ${projectId}`;
    await db.testRunStepResults.deleteMany({
      where: { testRunResult: { testRunId: runId } },
    });
    await db.testRunResults.deleteMany({ where: { testRunId: runId } });
    await db.testRunCases.deleteMany({ where: { testRunId: runId } });
    await db.testRuns.deleteMany({ where: { id: runId } });
    await db.steps.deleteMany({ where: { testCaseId: caseId } });
    await db.repositoryCaseIssue.deleteMany({ where: { caseId } });
    await db.repositoryCases.deleteMany({ where: { id: caseId } });
    await db.issue.deleteMany({
      where: { id: { in: Object.values(issueIds) } },
    });
    await db.repositoryFolders.deleteMany({ where: { id: folderId } });
    await db.repositories.deleteMany({ where: { id: repositoryId } });
    await db.integration.delete({ where: { id: integrationId } });
    await db.projects.deleteMany({ where: { id: projectId } });
    await db.user.delete({ where: { id: adminUserId } });
    await db.$disconnect();
  });

  const eventsFor = async (resultId: number) => {
    const rows = await db.$queryRaw<
      Array<{ payload: Record<string, any> }>
    >`SELECT "payload" FROM "WebhookOutboxEvent"
        WHERE "projectId" = ${projectId}
          AND "eventName" = 'test_run.result_added'
          AND ("payload"->>'resultId')::int = ${resultId}`;
    return rows.map((row) => row.payload);
  };

  /** Records a result the way the submit route does: row, links, then steps. */
  const submit = (input: {
    notes?: unknown;
    issueIds?: number[];
    stepIssueIds?: number[];
  }) =>
    auditedTransaction(async (tx) => {
      holdTestRunResultAdded(tx);
      const created = await tx.testRunResults.create({
        data: {
          testRunId: runId,
          testRunCaseId: runCaseId,
          statusId,
          executedById: adminUserId,
          ...(input.notes === undefined ? {} : { notes: input.notes as never }),
          ...(input.issueIds?.length
            ? { issues: { connect: input.issueIds.map((id) => ({ id })) } }
            : {}),
        },
      });
      if (input.stepIssueIds?.length) {
        await createStepResults(tx, created.id, [
          { stepId, statusId, issueIds: input.stepIssueIds },
        ]);
      }
      await emitHeldTestRunResultAdded(tx);
      return created.id;
    });

  it("carries the result's issues, its steps' issues, the case's issues and the notes", async () => {
    const resultId = await submit({
      notes: NOTES,
      issueIds: [issueIds.onResult, issueIds.onBoth, issueIds.deleted],
      stepIssueIds: [issueIds.onStep, issueIds.onBoth],
    });

    const events = await eventsFor(resultId);
    expect(events).toHaveLength(1);
    const [payload] = events;

    expect(payload.isFailure).toBe(true);
    expect(payload.runUrl).toMatch(
      new RegExp(`/projects/runs/${projectId}/${runId}$`)
    );
    expect(payload.notes).toBe(
      "Login button does nothing.\nConsole shows a 500 from /session."
    );
    expect(payload.notesTruncated).toBe(false);

    // Linked to the result or to one of its steps; once each, and the one
    // deleted in TestPlanIt left out.
    expect(payload.resultIssues.map((issue: any) => issue.id)).toEqual(
      [issueIds.onResult, issueIds.onStep, issueIds.onBoth].sort(
        (a, b) => a - b
      )
    );
    expect(
      payload.resultIssues.find((issue: any) => issue.id === issueIds.onResult)
    ).toEqual({
      id: issueIds.onResult,
      name: `${STAMP}-onResult`,
      title: "Title of onResult",
      externalId: `${STAMP}-onResult-id`,
      externalKey: `${STAMP}-onResult`.toUpperCase(),
      externalUrl: "https://tracker.example.com/browse/onResult",
      externalStatus: "Open",
      issueTypeName: null,
      isRequirement: false,
      integration: {
        id: integrationId,
        name: `${STAMP}-jira`,
        provider: "JIRA",
      },
    });

    // Linked to the case, requirements included and marked.
    expect(
      payload.caseIssues.map((issue: any) => [issue.id, issue.isRequirement])
    ).toEqual(
      [
        [issueIds.onCase, false],
        [issueIds.requirement, true],
      ].sort((a, b) => (a[0] as number) - (b[0] as number))
    );
  });

  it("sends empty lists and no notes for a result that has none", async () => {
    await db.repositoryCaseIssue.deleteMany({ where: { caseId } });
    const resultId = await submit({});

    const [payload] = await eventsFor(resultId);
    expect(payload.notes).toBeNull();
    expect(payload.notesTruncated).toBe(false);
    expect(payload.resultIssues).toEqual([]);
    expect(payload.caseIssues).toEqual([]);
  });

  it("cuts long notes at the size one payload value may have", async () => {
    const resultId = await submit({
      notes: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "é".repeat(5000) }],
          },
        ],
      },
    });

    const [payload] = await eventsFor(resultId);
    expect(payload.notesTruncated).toBe(true);
    expect(Buffer.byteLength(payload.notes, "utf8")).toBeLessThanOrEqual(4096);
    expect(payload.notes).toMatch(/^é+$/);
  });
});
