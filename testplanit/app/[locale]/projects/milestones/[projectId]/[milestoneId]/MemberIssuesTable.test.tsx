import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberIssuesTable } from "./MemberIssuesTable";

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

// --- Stable mock refs via vi.hoisted() ---
const { mockFindManyMilestoneIssue, mockFindFirstMilestones, mockFetch } =
  vi.hoisted(() => {
    return {
      mockFindManyMilestoneIssue: vi.fn(),
      mockFindFirstMilestones: vi.fn(),
      mockFetch: vi.fn(),
    };
  });

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    milestoneIssue: {
      useFindMany: (...args: any[]) => mockFindManyMilestoneIssue(...args),
    },
    milestones: {
      useFindFirst: (...args: any[]) => mockFindFirstMilestones(...args),
    },
    status: {
      useFindMany: () => ({ data: [] }),
    },
  }),
}));

// Drives the "project has an LLM" check behind the Generate Test Cases icon.
let mockHasLlm = false;
vi.mock("~/hooks/useProjectAi", () => ({
  useProjectAi: () => ({
    isLoading: false,
    enabled: true,
    model: mockHasLlm ? { id: 1 } : null,
  }),
}));

vi.mock("@/components/iterations/IterationStatusLegendPopover", () => ({
  IterationStatusLegendPopover: () => (
    <div data-testid="iteration-status-legend-stub" />
  ),
}));

vi.mock("~/zenstack/schema", () => ({ schema: {} }));
vi.mock("~/zenstack/models", () => ({
  ApplicationArea: {
    Milestones: "Milestones",
    TestCaseRepository: "TestCaseRepository",
    Issues: "Issues",
  },
}));

// MilestoneIssueManager (the "Add issue" entry point + upsert/link logic) has
// its own dedicated component test — stub it here to keep this file focused
// on MemberIssuesTable's own data-shaping/filter/render behavior.
vi.mock("@/components/issues/MilestoneIssueManager", () => ({
  MilestoneIssueManager: () => (
    <div data-testid="milestone-issue-manager-stub" />
  ),
  MemberIssueRowActions: ({ canGenerate, canUnlink }: any) => (
    <div
      data-testid="member-issue-row-actions-stub"
      data-can-generate={String(!!canGenerate)}
      data-can-unlink={String(!!canUnlink)}
    />
  ),
}));

vi.mock("./MemberIssuesOverflowPanel", () => ({
  MemberIssuesOverflowPanel: () => (
    <div data-testid="member-issues-overflow-panel-stub" />
  ),
}));

let mockCanAddEdit = true;
let mockCanEditIssues = true;
vi.mock("~/hooks/useProjectPermissions", () => ({
  useProjectPermissions: (_projectId: unknown, area: string) => ({
    permissions: {
      canAddEdit: area === "Issues" ? mockCanEditIssues : mockCanAddEdit,
    },
    isProjectAdmin: false,
    isLoading: false,
  }),
}));

vi.stubGlobal("fetch", mockFetch);

const { mockToastInfo, mockToastError, mockRouterPush } = vi.hoisted(() => ({
  mockToastInfo: vi.fn(),
  mockToastError: vi.fn(),
  mockRouterPush: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    info: (...args: any[]) => mockToastInfo(...args),
    error: (...args: any[]) => mockToastError(...args),
    success: vi.fn(),
  },
}));

vi.mock("@/components/ui/checkbox", () => ({
  Checkbox: ({ checked, onCheckedChange, ...props }: any) => (
    <input
      type="checkbox"
      checked={checked === true}
      onChange={(e: any) => onCheckedChange?.(e.target.checked)}
      {...props}
    />
  ),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const addRunModalProps: { current: any } = { current: null };
vi.mock("@/[locale]/projects/runs/[projectId]/AddTestRunModal", () => ({
  default: (props: any) => {
    addRunModalProps.current = props;
    return <div data-testid="add-test-run-modal-stub" />;
  },
}));

vi.mock("@/components/tables/CaseListDisplay", () => ({
  CasesListDisplay: ({ count, isLoading }: any) => (
    <span data-testid="cases-list-display">
      {isLoading ? "loading" : String(count)}
    </span>
  ),
}));

vi.mock("@/components/tables/IssuesDisplay", () => ({
  IssuesDisplay: ({ name }: any) => (
    <span data-testid="issues-display">{name}</span>
  ),
}));

vi.mock("@/components/IssueStatusDisplay", () => ({
  IssueStatusDisplay: ({ status }: any) => (
    <span data-testid="status-display">{status}</span>
  ),
}));

vi.mock("~/lib/navigation", () => ({
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
  useRouter: () => ({ push: mockRouterPush }),
}));

vi.mock("@/components/ui/select", () => ({
  Select: ({ children }: any) => <div data-testid="select">{children}</div>,
  SelectContent: ({ children }: any) => <div>{children}</div>,
  SelectItem: ({ children }: any) => <div>{children}</div>,
  SelectTrigger: ({ children, ...props }: any) => (
    <div {...props}>{children}</div>
  ),
  SelectValue: () => <div />,
}));

// Stand-in for the label filter: two buttons that drive the selection and
// the match mode, and the offered labels as an attribute.
vi.mock("@/components/issues/IssueLabelFilter", () => ({
  IssueLabelFilter: ({ labels, onChange, onMatchChange, testIdPrefix }: any) =>
    labels.length === 0 ? null : (
      <div
        data-testid={`${testIdPrefix}-label-filter`}
        data-labels={labels.join("|")}
      >
        <button
          data-testid={`${testIdPrefix}-pick-labels`}
          onClick={() => onChange(["bug", "backend"])}
        />
        <button
          data-testid={`${testIdPrefix}-match-any`}
          onClick={() => onMatchChange("any")}
        />
      </div>
    ),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onClick, disabled, ...props }: any) => (
    <button onClick={onClick} disabled={disabled} {...props}>
      {children}
    </button>
  ),
}));

// Render DataTable as a passthrough table so rows/cells appear in
// the DOM without the real fetch-on-scroll virtualizer (which renders 0 rows
// in jsdom — see project memory on useVirtualizedInfiniteList).
const dataTableLastProps: { current: any } = { current: null };
vi.mock("@/components/tables/DataTable", () => ({
  DataTable: (props: any) => {
    dataTableLastProps.current = props;
    const { columns, data, rowSelection, onRowSelectionChange, getRowId } =
      props;
    // Minimal TanStack row-selection shim: getIsSelected/toggleSelected read
    // and write the controlled rowSelection prop keyed via getRowId, so the
    // select-column cell behaves like the real table in jsdom.
    const rowHandle = (row: any, rowIndex: number) => {
      const id = getRowId ? getRowId(row, rowIndex) : String(rowIndex);
      return {
        original: row,
        getIsSelected: () => Boolean(rowSelection?.[id]),
        toggleSelected: (value: boolean) =>
          onRowSelectionChange?.({ ...(rowSelection ?? {}), [id]: value }),
      };
    };
    return (
      <table data-testid="member-issues-data-table">
        <tbody>
          {data.map((row: any, rowIndex: number) => (
            <tr key={row.issueId ?? rowIndex} data-testid="member-issue-row">
              {columns.map((col: any, colIndex: number) => (
                <td key={col.id ?? colIndex}>
                  {col.cell
                    ? col.cell({
                        row: rowHandle(row, rowIndex),
                        column: { getSize: () => col.size ?? 150 },
                      })
                    : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  },
}));

function buildRow(overrides: Partial<any> = {}) {
  return {
    milestoneId: 1,
    issueId: 10,
    source: "SYNCED",
    createdAt: new Date(),
    issue: {
      id: 10,
      name: "PROJ-1",
      title: "Sample issue",
      externalStatus: "In Review",
      status: "in review",
      issueTypeName: "Bug",
    },
    ...overrides,
  };
}

describe("MemberIssuesTable", () => {
  beforeEach(() => {
    mockCanAddEdit = true;
    mockCanEditIssues = true;
    mockHasLlm = false;
    mockFindManyMilestoneIssue.mockReset();
    mockFindFirstMilestones.mockReset();
    mockFindFirstMilestones.mockReturnValue({
      data: { integrationId: null },
      isLoading: false,
    });
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({}),
    });
  });

  it("fetches member rows scoped to the single milestoneId (D-15, not allMilestoneIds)", () => {
    mockFindManyMilestoneIssue.mockReturnValue({
      data: [],
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    });

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);

    expect(mockFindManyMilestoneIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { milestoneId: 42 },
      })
    );
  });

  it("fetches the coverage breakdown from members/coverage and renders rows", async () => {
    mockFindManyMilestoneIssue.mockReturnValue({
      data: [buildRow()],
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    });
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        10: {
          linkedCaseCount: 2,
          passed: 1,
          failed: 0,
          inProgress: 0,
          notRun: 1,
          uncovered: false,
        },
      }),
    });

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/milestones/42/members/coverage"
      );
    });
    await waitFor(() => {
      expect(screen.getByText("PROJ-1")).toBeInTheDocument();
    });
  });

  it("renders the empty state when there are no member rows", async () => {
    mockFindManyMilestoneIssue.mockReturnValue({
      data: [],
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    });

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);

    await waitFor(() => {
      expect(screen.getByTestId("member-issues-empty")).toHaveTextContent(
        "empty"
      );
    });
  });

  it("never renders a syncing badge, even while member rows are in flight (SSE refetch bursts made it flash)", () => {
    mockFindManyMilestoneIssue.mockReturnValue({
      data: [buildRow()],
      isLoading: false,
      isFetching: true,
      refetch: vi.fn(),
    });

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);

    expect(
      screen.queryByTestId("member-issues-syncing-badge")
    ).not.toBeInTheDocument();
  });

  it("shows the member total in the section header", () => {
    mockFindManyMilestoneIssue.mockReturnValue({
      data: [
        buildRow(),
        buildRow({ issueId: 11, issue: { id: 11, name: "ISS-11" } }),
      ],
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    });
    renderWithQueryClient(
      <MemberIssuesTable milestoneId={450} projectId={370} />
    );
    expect(screen.getByTestId("member-issues-count")).toHaveTextContent("2");
  });

  it("aggregates per-status totals and uncovered count in the header strip", async () => {
    mockFindManyMilestoneIssue.mockReturnValue({
      data: [
        buildRow(),
        buildRow({ issueId: 11, issue: { id: 11, name: "ISS-11" } }),
        buildRow({ issueId: 12, issue: { id: 12, name: "ISS-12" } }),
      ],
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    });
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        10: {
          linkedCaseCount: 3,
          passed: 2,
          failed: 1,
          inProgress: 0,
          notRun: 0,
          uncovered: false,
          statuses: [
            { statusId: 1, name: "Passed", color: "#0f0", count: 2 },
            { statusId: 2, name: "Failed", color: "#f00", count: 1 },
          ],
          untested: 0,
        },
        11: {
          linkedCaseCount: 2,
          passed: 1,
          failed: 0,
          inProgress: 0,
          notRun: 1,
          uncovered: false,
          statuses: [{ statusId: 1, name: "Passed", color: "#0f0", count: 1 }],
          untested: 1,
        },
        12: {
          linkedCaseCount: 0,
          passed: 0,
          failed: 0,
          inProgress: 0,
          notRun: 0,
          uncovered: true,
          statuses: [],
          untested: 0,
        },
      }),
    });

    renderWithQueryClient(
      <MemberIssuesTable milestoneId={450} projectId={370} />
    );

    // The strip can render early (pre-coverage every row counts as
    // uncovered) — wait for the aggregated status pips specifically.
    await waitFor(() => {
      expect(screen.getByLabelText("Passed: 3")).toBeInTheDocument();
    });
    const strip = screen.getByTestId("member-issues-coverage-totals");
    // Passed 2+1=3, Failed 1, Untested 1, 1 uncovered issue.
    expect(within(strip).getByLabelText("Failed: 1")).toBeInTheDocument();
    expect(
      within(strip).getByLabelText("labels.untested: 1")
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("member-issues-totals-uncovered")
    ).toBeInTheDocument();
  });

  it("collapses the section and remembers the preference in localStorage", async () => {
    window.localStorage.removeItem("tpi.milestone.memberIssues.collapsed");
    mockFindManyMilestoneIssue.mockReturnValue({
      data: [],
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    });
    const first = renderWithQueryClient(
      <MemberIssuesTable milestoneId={450} projectId={370} />
    );

    // With zero members the filter row is hidden, so the empty state is the
    // expanded-content indicator (it appears once the coverage query settles).
    expect(
      await screen.findByTestId("member-issues-empty")
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("member-issues-collapse-toggle"));
    await waitFor(() =>
      expect(
        screen.queryByTestId("member-issues-empty")
      ).not.toBeInTheDocument()
    );
    expect(
      window.localStorage.getItem("tpi.milestone.memberIssues.collapsed")
    ).toBe("true");

    first.unmount();
    renderWithQueryClient(
      <MemberIssuesTable milestoneId={450} projectId={370} />
    );
    // The post-mount effect reads the stored preference and collapses.
    await waitFor(() =>
      expect(
        screen.queryByTestId("member-issues-empty")
      ).not.toBeInTheDocument()
    );
    window.localStorage.removeItem("tpi.milestone.memberIssues.collapsed");
  });

  it("renders the four filters (text, coverage, source, issue type)", () => {
    mockFindManyMilestoneIssue.mockReturnValue({
      data: [buildRow()],
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    });

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);

    expect(screen.getByTestId("member-issues-search")).toBeInTheDocument();
    expect(
      screen.getByTestId("member-issues-coverage-filter")
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("member-issues-source-filter")
    ).toBeInTheDocument();
    expect(screen.getByTestId("member-issues-type-filter")).toBeInTheDocument();
  });

  describe("label filter", () => {
    const issueOf = (id: number, name: string, labels?: string[]) =>
      buildRow({
        issueId: id,
        issue: {
          ...buildRow().issue,
          id,
          name,
          data: labels ? { labels } : null,
        },
      });
    const rowNames = () =>
      screen.getAllByTestId("issues-display").map((el) => el.textContent);

    it("is not offered when no member issue carries a label", () => {
      mockFindManyMilestoneIssue.mockReturnValue({
        data: [buildRow()],
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
      });

      renderWithQueryClient(
        <MemberIssuesTable milestoneId={42} projectId={7} />
      );

      expect(
        screen.queryByTestId("member-issues-label-filter")
      ).not.toBeInTheDocument();
    });

    it("keeps the members that carry every selected label, then any of them", () => {
      mockFindManyMilestoneIssue.mockReturnValue({
        data: [
          issueOf(1, "BOTH", ["bug", "backend", "regression"]),
          issueOf(2, "BUG-ONLY", ["bug"]),
          issueOf(3, "BACKEND-ONLY", ["backend"]),
          issueOf(4, "UNLABELLED"),
        ],
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
      });

      renderWithQueryClient(
        <MemberIssuesTable milestoneId={42} projectId={7} />
      );

      expect(screen.getByTestId("member-issues-label-filter")).toHaveAttribute(
        "data-labels",
        "backend|bug|regression"
      );
      expect(rowNames()).toHaveLength(4);

      // Each labelled row shows its labels, filter or no filter.
      expect(screen.getAllByTestId("issue-labels")).toHaveLength(3);
      expect(
        screen.getAllByTestId("issue-labels").map((el) => el.textContent)
      ).toContain("bugbackendregression");

      fireEvent.click(screen.getByTestId("member-issues-pick-labels"));
      expect(rowNames()).toEqual(["BOTH"]);

      fireEvent.click(screen.getByTestId("member-issues-match-any"));
      expect(rowNames().sort()).toEqual(["BACKEND-ONLY", "BOTH", "BUG-ONLY"]);

      // The header keeps the milestone's member total.
      expect(screen.getByTestId("member-issues-count")).toHaveTextContent("4");
    });
  });

  it("never references a nonexistent milestone/issue syncStatus field", () => {
    mockFindManyMilestoneIssue.mockReturnValue({
      data: [buildRow()],
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    });

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);
    // The syncing indicator derives from client-side isFetching state, not a
    // persisted syncStatus column (D-03) — nothing in the rendered output
    // should reference `syncStatus`.
    expect(document.body.innerHTML).not.toMatch(/syncStatus/);
  });

  describe("Generate Test Cases gating", () => {
    const renderRow = (issueOverrides: Record<string, unknown> = {}) => {
      const row = buildRow();
      mockFindManyMilestoneIssue.mockReturnValue({
        data: [{ ...row, issue: { ...row.issue, ...issueOverrides } }],
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
      });
      renderWithQueryClient(
        <MemberIssuesTable milestoneId={42} projectId={7} />
      );
      return screen.getByTestId("member-issue-row-actions-stub");
    };

    it("offers Generate with an LLM, repository Add/Edit and Issues Add/Edit", () => {
      mockHasLlm = true;
      expect(renderRow()).toHaveAttribute("data-can-generate", "true");
    });

    it("does not offer Generate for an ordinary issue without Issues Add/Edit", () => {
      mockHasLlm = true;
      mockCanEditIssues = false;
      const actions = renderRow();
      expect(actions).toHaveAttribute("data-can-generate", "false");
      expect(actions).toHaveAttribute("data-can-unlink", "false");
    });

    it("still offers Generate for a requirement without Issues Add/Edit", () => {
      mockHasLlm = true;
      mockCanEditIssues = false;
      const actions = renderRow({ isRequirement: true });
      expect(actions).toHaveAttribute("data-can-generate", "true");
      expect(actions).toHaveAttribute("data-can-unlink", "true");
    });

    it("does not offer Generate without an LLM", () => {
      expect(renderRow()).toHaveAttribute("data-can-generate", "false");
    });
  });

  describe("Milestones canAddEdit gating", () => {
    it("shows the Link Issue control and per-row actions column when canAddEdit is true", () => {
      mockCanAddEdit = true;
      mockFindManyMilestoneIssue.mockReturnValue({
        data: [buildRow()],
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
      });

      renderWithQueryClient(
        <MemberIssuesTable milestoneId={42} projectId={7} />
      );

      expect(
        screen.getByTestId("milestone-issue-manager-stub")
      ).toBeInTheDocument();
      expect(
        screen.getByTestId("member-issue-row-actions-stub")
      ).toBeInTheDocument();
    });

    it("hides the Link Issue control and per-row actions column when canAddEdit is false", () => {
      mockCanAddEdit = false;
      mockFindManyMilestoneIssue.mockReturnValue({
        data: [buildRow()],
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
      });

      renderWithQueryClient(
        <MemberIssuesTable milestoneId={42} projectId={7} />
      );

      expect(
        screen.queryByTestId("milestone-issue-manager-stub")
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("member-issue-row-actions-stub")
      ).not.toBeInTheDocument();
      // Read-only surfaces stay visible.
      expect(screen.getByText("PROJ-1")).toBeInTheDocument();
    });

    it("hides the empty-state Link Issue control when canAddEdit is false", async () => {
      mockCanAddEdit = false;
      mockFindManyMilestoneIssue.mockReturnValue({
        data: [],
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
      });

      renderWithQueryClient(
        <MemberIssuesTable milestoneId={42} projectId={7} />
      );

      await waitFor(() => {
        expect(screen.getByTestId("member-issues-empty")).toBeInTheDocument();
      });
      expect(
        screen.queryByTestId("milestone-issue-manager-stub")
      ).not.toBeInTheDocument();
    });
  });
});

describe("MemberIssuesTable — create test run from selected issues", () => {
  const respond = (payload: any) => ({ ok: true, json: async () => payload });

  const parseQ = (url: string) =>
    JSON.parse(new URL(url, "http://localhost").searchParams.get("q") ?? "{}");

  beforeEach(() => {
    mockCanAddEdit = true;
    mockFindManyMilestoneIssue.mockReset();
    mockFindFirstMilestones.mockReset();
    mockFindFirstMilestones.mockReturnValue({
      data: { integrationId: null },
      isLoading: false,
    });
    mockFetch.mockReset();
    mockToastInfo.mockReset();
    mockToastError.mockReset();
    mockRouterPush.mockReset();
    addRunModalProps.current = null;
    sessionStorage.clear();

    mockFindManyMilestoneIssue.mockReturnValue({
      data: [
        buildRow(),
        buildRow({
          issueId: 11,
          issue: {
            id: 11,
            name: "PROJ-2",
            title: "Second issue",
            externalStatus: "Open",
            status: "open",
            issueTypeName: "Story",
          },
        }),
      ],
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    });
  });

  function mockFetchRoutes({
    linkedCaseIds = [101, 102],
    eligibleCaseIds = [101],
    excludeNotStarted = false,
  }: {
    linkedCaseIds?: number[];
    eligibleCaseIds?: number[];
    excludeNotStarted?: boolean;
  } = {}) {
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/members/coverage")) return respond({});
      if (url.includes("/members/overflow"))
        return respond({
          members: [],
          linkedCount: 0,
          cap: 0,
          overflowTotal: 0,
        });
      if (url.includes("repositoryCases/count")) {
        return respond({ data: linkedCaseIds.length });
      }
      if (url.includes("repositoryCases/findMany")) {
        const q = parseQ(url);
        if (q.where?.caseIssues) {
          return respond({
            data: linkedCaseIds.map((id) => ({
              id,
              // 999 is never a selected issue — the handoff must drop it.
              caseIssues: [{ issueId: 10 }, { issueId: 999 }],
            })),
          });
        }
        return respond({ data: eligibleCaseIds.map((id) => ({ id })) });
      }
      if (url.includes("projects/findFirst")) {
        return respond({
          data: { excludeNotStartedFromRuns: excludeNotStarted },
        });
      }
      return respond({});
    });
  }

  it("shows the create-run button once a row is selected and hands off via sessionStorage + openAddRun", async () => {
    mockFetchRoutes({ linkedCaseIds: [101, 102] });

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);

    // No selection -> no button.
    expect(
      screen.queryByTestId("member-issues-create-run")
    ).not.toBeInTheDocument();

    const checkboxes = await screen.findAllByTestId("member-issue-row-select");
    fireEvent.click(checkboxes[0]);

    const button = await screen.findByTestId("member-issues-create-run");
    fireEvent.click(button);

    // The wizard opens IN PLACE — no navigation to the runs page.
    await waitFor(() => {
      expect(screen.getByTestId("add-test-run-modal-stub")).toBeInTheDocument();
    });
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(addRunModalProps.current.initialSelectedCaseIds).toEqual([101, 102]);
    // Pre-linked issues: only SELECTED issues that contributed a seeded
    // case (the decoy 999 on every case link must be dropped).
    expect(addRunModalProps.current.initialLinkedIssueIds).toEqual([10]);
    expect(addRunModalProps.current.defaultMilestoneId).toBe(42);

    // The case-resolution query targets exactly the selected issueIds.
    const caseCall = mockFetch.mock.calls
      .map(([url]: any[]) => url)
      .find((url: string) => url.includes("repositoryCases/findMany"));
    const q = parseQ(caseCall);
    expect(q.where).toEqual({
      isDeleted: false,
      caseIssues: { some: { issueId: { in: [10] } } },
    });
  });

  it("selects every row through the header toggle-all checkbox", async () => {
    mockFetchRoutes();

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);
    const checkboxes = await screen.findAllByTestId("member-issue-row-select");
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);

    const button = await screen.findByTestId("member-issues-create-run");
    fireEvent.click(button);

    await waitFor(() => {
      expect(screen.getByTestId("add-test-run-modal-stub")).toBeInTheDocument();
    });
    const caseCall = mockFetch.mock.calls
      .map(([url]: any[]) => url)
      .find((url: string) => url.includes("repositoryCases/findMany"));
    expect(parseQ(caseCall).where.caseIssues.some.issueId.in.sort()).toEqual([
      10, 11,
    ]);
  });

  it("toasts and stays put when the selected issues have no linked cases", async () => {
    mockFetchRoutes({ linkedCaseIds: [] });

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);
    const checkboxes = await screen.findAllByTestId("member-issue-row-select");
    fireEvent.click(checkboxes[0]);
    fireEvent.click(await screen.findByTestId("member-issues-create-run"));

    await waitFor(() => {
      expect(mockToastInfo).toHaveBeenCalledWith("createRunNoCases");
    });
    expect(
      screen.queryByTestId("add-test-run-modal-stub")
    ).not.toBeInTheDocument();
  });

  it("honors excludeNotStartedFromRuns: filters ineligible cases, toasts the skipped count, seeds the rest", async () => {
    mockFetchRoutes({
      linkedCaseIds: [101, 102, 103],
      eligibleCaseIds: [101],
      excludeNotStarted: true,
    });

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);
    const checkboxes = await screen.findAllByTestId("member-issue-row-select");
    fireEvent.click(checkboxes[0]);
    fireEvent.click(await screen.findByTestId("member-issues-create-run"));

    await waitFor(() => {
      expect(screen.getByTestId("add-test-run-modal-stub")).toBeInTheDocument();
    });
    expect(mockToastInfo).toHaveBeenCalledWith(
      "projects.settings.advanced.excludeNotStarted.skippedToast"
    );
    expect(addRunModalProps.current.initialSelectedCaseIds).toEqual([101]);

    // The eligibility query is scoped to the linked ids with the
    // NOT_STARTED workflow exclusion, mirroring the repository flow.
    const eligibleCall = mockFetch.mock.calls
      .map(([url]: any[]) => url)
      .filter((url: string) => url.includes("repositoryCases/findMany"))
      .map(parseQ)
      .find((q: any) => q.where?.state);
    expect(eligibleCall.where).toEqual({
      id: { in: [101, 102, 103] },
      state: { workflowType: { not: "NOT_STARTED" } },
    });
  });

  it("surfaces a resolver failure as an error toast without navigating", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("repositoryCases/findMany"))
        return { ok: false, status: 500, json: async () => ({}) };
      if (url.includes("/members/overflow"))
        return respond({
          members: [],
          linkedCount: 0,
          cap: 0,
          overflowTotal: 0,
        });
      return respond({});
    });

    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);
    const checkboxes = await screen.findAllByTestId("member-issue-row-select");
    fireEvent.click(checkboxes[0]);
    fireEvent.click(await screen.findByTestId("member-issues-create-run"));

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith("errors.somethingWentWrong");
    });
    expect(
      screen.queryByTestId("add-test-run-modal-stub")
    ).not.toBeInTheDocument();
  });
});

describe("MemberIssuesTable — range select and case counts", () => {
  const respond = (payload: any) => ({ ok: true, json: async () => payload });
  const parseQ = (url: string) =>
    JSON.parse(new URL(url, "http://localhost").searchParams.get("q") ?? "{}");

  beforeEach(() => {
    mockCanAddEdit = true;
    mockFindManyMilestoneIssue.mockReset();
    mockFindFirstMilestones.mockReset();
    mockFindFirstMilestones.mockReturnValue({
      data: { integrationId: null },
      isLoading: false,
    });
    mockFetch.mockReset();
    mockToastInfo.mockReset();
    mockRouterPush.mockReset();
    addRunModalProps.current = null;
    sessionStorage.clear();

    mockFindManyMilestoneIssue.mockReturnValue({
      data: [10, 11, 12, 13].map((issueId, i) =>
        buildRow({
          issueId,
          issue: {
            id: issueId,
            name: `PROJ-${i + 1}`,
            title: `Issue ${i + 1}`,
            externalStatus: "Open",
            status: "open",
            issueTypeName: "Bug",
          },
        })
      ),
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    });

    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/members/coverage"))
        return respond({
          10: {
            linkedCaseCount: 3,
            passed: 0,
            failed: 0,
            inProgress: 0,
            notRun: 3,
            uncovered: false,
            statuses: [],
            untested: 3,
          },
          11: {
            linkedCaseCount: 0,
            passed: 0,
            failed: 0,
            inProgress: 0,
            notRun: 0,
            uncovered: true,
            statuses: [],
            untested: 0,
          },
        });
      if (url.includes("/api/issues/counts"))
        // Project-scoped linked-case count for the "Test Cases" column badge.
        return respond({
          counts: {
            10: { repositoryCases: 3 },
            11: { repositoryCases: 0 },
          },
        });
      if (url.includes("/members/overflow"))
        return respond({
          members: [],
          linkedCount: 0,
          cap: 0,
          overflowTotal: 0,
        });
      if (url.includes("repositoryCases/count")) return respond({ data: 7 });
      if (url.includes("repositoryCases/findMany"))
        return respond({ data: [{ id: 101 }] });
      if (url.includes("projects/findFirst"))
        return respond({ data: { excludeNotStartedFromRuns: false } });
      return respond({});
    });
  });

  it("shift-click selects the whole range between the two clicks in view order", async () => {
    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);
    const checkboxes = await screen.findAllByTestId("member-issue-row-select");
    expect(checkboxes).toHaveLength(4);

    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[3], { shiftKey: true });

    fireEvent.click(await screen.findByTestId("member-issues-create-run"));
    await waitFor(() => {
      expect(screen.getByTestId("add-test-run-modal-stub")).toBeInTheDocument();
    });
    const caseCall = mockFetch.mock.calls
      .map(([url]: any[]) => url)
      .find((url: string) => url.includes("repositoryCases/findMany"));
    expect(parseQ(caseCall).where.caseIssues.some.issueId.in.sort()).toEqual([
      10, 11, 12, 13,
    ]);
  });

  it("plain clicks still toggle single rows (and deselect)", async () => {
    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);
    const checkboxes = await screen.findAllByTestId("member-issue-row-select");

    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[2]);
    fireEvent.click(checkboxes[0]); // deselect the first again

    fireEvent.click(await screen.findByTestId("member-issues-create-run"));
    await waitFor(() => {
      expect(screen.getByTestId("add-test-run-modal-stub")).toBeInTheDocument();
    });
    const caseCall = mockFetch.mock.calls
      .map(([url]: any[]) => url)
      .find((url: string) => url.includes("repositoryCases/findMany"));
    expect(parseQ(caseCall).where.caseIssues.some.issueId.in).toEqual([12]);
  });

  it("fetches the distinct linked-case count for the selection (button subtitle)", async () => {
    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);
    const checkboxes = await screen.findAllByTestId("member-issue-row-select");
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);

    // The count refires per selection change — assert the final selection's
    // query landed, not the first.
    await waitFor(() => {
      const countWheres = mockFetch.mock.calls
        .map(([url]: any[]) => url)
        .filter((url: string) => url.includes("repositoryCases/count"))
        .map((url: string) => parseQ(url).where);
      expect(countWheres).toContainEqual({
        isDeleted: false,
        caseIssues: { some: { issueId: { in: [10, 11] } } },
      });
    });
  });

  it("renders the per-issue linked-cases badge (CasesListDisplay) from the project-scoped counts API", async () => {
    renderWithQueryClient(<MemberIssuesTable milestoneId={42} projectId={7} />);
    await waitFor(() => {
      const counts = screen
        .getAllByTestId("member-issue-case-count")
        .map((el) => el.textContent);
      // Issues absent from the /api/issues/counts payload are still loading.
      expect(counts).toEqual(["3", "0", "loading", "loading"]);
    });
  });
});
