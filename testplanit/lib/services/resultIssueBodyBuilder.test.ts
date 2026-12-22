import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The run-case lookup behind an iteration reads tables this fake client does
// not have; the snapshot's own flags are what these tests exercise.
vi.mock("~/lib/services/sensitiveColumns", async (original) => ({
  ...(await original<typeof import("~/lib/services/sensitiveColumns")>()),
  sensitiveNamesByRunCase: vi.fn(async () => new Map()),
}));

import {
  buildResultIssueBody,
  richTextBlocks,
  type ResultIssueBodyDb,
} from "./resultIssueBodyBuilder";

const doc = (...lines: string[]) => ({
  type: "doc",
  content: lines.map((line) => ({
    type: "paragraph",
    content: line ? [{ type: "text", text: line }] : [],
  })),
});

const step = (
  order: number,
  status: { name: string; isFailure: boolean },
  overrides: Record<string, unknown> = {}
) => ({
  id: 100 + order,
  notes: null,
  stepStatus: status,
  step: {
    step: doc(`Do thing ${order + 1}`),
    expectedResult: doc(`Thing ${order + 1} happens`),
    order,
  },
  sharedStepItem: null,
  ...overrides,
});

const PASSED = { name: "Passed", isFailure: false };
const FAILED = { name: "Failed", isFailure: true };

function makeResult(overrides: Record<string, unknown> = {}) {
  return {
    id: 501,
    notes: doc("The total is wrong after the discount."),
    iterationId: null,
    status: { name: "Failed" },
    testRun: { id: 42, name: "Release 4.2", projectId: 7, milestone: null },
    testRunCase: { repositoryCase: { id: 5191, name: "Checkout total" } },
    stepResults: [],
    ...overrides,
  };
}

function makeClient(
  result: unknown,
  iteration: unknown = null
): ResultIssueBodyDb & { findResult: ReturnType<typeof vi.fn> } {
  const findResult = vi.fn(async () => result);
  return {
    findResult,
    testRunResults: { findFirst: findResult },
    testRunCaseIteration: {
      findFirst: vi.fn(async () => iteration),
      count: vi.fn(async () => 3),
    },
  };
}

/** Every text in the doc, in order, one line per block. */
function lines(description: { content: unknown[] }): string[] {
  const textOf = (node: any): string =>
    node?.type === "text"
      ? node.text
      : (node?.content ?? [])
          .map(textOf)
          .join(node?.type === "tableRow" ? " | " : "");
  return description.content.flatMap((node: any) =>
    node.type === "table" ? node.content.map(textOf) : [textOf(node)]
  );
}

const build = (client: ResultIssueBodyDb, viewerCanReadSensitive = false) =>
  buildResultIssueBody({ resultId: 501, viewerCanReadSensitive, client });

describe("buildResultIssueBody", () => {
  const savedUrl = process.env.NEXTAUTH_URL;
  const savedAppUrl = process.env.APP_URL;
  beforeEach(() => {
    delete process.env.APP_URL;
    process.env.NEXTAUTH_URL = "https://tpi.example.com/";
  });
  afterEach(() => {
    process.env.NEXTAUTH_URL = savedUrl;
    process.env.APP_URL = savedAppUrl;
  });

  it("titles the issue with the status and the case, and leads with where it was recorded", async () => {
    const client = makeClient(makeResult());

    const body = await build(client);

    expect(body.title).toBe("Failed: Checkout total");
    expect(lines(body.description)[0]).toBe(
      "Checkout total was recorded as Failed in test run Release 4.2."
    );
    // A deleted result is not reported.
    expect(client.findResult.mock.calls[0][0].where).toEqual({
      id: 501,
      isDeleted: false,
    });
  });

  it("carries what the tester wrote under Result Details", async () => {
    const body = await build(makeClient(makeResult()));

    expect(lines(body.description).slice(1, 3)).toEqual([
      "Result Details",
      "The total is wrong after the discount.",
    ]);
  });

  it("lists only the steps that failed, numbered by their place, with what was expected and the step's notes", async () => {
    const body = await build(
      makeClient(
        makeResult({
          notes: null,
          // Stored out of order: the order comes from the steps themselves.
          stepResults: [
            step(2, FAILED, { notes: doc("Shows 90, not 80.") }),
            step(0, PASSED),
            step(1, { name: "Blocked", isFailure: true }, { notes: doc("") }),
          ],
        })
      )
    );

    expect(lines(body.description)).toEqual([
      "Checkout total was recorded as Failed in test run Release 4.2.",
      "Step 2 (Blocked)",
      "Do thing 2",
      "Expected Result",
      "Thing 2 happens",
      "Step 3 (Failed)",
      "Do thing 3",
      "Expected Result",
      "Thing 3 happens",
      "Notes",
      "Shows 90, not 80.",
      "View the result in TestPlanIt",
    ]);
  });

  it("takes a shared step's text from the shared step", async () => {
    const body = await build(
      makeClient(
        makeResult({
          notes: null,
          stepResults: [
            step(0, FAILED, {
              sharedStepItem: {
                step: doc("Sign in as a customer"),
                expectedResult: doc("The dashboard opens"),
                order: 0,
              },
            }),
          ],
        })
      )
    );

    const text = lines(body.description);
    expect(text).toContain("Sign in as a customer");
    expect(text).toContain("The dashboard opens");
    expect(text).not.toContain("Do thing 1");
  });

  it("is just the lead and the link when nothing was written and no step failed", async () => {
    const body = await build(
      makeClient(makeResult({ notes: doc(""), stepResults: [step(0, PASSED)] }))
    );

    expect(lines(body.description)).toEqual([
      "Checkout total was recorded as Failed in test run Release 4.2.",
      "View the result in TestPlanIt",
    ]);
  });

  it("links to the reported result in its run with an absolute address", async () => {
    const body = await build(makeClient(makeResult()));

    const last = body.description.content.at(-1) as any;
    expect(last.content[0].marks[0]).toEqual({
      type: "link",
      attrs: {
        href: "https://tpi.example.com/projects/runs/7/42?selectedCase=5191&showResult=manual-501",
      },
    });
  });

  it("reports an iteration's result with its parameter values, masking the sensitive ones", async () => {
    const iteration = {
      id: 999,
      rowIndex: 1,
      label: "Bad password",
      valuesJson: { username: "alice@example.com", password: "s3cret" },
      ciExtended: false,
      testRunCase: {
        id: 77,
        testRunId: 42,
        repositoryCase: { id: 5191, name: "Checkout total" },
        testRun: { id: 42, projectId: 7 },
        dataSetSnapshot: {
          parametersJson: [
            { name: "username", sensitive: false },
            { name: "password", sensitive: true },
          ],
        },
      },
    };
    const client = makeClient(makeResult({ iterationId: 999 }), iteration);

    const body = await build(client, false);

    expect(body.title).toBe("Iteration 2 of 3 issue: Checkout total");
    const text = lines(body.description);
    expect(text).toContain("The total is wrong after the discount.");
    expect(text).toContain("username | alice@example.com");
    expect(text.join("\\n")).not.toContain("s3cret");
    // The iteration's own link stands in for the link to the run, and opens
    // the reported result as well.
    expect(text.at(-1)).toBe("View iteration in TestPlanIt");
    expect(text).not.toContain("View the result in TestPlanIt");
    const last = body.description.content.at(-1) as any;
    expect(last.content[0].marks[0].attrs.href).toBe(
      "https://tpi.example.com/projects/runs/7/42?iteration=2&selectedCase=5191&showResult=manual-501"
    );
  });

  it("still reports the result when its iteration is gone", async () => {
    const body = await build(
      makeClient(makeResult({ iterationId: 999 }), null)
    );

    expect(body.title).toBe("Failed: Checkout total");
    expect(lines(body.description).at(-1)).toBe(
      "View the result in TestPlanIt"
    );
  });

  describe("the run's milestone in the tracker", () => {
    const milestone = (overrides: Record<string, unknown> = {}) => ({
      name: "Sprint 12",
      integrationId: 58,
      externalId: "ms-12",
      externalKind: "ITERATION",
      detachedAt: null,
      isCompleted: false,
      isDeleted: false,
      ...overrides,
    });
    const withMilestone = (value: unknown) =>
      makeClient(
        makeResult({
          testRun: {
            id: 42,
            name: "Release 4.2",
            projectId: 7,
            milestone: value,
          },
        })
      );

    it("is handed to the form when the milestone is synced and open", async () => {
      const body = await build(withMilestone(milestone()));

      expect(body.trackerMilestone).toEqual({
        integrationId: 58,
        externalId: "ms-12",
        kind: "ITERATION",
        name: "Sprint 12",
      });
    });

    it.each([
      ["has no milestone", null],
      [
        "has a milestone that is not synced",
        milestone({ integrationId: null }),
      ],
      ["has a detached milestone", milestone({ detachedAt: new Date() })],
      ["has a completed milestone", milestone({ isCompleted: true })],
      ["has a deleted milestone", milestone({ isDeleted: true })],
    ])("is left out when the run %s", async (_label, value) => {
      const body = await build(withMilestone(value));

      expect(body.trackerMilestone).toBeNull();
    });
  });

  it("refuses a result that does not exist", async () => {
    await expect(build(makeClient(null))).rejects.toThrow(
      /result 501 not found/
    );
  });
});

describe("richTextBlocks", () => {
  it("reads a stored doc, whether an object or its JSON text", () => {
    const stored = doc("one", "two");

    expect(richTextBlocks(stored)).toHaveLength(2);
    expect(richTextBlocks(JSON.stringify(stored))).toHaveLength(2);
  });

  it("is empty for nothing, an empty doc, or blank paragraphs", () => {
    expect(richTextBlocks(null)).toEqual([]);
    expect(richTextBlocks({ type: "doc", content: [] })).toEqual([]);
    expect(richTextBlocks(doc("", "  "))).toEqual([]);
    expect(richTextBlocks("   ")).toEqual([]);
  });

  it("keeps plain text that is not a doc as one paragraph", () => {
    expect(richTextBlocks("just text")).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "just text" }] },
    ]);
  });

  it("counts an image as content", () => {
    expect(
      richTextBlocks({
        type: "doc",
        content: [{ type: "image", attrs: { src: "x.png" } }],
      })
    ).toHaveLength(1);
  });
});
