/**
 * Alert rule evaluation (#651).
 *
 * The worker hands this service a committed subject (a result, an automated
 * result, a run, or "the daily pass") and it decides which rules fire. It
 * follows the budget-alert service shape: a pure-ish service that reads
 * state, decides, records what fired and hands off to the notification
 * pipeline. BullMQ-unaware so it can be tested with a mocked client.
 *
 * Status semantics come from the Status row's flags, never its name:
 * passed = isSuccess, failed = isFailure, finished = isCompleted. Automated
 * results fall back to the reporter's verdict only when no status is mapped
 * (`COALESCE(s.flag, jr.type = ...)`), the same rule latestTestResults uses.
 *
 * Writes go through the raw client on purpose: AlertEvent is locked at
 * the policy layer and `lastFiredAt` is deny-updated, so the enhanced client
 * could not write them.
 */

import {
  AlertEvaluateOn,
  AlertMetric,
  AlertResultSource,
  AlertScopeType,
  AlertSubjectType,
} from "~/zenstack/models";
import { NotificationService } from "~/lib/services/notificationService";
import { resolveAlertRecipients } from "~/lib/services/alertRecipients";
import {
  caseEventAlertMetrics,
  executionEventAlertMetrics,
  llmUsageAlertMetrics,
  metricUsesField,
  runEventAlertMetrics,
  scheduledAlertMetrics,
  sessionEventAlertMetrics,
  type AlertSchedule,
} from "~/lib/alerts/catalogue";
import {
  getBillingPeriodKey,
  getBillingPeriodStart,
  getSpendBaseline,
} from "~/lib/utils/billingPeriod";
import type { QueueStat } from "~/lib/alerts/queueStats";
import {
  cooldownElapsed,
  evaluateConsecutiveFailures,
  evaluateCountAbove,
  evaluateDurationDeviation,
  evaluateFailureCount,
  evaluateFailureRate,
  evaluateFlakiness,
  evaluateIssueCount,
  evaluateMilestoneBehind,
  evaluateMilestoneOverdue,
  evaluateNotProgressing,
  evaluatePassRate,
  evaluateRecovery,
  evaluateRegression,
  evaluateSessionOverrun,
  evaluateShareBelow,
  evaluateUntestedShare,
  type ResultSample,
  type RunCounts,
} from "~/lib/alerts/metrics";
import { webhookEvents } from "~/lib/webhooks/events";
import { getMilestoneCaseCompletion } from "~/lib/services/effectiveCaseStatus";
import { getRequirementCoverage } from "~/lib/services/requirementCoverage";
import { DEFECT_SCOPE_WHERE } from "~/lib/services/issueRoleScope";
import { subjectPath } from "~/lib/alerts/subjectPath";
import { getAppUrl } from "~/lib/appUrl";
import { UNTESTED_STATUS_SYSTEM_NAME } from "~/utils/untestedStatus";

export const ALERT_WEBHOOK_EVENT = "alert.triggered";

/** Upper bound on history read per case; no rule window exceeds it. */
const MAX_HISTORY = 200;
/** Completed runs looked at to find MAX_HISTORY timed ones. */
const MAX_DURATION_CANDIDATES = 1000;

export interface AlertRuleRow {
  id: number;
  /** Null for a system alert (AI budget), which belongs to no project. */
  projectId: number | null;
  name: string;
  metric: AlertMetric;
  scopeType: AlertScopeType;
  scopeId: number | null;
  scopeText: string | null;
  thresholdValue: number;
  secondaryValue: number | null;
  direction: "ABOVE" | "BELOW" | "EITHER";
  baselineType: "MEAN" | "MEDIAN";
  baselineWindow: number;
  minSamples: number;
  resultSource: AlertResultSource;
  evaluateOn: AlertEvaluateOn;
  coverageBasis: "LINKED" | "PASSING";
  cooldownMinutes: number;
  emitWebhook: boolean;
}

export interface FiredAlert {
  ruleId: number;
  subjectType: AlertSubjectType;
  subjectId: number;
  eventId: number;
  notified: number;
}

interface CaseSubject {
  caseId: number;
  caseName: string;
  folderId: number;
  projectId: number;
  projectName: string;
  testRunId: number;
  current: ResultSample;
  /** Ordering key of the triggering result; history is strictly older. */
  executedAt: Date;
  source: "MANUAL" | "AUTOMATED";
  /** Primary key of the triggering row, excluded from its own history. */
  sourceRowId: number;
}

interface RunSubject {
  runId: number;
  runName: string;
  projectId: number;
  projectName: string;
  testRunType: string;
  isCompleted: boolean;
  elapsed: number | null;
}

interface MilestoneSubject {
  milestoneId: number;
  milestoneName: string;
  projectId: number;
  projectName: string;
  dueAt: Date;
}

export interface AlertEvaluationOptions {
  now?: () => Date;
  /** Queue counts for the queue alerts; defaults to reading BullMQ. */
  queueStats?: (
    tenantId: string | undefined,
    now: Date
  ) => Promise<QueueStat[]>;
}

/** Keys of the installation-wide subjects (`AlertEvent.subjectRef`). */
export const SYSTEM_SUBJECT_REFS = {
  audit: "audit",
  lockouts: "lockouts",
  automatedResults: "automated-results",
} as const;

/** A provider's own throttling, as the adapters report it. */
const RATE_LIMIT_ERROR_PATTERN = "(rate.?limit|429|too many requests|quota)";

export class AlertEvaluationService {
  private readonly now: () => Date;
  private readonly queueStats: (
    tenantId: string | undefined,
    now: Date
  ) => Promise<QueueStat[]>;

  constructor(
    private db: any,
    options: AlertEvaluationOptions = {}
  ) {
    this.now = options.now ?? (() => new Date());
    this.queueStats =
      options.queueStats ??
      (async (tenantId, now) => {
        const { readQueueStats } = await import("~/lib/alerts/queueStats");
        return readQueueStats(tenantId, now);
      });
  }

  // ---------------------------------------------------------------------
  // Entry points
  // ---------------------------------------------------------------------

  /** A manual result (TestRunResults row) was recorded. */
  async evaluateResult(
    resultId: number,
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const rows: any[] = await this.db.$queryRaw`
      SELECT r.id, r.elapsed, r."executedAt", r."testRunId",
             trc."repositoryCaseId" AS "caseId", rc.name AS "caseName",
             rc."folderId", tr."projectId", p.name AS "projectName",
             s."isSuccess", s."isFailure"
      FROM "TestRunResults" r
      JOIN "TestRunCases" trc ON trc.id = r."testRunCaseId"
      JOIN "RepositoryCases" rc ON rc.id = trc."repositoryCaseId"
      JOIN "TestRuns" tr ON tr.id = r."testRunId"
      JOIN "Projects" p ON p.id = tr."projectId"
      JOIN "Status" s ON s.id = r."statusId"
      WHERE r.id = ${resultId} AND r."isDeleted" = false
    `;
    const row = rows[0];
    if (!row) return [];
    return this.evaluateCaseSubject(
      {
        caseId: Number(row.caseId),
        caseName: row.caseName,
        folderId: Number(row.folderId),
        projectId: Number(row.projectId),
        projectName: row.projectName,
        testRunId: Number(row.testRunId),
        current: {
          elapsed: row.elapsed == null ? null : Number(row.elapsed),
          isSuccess: Boolean(row.isSuccess),
          isFailure: Boolean(row.isFailure),
        },
        executedAt: new Date(row.executedAt),
        source: "MANUAL",
        sourceRowId: Number(row.id),
      },
      tenantId
    );
  }

  /** An automated result (JUnitTestResult row) was recorded. */
  async evaluateJUnitResult(
    junitResultId: number,
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const rows: any[] = await this.db.$queryRaw`
      SELECT jr.id, jr.time AS elapsed,
             COALESCE(jr."executedAt", jr."createdAt") AS "executedAt",
             tr.id AS "testRunId", jr."repositoryCaseId" AS "caseId",
             rc.name AS "caseName", rc."folderId", tr."projectId",
             p.name AS "projectName",
             COALESCE(s."isSuccess", jr.type = 'PASSED') AS "isSuccess",
             COALESCE(s."isFailure", jr.type IN ('FAILURE', 'ERROR')) AS "isFailure"
      FROM "JUnitTestResult" jr
      JOIN "JUnitTestSuite" ts ON ts.id = jr."testSuiteId"
      JOIN "TestRuns" tr ON tr.id = ts."testRunId"
      JOIN "Projects" p ON p.id = tr."projectId"
      JOIN "RepositoryCases" rc ON rc.id = jr."repositoryCaseId"
      LEFT JOIN "Status" s ON s.id = jr."statusId"
      WHERE jr.id = ${junitResultId}
    `;
    const row = rows[0];
    if (!row) return [];
    return this.evaluateCaseSubject(
      {
        caseId: Number(row.caseId),
        caseName: row.caseName,
        folderId: Number(row.folderId),
        projectId: Number(row.projectId),
        projectName: row.projectName,
        testRunId: Number(row.testRunId),
        current: {
          elapsed: row.elapsed == null ? null : Number(row.elapsed),
          isSuccess: Boolean(row.isSuccess),
          isFailure: Boolean(row.isFailure),
        },
        executedAt: new Date(row.executedAt),
        source: "AUTOMATED",
        sourceRowId: Number(row.id),
      },
      tenantId
    );
  }

  /** Results arrived on a run, or the run was completed. */
  async evaluateRun(
    runId: number,
    trigger: "result" | "completion",
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const run = await this.db.testRuns.findUnique({
      where: { id: runId },
      select: {
        id: true,
        name: true,
        projectId: true,
        testRunType: true,
        isCompleted: true,
        isDeleted: true,
        elapsed: true,
        project: { select: { name: true } },
      },
    });
    if (!run || run.isDeleted) return [];

    const rules = (await this.loadRules(run.projectId, runEventAlertMetrics()))
      // A completion-time rule waits for the run to finish; an as-results-arrive
      // rule evaluates on every trigger. Metrics without the choice (run
      // duration) only make sense once the run is done.
      .filter(
        (rule) =>
          trigger === "completion" ||
          (metricUsesField(rule.metric, "evaluateOn") &&
            rule.evaluateOn === AlertEvaluateOn.AS_RESULTS_ARRIVE)
      );
    if (rules.length === 0) return [];

    const subject: RunSubject = {
      runId: run.id,
      runName: run.name,
      projectId: run.projectId,
      projectName: run.project?.name ?? "",
      testRunType: run.testRunType,
      isCompleted: run.isCompleted,
      elapsed: run.elapsed == null ? null : Number(run.elapsed),
    };

    const matching: AlertRuleRow[] = [];
    for (const rule of rules) {
      if (await this.runMatchesScope(rule, subject)) matching.push(rule);
    }
    if (matching.length === 0) return [];

    let counts: RunCounts | null = null;
    let issues: number | null = null;
    let newSignatures: number | null = null;
    let durationLoaded = false;
    const fired: FiredAlert[] = [];
    for (const rule of matching) {
      let outcome: {
        observed: number;
        baseline?: number | null;
        details: Record<string, unknown>;
      } | null = null;
      if (rule.metric === AlertMetric.RUN_DURATION_DEVIATION) {
        if (!durationLoaded) {
          subject.elapsed = await this.loadRunDuration(subject.runId);
          durationLoaded = true;
        }
        const previous = await this.loadPreviousRunDurations(rule, subject);
        const verdict = evaluateDurationDeviation({
          current: subject.elapsed,
          previous,
          window: rule.baselineWindow,
          minSamples: rule.minSamples,
          baselineType: rule.baselineType,
          thresholdPercent: rule.thresholdValue,
          direction: rule.direction,
        });
        if (verdict.fired) {
          outcome = {
            observed: verdict.deviationPercent,
            baseline: verdict.baseline,
            details: {
              elapsed: subject.elapsed,
              baselineSeconds: verdict.baseline,
              baselineType: rule.baselineType,
              sampleCount: verdict.sampleCount,
            },
          };
        }
      } else if (rule.metric === AlertMetric.RUN_ISSUES_OPENED) {
        issues ??= await this.loadRunIssueCount(subject.runId);
        const verdict = evaluateIssueCount({
          issues,
          count: rule.thresholdValue,
        });
        if (verdict.fired) {
          outcome = { observed: verdict.issues, details: { issues } };
        }
      } else if (rule.metric === AlertMetric.NEW_FAILURE_SIGNATURES) {
        newSignatures ??= await this.loadRunNewSignatureCount(subject);
        if (newSignatures > Math.max(0, rule.thresholdValue)) {
          outcome = { observed: newSignatures, details: { newSignatures } };
        }
      } else {
        counts ??= await this.loadRunCounts(subject);
        outcome = this.evaluateRunRule(rule, counts);
      }
      if (!outcome) continue;
      const event = await this.fire({
        rule,
        subjectType: AlertSubjectType.RUN,
        subjectId: subject.runId,
        subjectName: subject.runName,
        projectId: subject.projectId,
        projectName: subject.projectName,
        observedValue: outcome.observed,
        baselineValue: outcome.baseline ?? null,
        thresholdValue: rule.thresholdValue,
        details: { ...outcome.details, trigger, testRunId: subject.runId },
        testRunId: subject.runId,
        tenantId,
      });
      if (event) fired.push(event);
    }
    return fired;
  }

  /** An automated execution reached a terminal failure, dispatch failure or timeout. */
  async evaluateExecution(
    executionId: number,
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const execution = await this.db.testRunExecution.findUnique({
      where: { id: executionId },
      select: {
        id: true,
        status: true,
        error: true,
        testRunId: true,
        projectId: true,
        target: { select: { name: true } },
        testRun: {
          select: {
            id: true,
            name: true,
            testRunType: true,
            isCompleted: true,
            isDeleted: true,
            elapsed: true,
            project: { select: { name: true } },
          },
        },
      },
    });
    if (!execution || !execution.testRun || execution.testRun.isDeleted) {
      return [];
    }
    if (
      execution.status !== "FAILED" &&
      execution.status !== "DISPATCH_FAILED" &&
      execution.status !== "TIMED_OUT"
    ) {
      return [];
    }
    const rules = await this.loadRules(
      execution.projectId,
      executionEventAlertMetrics()
    );
    if (rules.length === 0) return [];

    const run = execution.testRun;
    const subject: RunSubject = {
      runId: run.id,
      runName: run.name,
      projectId: execution.projectId,
      projectName: run.project?.name ?? "",
      testRunType: run.testRunType,
      isCompleted: run.isCompleted,
      elapsed: run.elapsed == null ? null : Number(run.elapsed),
    };
    const fired: FiredAlert[] = [];
    for (const rule of rules) {
      if (!(await this.runMatchesScope(rule, subject))) continue;
      const event = await this.fire({
        rule,
        subjectType: AlertSubjectType.RUN,
        subjectId: subject.runId,
        subjectName: subject.runName,
        projectId: subject.projectId,
        projectName: subject.projectName,
        observedValue: 1,
        baselineValue: null,
        thresholdValue: 0,
        details: {
          executionId: execution.id,
          status: execution.status,
          error: execution.error ?? null,
          targetName: execution.target?.name ?? null,
          testRunId: subject.runId,
        },
        testRunId: subject.runId,
        tenantId,
      });
      if (event) fired.push(event);
    }
    return fired;
  }

  /** A session was completed. */
  async evaluateSession(
    sessionId: number,
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const session = await this.db.sessions.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        name: true,
        projectId: true,
        elapsed: true,
        estimate: true,
        isDeleted: true,
        project: { select: { name: true } },
      },
    });
    if (!session || session.isDeleted) return [];
    const rules = await this.loadRules(
      session.projectId,
      sessionEventAlertMetrics()
    );
    if (rules.length === 0) return [];

    const fired: FiredAlert[] = [];
    for (const rule of rules) {
      if (rule.scopeType === AlertScopeType.TAG) {
        if (rule.scopeId == null) continue;
        const rows: any[] = await this.db.$queryRaw`
          SELECT 1 FROM "_SessionsToTags" WHERE "A" = ${session.id} AND "B" = ${rule.scopeId} LIMIT 1
        `;
        if (rows.length === 0) continue;
      } else if (rule.scopeType !== AlertScopeType.PROJECT) {
        continue;
      }
      const verdict = evaluateSessionOverrun({
        elapsed: session.elapsed == null ? null : Number(session.elapsed),
        estimate: session.estimate == null ? null : Number(session.estimate),
        thresholdPercent: rule.thresholdValue,
      });
      if (!verdict.fired) continue;
      const event = await this.fire({
        rule,
        subjectType: AlertSubjectType.SESSION,
        subjectId: session.id,
        subjectName: session.name,
        projectId: session.projectId,
        projectName: session.project?.name ?? "",
        observedValue: verdict.overrunPercent,
        baselineValue: Number(session.estimate),
        thresholdValue: rule.thresholdValue,
        details: {
          elapsed: Number(session.elapsed),
          estimate: Number(session.estimate),
          overrunPercent: verdict.overrunPercent,
        },
        tenantId,
      });
      if (event) fired.push(event);
    }
    return fired;
  }

  /**
   * The scheduled pass, every project at once: milestone metrics daily,
   * stalled runs and webhook failure rates hourly, project-wide health daily.
   */
  async evaluateScheduled(
    tenantId?: string,
    schedule: AlertSchedule = "daily"
  ): Promise<FiredAlert[]> {
    const rules = await this.loadRules(
      undefined,
      scheduledAlertMetrics(schedule)
    );
    if (rules.length === 0) return [];

    const byProject = new Map<number, AlertRuleRow[]>();
    const systemRules: AlertRuleRow[] = [];
    for (const rule of rules) {
      if (rule.projectId == null) {
        systemRules.push(rule);
        continue;
      }
      const list = byProject.get(rule.projectId) ?? [];
      list.push(rule);
      byProject.set(rule.projectId, list);
    }

    const fired: FiredAlert[] = [];
    if (systemRules.length > 0) {
      fired.push(...(await this.evaluateSystemRules(systemRules, tenantId)));
    }
    for (const [projectId, projectRules] of byProject) {
      const milestoneRules = projectRules.filter(
        (r) =>
          r.metric === AlertMetric.MILESTONE_BEHIND ||
          r.metric === AlertMetric.MILESTONE_OVERDUE
      );
      const runRules = projectRules.filter(
        (r) =>
          r.metric === AlertMetric.RUN_NOT_PROGRESSING ||
          r.metric === AlertMetric.RUN_UNTESTED_SHARE
      );
      const projectRulesOnly = projectRules.filter(
        (r) =>
          r.metric === AlertMetric.REQUIREMENT_COVERAGE_BELOW ||
          r.metric === AlertMetric.STALE_CASES ||
          r.metric === AlertMetric.AUTOMATION_SHARE_BELOW
      );
      const webhookRules = projectRules.filter(
        (r) => r.metric === AlertMetric.WEBHOOK_FAILURE_RATE
      );
      if (runRules.length > 0) {
        fired.push(...(await this.evaluateScheduledRuns(runRules, tenantId)));
      }
      if (projectRulesOnly.length > 0) {
        fired.push(
          ...(await this.evaluateProjectRules(
            projectId,
            projectRulesOnly,
            tenantId
          ))
        );
      }
      if (webhookRules.length > 0) {
        fired.push(
          ...(await this.evaluateWebhookRules(
            projectId,
            webhookRules,
            tenantId
          ))
        );
      }
      if (milestoneRules.length === 0) continue;
      const milestones: any[] = await this.db.milestones.findMany({
        where: {
          projectId,
          isCompleted: false,
          isDeleted: false,
          completedAt: { not: null },
        },
        select: {
          id: true,
          name: true,
          completedAt: true,
          project: { select: { name: true } },
        },
      });
      for (const milestone of milestones) {
        const subject: MilestoneSubject = {
          milestoneId: milestone.id,
          milestoneName: milestone.name,
          projectId,
          projectName: milestone.project?.name ?? "",
          dueAt: new Date(milestone.completedAt),
        };
        let completion: { completed: number; total: number } | null = null;
        for (const rule of milestoneRules) {
          if (
            rule.scopeType === AlertScopeType.MILESTONE &&
            rule.scopeId !== subject.milestoneId
          ) {
            continue;
          }
          let outcome: {
            observed: number;
            details: Record<string, unknown>;
          } | null = null;
          if (rule.metric === AlertMetric.MILESTONE_OVERDUE) {
            const verdict = evaluateMilestoneOverdue({
              dueAt: subject.dueAt,
              now: this.now(),
            });
            if (verdict.fired) {
              outcome = {
                observed: verdict.daysOverdue,
                details: { daysOverdue: verdict.daysOverdue },
              };
            }
          } else if (rule.metric === AlertMetric.MILESTONE_BEHIND) {
            completion ??= await this.loadMilestoneCompletion(
              subject.milestoneId
            );
            const verdict = evaluateMilestoneBehind({
              completed: completion.completed,
              total: completion.total,
              dueAt: subject.dueAt,
              now: this.now(),
              thresholdPercent: rule.thresholdValue,
              daysRemaining: rule.secondaryValue ?? 0,
            });
            if (verdict.fired) {
              outcome = {
                observed: verdict.completionPercent,
                details: {
                  completionPercent: verdict.completionPercent,
                  daysRemaining: verdict.daysRemaining,
                  completed: completion.completed,
                  total: completion.total,
                },
              };
            }
          }
          if (!outcome) continue;
          const event = await this.fire({
            rule,
            subjectType: AlertSubjectType.MILESTONE,
            subjectId: subject.milestoneId,
            subjectName: subject.milestoneName,
            projectId: subject.projectId,
            projectName: subject.projectName,
            observedValue: outcome.observed,
            baselineValue: null,
            thresholdValue: rule.thresholdValue,
            details: { ...outcome.details, dueAt: subject.dueAt.toISOString() },
            tenantId,
          });
          if (event) fired.push(event);
        }
      }
    }
    return fired;
  }

  // ---------------------------------------------------------------------
  // Case metrics
  // ---------------------------------------------------------------------

  private async evaluateCaseSubject(
    subject: CaseSubject,
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const rules = (
      await this.loadRules(subject.projectId, caseEventAlertMetrics())
    ).filter((rule) => sourceAccepts(rule.resultSource, subject.source));
    if (rules.length === 0) return [];

    const matching: AlertRuleRow[] = [];
    let folderDescendants: Map<number, Set<number>> | null = null;
    for (const rule of rules) {
      switch (rule.scopeType) {
        case AlertScopeType.PROJECT:
          matching.push(rule);
          break;
        case AlertScopeType.CASE:
          if (rule.scopeId === subject.caseId) matching.push(rule);
          break;
        case AlertScopeType.FOLDER: {
          if (rule.scopeId == null) break;
          folderDescendants ??= new Map();
          let set = folderDescendants.get(rule.scopeId);
          if (!set) {
            set = await this.loadFolderSubtree(rule.scopeId);
            folderDescendants.set(rule.scopeId, set);
          }
          if (set.has(subject.folderId)) matching.push(rule);
          break;
        }
        case AlertScopeType.TAG: {
          if (rule.scopeId == null) break;
          const tagged = await this.db.repositoryCaseTag.count({
            where: { caseId: subject.caseId, tagId: rule.scopeId },
          });
          if (tagged > 0) matching.push(rule);
          break;
        }
        default:
          break;
      }
    }
    if (matching.length === 0) return [];

    // One history read serves every matching rule; a rule that accepts only
    // one source filters it down.
    const history = await this.loadCaseHistory(subject);
    const fired: FiredAlert[] = [];
    for (const rule of matching) {
      const previous =
        rule.resultSource === AlertResultSource.BOTH
          ? history
          : history.filter((h) => h.source === rule.resultSource);
      const outcome = this.evaluateCaseRule(rule, subject.current, previous);
      if (!outcome) continue;
      const event = await this.fire({
        rule,
        subjectType: AlertSubjectType.CASE,
        subjectId: subject.caseId,
        subjectName: subject.caseName,
        projectId: subject.projectId,
        projectName: subject.projectName,
        observedValue: outcome.observed,
        baselineValue: outcome.baseline,
        thresholdValue: rule.thresholdValue,
        details: {
          ...outcome.details,
          source: subject.source,
          testRunId: subject.testRunId,
          resultId: subject.sourceRowId,
        },
        testRunId: subject.testRunId,
        tenantId,
      });
      if (event) fired.push(event);
    }
    return fired;
  }

  private evaluateCaseRule(
    rule: AlertRuleRow,
    current: ResultSample,
    previous: readonly ResultSample[]
  ): {
    observed: number;
    baseline: number | null;
    details: Record<string, unknown>;
  } | null {
    switch (rule.metric) {
      case AlertMetric.RESULT_DURATION_DEVIATION: {
        const verdict = evaluateDurationDeviation({
          current: current.elapsed,
          previous,
          window: rule.baselineWindow,
          minSamples: rule.minSamples,
          baselineType: rule.baselineType,
          thresholdPercent: rule.thresholdValue,
          direction: rule.direction,
        });
        if (!verdict.fired) return null;
        return {
          observed: verdict.deviationPercent,
          baseline: verdict.baseline,
          details: {
            elapsed: current.elapsed,
            baselineSeconds: verdict.baseline,
            baselineType: rule.baselineType,
            sampleCount: verdict.sampleCount,
          },
        };
      }
      case AlertMetric.CASE_REGRESSED: {
        const verdict = evaluateRegression({
          current,
          previous,
          window: rule.baselineWindow,
          minSamples: Math.min(rule.minSamples, rule.baselineWindow),
        });
        if (!verdict.fired) return null;
        return {
          observed: verdict.passedBefore,
          baseline: null,
          details: { passedBefore: verdict.passedBefore },
        };
      }
      case AlertMetric.CASE_RECOVERED: {
        const verdict = evaluateRecovery({
          current,
          previous,
          window: rule.baselineWindow,
          minSamples: Math.min(rule.minSamples, rule.baselineWindow),
        });
        if (!verdict.fired) return null;
        return {
          observed: verdict.failedBefore,
          baseline: null,
          details: { failedBefore: verdict.failedBefore },
        };
      }
      case AlertMetric.CONSECUTIVE_FAILURES: {
        const verdict = evaluateConsecutiveFailures({
          current,
          previous,
          count: rule.thresholdValue,
        });
        if (!verdict.fired) return null;
        return {
          observed: verdict.streak,
          baseline: null,
          details: { streak: verdict.streak },
        };
      }
      case AlertMetric.CASE_FLAKY: {
        const verdict = evaluateFlakiness({
          current,
          previous,
          window: rule.baselineWindow,
          minSamples: Math.min(rule.minSamples, rule.baselineWindow),
          flipThreshold: rule.thresholdValue,
        });
        if (!verdict.fired) return null;
        return {
          observed: verdict.flips,
          baseline: null,
          details: { flips: verdict.flips, sampleCount: verdict.sampleCount },
        };
      }
      default:
        return null;
    }
  }

  /**
   * The case's earlier results across both tables, newest first, excluding
   * the triggering row. Untested rows (no verdict, no duration) fall out in
   * the metrics; deleted rows and deleted runs never make it in.
   */
  private async loadCaseHistory(
    subject: CaseSubject
  ): Promise<Array<ResultSample & { source: "MANUAL" | "AUTOMATED" }>> {
    const manualExclude =
      subject.source === "MANUAL" ? subject.sourceRowId : -1;
    const junitExclude =
      subject.source === "AUTOMATED" ? subject.sourceRowId : -1;
    const rows: any[] = await this.db.$queryRaw`
      SELECT * FROM (
        SELECT r."executedAt" AS "at", r.elapsed::double precision AS elapsed,
               s."isSuccess", s."isFailure", 'MANUAL'::text AS source
        FROM "TestRunResults" r
        JOIN "TestRunCases" trc ON trc.id = r."testRunCaseId"
        JOIN "TestRuns" tr ON tr.id = r."testRunId"
        JOIN "Status" s ON s.id = r."statusId"
        WHERE trc."repositoryCaseId" = ${subject.caseId}
          AND r."isDeleted" = false
          AND tr."isDeleted" = false
          AND r.id <> ${manualExclude}
          AND r."executedAt" <= ${subject.executedAt}
        UNION ALL
        SELECT COALESCE(jr."executedAt", jr."createdAt") AS "at",
               jr.time::double precision AS elapsed,
               COALESCE(s."isSuccess", jr.type = 'PASSED') AS "isSuccess",
               COALESCE(s."isFailure", jr.type IN ('FAILURE', 'ERROR')) AS "isFailure",
               'AUTOMATED'::text AS source
        FROM "JUnitTestResult" jr
        JOIN "JUnitTestSuite" ts ON ts.id = jr."testSuiteId"
        JOIN "TestRuns" tr ON tr.id = ts."testRunId"
        LEFT JOIN "Status" s ON s.id = jr."statusId"
        WHERE jr."repositoryCaseId" = ${subject.caseId}
          AND tr."isDeleted" = false
          AND jr.id <> ${junitExclude}
          AND COALESCE(jr."executedAt", jr."createdAt") <= ${subject.executedAt}
      ) h
      ORDER BY h."at" DESC
      LIMIT ${MAX_HISTORY}
    `;
    return rows.map((r) => ({
      elapsed: r.elapsed == null ? null : Number(r.elapsed),
      isSuccess: Boolean(r.isSuccess),
      isFailure: Boolean(r.isFailure),
      source: r.source === "AUTOMATED" ? "AUTOMATED" : "MANUAL",
    }));
  }

  /** The folder and every live descendant, as a set of ids. */
  private async loadFolderSubtree(folderId: number): Promise<Set<number>> {
    const rows: any[] = await this.db.$queryRaw`
      WITH RECURSIVE tree AS (
        SELECT id FROM "RepositoryFolders" WHERE id = ${folderId}
        UNION ALL
        SELECT f.id FROM "RepositoryFolders" f
        JOIN tree ON f."parentId" = tree.id
        WHERE f."isDeleted" = false
      )
      SELECT id FROM tree
    `;
    return new Set(rows.map((r) => Number(r.id)));
  }

  // ---------------------------------------------------------------------
  // Run metrics
  // ---------------------------------------------------------------------

  private async runMatchesScope(
    rule: AlertRuleRow,
    run: RunSubject
  ): Promise<boolean> {
    switch (rule.scopeType) {
      case AlertScopeType.PROJECT:
        return true;
      case AlertScopeType.RUN_NAME: {
        const fragment = (rule.scopeText ?? "").trim().toLowerCase();
        return (
          fragment.length > 0 && run.runName.toLowerCase().includes(fragment)
        );
      }
      case AlertScopeType.TAG: {
        if (rule.scopeId == null) return false;
        const rows: any[] = await this.db.$queryRaw`
          SELECT 1 FROM "_TagsToTestRuns" WHERE "A" = ${rule.scopeId} AND "B" = ${run.runId} LIMIT 1
        `;
        return rows.length > 0;
      }
      default:
        return false;
    }
  }

  /**
   * Passed/failed counts for the run, one per live run case, read through
   * the EffectiveCaseStatus view so manual, hybrid and reporter-SDK runs
   * all resolve to the right source (issue #591). Failures of quarantined
   * cases do not count as failures.
   */
  private async loadRunCounts(run: RunSubject): Promise<RunCounts> {
    const rows: any[] = await this.db.$queryRaw`
      SELECT
        COUNT(*) FILTER (WHERE s."isSuccess")::int AS passed,
        COUNT(*) FILTER (WHERE s."isFailure" AND NOT e."isQuarantined")::int AS failed
      FROM "EffectiveCaseStatus" e
      LEFT JOIN "Status" s ON s.id = e."statusId"
      WHERE e."testRunId" = ${run.runId}
    `;
    return {
      passed: Number(rows?.[0]?.passed ?? 0),
      failed: Number(rows?.[0]?.failed ?? 0),
    };
  }

  /**
   * A run's total duration in seconds: the time of every result recorded in
   * it (a manual result with its step results, and an imported result), the
   * figure the run's summary shows. A duration stored on the run itself, which
   * an import from another tool writes, wins. Null when nothing in the run
   * was timed.
   */
  private async loadRunDuration(runId: number): Promise<number | null> {
    const rows: any[] = await this.db.$queryRaw`
      SELECT COALESCE(
               tr.elapsed::double precision,
               NULLIF(
                 COALESCE((
                   SELECT SUM(
                     COALESCE(trr.elapsed, 0) + COALESCE((
                       SELECT SUM(COALESCE(trsr.elapsed, 0))
                       FROM "TestRunStepResults" trsr
                       WHERE trsr."testRunResultId" = trr.id
                     ), 0)
                   )
                   FROM "TestRunResults" trr
                   JOIN "TestRunCases" trc ON trc.id = trr."testRunCaseId"
                   WHERE trc."testRunId" = tr.id
                     AND trc."isDeleted" = false
                     AND trr."isDeleted" = false
                 ), 0)::double precision
                 + COALESCE((
                   SELECT SUM(jr.time)
                   FROM "JUnitTestResult" jr
                   JOIN "JUnitTestSuite" js ON js.id = jr."testSuiteId"
                   WHERE js."testRunId" = tr.id
                 ), 0)::double precision,
                 0
               )
             ) AS "runDuration"
      FROM "TestRuns" tr
      WHERE tr.id = ${runId}
    `;
    const value = rows?.[0]?.runDuration;
    return value == null ? null : Number(value);
  }

  /**
   * Durations of the earlier completed runs the rule's scope groups together
   * (same tag, same name fragment, or every run), newest first, each worked
   * out as loadRunDuration does.
   */
  private async loadPreviousRunDurations(
    rule: AlertRuleRow,
    run: RunSubject
  ): Promise<ResultSample[]> {
    const fragment =
      rule.scopeType === AlertScopeType.RUN_NAME
        ? `%${(rule.scopeText ?? "").trim()}%`
        : null;
    const tagId = rule.scopeType === AlertScopeType.TAG ? rule.scopeId : null;
    // The newest completed runs in scope are timed first and the untimed ones
    // dropped after, so a project full of untimed manual runs costs one
    // bounded pass, not a sum over its whole history.
    const rows: any[] = await this.db.$queryRaw`
      SELECT d.elapsed
      FROM (
        SELECT tr.id, tr."completedAt",
               COALESCE(
                 tr.elapsed::double precision,
                 NULLIF(
                   COALESCE((
                     SELECT SUM(
                       COALESCE(trr.elapsed, 0) + COALESCE((
                         SELECT SUM(COALESCE(trsr.elapsed, 0))
                         FROM "TestRunStepResults" trsr
                         WHERE trsr."testRunResultId" = trr.id
                       ), 0)
                     )
                     FROM "TestRunResults" trr
                     JOIN "TestRunCases" trc ON trc.id = trr."testRunCaseId"
                     WHERE trc."testRunId" = tr.id
                       AND trc."isDeleted" = false
                       AND trr."isDeleted" = false
                   ), 0)::double precision
                   + COALESCE((
                     SELECT SUM(jr.time)
                     FROM "JUnitTestResult" jr
                     JOIN "JUnitTestSuite" js ON js.id = jr."testSuiteId"
                     WHERE js."testRunId" = tr.id
                   ), 0)::double precision,
                   0
                 )
               ) AS elapsed
        FROM (
          SELECT c.id, c.elapsed, c."completedAt"
          FROM "TestRuns" c
          WHERE c."projectId" = ${run.projectId}
            AND c.id <> ${run.runId}
            AND c."isCompleted" = true
            AND c."isDeleted" = false
            AND (${fragment == null} OR c.name ILIKE ${fragment ?? ""})
            AND (${tagId == null} OR EXISTS (
              SELECT 1 FROM "_TagsToTestRuns" x WHERE x."A" = ${tagId ?? -1} AND x."B" = c.id))
          ORDER BY c."completedAt" DESC NULLS LAST, c.id DESC
          LIMIT ${MAX_DURATION_CANDIDATES}
        ) tr
      ) d
      WHERE d.elapsed IS NOT NULL
      ORDER BY d."completedAt" DESC NULLS LAST, d.id DESC
      LIMIT ${MAX_HISTORY}
    `;
    return rows.map((r) => ({
      elapsed: r.elapsed == null ? null : Number(r.elapsed),
      isSuccess: false,
      isFailure: false,
    }));
  }

  /**
   * Failure signatures whose first occurrence is in this run: the run
   * introduced a failure no other live run had seen before (failure triage).
   */
  private async loadRunNewSignatureCount(run: RunSubject): Promise<number> {
    const rows: any[] = await this.db.$queryRaw`
      WITH in_run AS (
        SELECT r."failureSignatureId" AS id,
               MIN(COALESCE(r."executedAt", r."createdAt")) AS first_here
        FROM "JUnitTestResult" r
        JOIN "JUnitTestSuite" s ON s.id = r."testSuiteId"
        WHERE s."testRunId" = ${run.runId}
          AND r."failureSignatureId" IS NOT NULL
        GROUP BY r."failureSignatureId"
      )
      SELECT COUNT(*)::int AS count
      FROM in_run
      WHERE NOT EXISTS (
        SELECT 1
        FROM "JUnitTestResult" o
        JOIN "JUnitTestSuite" os ON os.id = o."testSuiteId"
        JOIN "TestRuns" otr ON otr.id = os."testRunId"
          AND otr."isDeleted" = false
        WHERE o."failureSignatureId" = in_run.id
          AND os."testRunId" <> ${run.runId}
          AND COALESCE(o."executedAt", o."createdAt") < in_run.first_here
      )
    `;
    return Number(rows?.[0]?.count ?? 0);
  }

  /** Distinct live defects linked to any result in the run. */
  private async loadRunIssueCount(runId: number): Promise<number> {
    return this.db.issue.count({
      where: {
        ...DEFECT_SCOPE_WHERE,
        isDeleted: false,
        testRunResults: { some: { testRunId: runId, isDeleted: false } },
      },
    });
  }

  private evaluateRunRule(
    rule: AlertRuleRow,
    counts: RunCounts
  ): { observed: number; details: Record<string, unknown> } | null {
    switch (rule.metric) {
      case AlertMetric.RUN_PASS_RATE_BELOW: {
        const verdict = evaluatePassRate({
          counts,
          thresholdPercent: rule.thresholdValue,
          minSamples: rule.minSamples,
        });
        if (!verdict.fired) return null;
        return {
          observed: verdict.passRate,
          details: {
            passRate: verdict.passRate,
            passed: counts.passed,
            failed: counts.failed,
            sampleCount: verdict.sampleCount,
          },
        };
      }
      case AlertMetric.RUN_FAILURE_COUNT: {
        const verdict = evaluateFailureCount({
          counts,
          count: rule.thresholdValue,
        });
        if (!verdict.fired) return null;
        return {
          observed: verdict.failed,
          details: { failed: counts.failed, passed: counts.passed },
        };
      }
      default:
        return null;
    }
  }

  // ---------------------------------------------------------------------
  // Milestone metrics
  // ---------------------------------------------------------------------

  /**
   * Completion of a milestone, counted the way the milestone page counts it
   * (`getMilestoneCaseCompletion`): run cases with a finished status over
   * the run cases in its live runs.
   */
  private async loadMilestoneCompletion(
    milestoneId: number
  ): Promise<{ completed: number; total: number }> {
    const counts = await getMilestoneCaseCompletion([milestoneId], this.db);
    return counts.get(milestoneId) ?? { total: 0, completed: 0 };
  }

  // ---------------------------------------------------------------------
  // Scheduled run metrics
  // ---------------------------------------------------------------------

  /**
   * Open runs of a project with their last activity and, when linked to a
   * milestone, its due date and untested share. One statement per project.
   * A case is untested when it has no result or holds the Untested status.
   */
  private async evaluateScheduledRuns(
    rules: AlertRuleRow[],
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const projectId = rules[0].projectId;
    if (projectId == null) return [];
    const rows: any[] = await this.db.$queryRaw`
      SELECT tr.id, tr.name, tr."testRunType", tr.elapsed, p.name AS "projectName",
             m."completedAt" AS "milestoneDueAt", m."isCompleted" AS "milestoneCompleted",
             (SELECT MAX(e."executedAt") FROM "EffectiveCaseStatus" e
               WHERE e."testRunId" = tr.id) AS "lastActivityAt",
             (SELECT COUNT(*)::int FROM "EffectiveCaseStatus" e
               WHERE e."testRunId" = tr.id) AS total,
             (SELECT COUNT(*)::int FROM "EffectiveCaseStatus" e
               LEFT JOIN "Status" es ON es.id = e."statusId"
               WHERE e."testRunId" = tr.id
                 AND (e."hasResult" = false
                   OR es."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME})) AS untested
      FROM "TestRuns" tr
      JOIN "Projects" p ON p.id = tr."projectId"
      LEFT JOIN "Milestones" m ON m.id = tr."milestoneId" AND m."isDeleted" = false
      WHERE tr."projectId" = ${projectId}
        AND tr."isCompleted" = false
        AND tr."isDeleted" = false
    `;
    const fired: FiredAlert[] = [];
    const now = this.now();
    for (const row of rows) {
      const subject: RunSubject = {
        runId: Number(row.id),
        runName: row.name,
        projectId,
        projectName: row.projectName ?? "",
        testRunType: row.testRunType,
        isCompleted: false,
        elapsed: row.elapsed == null ? null : Number(row.elapsed),
      };
      for (const rule of rules) {
        if (!(await this.runMatchesScope(rule, subject))) continue;
        let outcome: {
          observed: number;
          details: Record<string, unknown>;
        } | null = null;
        if (rule.metric === AlertMetric.RUN_NOT_PROGRESSING) {
          const verdict = evaluateNotProgressing({
            lastActivityAt: row.lastActivityAt
              ? new Date(row.lastActivityAt)
              : null,
            now,
            hours: rule.thresholdValue,
          });
          if (verdict.fired) {
            outcome = {
              observed: verdict.idleHours,
              details: {
                idleHours: verdict.idleHours,
                lastActivityAt: new Date(row.lastActivityAt).toISOString(),
              },
            };
          }
        } else if (rule.metric === AlertMetric.RUN_UNTESTED_SHARE) {
          if (!row.milestoneDueAt || row.milestoneCompleted) continue;
          const verdict = evaluateUntestedShare({
            untested: Number(row.untested ?? 0),
            total: Number(row.total ?? 0),
            dueAt: new Date(row.milestoneDueAt),
            now,
            thresholdPercent: rule.thresholdValue,
            daysRemaining: rule.secondaryValue ?? 0,
          });
          if (verdict.fired) {
            outcome = {
              observed: verdict.untestedPercent,
              details: {
                untestedPercent: verdict.untestedPercent,
                untested: Number(row.untested ?? 0),
                total: Number(row.total ?? 0),
                daysRemaining: verdict.daysRemaining,
                dueAt: new Date(row.milestoneDueAt).toISOString(),
              },
            };
          }
        }
        if (!outcome) continue;
        const event = await this.fire({
          rule,
          subjectType: AlertSubjectType.RUN,
          subjectId: subject.runId,
          subjectName: subject.runName,
          projectId,
          projectName: subject.projectName,
          observedValue: outcome.observed,
          baselineValue: null,
          thresholdValue: rule.thresholdValue,
          details: { ...outcome.details, testRunId: subject.runId },
          testRunId: subject.runId,
          tenantId,
        });
        if (event) fired.push(event);
      }
    }
    return fired;
  }

  // ---------------------------------------------------------------------
  // Project-wide metrics
  // ---------------------------------------------------------------------

  private async evaluateProjectRules(
    projectId: number,
    rules: AlertRuleRow[],
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const project = await this.db.projects.findUnique({
      where: { id: projectId },
      select: { id: true, name: true, isDeleted: true },
    });
    if (!project || project.isDeleted) return [];
    const fired: FiredAlert[] = [];
    let coverage: Map<
      number,
      { linkedCaseCount: number; status: string }
    > | null = null;
    for (const rule of rules) {
      let outcome: {
        observed: number;
        details: Record<string, unknown>;
      } | null = null;
      if (rule.metric === AlertMetric.REQUIREMENT_COVERAGE_BELOW) {
        coverage ??= await getRequirementCoverage(
          projectId,
          { accessibleProjectIds: null },
          undefined,
          this.db
        );
        const total = coverage.size;
        let covered = 0;
        for (const breakdown of coverage.values()) {
          if (
            rule.coverageBasis === "PASSING"
              ? breakdown.status === "PASSED"
              : breakdown.linkedCaseCount > 0
          ) {
            covered += 1;
          }
        }
        const verdict = evaluateShareBelow({
          part: covered,
          total,
          thresholdPercent: rule.thresholdValue,
        });
        if (verdict.fired) {
          outcome = {
            observed: verdict.percent,
            details: {
              coveragePercent: verdict.percent,
              covered,
              total,
              basis: rule.coverageBasis,
            },
          };
        }
      } else if (rule.metric === AlertMetric.STALE_CASES) {
        const days = Math.max(0, rule.secondaryValue ?? 0);
        const stale = await this.countStaleCases(projectId, rule, days);
        const verdict = evaluateCountAbove({
          observed: stale,
          count: rule.thresholdValue,
        });
        if (verdict.fired) {
          outcome = { observed: stale, details: { stale, days } };
        }
      } else if (rule.metric === AlertMetric.AUTOMATION_SHARE_BELOW) {
        const { automated, total } = await this.countAutomationShare(
          projectId,
          rule
        );
        const verdict = evaluateShareBelow({
          part: automated,
          total,
          thresholdPercent: rule.thresholdValue,
        });
        if (verdict.fired) {
          outcome = {
            observed: verdict.percent,
            details: { automatedPercent: verdict.percent, automated, total },
          };
        }
      }
      if (!outcome) continue;
      const event = await this.fire({
        rule,
        subjectType: AlertSubjectType.PROJECT,
        subjectId: projectId,
        subjectName: project.name,
        projectId,
        projectName: project.name,
        observedValue: outcome.observed,
        baselineValue: null,
        thresholdValue: rule.thresholdValue,
        details: outcome.details,
        tenantId,
      });
      if (event) fired.push(event);
    }
    return fired;
  }

  /** The rule's case-set scope as query inputs; nulls mean the whole project. */
  private async caseSetFilter(
    rule: AlertRuleRow
  ): Promise<{ folderIds: number[] | null; tagId: number | null }> {
    if (rule.scopeType === AlertScopeType.FOLDER && rule.scopeId != null) {
      return {
        folderIds: [...(await this.loadFolderSubtree(rule.scopeId))],
        tagId: null,
      };
    }
    if (rule.scopeType === AlertScopeType.TAG && rule.scopeId != null) {
      return { folderIds: null, tagId: rule.scopeId };
    }
    return { folderIds: null, tagId: null };
  }

  /**
   * Live cases in scope, older than `days`, with no result (manual or
   * automated) newer than `days`. A result recorded as Untested is not one.
   */
  private async countStaleCases(
    projectId: number,
    rule: AlertRuleRow,
    days: number
  ): Promise<number> {
    const { folderIds, tagId } = await this.caseSetFilter(rule);
    const since = new Date(this.now().getTime() - days * 24 * 60 * 60 * 1000);
    const rows: any[] = await this.db.$queryRaw`
      SELECT COUNT(*)::int AS stale
      FROM "RepositoryCases" rc
      WHERE rc."projectId" = ${projectId}
        AND rc."isDeleted" = false
        AND rc."createdAt" < ${since}
        AND (${folderIds == null} OR rc."folderId" = ANY(${folderIds ?? []}::int[]))
        AND (${tagId == null} OR EXISTS (
          SELECT 1 FROM "RepositoryCaseTag" t
          WHERE t."caseId" = rc.id AND t."tagId" = ${tagId ?? -1}))
        AND NOT EXISTS (
          SELECT 1 FROM "TestRunResults" r
          JOIN "TestRunCases" trc ON trc.id = r."testRunCaseId"
          JOIN "TestRuns" tr ON tr.id = trc."testRunId"
            AND tr."isDeleted" = false
          JOIN "Status" rs ON rs.id = r."statusId"
            AND rs."systemName" <> ${UNTESTED_STATUS_SYSTEM_NAME}
          WHERE trc."repositoryCaseId" = rc.id
            AND r."isDeleted" = false
            AND r."executedAt" >= ${since})
        AND NOT EXISTS (
          SELECT 1 FROM "JUnitTestResult" jr
          JOIN "JUnitTestSuite" jts ON jts.id = jr."testSuiteId"
          JOIN "TestRuns" jtr ON jtr.id = jts."testRunId"
            AND jtr."isDeleted" = false
          LEFT JOIN "Status" js ON js.id = jr."statusId"
          WHERE jr."repositoryCaseId" = rc.id
            AND js."systemName" IS DISTINCT FROM ${UNTESTED_STATUS_SYSTEM_NAME}
            AND COALESCE(jr."executedAt", jr."createdAt") >= ${since})
    `;
    return Number(rows?.[0]?.stale ?? 0);
  }

  private async countAutomationShare(
    projectId: number,
    rule: AlertRuleRow
  ): Promise<{ automated: number; total: number }> {
    const { folderIds, tagId } = await this.caseSetFilter(rule);
    const rows: any[] = await this.db.$queryRaw`
      SELECT COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE rc.automated)::int AS automated
      FROM "RepositoryCases" rc
      WHERE rc."projectId" = ${projectId}
        AND rc."isDeleted" = false
        AND (${folderIds == null} OR rc."folderId" = ANY(${folderIds ?? []}::int[]))
        AND (${tagId == null} OR EXISTS (
          SELECT 1 FROM "RepositoryCaseTag" t
          WHERE t."caseId" = rc.id AND t."tagId" = ${tagId ?? -1}))
    `;
    return {
      automated: Number(rows?.[0]?.automated ?? 0),
      total: Number(rows?.[0]?.total ?? 0),
    };
  }

  // ---------------------------------------------------------------------
  // Webhook metrics
  // ---------------------------------------------------------------------

  /**
   * Failure rate over the last N outbound deliveries of each active webhook
   * in scope. A delivery failed when the dispatcher recorded an error.
   */
  private async evaluateWebhookRules(
    projectId: number,
    rules: AlertRuleRow[],
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const configs: any[] = await this.db.webhookConfig.findMany({
      where: {
        projectId,
        direction: "OUTBOUND",
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        project: { select: { name: true } },
      },
    });
    const fired: FiredAlert[] = [];
    for (const config of configs) {
      // Never the URL: for Slack or Teams it is the credential.
      const label = config.name || config.id;
      for (const rule of rules) {
        if (
          rule.scopeType === AlertScopeType.WEBHOOK &&
          rule.scopeText !== config.id
        ) {
          continue;
        }
        if (
          rule.scopeType !== AlertScopeType.WEBHOOK &&
          rule.scopeType !== AlertScopeType.PROJECT
        ) {
          continue;
        }
        const rows: any[] = await this.db.$queryRaw`
          SELECT COUNT(*)::int AS total,
                 COUNT(*) FILTER (WHERE d.error IS NOT NULL)::int AS failed
          FROM (
            SELECT d.error FROM "WebhookDelivery" d
            WHERE d."webhookConfigId" = ${config.id}
              AND d.direction = 'OUTBOUND'
            ORDER BY d."receivedAt" DESC
            LIMIT ${rule.baselineWindow}
          ) d
        `;
        const verdict = evaluateFailureRate({
          failed: Number(rows?.[0]?.failed ?? 0),
          total: Number(rows?.[0]?.total ?? 0),
          thresholdPercent: rule.thresholdValue,
          minSamples: rule.minSamples,
        });
        if (!verdict.fired) continue;
        const event = await this.fire({
          rule,
          subjectType: AlertSubjectType.WEBHOOK,
          subjectId: 0,
          subjectRef: config.id,
          subjectName: label,
          projectId,
          projectName: config.project?.name ?? "",
          observedValue: verdict.failureRate,
          baselineValue: null,
          thresholdValue: rule.thresholdValue,
          details: {
            failureRate: verdict.failureRate,
            failed: Number(rows?.[0]?.failed ?? 0),
            sampleCount: verdict.sampleCount,
            webhookConfigId: config.id,
          },
          tenantId,
        });
        if (event) fired.push(event);
      }
    }
    return fired;
  }

  // ---------------------------------------------------------------------
  // AI budget (system alerts)
  // ---------------------------------------------------------------------

  /**
   * An AI model integration recorded usage or a failure. The AI rules that
   * include the integration are evaluated against its period spend (budget),
   * its last requests (error rate) and its recent provider throttling.
   * The budget rule fires once per period: a firing after the period began
   * (or after the last budget-alert reset) keeps it quiet.
   */
  async evaluateLlmIntegration(
    llmIntegrationId: number,
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const rules = (
      await this.loadRules(undefined, llmUsageAlertMetrics())
    ).filter(
      (rule) =>
        rule.projectId == null &&
        (rule.scopeType === AlertScopeType.PROJECT ||
          (rule.scopeType === AlertScopeType.LLM_INTEGRATION &&
            rule.scopeId === llmIntegrationId))
    );
    if (rules.length === 0) return [];

    const integration = await this.db.llmIntegration.findUnique({
      where: { id: llmIntegrationId },
      select: { name: true, isDeleted: true },
    });
    if (!integration || integration.isDeleted) return [];

    const now = this.now();
    const fired: FiredAlert[] = [];
    const subject = {
      subjectType: AlertSubjectType.LLM_INTEGRATION,
      subjectId: llmIntegrationId,
      subjectName: integration.name as string,
      projectId: null,
      projectName: "",
      baselineValue: null,
      tenantId,
    };

    const budgetRules = rules.filter(
      (r) => r.metric === AlertMetric.LLM_BUDGET_USED
    );
    if (budgetRules.length > 0) {
      const config = await this.db.llmProviderConfig.findUnique({
        where: { llmIntegrationId },
        select: {
          monthlyBudget: true,
          billingPeriodStartDay: true,
          budgetAlertResetAt: true,
          spendResetAt: true,
        },
      });
      const budget = Number(config?.monthlyBudget ?? 0);
      if (config && budget > 0) {
        const periodStart = getBillingPeriodStart(
          config.billingPeriodStartDay ?? 1,
          now
        );
        // Spend counts from the period's start, or from the last reset of
        // the spend if that is later. A reset keeps the usage records.
        const spendFrom = getSpendBaseline(
          config.billingPeriodStartDay ?? 1,
          config.spendResetAt,
          now
        );
        const aggregate = await this.db.llmUsage.aggregate({
          where: { llmIntegrationId, createdAt: { gte: spendFrom } },
          _sum: { totalCost: true },
        });
        const spend = Number(aggregate?._sum?.totalCost ?? 0);
        const percent = (spend / budget) * 100;
        const resetAt = config.budgetAlertResetAt
          ? new Date(config.budgetAlertResetAt)
          : null;
        const notBefore =
          resetAt && resetAt > periodStart ? resetAt : periodStart;
        for (const rule of budgetRules) {
          if (percent < rule.thresholdValue) continue;
          const event = await this.fire({
            ...subject,
            rule,
            observedValue: Number(percent.toFixed(2)),
            thresholdValue: rule.thresholdValue,
            details: {
              percent: Number(percent.toFixed(2)),
              spend: Number(spend.toFixed(2)),
              budget: Number(budget.toFixed(2)),
              periodKey: getBillingPeriodKey(periodStart),
            },
            notBefore,
          });
          if (event) fired.push(event);
        }
      }
    }

    for (const rule of rules.filter(
      (r) => r.metric === AlertMetric.LLM_ERROR_RATE
    )) {
      const recent: Array<{ success: boolean }> =
        await this.db.llmUsage.findMany({
          where: { llmIntegrationId },
          orderBy: { createdAt: "desc" },
          take: Math.max(1, rule.baselineWindow),
          select: { success: true },
        });
      const failed = recent.filter((r) => !r.success).length;
      const verdict = evaluateFailureRate({
        failed,
        total: recent.length,
        thresholdPercent: rule.thresholdValue,
        minSamples: rule.minSamples,
      });
      if (!verdict.fired) continue;
      const event = await this.fire({
        ...subject,
        rule,
        observedValue: verdict.failureRate,
        thresholdValue: rule.thresholdValue,
        details: {
          failureRate: verdict.failureRate,
          failed,
          sampleCount: verdict.sampleCount,
        },
      });
      if (event) fired.push(event);
    }

    for (const rule of rules.filter(
      (r) => r.metric === AlertMetric.LLM_RATE_LIMITED
    )) {
      const hours = Math.max(1, rule.secondaryValue ?? 24);
      const since = new Date(now.getTime() - hours * 3_600_000);
      const rows: any[] = await this.db.$queryRaw`
        SELECT COUNT(*)::int AS blocked
        FROM "LlmUsage" u
        WHERE u."llmIntegrationId" = ${llmIntegrationId}
          AND u.success = false
          AND u."createdAt" >= ${since}
          AND u.error ~* ${RATE_LIMIT_ERROR_PATTERN}
      `;
      const blocked = Number(rows?.[0]?.blocked ?? 0);
      if (blocked < rule.thresholdValue) continue;
      const event = await this.fire({
        ...subject,
        rule,
        observedValue: blocked,
        thresholdValue: rule.thresholdValue,
        details: { blocked, hours },
      });
      if (event) fired.push(event);
    }
    return fired;
  }

  // ---------------------------------------------------------------------
  // Installation health (system alerts, scheduled)
  // ---------------------------------------------------------------------

  /**
   * The scheduled system alerts: repository caches that keep failing,
   * integrations whose users need to re-authorize, queue failures and
   * backlog, the audit correlation backlog, account lockouts and a silent
   * automated-results feed. None has a project; each reads one
   * installation-wide signal.
   */
  private async evaluateSystemRules(
    rules: AlertRuleRow[],
    tenantId?: string
  ): Promise<FiredAlert[]> {
    const now = this.now();
    const fired: FiredAlert[] = [];
    const ofMetric = (metric: AlertMetric) =>
      rules.filter((r) => r.metric === metric);
    const system = {
      projectId: null,
      projectName: "",
      baselineValue: null,
      tenantId,
    };

    const cacheRules = ofMetric(AlertMetric.CODE_REPOSITORY_CACHE_FAILING);
    if (cacheRules.length > 0) {
      const configs: any[] = await this.db.projectCodeRepositoryConfig.findMany(
        {
          where: {
            cacheEnabled: true,
            cacheStatus: "error",
            repository: { isDeleted: false },
            project: { isDeleted: false },
          },
          select: {
            id: true,
            projectId: true,
            purpose: true,
            cacheLastFetchedAt: true,
            cacheError: true,
            updatedAt: true,
            repository: { select: { name: true } },
            project: { select: { name: true } },
          },
        }
      );
      for (const config of configs) {
        // The last good fetch (kept as the live cache) or, failing that, the
        // first failed one: how long the connection has been unhealthy.
        const since = new Date(config.cacheLastFetchedAt ?? config.updatedAt);
        const hours = (now.getTime() - since.getTime()) / 3_600_000;
        for (const rule of cacheRules) {
          if (
            rule.scopeType === AlertScopeType.CODE_REPOSITORY &&
            rule.scopeId !== config.id
          ) {
            continue;
          }
          if (hours < rule.thresholdValue) continue;
          const event = await this.fire({
            ...system,
            rule,
            subjectType: AlertSubjectType.CODE_REPOSITORY,
            subjectId: config.id,
            subjectName: `${config.repository?.name ?? config.id} · ${config.project?.name ?? ""}`,
            observedValue: Number(hours.toFixed(1)),
            thresholdValue: rule.thresholdValue,
            details: {
              hours: Number(hours.toFixed(1)),
              error: config.cacheError ?? "",
              projectId: config.projectId,
              projectName: config.project?.name ?? "",
              purpose: config.purpose,
              repositoryName: config.repository?.name ?? "",
            },
          });
          if (event) fired.push(event);
        }
      }
    }

    const reauthRules = ofMetric(AlertMetric.INTEGRATION_REAUTH_NEEDED);
    if (reauthRules.length > 0) {
      const rows: any[] = await this.db.$queryRaw`
        SELECT i.id, i.name, COUNT(a.id)::int AS users
        FROM "Integration" i
        JOIN "UserIntegrationAuth" a ON a."integrationId" = i.id
        WHERE i."isDeleted" = false
          AND a."isActive" = true
          AND a."needsReauthAt" IS NOT NULL
        GROUP BY i.id, i.name
      `;
      for (const row of rows) {
        const users = Number(row.users);
        for (const rule of reauthRules) {
          if (
            rule.scopeType === AlertScopeType.INTEGRATION &&
            rule.scopeId !== Number(row.id)
          ) {
            continue;
          }
          if (users < rule.thresholdValue) continue;
          const event = await this.fire({
            ...system,
            rule,
            subjectType: AlertSubjectType.INTEGRATION,
            subjectId: Number(row.id),
            subjectName: row.name,
            observedValue: users,
            thresholdValue: rule.thresholdValue,
            details: { users },
          });
          if (event) fired.push(event);
        }
      }
    }

    const failedRules = ofMetric(AlertMetric.QUEUE_FAILED_JOBS);
    const backlogRules = ofMetric(AlertMetric.QUEUE_BACKLOG);
    if (failedRules.length > 0 || backlogRules.length > 0) {
      const stats = await this.queueStats(tenantId, now);
      for (const stat of stats) {
        const inScope = (rule: AlertRuleRow) =>
          rule.scopeType !== AlertScopeType.QUEUE ||
          rule.scopeText === stat.name;
        for (const rule of failedRules.filter(inScope)) {
          if (stat.failed <= rule.thresholdValue) continue;
          const event = await this.fire({
            ...system,
            rule,
            subjectType: AlertSubjectType.QUEUE,
            subjectId: 0,
            subjectRef: stat.name,
            subjectName: stat.name,
            observedValue: stat.failed,
            thresholdValue: rule.thresholdValue,
            details: { failed: stat.failed, waiting: stat.waiting },
          });
          if (event) fired.push(event);
        }
        for (const rule of backlogRules.filter(inScope)) {
          const minutes = stat.oldestWaitingMinutes;
          if (minutes == null || minutes <= rule.thresholdValue) continue;
          const event = await this.fire({
            ...system,
            rule,
            subjectType: AlertSubjectType.QUEUE,
            subjectId: 0,
            subjectRef: stat.name,
            subjectName: stat.name,
            observedValue: Number(minutes.toFixed(1)),
            thresholdValue: rule.thresholdValue,
            details: {
              minutes: Number(minutes.toFixed(1)),
              waiting: stat.waiting,
            },
          });
          if (event) fired.push(event);
        }
      }
    }

    for (const rule of ofMetric(AlertMetric.AUDIT_BACKLOG)) {
      const rows: any[] = await this.db.$queryRaw`
        SELECT ts FROM "DataChangeLog"
        WHERE processed = false
        ORDER BY seq ASC
        LIMIT 1
      `;
      const oldest = rows?.[0]?.ts ? new Date(rows[0].ts) : null;
      if (!oldest) continue;
      const minutes = (now.getTime() - oldest.getTime()) / 60_000;
      if (minutes <= rule.thresholdValue) continue;
      const event = await this.fire({
        ...system,
        rule,
        subjectType: AlertSubjectType.SYSTEM,
        subjectId: 0,
        subjectRef: SYSTEM_SUBJECT_REFS.audit,
        subjectName: "Audit log",
        observedValue: Number(minutes.toFixed(1)),
        thresholdValue: rule.thresholdValue,
        details: { minutes: Number(minutes.toFixed(1)) },
      });
      if (event) fired.push(event);
    }

    for (const rule of ofMetric(AlertMetric.ACCOUNT_LOCKOUTS)) {
      const locked: number = await this.db.user.count({
        where: { lockedUntil: { gt: now }, isDeleted: false },
      });
      if (locked < rule.thresholdValue) continue;
      const event = await this.fire({
        ...system,
        rule,
        subjectType: AlertSubjectType.SYSTEM,
        subjectId: 0,
        subjectRef: SYSTEM_SUBJECT_REFS.lockouts,
        subjectName: "User accounts",
        observedValue: locked,
        thresholdValue: rule.thresholdValue,
        details: { locked },
      });
      if (event) fired.push(event);
    }

    for (const rule of ofMetric(AlertMetric.NO_AUTOMATED_RESULTS)) {
      const rows: any[] = await this.db.$queryRaw`
        SELECT MAX("createdAt") AS last FROM "JUnitTestResult"
      `;
      // An installation that never received automated results has nothing
      // to miss.
      const last = rows?.[0]?.last ? new Date(rows[0].last) : null;
      if (!last) continue;
      const hours = (now.getTime() - last.getTime()) / 3_600_000;
      if (hours < rule.thresholdValue) continue;
      const event = await this.fire({
        ...system,
        rule,
        subjectType: AlertSubjectType.SYSTEM,
        subjectId: 0,
        subjectRef: SYSTEM_SUBJECT_REFS.automatedResults,
        subjectName: "Automated results",
        observedValue: Number(hours.toFixed(1)),
        thresholdValue: rule.thresholdValue,
        details: {
          hours: Number(hours.toFixed(1)),
          lastAt: last.toISOString(),
        },
      });
      if (event) fired.push(event);
    }

    return fired;
  }

  // ---------------------------------------------------------------------
  // Shared
  // ---------------------------------------------------------------------

  private async loadRules(
    projectId: number | undefined,
    metrics: AlertMetric[]
  ): Promise<AlertRuleRow[]> {
    if (metrics.length === 0) return [];
    return this.db.alertRule.findMany({
      where: {
        ...(projectId != null ? { projectId } : {}),
        isEnabled: true,
        isDeleted: false,
        metric: { in: metrics },
        // A system alert has no project to be deleted with.
        OR: [{ projectId: null }, { project: { isDeleted: false } }],
      },
      select: {
        id: true,
        projectId: true,
        name: true,
        metric: true,
        scopeType: true,
        scopeId: true,
        scopeText: true,
        thresholdValue: true,
        secondaryValue: true,
        direction: true,
        baselineType: true,
        baselineWindow: true,
        minSamples: true,
        resultSource: true,
        evaluateOn: true,
        coverageBasis: true,
        cooldownMinutes: true,
        emitWebhook: true,
      },
      orderBy: { id: "asc" },
    });
  }

  /**
   * Records the firing and delivers it. Returns null when the subject is
   * still inside the rule's cooldown. Delivery failures are logged, never
   * thrown: the event row is the record of truth and a notification hiccup
   * must not fail the job (which would re-run and double-fire).
   */
  private async fire(params: {
    rule: AlertRuleRow;
    subjectType: AlertSubjectType;
    subjectId: number;
    /** String key for subjects without an integer id (webhook configs). */
    subjectRef?: string | null;
    subjectName: string;
    /** Null for a system alert. */
    projectId: number | null;
    projectName: string;
    observedValue: number;
    baselineValue: number | null;
    thresholdValue: number;
    details: Record<string, unknown>;
    testRunId?: number;
    /** A firing at or after this instant means the subject already fired this period. */
    notBefore?: Date;
    tenantId?: string;
  }): Promise<FiredAlert | null> {
    const { rule } = params;
    const now = this.now();

    const last = await this.db.alertEvent.findFirst({
      where: {
        ruleId: rule.id,
        subjectType: params.subjectType,
        subjectId: params.subjectId,
        ...(params.subjectRef ? { subjectRef: params.subjectRef } : {}),
      },
      orderBy: { firedAt: "desc" },
      select: { firedAt: true },
    });
    if (!cooldownElapsed(last?.firedAt ?? null, rule.cooldownMinutes, now)) {
      return null;
    }
    if (
      params.notBefore &&
      last?.firedAt &&
      new Date(last.firedAt).getTime() >= params.notBefore.getTime()
    ) {
      return null;
    }

    const event = await this.db.alertEvent.create({
      data: {
        ruleId: rule.id,
        projectId: params.projectId,
        subjectType: params.subjectType,
        subjectId: params.subjectId,
        subjectRef: params.subjectRef ?? null,
        subjectName: params.subjectName,
        observedValue: params.observedValue,
        baselineValue: params.baselineValue,
        thresholdValue: params.thresholdValue,
        details: params.details,
        firedAt: now,
      },
      select: { id: true },
    });
    await this.db.alertRule.update({
      where: { id: rule.id },
      data: { lastFiredAt: now },
    });

    let notified = 0;
    // Who was told, captured now: the audience can change after the fact.
    let recipientIds: string[] = [];
    try {
      const recipients = await resolveAlertRecipients(
        this.db,
        rule.id,
        params.projectId
      );
      await NotificationService.createAlertTriggeredNotification({
        targetUserIds: recipients,
        eventId: event.id,
        ruleId: rule.id,
        ruleName: rule.name,
        metric: rule.metric,
        projectId: params.projectId,
        projectName: params.projectName,
        subjectType: params.subjectType,
        subjectId: params.subjectId,
        subjectRef: params.subjectRef ?? null,
        subjectName: params.subjectName,
        observedValue: params.observedValue,
        baselineValue: params.baselineValue,
        thresholdValue: params.thresholdValue,
        testRunId: params.testRunId ?? null,
        details: params.details,
        tenantId: params.tenantId,
      });
      notified = recipients.length;
      recipientIds = recipients;
    } catch (error) {
      console.error(
        `[alerts] rule ${rule.id} fired for ${params.subjectType} ${params.subjectId} but notifying failed:`,
        error
      );
    }

    let webhookEmitted = false;
    // Outbound webhooks belong to projects; a system alert has none to reach.
    if (rule.emitWebhook && params.projectId != null) {
      const webhookProjectId = params.projectId;
      try {
        await this.db.$transaction(async (tx: any) => {
          await webhookEvents.emit(
            ALERT_WEBHOOK_EVENT,
            {
              eventId: event.id,
              ruleId: rule.id,
              ruleName: rule.name,
              metric: rule.metric,
              projectId: params.projectId,
              projectName: params.projectName,
              subjectType: params.subjectType,
              subjectId: params.subjectId,
              subjectRef: params.subjectRef ?? null,
              subjectName: params.subjectName,
              subjectUrl: subjectUrl(
                params.subjectType,
                params.projectId,
                params.subjectId,
                params.testRunId,
                params.subjectRef,
                params.details
              ),
              observedValue: params.observedValue,
              baselineValue: params.baselineValue,
              thresholdValue: params.thresholdValue,
              details: params.details,
              firedAt: now.toISOString(),
            },
            { projectId: webhookProjectId, tx, actorUserId: null }
          );
        });
        webhookEmitted = true;
      } catch (error) {
        console.error(
          `[alerts] rule ${rule.id}: webhook emit failed for event ${event.id}:`,
          error
        );
      }
    }

    await this.db.alertEvent.update({
      where: { id: event.id },
      data: { notifiedCount: notified, recipientIds, webhookEmitted },
    });

    console.info(
      `[alerts] rule ${rule.id} "${rule.name}" fired for ${params.subjectType} ${params.subjectId} (observed ${params.observedValue}, threshold ${params.thresholdValue}); notified ${notified}`
    );

    return {
      ruleId: rule.id,
      subjectType: params.subjectType,
      subjectId: params.subjectId,
      eventId: event.id,
      notified,
    };
  }
}

function sourceAccepts(
  ruleSource: AlertResultSource,
  resultSource: "MANUAL" | "AUTOMATED"
): boolean {
  return ruleSource === AlertResultSource.BOTH || ruleSource === resultSource;
}

function subjectUrl(
  subjectType: AlertSubjectType,
  projectId: number | null,
  subjectId: number,
  testRunId?: number | null,
  subjectRef?: string | null,
  details?: Record<string, unknown> | null
): string {
  const base = getAppUrl();
  return `${base}${subjectPath(subjectType, projectId, subjectId, testRunId, { subjectRef, details })}`;
}
