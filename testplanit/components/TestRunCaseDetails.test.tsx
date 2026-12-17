import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// --- vi.hoisted for variables used in vi.mock factories ---
const {
  mockUseTestRunCaseDetail,
  mockUseProjectPermissions,
  mockUseCreateTestRunResults,
  mockUseFindFirstWorkflows,
  mockUseFindManyStatus,
  mockUseFindManyTestRunResults,
  mockUseUpdateTestRunCases,
  mockUseUpdateTestRuns,
  mockUseFindManyTemplates,
  mockUseFindManyJUnitTestResult,
  mockUseSession,
} = vi.hoisted(() => ({
  mockUseTestRunCaseDetail: vi.fn(),
  mockUseProjectPermissions: vi.fn(),
  mockUseCreateTestRunResults: vi.fn(),
  mockUseFindFirstWorkflows: vi.fn(),
  mockUseFindManyStatus: vi.fn(),
  mockUseFindManyTestRunResults: vi.fn(),
  mockUseUpdateTestRunCases: vi.fn(),
  mockUseUpdateTestRuns: vi.fn(),
  mockUseFindManyTemplates: vi.fn(),
  mockUseFindManyJUnitTestResult: vi.fn(),
  mockUseSession: vi.fn(),
}));

// --- Mocks ---

vi.mock("~/hooks/useTestRunCaseDetail", () => ({
  useTestRunCaseDetail: mockUseTestRunCaseDetail,
}));

vi.mock("~/hooks/useProjectPermissions", () => ({
  useProjectPermissions: mockUseProjectPermissions,
}));

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    testRunResults: {
      useCreate: mockUseCreateTestRunResults,
      useFindMany: mockUseFindManyTestRunResults,
    },
    workflows: { useFindFirst: mockUseFindFirstWorkflows },
    status: { useFindMany: mockUseFindManyStatus },
    templateResultAssignment: { useFindMany: () => ({ data: [] }) },
    testCaseParameter: { useFindMany: () => ({ data: [] }) },
    testRunCases: { useUpdate: mockUseUpdateTestRunCases },
    testRuns: { useUpdate: mockUseUpdateTestRuns },
    templates: { useFindMany: mockUseFindManyTemplates },
    // Automated (JUnit/Mocha/etc.) runs keep their outcome here rather than on
    // TestRunCases.statusId, so the sheet falls back to it when the run-case
    // carries no status of its own.
    jUnitTestResult: { useFindMany: mockUseFindManyJUnitTestResult },
    // The read-only LinkedRequirementsPanel this sheet now mounts reads
    // both of these. Empty data renders nothing at all (the panel returns
    // null when a read-only case covers no requirements), which is what
    // every case fixture in this file describes.
    issue: { useFindMany: () => ({ data: [], refetch: vi.fn() }) },
    // ...and its Requirements opt-in gate. Left ON so these fixtures keep
    // exercising the read-only empty-case path above rather than the gate.
    projects: {
      useFindUnique: () => ({
        data: { requirementsEnabled: true },
        isPending: false,
      }),
    },
    repositoryCaseIssue: {
      useFindMany: () => ({ data: [], refetch: vi.fn() }),
      useUpdate: () => ({ mutateAsync: vi.fn(), isPending: false }),
    },
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: mockUseSession,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en-US",
}));

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => ({ push: vi.fn(), replace: vi.fn() })),
  useParams: vi.fn(() => ({})),
  usePathname: vi.fn(() => "/"),
}));

vi.mock("~/lib/navigation", () => ({
  Link: ({ children, href, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useRouter: vi.fn(() => ({ push: vi.fn() })),
}));

vi.mock("~/app/actions/searchProjectMembers", () => ({
  searchProjectMembers: vi.fn(() => Promise.resolve({ items: [], total: 0 })),
}));

vi.mock("@/components/TestResultHistory", () => ({
  default: ({
    caseId,
    focusCurrentRunResult,
    focusResultId,
  }: {
    caseId: number;
    focusCurrentRunResult?: number;
    focusResultId?: string | null;
  }) => (
    <div
      data-testid="test-result-history"
      data-focus-request={focusCurrentRunResult}
      data-focus-result={focusResultId ?? ""}
    >
      History for case {caseId}
    </div>
  ),
}));

vi.mock("@/components/impact/CodePinsPanel", () => ({
  CodePinsPanel: () => null,
}));

vi.mock("@/projects/repository/[projectId]/AddResultModal", () => ({
  AddResultModal: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="add-result-modal">Add Result Modal</div> : null,
}));

vi.mock(
  "@/projects/repository/[projectId]/[caseId]/FieldValueRenderer",
  () => ({
    default: ({ fieldType }: { fieldType: string }) => (
      <div data-testid="field-value-renderer">{fieldType}</div>
    ),
  })
);

vi.mock("@/components/AttachmentsCarousel", () => ({
  AttachmentsCarousel: () => <div data-testid="attachments-carousel" />,
}));

vi.mock("@/components/tables/AttachmentsListDisplay", () => ({
  AttachmentsListDisplay: () => <div data-testid="attachments-list" />,
}));

vi.mock("@/components/tables/TagListDisplay", () => ({
  TagsListDisplay: ({ tags }: { tags: any[] }) => (
    <div data-testid="tags-list">{tags.map((t) => t.name).join(", ")}</div>
  ),
}));

vi.mock("@/components/tables/IssuesListDisplay", () => ({
  IssuesListDisplay: () => <div data-testid="issues-list" />,
}));

vi.mock("@/components/tables/UserNameCell", () => ({
  UserNameCell: ({ userId }: { userId: string }) => (
    <span data-testid="user-name-cell">{userId}</span>
  ),
}));

vi.mock("@/components/tables/CaseDisplay", () => ({
  CaseDisplay: ({ name }: { name: string }) => (
    <span data-testid="case-display">{name}</span>
  ),
}));

vi.mock("@/components/DynamicIcon", () => ({
  default: () => <span data-testid="dynamic-icon" />,
}));

vi.mock("@/components/LoadingSpinner", () => ({
  default: () => <div data-testid="loading-spinner" />,
}));

vi.mock("@/components/DurationDisplay", () => ({
  DurationDisplay: ({ seconds }: { seconds: number }) => (
    <span data-testid="duration-display">{seconds}s</span>
  ),
}));

vi.mock("@/components/ui/async-combobox", () => ({
  AsyncCombobox: () => <div data-testid="async-combobox" />,
}));

vi.mock("./ForecastDisplay", () => ({
  ForecastDisplay: () => <div data-testid="forecast-display" />,
}));

vi.mock("./LinkedCasesPanel", () => ({
  default: () => <div data-testid="linked-cases-panel" />,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// --- Helpers ---

function createTestQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderWithQueryClient(ui: React.ReactElement) {
  const testQueryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={testQueryClient}>{ui}</QueryClientProvider>
  );
}

// --- Fixtures ---

const mockStatus = {
  id: 1,
  name: "Untested",
  order: 1,
  isEnabled: true,
  isDeleted: false,
  isSuccess: false,
  color: { value: "#B1B2B3" },
};

const mockSuccessStatus = {
  id: 2,
  name: "Passed",
  order: 2,
  isEnabled: true,
  isDeleted: false,
  isSuccess: true,
  color: { value: "#22C55E" },
};

const mockTestCase = {
  id: 42,
  name: "Login with valid credentials",
  estimate: null,
  forecastManual: null,
  forecastAutomated: null,
  currentVersion: 1,
  state: null,
  template: { id: 1, templateName: "Default", caseFields: [] },
  caseFieldValues: [],
  attachments: [],
  steps: [],
  caseTags: [],
  caseIssues: [],
  testRunCases: [],
  source: "manual",
  automated: false,
};

const mockTestRunCasesData = [
  { id: 101, order: 1, repositoryCaseId: 42 },
  { id: 102, order: 2, repositoryCaseId: 43 },
  { id: 103, order: 3, repositoryCaseId: 44 },
];

const defaultProps = {
  caseId: 42,
  projectId: 1,
  onClose: vi.fn(),
  testRunId: 10,
  testRunCaseId: 101,
  currentStatus: mockStatus,
  onNextCase: vi.fn(),
  testRunCasesData: mockTestRunCasesData,
  isTransitioning: false,
  isCompleted: false,
};

// --- Import Component Under Test (after mocks) ---
import { TestRunCaseDetails } from "./TestRunCaseDetails";
import {
  executionTimerKey,
  readExecutionTimer,
  resetExecutionTimersForTest,
  setExecutionTimer,
} from "~/hooks/useExecutionTimer";

// --- Test Setup ---

function setupDefaultMocks() {
  mockUseTestRunCaseDetail.mockReturnValue({
    data: mockTestCase,
    isLoading: false,
  });
  mockUseProjectPermissions.mockReturnValue({
    permissions: { canAddEdit: true, canView: true, canDelete: true },
    isLoading: false,
  });
  mockUseCreateTestRunResults.mockReturnValue({ mutateAsync: vi.fn() });
  mockUseUpdateTestRunCases.mockReturnValue({ mutateAsync: vi.fn() });
  mockUseUpdateTestRuns.mockReturnValue({ mutateAsync: vi.fn() });
  mockUseFindManyTestRunResults.mockReturnValue({ data: [] });
  mockUseFindFirstWorkflows.mockReturnValue({ data: null });
  mockUseFindManyStatus.mockReturnValue({
    data: [mockStatus, mockSuccessStatus],
  });
  mockUseFindManyTemplates.mockReturnValue({ data: [] });
  // Default: no automated result for this case, so the sheet uses the
  // run-case's own status.
  mockUseFindManyJUnitTestResult.mockReturnValue({ data: [] });
  mockUseSession.mockReturnValue({
    data: { user: { id: "user-1", name: "Test User" } },
    status: "authenticated",
  });

  global.fetch = vi.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
  ) as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  setupDefaultMocks();
});

// --- Tests ---

describe("TestRunCaseDetails", () => {
  it("renders loading spinner when case data is loading", () => {
    mockUseTestRunCaseDetail.mockReturnValue({
      data: undefined,
      isLoading: true,
    });

    // When loading + no status, returns null
    const { container } = renderWithQueryClient(
      <TestRunCaseDetails {...defaultProps} />
    );
    // Component returns null when loading (no displayStatus)
    expect(container.firstChild).toBeNull();
  });

  it("renders case name when data is loaded", () => {
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    expect(screen.getByTestId("case-display")).toHaveTextContent(
      "Login with valid credentials"
    );
  });

  it("renders TestResultHistory component", () => {
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    expect(screen.getByTestId("test-result-history")).toBeInTheDocument();
  });

  it("renders Add Result button when canAddEditResults is true and testRunId is present", () => {
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    // Add Result button is rendered
    const addResultBtn = screen.getByRole("button", {
      name: /actions\.addResult/i,
    });
    expect(addResultBtn).toBeInTheDocument();
    expect(addResultBtn).not.toBeDisabled();
  });

  it("keeps the result buttons disabled until the statuses have loaded", () => {
    mockUseFindManyStatus.mockReturnValue({ data: undefined, isLoading: true });

    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);

    expect(
      screen.getByRole("button", { name: /actions\.addResult/i })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /actions\.passAndNext/i })
    ).toBeDisabled();
  });

  it("hides Add Result button when canAddEditResults is false", () => {
    mockUseProjectPermissions.mockReturnValue({
      permissions: { canAddEdit: false, canView: true, canDelete: false },
      isLoading: false,
    });

    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    expect(
      screen.queryByRole("button", { name: /actions\.addResult/i })
    ).not.toBeInTheDocument();
  });

  it("hides Add Result button when isCompleted is true", () => {
    renderWithQueryClient(
      <TestRunCaseDetails {...defaultProps} isCompleted={true} />
    );
    // Buttons exist but are all disabled
    const addResultBtn = screen.getByRole("button", {
      name: /actions\.addResult/i,
    });
    expect(addResultBtn).toBeDisabled();
  });

  describe("dependency gate", () => {
    const blockedState = {
      blockedBy: [
        { testRunCaseId: 100, repositoryCaseId: 41, name: "Create order" },
      ],
      notInRun: [],
    };

    it("shows the blocked notice with the prerequisite and disables Add Result", () => {
      renderWithQueryClient(
        <TestRunCaseDetails {...defaultProps} dependencyState={blockedState} />
      );

      const notice = screen.getByTestId("run-case-dependency-notice");
      expect(notice).toBeInTheDocument();
      expect(notice).toHaveTextContent("Create order");
      expect(
        screen.getByRole("button", { name: /actions\.addResult/i })
      ).toBeDisabled();
    });

    it("warns about prerequisites outside the run without blocking", () => {
      renderWithQueryClient(
        <TestRunCaseDetails
          {...defaultProps}
          dependencyState={{
            blockedBy: [],
            notInRun: [{ repositoryCaseId: 77, name: "Elsewhere" }],
          }}
        />
      );

      const notice = screen.getByTestId("run-case-dependency-notice");
      expect(notice).toHaveTextContent("Elsewhere");
      expect(
        screen.getByRole("button", { name: /actions\.addResult/i })
      ).not.toBeDisabled();
    });

    it("renders no notice when the case has no dependency state", () => {
      renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
      expect(
        screen.queryByTestId("run-case-dependency-notice")
      ).not.toBeInTheDocument();
    });
  });

  it("renders navigation arrows (prev and next)", () => {
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    const prevBtn = screen.getByRole("button", {
      name: /actions\.previousCase/i,
    });
    const nextBtn = screen.getByRole("button", { name: /actions\.nextCase/i });
    expect(prevBtn).toBeInTheDocument();
    expect(nextBtn).toBeInTheDocument();
  });

  it("disables prev button when current case is first", () => {
    // caseId 42 is at index 0, so no prev
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    const prevBtn = screen.getByRole("button", {
      name: /actions\.previousCase/i,
    });
    expect(prevBtn).toBeDisabled();
  });

  it("enables next button when there is a next case", () => {
    // caseId 42 is at index 0 of 3, so next should be enabled
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    const nextBtn = screen.getByRole("button", { name: /actions\.nextCase/i });
    expect(nextBtn).not.toBeDisabled();
  });

  it("calls onNextCase with next case ID when next button is clicked", async () => {
    const user = userEvent.setup();
    const onNextCase = vi.fn();

    renderWithQueryClient(
      <TestRunCaseDetails {...defaultProps} onNextCase={onNextCase} />
    );

    const nextBtn = screen.getByRole("button", { name: /actions\.nextCase/i });
    await user.click(nextBtn);

    expect(onNextCase).toHaveBeenCalledWith(43);
  });

  it("calls onNextCase with previous case ID when prev button is clicked", async () => {
    const user = userEvent.setup();
    const onNextCase = vi.fn();

    // caseId 43 is at index 1, so prev = 42
    renderWithQueryClient(
      <TestRunCaseDetails
        {...defaultProps}
        caseId={43}
        testRunCaseId={102}
        onNextCase={onNextCase}
      />
    );

    const prevBtn = screen.getByRole("button", {
      name: /actions\.previousCase/i,
    });
    expect(prevBtn).not.toBeDisabled();
    await user.click(prevBtn);

    expect(onNextCase).toHaveBeenCalledWith(42);
  });

  it("renders the Edit Test Case button when onEditCase is provided", () => {
    renderWithQueryClient(
      <TestRunCaseDetails {...defaultProps} onEditCase={vi.fn()} />
    );
    expect(screen.getByTestId("run-case-edit-case")).toBeInTheDocument();
  });

  it("hides the Edit Test Case button when onEditCase is not provided", () => {
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    expect(screen.queryByTestId("run-case-edit-case")).not.toBeInTheDocument();
  });

  it("calls onEditCase when the Edit Test Case button is clicked", async () => {
    const user = userEvent.setup();
    const onEditCase = vi.fn();

    renderWithQueryClient(
      <TestRunCaseDetails {...defaultProps} onEditCase={onEditCase} />
    );

    await user.click(screen.getByTestId("run-case-edit-case"));

    expect(onEditCase).toHaveBeenCalledTimes(1);
  });

  describe("view result", () => {
    const caseWithResult = {
      ...mockTestCase,
      testRunCases: [{ id: 101, assignedTo: null, results: [{ id: 7 }] }],
    };
    const focusRequest = () =>
      screen.getByTestId("test-result-history").dataset.focusRequest;

    it("offers no result to view on a case without one in the run", () => {
      renderWithQueryClient(
        <TestRunCaseDetails {...defaultProps} showResult />
      );

      expect(
        screen.queryByTestId("run-case-view-result")
      ).not.toBeInTheDocument();
      expect(focusRequest()).toBe("0");
    });

    it("sends the reader to the result and records it in the URL", async () => {
      const user = userEvent.setup();
      const onShowResult = vi.fn();
      mockUseTestRunCaseDetail.mockReturnValue({
        data: caseWithResult,
        isLoading: false,
      });
      renderWithQueryClient(
        <TestRunCaseDetails {...defaultProps} onShowResult={onShowResult} />
      );
      expect(focusRequest()).toBe("0");

      await user.click(screen.getByTestId("run-case-view-result"));

      expect(focusRequest()).toBe("1");
      expect(onShowResult).toHaveBeenCalledTimes(1);
    });

    it("offers the result of a case that only automation ran", () => {
      mockUseFindManyJUnitTestResult.mockReturnValue({
        data: [{ status: mockSuccessStatus }],
      });
      renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);

      expect(screen.getByTestId("run-case-view-result")).toBeInTheDocument();
    });

    it("opens at the result when the URL asks for it", () => {
      mockUseTestRunCaseDetail.mockReturnValue({
        data: caseWithResult,
        isLoading: false,
      });
      renderWithQueryClient(
        <TestRunCaseDetails {...defaultProps} showResult />
      );

      expect(focusRequest()).toBe("1");
    });

    it("goes to the result again when the URL asks while the case is open", () => {
      mockUseTestRunCaseDetail.mockReturnValue({
        data: caseWithResult,
        isLoading: false,
      });
      const queryClient = new QueryClient();
      const panel = (showResult: boolean) => (
        <QueryClientProvider client={queryClient}>
          <TestRunCaseDetails {...defaultProps} showResult={showResult} />
        </QueryClientProvider>
      );
      const { rerender } = render(panel(false));
      expect(focusRequest()).toBe("0");

      rerender(panel(true));

      expect(focusRequest()).toBe("1");
    });

    it("opens at the one result the URL names", () => {
      mockUseTestRunCaseDetail.mockReturnValue({
        data: caseWithResult,
        isLoading: false,
      });
      renderWithQueryClient(
        <TestRunCaseDetails
          {...defaultProps}
          showResult
          showResultRef="manual-7"
        />
      );

      expect(focusRequest()).toBe("1");
      expect(
        screen.getByTestId("test-result-history").dataset.focusResult
      ).toBe("manual-7");
    });

    it("asks for a named result even before the case's results have loaded", () => {
      renderWithQueryClient(
        <TestRunCaseDetails
          {...defaultProps}
          showResult
          showResultRef="manual-7"
        />
      );

      expect(focusRequest()).toBe("1");
    });

    it("leaves a named result for the run's latest one through the URL", async () => {
      const user = userEvent.setup();
      const onShowResult = vi.fn();
      mockUseTestRunCaseDetail.mockReturnValue({
        data: caseWithResult,
        isLoading: false,
      });
      renderWithQueryClient(
        <TestRunCaseDetails
          {...defaultProps}
          showResult
          showResultRef="manual-7"
          onShowResult={onShowResult}
        />
      );

      await user.click(screen.getByTestId("run-case-view-result"));

      expect(onShowResult).toHaveBeenCalledTimes(1);
      expect(focusRequest()).toBe("1");
    });

    it("stays available on a completed run", () => {
      mockUseTestRunCaseDetail.mockReturnValue({
        data: caseWithResult,
        isLoading: false,
      });
      renderWithQueryClient(
        <TestRunCaseDetails {...defaultProps} isCompleted={true} />
      );

      expect(screen.getByTestId("run-case-view-result")).toBeEnabled();
    });
  });

  describe("status as the latest result", () => {
    const result = (overrides: Record<string, unknown>) => ({
      id: 7,
      statusId: mockSuccessStatus.id,
      iterationId: null,
      executedAt: "2026-01-02T10:00:00.000Z",
      ...overrides,
    });
    const withResults = (results: unknown[]) =>
      mockUseTestRunCaseDetail.mockReturnValue({
        data: {
          ...mockTestCase,
          testRunCases: [{ id: 101, assignedTo: null, results }],
        },
        isLoading: false,
      });
    const statusControl = () => screen.getByTestId("run-case-status");
    const passed = { ...defaultProps, currentStatus: mockSuccessStatus };

    it("says so when the status is the newest result's", () => {
      withResults([
        result({ id: 6, statusId: 99, executedAt: "2026-01-01T10:00:00.000Z" }),
        result({}),
      ]);
      renderWithQueryClient(<TestRunCaseDetails {...passed} />);

      expect(statusControl()).toHaveAttribute("data-latest-result", "true");
    });

    it("says nothing when the status is not the newest result's", () => {
      withResults([result({ statusId: 99 })]);
      renderWithQueryClient(<TestRunCaseDetails {...passed} />);

      expect(statusControl()).not.toHaveAttribute("data-latest-result");
    });

    it("says nothing for a status recorded without a result", () => {
      renderWithQueryClient(<TestRunCaseDetails {...passed} />);

      expect(statusControl()).not.toHaveAttribute("data-latest-result");
    });

    it("says nothing for a parameterized case, whose status is a rollup", () => {
      withResults([result({ iterationId: 4 })]);
      renderWithQueryClient(<TestRunCaseDetails {...passed} />);

      expect(statusControl()).not.toHaveAttribute("data-latest-result");
    });

    it("counts an automated result imported after the tester's", () => {
      withResults([result({ statusId: 99 })]);
      mockUseFindManyJUnitTestResult.mockReturnValue({
        data: [
          { createdAt: "2026-01-03T10:00:00.000Z", status: mockSuccessStatus },
        ],
      });
      renderWithQueryClient(<TestRunCaseDetails {...passed} />);

      expect(statusControl()).toHaveAttribute("data-latest-result", "true");
    });
  });

  it("shows case position indicator (1 of N)", () => {
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    // caseId=42 is index 0, so "1 of 3"
    expect(screen.getByText(/1/)).toBeInTheDocument();
    expect(screen.getByTitle(/Index: 0/i)).toBeInTheDocument();
  });

  describe("filtered paging", () => {
    it("shows no filter icon when the run case list is not filtered", () => {
      renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
      expect(screen.queryByTestId("run-paging-filtered")).toBeNull();
    });

    it("says how many of the run's cases are paged through", () => {
      renderWithQueryClient(
        <TestRunCaseDetails
          {...defaultProps}
          pagingFilter={{ totalInRun: 9, filters: ["Assigned To: Is me"] }}
        />
      );
      expect(screen.getByTestId("run-paging-filtered")).toHaveAttribute(
        "aria-label",
        "runs.pagingFiltered.some"
      );
    });

    it("says all cases when the filter leaves none out", () => {
      renderWithQueryClient(
        <TestRunCaseDetails
          {...defaultProps}
          pagingFilter={{
            totalInRun: mockTestRunCasesData.length,
            filters: ["Status: Is Pending"],
          }}
        />
      );
      expect(screen.getByTestId("run-paging-filtered")).toHaveAttribute(
        "aria-label",
        "runs.pagingFiltered.all"
      );
    });
  });

  it("shows transitioning overlay when isTransitioning is true", () => {
    renderWithQueryClient(
      <TestRunCaseDetails {...defaultProps} isTransitioning={true} />
    );
    expect(screen.getByTestId("loading-spinner")).toBeInTheDocument();
  });

  it("renders tags when test case has tags", () => {
    const testCaseWithTags = {
      ...mockTestCase,
      caseTags: [
        { tag: { id: 1, name: "smoke" } },
        { tag: { id: 2, name: "regression" } },
      ],
    };
    mockUseTestRunCaseDetail.mockReturnValue({
      data: testCaseWithTags,
      isLoading: false,
    });

    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    expect(screen.getByTestId("tags-list")).toBeInTheDocument();
    expect(screen.getByTestId("tags-list")).toHaveTextContent("smoke");
  });

  it("renders issues when test case has issues", () => {
    const testCaseWithIssues = {
      ...mockTestCase,
      caseIssues: [{ issue: { id: 1, name: "BUG-001", externalId: "ext-1" } }],
    };
    mockUseTestRunCaseDetail.mockReturnValue({
      data: testCaseWithIssues,
      isLoading: false,
    });

    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    expect(screen.getByTestId("issues-list")).toBeInTheDocument();
  });

  it("renders field values for non-empty custom fields", () => {
    const testCaseWithFields = {
      ...mockTestCase,
      template: {
        id: 1,
        templateName: "Default",
        caseFields: [
          {
            caseFieldId: 10,
            order: 1,
            caseField: {
              id: 10,
              displayName: "Priority",
              defaultValue: null,
              type: { type: "Text Short" },
              fieldOptions: [],
            },
          },
        ],
      },
      caseFieldValues: [
        {
          id: 1,
          fieldId: 10,
          value: "High",
          field: {
            id: 10,
            displayName: "Priority",
            type: { type: "Text Short" },
          },
        },
      ],
    };
    mockUseTestRunCaseDetail.mockReturnValue({
      data: testCaseWithFields,
      isLoading: false,
    });

    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    expect(screen.getByTestId("field-value-renderer")).toBeInTheDocument();
  });

  it("opens Add Result modal when Add Result button is clicked", async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);

    const addResultBtn = screen.getByRole("button", {
      name: /actions\.addResult/i,
    });
    await user.click(addResultBtn);

    expect(screen.getByTestId("add-result-modal")).toBeInTheDocument();
  });

  describe("execution time", () => {
    const timerKey = executionTimerKey(10, 101);

    beforeEach(() => {
      window.sessionStorage.clear();
      resetExecutionTimersForTest();
    });

    it("times the case while a result can be recorded on it", () => {
      renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
      expect(screen.getByTestId("time-tracker")).toHaveAttribute(
        "data-running",
        "true"
      );
    });

    it("times nothing on a completed run", () => {
      renderWithQueryClient(
        <TestRunCaseDetails {...defaultProps} isCompleted={true} />
      );
      expect(screen.queryByTestId("time-tracker")).not.toBeInTheDocument();
    });

    it("times nothing for a user who cannot add results", () => {
      mockUseProjectPermissions.mockReturnValue({
        permissions: { canAddEdit: false, canView: true, canDelete: false },
        isLoading: false,
      });
      renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
      expect(screen.queryByTestId("time-tracker")).not.toBeInTheDocument();
    });

    it("leaves an iteration to its own result panel", () => {
      renderWithQueryClient(
        <TestRunCaseDetails
          {...defaultProps}
          hasIterations
          activeIterationId={5}
        />
      );
      expect(screen.queryByTestId("time-tracker")).not.toBeInTheDocument();
    });

    it("saves the tracked time with Pass & Next and starts the clock over", async () => {
      setExecutionTimer(timerKey, 95);
      global.fetch = vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ result: { id: 1 } }),
        })
      ) as any;
      const user = userEvent.setup();
      renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);

      await user.click(
        screen.getByRole("button", { name: /actions\.passAndNext/i })
      );

      await waitFor(() => {
        const submit = vi
          .mocked(global.fetch)
          .mock.calls.find(([url]) => String(url).includes("submit-result"));
        expect(submit).toBeDefined();
        expect(JSON.parse(submit![1]!.body as string).elapsed).toBe(95);
      });
      await waitFor(() => expect(readExecutionTimer(timerKey)).toBeLessThan(5));
    });

    it("keeps the tracked time when the result is not saved", async () => {
      setExecutionTimer(timerKey, 95);
      global.fetch = vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: "nope" }),
        })
      ) as any;
      const user = userEvent.setup();
      renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);

      await user.click(
        screen.getByRole("button", { name: /actions\.passAndNext/i })
      );

      await waitFor(() => expect(global.fetch).toHaveBeenCalled());
      expect(readExecutionTimer(timerKey)).toBe(95);
    });
  });

  it("renders status dropdown with available statuses", () => {
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    // Status selector shows current status name
    expect(screen.getByText("Untested")).toBeInTheDocument();
  });

  it("renders linked cases panel", () => {
    renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);
    expect(screen.getByTestId("linked-cases-panel")).toBeInTheDocument();
  });

  // Automated runs (JUnit, TestNG, Mocha, etc.) record their outcome in
  // JUnitTestResult and never denormalise it onto TestRunCases.statusId, so
  // `currentStatus` arrives null for a case that has in fact executed. Users
  // reach this sheet straight from the Latest Results chips, which include
  // JUnit executions — so without the fallback, clicking a passing result
  // opened a sheet reading "Untested".
  describe("automated run status fallback", () => {
    it("shows the latest automated result when the run-case has no status", () => {
      mockUseFindManyJUnitTestResult.mockReturnValue({
        data: [{ status: mockSuccessStatus }],
      });

      renderWithQueryClient(
        <TestRunCaseDetails {...defaultProps} currentStatus={null} />
      );

      expect(screen.getByText(mockSuccessStatus.name)).toBeInTheDocument();
      expect(screen.queryByText("Untested")).not.toBeInTheDocument();
    });

    it("reads Pending when an open run's case has no result in either source", () => {
      mockUseFindManyJUnitTestResult.mockReturnValue({ data: [] });

      renderWithQueryClient(
        <TestRunCaseDetails {...defaultProps} currentStatus={null} />
      );

      // The label is its own, not the Untested status's stored name.
      expect(screen.getByText("common.status.pending")).toBeInTheDocument();
      expect(screen.queryByText("Untested")).not.toBeInTheDocument();
      expect(
        document.querySelector("[data-status-unfilled]")
      ).toBeInTheDocument();
    });

    it("reads Untested for the same case once the run is completed", () => {
      mockUseFindManyJUnitTestResult.mockReturnValue({ data: [] });

      renderWithQueryClient(
        <TestRunCaseDetails
          {...defaultProps}
          currentStatus={null}
          isCompleted={true}
        />
      );

      expect(screen.getByText("common.labels.untested")).toBeInTheDocument();
      expect(
        screen.queryByText("common.status.pending")
      ).not.toBeInTheDocument();
      expect(document.querySelector("[data-status-unfilled]")).toBeNull();
    });

    it("prefers the run-case's own status over an automated result", () => {
      mockUseFindManyJUnitTestResult.mockReturnValue({
        data: [{ status: mockSuccessStatus }],
      });

      renderWithQueryClient(<TestRunCaseDetails {...defaultProps} />);

      expect(screen.getByText("Untested")).toBeInTheDocument();
    });
  });
});
