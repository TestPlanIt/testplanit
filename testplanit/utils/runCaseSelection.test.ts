import { describe, expect, it } from "vitest";
import {
  clearSelectedRunCase,
  isSelectedRunCaseRow,
  parseSelectedRunParam,
  parseShowResultParam,
  parseShowResultRef,
  resolveSheetRunId,
  resultLinkPath,
  resultRef,
  runCaseHasResult,
  setSelectedRunCase,
} from "./runCaseSelection";

describe("setSelectedRunCase", () => {
  it("writes the case and the row's run", () => {
    const params = new URLSearchParams("configs=14,15&page=1");
    setSelectedRunCase(params, 7, 15);
    expect(params.get("selectedCase")).toBe("7");
    expect(params.get("selectedRun")).toBe("15");
    expect(params.get("configs")).toBe("14,15");
  });

  it("drops a run left by an earlier selection when the row names none", () => {
    const params = new URLSearchParams("selectedCase=7&selectedRun=15");
    setSelectedRunCase(params, 9);
    expect(params.get("selectedCase")).toBe("9");
    expect(params.has("selectedRun")).toBe(false);
  });

  it("ignores a run id that is not a positive integer", () => {
    const params = new URLSearchParams();
    setSelectedRunCase(params, 7, 0);
    expect(params.has("selectedRun")).toBe(false);
  });

  it("opens the case at its result when asked to", () => {
    const params = new URLSearchParams();
    setSelectedRunCase(params, 7, null, true);
    expect(params.get("selectedCase")).toBe("7");
    expect(params.get("showResult")).toBe("1");
  });

  it("opens the case the plain way after a result was shown", () => {
    const params = new URLSearchParams("selectedCase=7&showResult=1");
    setSelectedRunCase(params, 9);
    expect(params.get("selectedCase")).toBe("9");
    expect(params.has("showResult")).toBe(false);
  });
});

describe("clearSelectedRunCase", () => {
  it("removes both params and keeps the rest", () => {
    const params = new URLSearchParams(
      "configs=14,15&selectedCase=7&selectedRun=15"
    );
    clearSelectedRunCase(params);
    expect(params.toString()).toBe("configs=14%2C15");
  });

  it("removes the result flag with the selection", () => {
    const params = new URLSearchParams("selectedCase=7&showResult=1&page=2");
    clearSelectedRunCase(params);
    expect(params.toString()).toBe("page=2");
  });
});

describe("parseSelectedRunParam", () => {
  it("returns the id for a positive integer", () => {
    expect(parseSelectedRunParam("15")).toBe(15);
  });

  it.each([null, undefined, "", "0", "-3", "1.5", "abc", "15abc"])(
    "returns null for %s",
    (value) => {
      expect(parseSelectedRunParam(value)).toBeNull();
    }
  );
});

describe("resolveSheetRunId", () => {
  it("uses the page's run without a selectedRun", () => {
    expect(resolveSheetRunId(14, null)).toBe(14);
  });

  it("uses the run named by selectedRun", () => {
    expect(resolveSheetRunId(14, "15")).toBe(15);
  });

  it("falls back to the page's run for an unusable value", () => {
    expect(resolveSheetRunId(14, "nope")).toBe(14);
  });
});

describe("isSelectedRunCaseRow", () => {
  const rowInRun14 = { id: 7, testRunId: 14 };
  const rowInRun15 = { id: 7, testRunId: 15 };

  it("matches only the selected run's row for a case shown per configuration", () => {
    expect(isSelectedRunCaseRow(rowInRun14, 7, 15)).toBe(false);
    expect(isSelectedRunCaseRow(rowInRun15, 7, 15)).toBe(true);
  });

  it("matches on the case id alone without a selected run", () => {
    expect(isSelectedRunCaseRow(rowInRun14, 7, null)).toBe(true);
    expect(isSelectedRunCaseRow({ id: 7 }, 7, null)).toBe(true);
  });

  it("never matches another case or no selection", () => {
    expect(isSelectedRunCaseRow(rowInRun15, 8, 15)).toBe(false);
    expect(isSelectedRunCaseRow(rowInRun15, null, 15)).toBe(false);
  });
});

describe("parseShowResultParam", () => {
  it("is set only by the value the app writes", () => {
    expect(parseShowResultParam("1")).toBe(true);
    expect(parseShowResultParam(null)).toBe(false);
    expect(parseShowResultParam("")).toBe(false);
    expect(parseShowResultParam("true")).toBe(false);
  });

  it("is set by a reference to one result", () => {
    expect(parseShowResultParam("manual-24404")).toBe(true);
    expect(parseShowResultParam("junit-7")).toBe(true);
    expect(parseShowResultParam("manual-0")).toBe(false);
  });
});

describe("parseShowResultRef", () => {
  it("returns the reference of a hand-recorded or an automated result", () => {
    expect(parseShowResultRef("manual-24404")).toBe("manual-24404");
    expect(parseShowResultRef("junit-7")).toBe("junit-7");
    expect(parseShowResultRef(resultRef("manual", 12))).toBe("manual-12");
  });

  it("names no result for the latest-result flag or an unusable value", () => {
    for (const value of [
      "1",
      null,
      undefined,
      "",
      "24404",
      "manual-",
      "manual-0",
      "manual-012",
      "manual-1.5",
      "pending-3",
      "manual-12 ",
      'manual-12"]',
    ]) {
      expect(parseShowResultRef(value)).toBeNull();
    }
  });
});

describe("resultLinkPath", () => {
  it("opens a hand-recorded result in its run, on its case", () => {
    expect(
      resultLinkPath({
        kind: "manual",
        projectId: 3,
        runId: 68444,
        caseId: 102057,
        resultId: 24404,
      })
    ).toBe(
      "/projects/runs/3/68444?selectedCase=102057&showResult=manual-24404"
    );
  });

  it("opens an automated result on its case's page", () => {
    expect(
      resultLinkPath({
        kind: "junit",
        projectId: 3,
        caseId: 102057,
        resultId: 7,
      })
    ).toBe("/projects/repository/3/102057?showResult=junit-7");
  });

  it("writes a reference the parser reads back", () => {
    const path = resultLinkPath({
      kind: "manual",
      projectId: 1,
      runId: 2,
      caseId: 3,
      resultId: 4,
    });
    const params = new URL(path, "http://localhost").searchParams;
    expect(parseShowResultRef(params.get("showResult"))).toBe("manual-4");
  });
});

describe("runCaseHasResult", () => {
  it("counts a recorded result whatever the case's status", () => {
    expect(runCaseHasResult({ liveResultCount: 1, status: null })).toBe(true);
    expect(
      runCaseHasResult({
        liveResultCount: 2,
        status: { systemName: "untested" },
      })
    ).toBe(true);
  });

  it("takes an executed status as an automated result", () => {
    expect(
      runCaseHasResult({ liveResultCount: 0, status: { systemName: "failed" } })
    ).toBe(true);
  });

  it("has none for a case nobody has run", () => {
    expect(runCaseHasResult({ liveResultCount: 0, status: null })).toBe(false);
    expect(runCaseHasResult({ status: null })).toBe(false);
    expect(
      runCaseHasResult({
        liveResultCount: 0,
        status: { systemName: "untested" },
      })
    ).toBe(false);
  });
});
