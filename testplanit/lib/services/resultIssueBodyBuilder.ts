// lib/services/resultIssueBodyBuilder.ts
//
// The title and description a new tracker issue starts with when it is
// reported from a recorded test run result: what the tester already wrote,
// the steps that failed with what was expected, and a link back. The
// description is a TipTap doc; each tracker adapter renders it in its own
// format when the issue is created.

import { getAppUrl } from "~/lib/appUrl";
import { baseDb as defaultDb } from "~/lib/db";
import { getServerTranslation } from "~/lib/server-translations";
import { buildIterationIssueBody } from "~/lib/services/iterationIssueBodyBuilder";
import { resultLinkPath, resultRef } from "~/utils/runCaseSelection";

/** Just the calls the builder makes, so tests can pass a small stand-in. */
export interface ResultIssueBodyDb {
  testRunResults: { findFirst: (args: any) => Promise<any> };
  testRunCaseIteration: {
    findFirst: (args: any) => Promise<any>;
    count: (args: any) => Promise<number>;
  };
}

export interface ResultIssueBodyInput {
  resultId: number;
  /** Whether the user reporting the issue may see sensitive parameter values. */
  viewerCanReadSensitive: boolean;
  /** The user's locale ("en_US", "es_ES"); the text is written in it. */
  locale?: string;
  client?: ResultIssueBodyDb;
}

/** The run's milestone in the tracker, for the form to start with. */
export interface ResultIssueTrackerMilestone {
  integrationId: number;
  externalId: string;
  kind: "RELEASE" | "ITERATION" | null;
  name: string;
}

export interface ResultIssueBody {
  title: string;
  /** A TipTap doc. */
  description: { type: "doc"; content: unknown[] };
  trackerMilestone: ResultIssueTrackerMilestone | null;
}

type Node = Record<string, unknown>;

function text(value: string, bold = false): Node {
  return bold
    ? { type: "text", text: value, marks: [{ type: "bold" }] }
    : { type: "text", text: value };
}

function paragraph(...content: Node[]): Node {
  return { type: "paragraph", content };
}

/** Whether a TipTap node holds anything a reader would see. */
function hasContent(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const {
    type,
    text: value,
    content,
  } = node as {
    type?: unknown;
    text?: unknown;
    content?: unknown;
  };
  if (type === "text") return typeof value === "string" && value.trim() !== "";
  if (type === "image" || type === "horizontalRule") return true;
  return Array.isArray(content) && content.some(hasContent);
}

/**
 * The block nodes of a stored rich-text value, or none when it is empty.
 * Stored values are a TipTap doc, sometimes serialized as a string.
 */
export function richTextBlocks(value: unknown): Node[] {
  let doc = value;
  if (typeof value === "string") {
    try {
      doc = JSON.parse(value);
    } catch {
      return value.trim() ? [paragraph(text(value))] : [];
    }
  }
  if (!doc || typeof doc !== "object") return [];
  const content = (doc as { content?: unknown }).content;
  if (!Array.isArray(content)) return [];
  const blocks = content.filter(
    (node): node is Node => !!node && typeof node === "object"
  );
  return blocks.some(hasContent) ? blocks : [];
}

/** The absolute link that opens the reported result in its run. */
function resultLink(input: {
  projectId: number;
  runId: number;
  repositoryCaseId: number;
  resultId: number;
}): string {
  const path = resultLinkPath({
    kind: "manual",
    projectId: input.projectId,
    runId: input.runId,
    caseId: input.repositoryCaseId,
    resultId: input.resultId,
  });
  // The link is read in the tracker, where a relative path leads nowhere.
  const origin =
    process.env.APP_URL || process.env.NEXTAUTH_URL
      ? getAppUrl().replace(/\/+$/, "")
      : "";
  return `${origin}${path}`;
}

export async function buildResultIssueBody(
  input: ResultIssueBodyInput
): Promise<ResultIssueBody> {
  const client = (input.client ?? defaultDb) as unknown as ResultIssueBodyDb;
  const locale = input.locale ?? "en_US";
  const t = (key: string, values?: Record<string, unknown>) =>
    getServerTranslation(locale, key, values);

  const result = await client.testRunResults.findFirst({
    where: { id: input.resultId, isDeleted: false },
    select: {
      id: true,
      notes: true,
      iterationId: true,
      status: { select: { name: true } },
      testRun: {
        select: {
          id: true,
          name: true,
          projectId: true,
          milestone: {
            select: {
              name: true,
              integrationId: true,
              externalId: true,
              externalKind: true,
              detachedAt: true,
              isCompleted: true,
              isDeleted: true,
            },
          },
        },
      },
      testRunCase: {
        select: { repositoryCase: { select: { id: true, name: true } } },
      },
      stepResults: {
        where: { isDeleted: false },
        select: {
          id: true,
          notes: true,
          stepStatus: { select: { name: true, isFailure: true } },
          step: {
            select: { step: true, expectedResult: true, order: true },
          },
          sharedStepItem: {
            select: { step: true, expectedResult: true, order: true },
          },
        },
      },
    },
  });
  if (!result) {
    throw new Error(`buildResultIssueBody: result ${input.resultId} not found`);
  }

  const caseName: string = result.testRunCase?.repositoryCase?.name ?? "";
  const statusName: string = result.status?.name ?? "";
  const runName: string = result.testRun?.name ?? "";
  const content: Node[] = [];

  content.push(
    paragraph(
      text(
        await t("runs.resultIssue.lead", {
          caseName,
          status: statusName,
          runName,
        })
      )
    )
  );

  // What the tester wrote about the result.
  const notes = richTextBlocks(result.notes);
  if (notes.length > 0) {
    content.push(
      paragraph(text(await t("common.actions.resultDetails"), true)),
      ...notes
    );
  }

  // The steps that failed, in the order they are run, numbered by their
  // place among all the steps recorded.
  type StepResult = {
    id: number;
    notes: unknown;
    stepStatus: { name: string; isFailure: boolean } | null;
    step: { step: unknown; expectedResult: unknown; order: number } | null;
    sharedStepItem: {
      step: unknown;
      expectedResult: unknown;
      order: number;
    } | null;
  };
  const stepResults = ([...(result.stepResults ?? [])] as StepResult[]).sort(
    (a, b) =>
      (a.step?.order ?? 0) - (b.step?.order ?? 0) ||
      (a.sharedStepItem?.order ?? 0) - (b.sharedStepItem?.order ?? 0) ||
      a.id - b.id
  );
  const [expectedLabel, notesLabel] = await Promise.all([
    t("common.fields.expectedResult"),
    t("common.fields.notes"),
  ]);
  for (const [index, stepResult] of stepResults.entries()) {
    if (!stepResult.stepStatus?.isFailure) continue;
    // A shared step's text lives on the shared item, not on the case's step.
    const source = stepResult.sharedStepItem ?? stepResult.step;
    content.push(
      paragraph(
        text(
          await t("repository.suggestions.step", { number: index + 1 }),
          true
        ),
        text(` (${stepResult.stepStatus.name})`)
      ),
      ...richTextBlocks(source?.step)
    );
    const expected = richTextBlocks(source?.expectedResult);
    if (expected.length > 0) {
      content.push(paragraph(text(expectedLabel, true)), ...expected);
    }
    const stepNotes = richTextBlocks(stepResult.notes);
    if (stepNotes.length > 0) {
      content.push(paragraph(text(notesLabel, true)), ...stepNotes);
    }
  }

  const repositoryCaseId: number = result.testRunCase?.repositoryCase?.id ?? 0;
  let title = await t("runs.resultIssue.title", {
    status: statusName,
    caseName,
  });
  let iterationPart: Node[] | null = null;
  if (result.iterationId) {
    // A parameterized iteration brings its own title, its parameter values
    // (sensitive ones masked for this user) and a link to the iteration.
    try {
      const iteration = await buildIterationIssueBody({
        iterationId: result.iterationId,
        viewerCanReadSensitive: input.viewerCanReadSensitive,
        locale,
        resultRef: resultRef("manual", input.resultId),
        client,
      });
      title = iteration.title;
      iterationPart = richTextBlocks(iteration.description);
    } catch {
      // The iteration is gone: the result is reported without it.
      iterationPart = null;
    }
  }
  if (iterationPart && iterationPart.length > 0) {
    content.push(...iterationPart);
  } else {
    content.push(
      paragraph({
        type: "text",
        text: await t("runs.resultIssue.linkLabel"),
        marks: [
          {
            type: "link",
            attrs: {
              href: resultLink({
                projectId: result.testRun?.projectId ?? 0,
                runId: result.testRun?.id ?? 0,
                repositoryCaseId,
                resultId: input.resultId,
              }),
            },
          },
        ],
      })
    );
  }

  const milestone = result.testRun?.milestone;
  const trackerMilestone: ResultIssueTrackerMilestone | null =
    milestone &&
    milestone.integrationId != null &&
    milestone.externalId &&
    !milestone.detachedAt &&
    !milestone.isCompleted &&
    !milestone.isDeleted
      ? {
          integrationId: milestone.integrationId,
          externalId: milestone.externalId,
          kind: milestone.externalKind ?? null,
          name: milestone.name,
        }
      : null;

  return {
    title,
    description: { type: "doc", content },
    trackerMilestone,
  };
}
