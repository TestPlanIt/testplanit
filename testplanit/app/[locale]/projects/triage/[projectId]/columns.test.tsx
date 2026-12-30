import { render, renderHook } from "@testing-library/react";
import { createElement, type ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { casesDisplay, runsDisplay } = vi.hoisted(() => ({
  casesDisplay: vi.fn((_props: any) => null),
  runsDisplay: vi.fn((_props: any) => null),
}));

vi.mock("@/components/tables/CaseListDisplay", () => ({
  CasesListDisplay: casesDisplay,
}));
vi.mock("@/components/tables/TestRunsListDisplay", () => ({
  TestRunsListDisplay: runsDisplay,
}));

import { useSignatureColumns } from "./columns";

const signature = { id: 42, caseCount: 2, runCount: 3, issues: [] };

function renderCell(id: string) {
  const { result } = renderHook(() => useSignatureColumns(7));
  const column = result.current.find((c) => c.id === id);
  if (!column?.cell) throw new Error(`no ${id} column`);
  render(
    createElement(column.cell as ComponentType<{ row: unknown }>, {
      row: { original: signature },
    })
  );
}

describe("useSignatureColumns", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists the cases that failed in live runs", () => {
    renderCell("caseCount");
    expect(casesDisplay.mock.calls[0][0]).toMatchObject({
      count: 2,
      filter: {
        junitResults: {
          some: {
            failureSignatureId: 42,
            testSuite: { testRun: { isDeleted: false } },
          },
        },
      },
    });
  });

  it("lists live runs only", () => {
    renderCell("runCount");
    expect(runsDisplay.mock.calls[0][0]).toMatchObject({
      count: 3,
      filter: {
        isDeleted: false,
        junitTestSuites: {
          some: { results: { some: { failureSignatureId: 42 } } },
        },
      },
    });
  });
});
