import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MilestoneSummary } from "./MilestoneSummary";

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function renderWithQueryClient(ui: React.ReactElement) {
  const testQueryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={testQueryClient}>{ui}</QueryClientProvider>
  );
}

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));
vi.stubGlobal("fetch", mockFetch);

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
  useLocale: () => "en-US",
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: null }),
}));

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    status: {
      useFindFirst: () => ({ data: null }),
    },
    milestoneIssue: {
      useFindMany: () => ({ data: [], isLoading: false }),
    },
  }),
}));

vi.mock("~/zenstack/schema", () => ({ schema: {} }));

vi.mock("~/lib/navigation", () => ({
  Link: ({ children, href, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

function baseSummary(overrides: Partial<any> = {}) {
  return {
    milestoneId: 42,
    totalItems: 1,
    completionRate: 50,
    totalElapsed: 0,
    totalEstimate: 0,
    commentsCount: 0,
    segments: [
      {
        id: "test-run-1-1-0",
        type: "test-run",
        sourceId: 1,
        sourceName: "Run 1",
        statusId: 1,
        statusName: "Passed",
        colorValue: "#0f0",
        elapsed: 0,
        estimate: 0,
        isPending: false,
        itemCount: 1,
        statusOrder: 1,
      },
    ],
    issues: [],
    scopeCount: 0,
    ...overrides,
  };
}

function mockSummaryFetch(payload: any) {
  mockFetch.mockResolvedValue({
    ok: true,
    json: async () => payload,
  });
}

describe("MilestoneSummary — paired issue count chips", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("renders both chips with their respective counts when scope and found-in-testing issues exist", async () => {
    mockSummaryFetch(
      baseSummary({
        scopeCount: 12,
        issues: [{ id: 1, name: "PROJ-1", title: "t", projectIds: [7] }],
      })
    );

    renderWithQueryClient(<MilestoneSummary milestoneId={42} projectId={7} />);

    await waitFor(() => {
      expect(
        screen.getByTestId("milestone-summary-scope-chip")
      ).toHaveTextContent("12");
    });
    expect(
      screen.getByTestId("milestone-summary-found-chip")
    ).toHaveTextContent("1");
  });

  it("renders chips as plain non-interactive text when no click handlers are passed (milestones LIST page)", async () => {
    mockSummaryFetch(
      baseSummary({
        scopeCount: 3,
        issues: [{ id: 1, name: "PROJ-1", title: "t", projectIds: [7] }],
      })
    );

    renderWithQueryClient(<MilestoneSummary milestoneId={42} projectId={7} />);

    await waitFor(() => {
      expect(
        screen.getByTestId("milestone-summary-scope-chip")
      ).toBeInTheDocument();
    });
    expect(screen.getByTestId("milestone-summary-scope-chip").tagName).not.toBe(
      "BUTTON"
    );
    expect(screen.getByTestId("milestone-summary-found-chip").tagName).not.toBe(
      "BUTTON"
    );
  });

  it("renders clickable chips that invoke the detail-page callbacks without bubbling", async () => {
    mockSummaryFetch(
      baseSummary({
        scopeCount: 3,
        issues: [{ id: 1, name: "PROJ-1", title: "t", projectIds: [7] }],
      })
    );
    const onScopeChipClick = vi.fn();
    const onFoundInTestingChipClick = vi.fn();
    const onOuterClick = vi.fn();

    renderWithQueryClient(
      <div onClick={onOuterClick}>
        <MilestoneSummary
          milestoneId={42}
          projectId={7}
          onScopeChipClick={onScopeChipClick}
          onFoundInTestingChipClick={onFoundInTestingChipClick}
        />
      </div>
    );

    const scopeChip = await screen.findByTestId("milestone-summary-scope-chip");
    expect(scopeChip.tagName).toBe("BUTTON");
    fireEvent.click(scopeChip);
    expect(onScopeChipClick).toHaveBeenCalledTimes(1);
    expect(onOuterClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("milestone-summary-found-chip"));
    expect(onFoundInTestingChipClick).toHaveBeenCalledTimes(1);
    expect(onOuterClick).not.toHaveBeenCalled();
  });

  it("omits the scope chip when scopeCount is 0, and omits the found chip when there are no summary issues", async () => {
    mockSummaryFetch(baseSummary({ scopeCount: 0, issues: [] }));

    renderWithQueryClient(<MilestoneSummary milestoneId={42} projectId={7} />);

    // Wait for load to settle via the elapsed/summary bar test id.
    await waitFor(() => {
      expect(screen.getByTestId("milestone-summary-bar")).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("milestone-summary-scope-chip")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("milestone-summary-found-chip")
    ).not.toBeInTheDocument();
  });
});

describe("MilestoneSummary — pending segments", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  const unexecutedSegment = (runIsCompleted: boolean) => ({
    ...baseSummary().segments[0],
    id: "test-run-1-null-0",
    statusId: null,
    statusName: runIsCompleted ? "Untested" : "Pending",
    colorValue: "#9ca3af",
    isPending: true,
    runIsCompleted,
  });

  it("draws an open run's no-status segment as an outline", async () => {
    mockSummaryFetch(baseSummary({ segments: [unexecutedSegment(false)] }));

    renderWithQueryClient(<MilestoneSummary milestoneId={42} projectId={7} />);

    const bar = await screen.findByTestId("milestone-summary-bar");
    const segment = bar.querySelector("[data-pending-segment]");
    expect(segment).toHaveClass("border-dashed");
    expect((segment as HTMLElement).style.backgroundColor).toBe("");
  });

  it("fills a completed run's no-status segment", async () => {
    mockSummaryFetch(baseSummary({ segments: [unexecutedSegment(true)] }));

    renderWithQueryClient(<MilestoneSummary milestoneId={42} projectId={7} />);

    const bar = await screen.findByTestId("milestone-summary-bar");
    expect(bar.querySelector("[data-pending-segment]")).toBeNull();
    expect(bar.firstElementChild).toHaveStyle({ backgroundColor: "#9ca3af" });
  });
});

describe("MilestoneSummary — meta slot", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("renders the slot on the counts line under the bar, never before the bar", async () => {
    mockSummaryFetch(baseSummary());

    renderWithQueryClient(
      <MilestoneSummary
        milestoneId={42}
        projectId={7}
        meta={<span data-testid="forecast-chip">4h</span>}
      />
    );

    const bar = await screen.findByTestId("milestone-summary-bar");
    const slot = screen.getByTestId("milestone-summary-meta");
    expect(slot).toContainElement(screen.getByTestId("forecast-chip"));
    // The bar comes first in document order, so the slot cannot shift its
    // start; the slot sits beside the run count below it.
    expect(
      bar.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(bar.contains(slot)).toBe(false);
  });

  it("leaves an empty wrapper when the slot renders nothing, so no stray separator text appears", async () => {
    mockSummaryFetch(baseSummary());
    const Empty = () => null;

    renderWithQueryClient(
      <MilestoneSummary milestoneId={42} projectId={7} meta={<Empty />} />
    );

    await screen.findByTestId("milestone-summary-bar");
    const slot = screen.getByTestId("milestone-summary-meta");
    expect(slot).toBeEmptyDOMElement();
    expect(slot.className).toContain("empty:hidden");
  });

  it("renders no slot at all when none is passed", async () => {
    mockSummaryFetch(baseSummary());

    renderWithQueryClient(<MilestoneSummary milestoneId={42} projectId={7} />);

    await screen.findByTestId("milestone-summary-bar");
    expect(
      screen.queryByTestId("milestone-summary-meta")
    ).not.toBeInTheDocument();
  });
});
