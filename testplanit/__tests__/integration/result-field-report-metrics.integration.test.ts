import { afterAll, describe, expect, it } from "vitest";
import { createResultFieldMetricSource } from "~/utils/reportUtils";
import { resultFieldMetricId } from "~/utils/resultFieldMetrics";

/**
 * Live-DB proof of the report metrics made from number result fields: the
 * figures are computed from the JSON values as the database stores them
 * (numbers and numeric strings side by side), over the same results the
 * report's other metrics count.
 *
 * Opt-in like the other live-DB suites: RUN_DB_INTEGRATION=1 plus a
 * DATABASE_URL pointing at a scratch database. Every case runs inside a
 * transaction that is always rolled back.
 */
const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);

const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

describeIntegration("result field report metrics (live DB)", () => {
  const ROLLBACK_SENTINEL = "__RESULT_FIELD_METRICS_TEST_ROLLBACK__";

  const importDeps = async () => {
    const { baseDb } = await import("~/lib/db");
    return { baseDb };
  };

  afterAll(async () => {
    const { baseDb } = await importDeps();
    await baseDb.$disconnect?.();
  });

  async function withRollback<T>(
    baseDb: any,
    body: (tx: any) => Promise<T>,
    timeoutMs = 60_000
  ): Promise<T> {
    let captured: T | undefined;
    let captureErr: unknown;
    try {
      await baseDb.$transaction(
        async (tx: any) => {
          try {
            captured = await body(tx);
          } catch (err) {
            captureErr = err;
          }
          throw new Error(ROLLBACK_SENTINEL);
        },
        { timeout: timeoutMs }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes(ROLLBACK_SENTINEL)) throw err;
    }
    if (captureErr) throw captureErr;
    return captured as T;
  }

  /**
   * A project whose template records a Number field ("score") and a Text
   * field, with one run of two cases and these results:
   *
   * | case | status | score        | note                         |
   * | ---- | ------ | ------------ | ---------------------------- |
   * | A    | failed | 0.5 (number) | first attempt                |
   * | A    | passed | "0.9"        | retest, stored as a string   |
   * | B    | passed | "0.7"        |                              |
   * | B    | passed | "n/a"        | not a number: left out       |
   * | B    | passed | (none)       | no value: left out           |
   * | B    | passed | 0.1          | deleted result: left out     |
   */
  async function seedFixture(tx: any) {
    const creator = await tx.user.findFirst({ select: { id: true } });
    const state = await tx.workflows.findFirst({ select: { id: true } });
    const template = await tx.templates.findFirst({
      where: { isDeleted: false },
      select: { id: true },
    });
    const passed = await tx.status.findFirst({
      where: { isSuccess: true, isDeleted: false },
      select: { id: true },
    });
    const failed = await tx.status.findFirst({
      where: {
        isSuccess: false,
        isDeleted: false,
        systemName: { not: "untested" },
      },
      select: { id: true },
    });
    const numberType = await tx.caseFieldTypes.findFirst({
      where: { type: "Number" },
      select: { id: true },
    });
    const textType = await tx.caseFieldTypes.findFirst({
      where: { type: "Text String" },
      select: { id: true },
    });
    if (
      !creator ||
      !state ||
      !template ||
      !passed ||
      !failed ||
      !numberType ||
      !textType
    ) {
      throw new Error(
        "Test prerequisite: a user, a workflow, a template, a passing and a failing status, and the Number and Text String field types"
      );
    }

    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const project = await tx.projects.create({
      data: { name: `rf-metrics-${stamp}`, createdBy: creator.id },
      select: { id: true },
    });
    const otherProject = await tx.projects.create({
      data: { name: `rf-metrics-other-${stamp}`, createdBy: creator.id },
      select: { id: true },
    });
    const ownTemplate = await tx.templates.create({
      data: {
        templateName: `rf-metrics-${stamp}`,
        isEnabled: true,
        isDefault: false,
      },
      select: { id: true },
    });
    await tx.templateProjectAssignment.create({
      data: { templateId: ownTemplate.id, projectId: project.id },
    });
    const score = await tx.resultFields.create({
      data: {
        displayName: `Score ${stamp}`,
        systemName: `score_${stamp.replace(/-/g, "_")}`,
        typeId: numberType.id,
      },
      select: { id: true, displayName: true },
    });
    const comment = await tx.resultFields.create({
      data: {
        displayName: `Comment ${stamp}`,
        systemName: `comment_${stamp.replace(/-/g, "_")}`,
        typeId: textType.id,
      },
      select: { id: true },
    });
    await tx.templateResultAssignment.createMany({
      data: [
        { templateId: ownTemplate.id, resultFieldId: score.id, order: 0 },
        { templateId: ownTemplate.id, resultFieldId: comment.id, order: 1 },
      ],
    });

    const repo = await tx.repositories.create({
      data: { projectId: project.id },
      select: { id: true },
    });
    const folder = await tx.repositoryFolders.create({
      data: {
        name: `f-${stamp}`,
        repositoryId: repo.id,
        projectId: project.id,
        creatorId: creator.id,
      },
      select: { id: true },
    });
    const mkCase = async (n: string) =>
      (
        await tx.repositoryCases.create({
          data: {
            projectId: project.id,
            repositoryId: repo.id,
            folderId: folder.id,
            templateId: template.id,
            name: `Case ${n} ${stamp}`,
            stateId: state.id,
            creatorId: creator.id,
          },
          select: { id: true },
        })
      ).id;
    const caseA = await mkCase("A");
    const caseB = await mkCase("B");
    const testRun = await tx.testRuns.create({
      data: {
        name: `run-${stamp}`,
        projectId: project.id,
        stateId: state.id,
        createdById: creator.id,
        testRunType: "REGULAR",
      },
      select: { id: true },
    });
    const runCaseA = await tx.testRunCases.create({
      data: { testRunId: testRun.id, repositoryCaseId: caseA, order: 0 },
      select: { id: true },
    });
    const runCaseB = await tx.testRunCases.create({
      data: { testRunId: testRun.id, repositoryCaseId: caseB, order: 1 },
      select: { id: true },
    });

    let attempt = 0;
    const result = async (
      runCaseId: number,
      statusId: number,
      stored: unknown,
      extra: Record<string, unknown> = {}
    ) => {
      const created = await tx.testRunResults.create({
        data: {
          testRunId: testRun.id,
          testRunCaseId: runCaseId,
          statusId,
          executedById: creator.id,
          executedAt: new Date("2026-06-15T12:00:00.000Z"),
          attempt: ++attempt,
          testRunCaseVersion: 1,
          evidence: {},
          ...extra,
        },
        select: { id: true },
      });
      if (stored !== undefined) {
        await tx.resultFieldValues.create({
          data: {
            fieldId: score.id,
            testRunResultsId: created.id,
            value: stored,
          },
        });
      }
      return created.id;
    };

    await result(runCaseA.id, failed.id, 0.5);
    await result(runCaseA.id, passed.id, "0.9");
    await result(runCaseB.id, passed.id, "0.7");
    await result(runCaseB.id, passed.id, "n/a");
    await result(runCaseB.id, passed.id, undefined);
    await result(runCaseB.id, passed.id, 0.1, { isDeleted: true });

    return {
      projectId: project.id as number,
      otherProjectId: otherProject.id as number,
      testRunId: testRun.id as number,
      runCaseAId: runCaseA.id as number,
      runCaseBId: runCaseB.id as number,
      passedId: passed.id as number,
      failedId: failed.id as number,
      scoreId: score.id as number,
      scoreName: score.displayName as string,
      commentId: comment.id as number,
    };
  }

  const figures = async (
    tx: any,
    f: Awaited<ReturnType<typeof seedFixture>>,
    groupBy: string[],
    filters?: Record<string, unknown>
  ) => {
    const source = createResultFieldMetricSource(true);
    const ids = (["avg", "median", "p90", "min", "max", "count"] as const).map(
      (figure) => resultFieldMetricId(f.scoreId, figure)
    );
    const metrics = await source.resolve(tx, ids);
    const rows = new Map<string, Record<string, unknown>>();
    for (const id of ids) {
      for (const row of await metrics[id].aggregate(
        tx,
        f.projectId,
        groupBy,
        filters
      )) {
        const key = groupBy.map((field) => String(row[field])).join("|");
        const figure = id.split("_").pop() as string;
        rows.set(key, { ...(rows.get(key) ?? {}), [figure]: row[id] });
      }
    }
    return rows;
  };

  it("computes a run's figures from numbers and numeric strings alike", async () => {
    const { baseDb } = await importDeps();
    await withRollback(baseDb, async (tx) => {
      const f = await seedFixture(tx);
      const rows = await figures(tx, f, ["testRunId"]);

      // 0.5, 0.9 and 0.7: the text value, the result without a value and
      // the deleted result are not part of any figure.
      expect([...rows.keys()]).toEqual([String(f.testRunId)]);
      expect(rows.get(String(f.testRunId))).toEqual({
        avg: 0.7,
        median: 0.7,
        p90: 0.86,
        min: 0.5,
        max: 0.9,
        count: 3,
      });
    });
  });

  it("splits the figures by the grouped dimension", async () => {
    const { baseDb } = await importDeps();
    await withRollback(baseDb, async (tx) => {
      const f = await seedFixture(tx);

      const byStatus = await figures(tx, f, ["statusId"]);
      expect(byStatus.get(String(f.failedId))).toMatchObject({
        avg: 0.5,
        count: 1,
      });
      expect(byStatus.get(String(f.passedId))).toMatchObject({
        avg: 0.8,
        min: 0.7,
        max: 0.9,
        count: 2,
      });

      const byCase = await figures(tx, f, ["testRunCaseId"]);
      expect(byCase.get(String(f.runCaseAId))).toMatchObject({
        avg: 0.7,
        count: 2,
      });
      expect(byCase.get(String(f.runCaseBId))).toMatchObject({
        avg: 0.7,
        count: 1,
      });
    });
  });

  it("keeps to the date range", async () => {
    const { baseDb } = await importDeps();
    await withRollback(baseDb, async (tx) => {
      const f = await seedFixture(tx);

      const inRange = await figures(tx, f, ["testRunId"], {
        startDate: "2026-06-01T00:00:00.000Z",
        endDate: "2026-06-30T23:59:59.999Z",
      });
      expect(inRange.get(String(f.testRunId))).toMatchObject({ count: 3 });

      const outOfRange = await figures(tx, f, ["testRunId"], {
        startDate: "2026-07-01T00:00:00.000Z",
        endDate: "2026-07-31T23:59:59.999Z",
      });
      expect(outOfRange.size).toBe(0);
    });
  });

  it("offers the number fields of the project's templates, and no others", async () => {
    const { baseDb } = await importDeps();
    await withRollback(baseDb, async (tx) => {
      const f = await seedFixture(tx);

      const offered = await createResultFieldMetricSource(true).list(
        tx,
        f.projectId
      );
      const ours = offered.filter(
        (metric) => metric.resultField.id === f.scoreId
      );
      expect(ours.map((metric) => metric.id)).toEqual(
        ["avg", "median", "p90", "min", "max", "count"].map(
          (figure) => `resultField_${f.scoreId}_${figure}`
        )
      );
      expect(ours[0].label).toBe(`Avg. ${f.scoreName}`);
      expect(ours[0].nullWhenAbsent).toBe(true);
      expect(ours[5].nullWhenAbsent).toBe(false);
      // The text field is not a number field.
      expect(
        offered.some((metric) => metric.resultField.id === f.commentId)
      ).toBe(false);

      // A project the template is not assigned to is not offered the field.
      const elsewhere = await createResultFieldMetricSource(true).list(
        tx,
        f.otherProjectId
      );
      expect(
        elsewhere.some((metric) => metric.resultField.id === f.scoreId)
      ).toBe(false);

      // A cross-project report is offered every live number field.
      const everywhere = await createResultFieldMetricSource(false).list(
        tx,
        undefined
      );
      expect(
        everywhere.some((metric) => metric.resultField.id === f.scoreId)
      ).toBe(true);
    });
  });

  it("stops offering a disabled field but still resolves it for a saved report", async () => {
    const { baseDb } = await importDeps();
    await withRollback(baseDb, async (tx) => {
      const f = await seedFixture(tx);
      await tx.resultFields.update({
        where: { id: f.scoreId },
        data: { isEnabled: false },
      });

      const offered = await createResultFieldMetricSource(true).list(
        tx,
        f.projectId
      );
      expect(
        offered.some((metric) => metric.resultField.id === f.scoreId)
      ).toBe(false);

      const rows = await figures(tx, f, ["testRunId"]);
      expect(rows.get(String(f.testRunId))).toMatchObject({ count: 3 });
    });
  });

  it("resolves no metric for a text field or an unknown field", async () => {
    const { baseDb } = await importDeps();
    await withRollback(baseDb, async (tx) => {
      const f = await seedFixture(tx);
      const resolved = await createResultFieldMetricSource(true).resolve(tx, [
        resultFieldMetricId(f.commentId, "avg"),
        "resultField_2147483000_avg",
        "avgElapsedTime",
      ]);
      expect(resolved).toEqual({});
    });
  });
});
