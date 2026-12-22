import { fireEvent, render, screen } from "@testing-library/react";
import { contrastRatio } from "~/utils/contrastingTextColor";
import { beforeEach, describe, expect, it, vi } from "vitest";

// --- vi.hoisted for stable mock refs ---
const mockUseTranslations = vi.hoisted(() => vi.fn());
const mockFetch = vi.hoisted(() => vi.fn());

// --- Mocks ---
vi.mock("next-intl", () => ({
  useTranslations: mockUseTranslations,
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock("~/lib/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

let mockIsProjectAdmin = true;
// The user's Milestones permissions in the project; null means none resolved.
let mockPermissions: {
  canAddEdit: boolean;
  canDelete: boolean;
  canClose: boolean;
} | null = null;
vi.mock("~/hooks/useProjectPermissions", () => ({
  useProjectPermissions: () => ({
    permissions: mockPermissions,
    isProjectAdmin: mockIsProjectAdmin,
    isLoading: false,
  }),
}));

vi.stubGlobal("fetch", mockFetch);

// Mock sub-components that fetch data or have complex deps
vi.mock("@/components/MilestoneSummary", () => ({
  MilestoneSummary: ({ milestoneId, meta }: any) => (
    <div data-testid="milestone-summary" data-milestone={milestoneId}>
      {meta}
    </div>
  ),
}));

vi.mock("@/components/MilestoneForecastChips", () => ({
  MilestoneForecastChips: ({ milestoneId }: any) => (
    <div data-testid="milestone-forecast" data-milestone={milestoneId} />
  ),
}));

vi.mock("~/components/LoadingSpinner", () => ({
  default: ({ className }: any) => (
    <span data-testid="loading-spinner" className={className} />
  ),
}));

vi.mock("@/components/ForecastDisplay", () => ({
  ForecastDisplay: ({ seconds, type }: any) => (
    <div data-testid={`forecast-${type}`} data-seconds={seconds} />
  ),
}));

vi.mock("@/components/DateCalendarDisplay", () => ({
  CalendarDisplay: ({ date, dateOnly }: any) => (
    <div data-testid="calendar-display" data-date-only={String(dateOnly)}>
      {String(date)}
    </div>
  ),
}));

vi.mock("@/components/DateTextDisplay", () => ({
  DateTextDisplay: ({ startDate, endDate, isCompleted }: any) => (
    <div
      data-testid="date-text-display"
      data-start={String(startDate)}
      data-end={String(endDate)}
      data-completed={String(isCompleted)}
    />
  ),
}));

vi.mock("@/components/TextFromJson", () => ({
  default: ({ jsonString }: any) => (
    <span data-testid="text-from-json">{jsonString || ""}</span>
  ),
}));

// Mock shadcn/ui badge
// `variant` is the only prop the real Badge consumes rather than forwards;
// everything else is spread, so data-* attributes reach the DOM the way they
// do in the app. An enumerating mock dropped `data-status-surface` silently.
vi.mock("@/components/ui/badge", () => ({
  Badge: ({
    children,
    variant: _variant,
    "data-testid": dataTestId,
    ...rest
  }: any) => (
    <span data-testid={dataTestId ?? "status-badge"} {...rest}>
      {children}
    </span>
  ),
}));

// Mock shadcn/ui button
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onClick, variant, size, className }: any) => (
    <button
      data-testid="action-button"
      data-variant={variant}
      data-size={size}
      className={className}
      onClick={onClick}
    >
      {children}
    </button>
  ),
}));

// Mock DropdownMenu — render items always visible for easier testing
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children, modal }: any) => (
    <div data-testid="dropdown-menu" data-modal={String(modal)}>
      {children}
    </div>
  ),
  DropdownMenuTrigger: ({ children, _asChild }: any) => (
    <div data-testid="dropdown-trigger">{children}</div>
  ),
  DropdownMenuContent: ({ children }: any) => (
    <div data-testid="dropdown-content">{children}</div>
  ),
  DropdownMenuGroup: ({ children }: any) => (
    <div data-testid="dropdown-group">{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onSelect,
    onClick,
    disabled,
    className,
    "data-testid": testId,
  }: any) => (
    <div
      data-testid={testId ?? "dropdown-item"}
      data-disabled={String(!!disabled)}
      aria-disabled={disabled ? "true" : undefined}
      className={className}
      onClick={() => {
        onSelect?.();
        onClick?.();
      }}
      role="menuitem"
    >
      {children}
    </div>
  ),
}));

import MilestoneItemCard from "./MilestoneItemCard";
import type { MilestonesWithTypes, ColorMap } from "~/utils/milestoneUtils";

// Mock admin session
const adminSession = {
  user: { id: "user-1", access: "ADMIN", preferences: {} },
} as any;

// Mock project admin session
const projectAdminSession = {
  user: { id: "user-2", access: "PROJECTADMIN", preferences: {} },
} as any;

// Mock regular user session
const regularSession = {
  user: { id: "user-3", access: "USER", preferences: {} },
} as any;

// Mock colorMap
const mockColorMap: ColorMap = {
  started: { dark: "#1a7f37", light: "#dcffe4" },
  unscheduled: { dark: "#24292f", light: "#f6f8fa" },
  pastDue: { dark: "#cf222e", light: "#ffebe9" },
  upcoming: { dark: "#0969da", light: "#ddf4ff" },
  delayed: { dark: "#9a6700", light: "#fff8c5" },
  completed: { dark: "#24292f", light: "#f6f8fa" },
};

// Helper to create a base milestone
const createMilestone = (
  overrides: Partial<MilestonesWithTypes> = {}
): MilestonesWithTypes =>
  ({
    id: 1,
    name: "Test Milestone",
    note: null,
    isStarted: false,
    isCompleted: false,
    startedAt: null,
    completedAt: null,
    parentId: null,
    projectId: 42,
    milestoneTypeId: 1,
    isDeleted: false,
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2024-01-01"),
    milestoneType: {
      id: 1,
      name: "Sprint",
      projectId: 42,
      isDeleted: false,
      createdAt: new Date("2024-01-01"),
      updatedAt: new Date("2024-01-01"),
      icon: null,
      iconId: null,
    },
    children: [],
    ...overrides,
  }) as any;

// Default callback mocks
const mockCallbacks = () => ({
  onOpenCompleteDialog: vi.fn(),
  onStartMilestone: vi.fn().mockResolvedValue(undefined),
  onStopMilestone: vi.fn().mockResolvedValue(undefined),
  onReopenMilestone: vi.fn().mockResolvedValue(undefined),
  onOpenEditModal: vi.fn(),
  onOpenDeleteModal: vi.fn(),
  isParentCompleted: vi.fn().mockReturnValue(false),
});

beforeEach(() => {
  mockIsProjectAdmin = true;
  // Translation: return last key segment
  mockUseTranslations.mockReturnValue((key: string, _opts?: any) => {
    const parts = key.split(".");
    return parts[parts.length - 1];
  });

  // Default fetch for forecast: return no forecast data
  mockFetch.mockResolvedValue({
    ok: false,
    status: 404,
    json: async () => ({}),
  });
});

describe("MilestoneItemCard", () => {
  describe("null rendering", () => {
    it("returns null when session is null", () => {
      const milestone = createMilestone();
      const cbs = mockCallbacks();
      const { container } = render(
        <MilestoneItemCard
          milestone={milestone}
          session={null}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );
      expect(container.firstChild).toBeNull();
    });

    it("returns null when colorMap is null", () => {
      const milestone = createMilestone();
      const cbs = mockCallbacks();
      const { container } = render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={null}
          theme="light"
          {...cbs}
        />
      );
      expect(container.firstChild).toBeNull();
    });
  });

  describe("basic rendering", () => {
    it("renders the milestone name", () => {
      const milestone = createMilestone({ name: "My Sprint" });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );
      expect(screen.getByText("My Sprint")).toBeDefined();
    });

    it("renders the status badge", () => {
      const milestone = createMilestone();
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );
      expect(screen.getByTestId("status-badge")).toBeDefined();
    });

    it("renders MilestoneSummary with milestone id", () => {
      const milestone = createMilestone({ id: 99 });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );
      const summary = screen.getByTestId("milestone-summary");
      expect(summary.getAttribute("data-milestone")).toBe("99");
    });

    it("renders the remaining-effort forecast for the milestone", () => {
      const milestone = createMilestone({ id: 99 });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );
      const forecast = screen.getByTestId("milestone-forecast");
      expect(forecast.getAttribute("data-milestone")).toBe("99");
    });
  });

  describe("calendar blocks", () => {
    const renderWithDates = (externalKind: "RELEASE" | "ITERATION" | null) => {
      render(
        <MilestoneItemCard
          milestone={createMilestone({
            startedAt: new Date("2026-11-01T00:00:00.000Z"),
            completedAt: new Date("2026-12-15T00:00:00.000Z"),
            externalKind,
          } as any)}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...mockCallbacks()}
        />
      );
      return screen
        .getAllByTestId("calendar-display")
        .map((block) => block.getAttribute("data-date-only"));
    };

    it.each([{ externalKind: null }, { externalKind: "RELEASE" as const }])(
      "reads both the start and the due block as calendar days when externalKind is $externalKind",
      ({ externalKind }) => {
        expect(renderWithDates(externalKind)).toEqual(["true", "true"]);
      }
    );

    it("keeps both blocks of a sprint on the reader's clock", () => {
      expect(renderWithDates("ITERATION")).toEqual(["false", "false"]);
    });
  });

  describe("dropdown visibility by session access", () => {
    it("shows dropdown menu for ADMIN user", () => {
      const milestone = createMilestone();
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );
      expect(screen.getByTestId("dropdown-menu")).toBeDefined();
    });

    it("does not open the menu for a system PROJECTADMIN without permissions in the project", () => {
      const milestone = createMilestone();
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={projectAdminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );
      expect(screen.queryByTestId("dropdown-menu")).toBeNull();
    });

    it("offers each action by the project's Milestones permissions, not by system access", () => {
      const cbs = mockCallbacks();
      const renderFor = (
        permissions: NonNullable<typeof mockPermissions>,
        overrides: Record<string, unknown>
      ) => {
        mockPermissions = permissions;
        const view = render(
          <MilestoneItemCard
            milestone={createMilestone(overrides)}
            session={regularSession}
            projectId={42}
            colorMap={mockColorMap}
            theme="light"
            {...cbs}
          />
        );
        // The translation stub prints the last part of each key.
        const offered = new Set(
          ["stop", "edit", "complete", "delete", "reopen"].filter(
            (label) => view.queryByText(label, { exact: true }) !== null
          )
        );
        view.unmount();
        mockPermissions = null;
        return offered;
      };
      const started = { isStarted: true, isCompleted: false };

      // Add/Edit alone: stop and edit, no complete, no delete.
      expect(
        renderFor(
          { canAddEdit: true, canDelete: false, canClose: false },
          started
        )
      ).toEqual(new Set(["stop", "edit"]));

      // Complete with Add/Edit: complete is offered too.
      expect(
        renderFor(
          { canAddEdit: true, canDelete: false, canClose: true },
          started
        )
      ).toEqual(new Set(["stop", "edit", "complete"]));

      // Delete alone: only delete.
      expect(
        renderFor(
          { canAddEdit: false, canDelete: true, canClose: false },
          started
        )
      ).toEqual(new Set(["delete"]));

      // Reopening takes both Complete and Add/Edit.
      const completed = { isStarted: true, isCompleted: true };
      expect(
        renderFor(
          { canAddEdit: true, canDelete: false, canClose: false },
          completed
        ).has("reopen")
      ).toBe(false);
      expect(
        renderFor(
          { canAddEdit: true, canDelete: false, canClose: true },
          completed
        ).has("reopen")
      ).toBe(true);
    });

    it("hides dropdown menu for regular USER", () => {
      const milestone = createMilestone();
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={regularSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );
      expect(screen.queryByTestId("dropdown-menu")).toBeNull();
    });
  });

  describe("dropdown actions for not-started milestone", () => {
    it("shows Start action when milestone is not started and not completed", () => {
      const milestone = createMilestone({
        isStarted: false,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("start"))).toBe(true);
    });

    it("does not show Complete or Stop actions when milestone is not started", () => {
      const milestone = createMilestone({
        isStarted: false,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("complete"))).toBe(false);
      expect(itemTexts.some((t) => t?.includes("stop"))).toBe(false);
    });

    it("shows Edit and Delete actions for not-started milestone", () => {
      const milestone = createMilestone({
        isStarted: false,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("edit"))).toBe(true);
      expect(itemTexts.some((t) => t?.includes("delete"))).toBe(true);
    });

    it("calls onStartMilestone when Start is clicked", () => {
      const milestone = createMilestone({
        isStarted: false,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const startItem = items.find((el) => el.textContent?.includes("start"));
      expect(startItem).toBeDefined();
      fireEvent.click(startItem!);
      expect(cbs.onStartMilestone).toHaveBeenCalledWith(milestone);
    });
  });

  describe("dropdown actions for started milestone", () => {
    it("shows Complete and Stop actions when milestone is started", () => {
      const milestone = createMilestone({
        isStarted: true,
        isCompleted: false,
        startedAt: new Date("2024-01-01"),
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("complete"))).toBe(true);
      expect(itemTexts.some((t) => t?.includes("stop"))).toBe(true);
    });

    it("does not show Start action when milestone is started", () => {
      const milestone = createMilestone({
        isStarted: true,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("start"))).toBe(false);
    });

    it("calls onOpenCompleteDialog when Complete is clicked", () => {
      const milestone = createMilestone({
        isStarted: true,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const completeItem = items.find((el) =>
        el.textContent?.includes("complete")
      );
      fireEvent.click(completeItem!);
      expect(cbs.onOpenCompleteDialog).toHaveBeenCalledWith(milestone);
    });

    it("calls onStopMilestone when Stop is clicked", () => {
      const milestone = createMilestone({
        isStarted: true,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const stopItem = items.find((el) => el.textContent?.includes("stop"));
      fireEvent.click(stopItem!);
      expect(cbs.onStopMilestone).toHaveBeenCalledWith(milestone);
    });
  });

  describe("dropdown actions for completed milestone", () => {
    it("shows Reopen action when milestone is completed", () => {
      const milestone = createMilestone({
        isCompleted: true,
        isStarted: false,
        completedAt: new Date("2024-03-01"),
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("reopen"))).toBe(true);
    });

    it("does not show Start or Stop actions for completed milestone", () => {
      const milestone = createMilestone({
        isCompleted: true,
        isStarted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("start"))).toBe(false);
      expect(itemTexts.some((t) => t?.includes("stop"))).toBe(false);
    });

    it("calls onReopenMilestone when Reopen is clicked", () => {
      const milestone = createMilestone({
        isCompleted: true,
        isStarted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const reopenItem = items.find((el) => el.textContent?.includes("reopen"));
      fireEvent.click(reopenItem!);
      expect(cbs.onReopenMilestone).toHaveBeenCalledWith(milestone);
    });

    it("disables Reopen when parent is completed", () => {
      const milestone = createMilestone({
        isCompleted: true,
        isStarted: false,
        parentId: 10,
      });
      const cbs = mockCallbacks();
      cbs.isParentCompleted.mockReturnValue(true);
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const reopenItem = items.find((el) => el.textContent?.includes("reopen"));
      expect(reopenItem?.getAttribute("data-disabled")).toBe("true");
    });
  });

  describe("synced milestone (integrationId != null) action gating", () => {
    it("offers Start again once the milestone is converted to local", () => {
      const milestone = createMilestone({
        integrationId: 5,
        externalId: "10001",
        detachedAt: new Date("2026-11-27T17:20:21.000Z"),
        isStarted: false,
        isCompleted: false,
      } as any);
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...mockCallbacks()}
        />
      );

      const itemTexts = screen
        .getAllByTestId("dropdown-item")
        .map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("start"))).toBe(true);
    });

    it("hides Start for a synced not-started milestone but keeps Edit and Delete", () => {
      const milestone = createMilestone({
        integrationId: 5,
        externalId: "10001",
        isStarted: false,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("start"))).toBe(false);
      expect(itemTexts.some((t) => t?.includes("edit"))).toBe(true);
      expect(itemTexts.some((t) => t?.includes("delete"))).toBe(true);
    });

    it("hides Stop and Complete for a synced started milestone", () => {
      const milestone = createMilestone({
        integrationId: 5,
        externalId: "10001",
        isStarted: true,
        isCompleted: false,
        startedAt: new Date("2024-01-01"),
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("stop"))).toBe(false);
      expect(itemTexts.some((t) => t?.includes("complete"))).toBe(false);
    });

    it("hides Reopen for a synced completed milestone", () => {
      const milestone = createMilestone({
        integrationId: 5,
        externalId: "10001",
        isStarted: false,
        isCompleted: true,
        completedAt: new Date("2024-03-01"),
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("reopen"))).toBe(false);
      expect(itemTexts.some((t) => t?.includes("edit"))).toBe(true);
      expect(itemTexts.some((t) => t?.includes("delete"))).toBe(true);
    });

    it("still shows the state-mutating actions for a local (non-synced) milestone", () => {
      const milestone = createMilestone({
        integrationId: null,
        isStarted: true,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const itemTexts = items.map((el) => el.textContent);
      expect(itemTexts.some((t) => t?.includes("stop"))).toBe(true);
      expect(itemTexts.some((t) => t?.includes("complete"))).toBe(true);
    });
  });

  describe("callback invocations", () => {
    it("calls onOpenEditModal when Edit is clicked", () => {
      const milestone = createMilestone({
        isStarted: false,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const editItem = items.find((el) => el.textContent?.includes("edit"));
      fireEvent.click(editItem!);
      expect(cbs.onOpenEditModal).toHaveBeenCalledWith(milestone);
    });

    it("calls onOpenDeleteModal when Delete is clicked", () => {
      const milestone = createMilestone({
        isStarted: false,
        isCompleted: false,
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      const items = screen.getAllByTestId("dropdown-item");
      const deleteItem = items.find((el) => el.textContent?.includes("delete"));
      fireEvent.click(deleteItem!);
      expect(cbs.onOpenDeleteModal).toHaveBeenCalledWith(milestone);
    });
  });

  describe("external tracker link safety", () => {
    // The badge (shared MilestoneSourceBadge) is a DropdownMenu trigger
    // (D-09); the open-in-tracker action now lives in its menu. This test
    // file's DropdownMenu mock (above) always renders content, so no
    // explicit "open" interaction is needed to reach the menu item.

    it("opens an https externalUrl in a new tab with noopener,noreferrer", () => {
      const openSpy = vi
        .spyOn(window, "open")
        .mockImplementation(() => null as any);
      const milestone = createMilestone({
        integrationId: 5,
        externalId: "10001",
        externalUrl: "https://jira.example.com/versions/10001",
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      expect(
        screen.getByTestId("milestone-open-in-tracker")
      ).toBeInTheDocument();
      fireEvent.click(screen.getByTestId("milestone-source-menu-open"));
      expect(openSpy).toHaveBeenCalledWith(
        "https://jira.example.com/versions/10001",
        "_blank",
        "noopener,noreferrer"
      );
      openSpy.mockRestore();
    });

    it("does not render the open button for a javascript: externalUrl", () => {
      const milestone = createMilestone({
        integrationId: 5,
        externalId: "10001",
        externalUrl: "javascript:alert(1)",
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      expect(screen.queryByTestId("milestone-open-in-tracker")).toBeNull();
    });

    it("does not render the open button for a non-http scheme", () => {
      const milestone = createMilestone({
        integrationId: 5,
        externalId: "10001",
        externalUrl: "data:text/html,<script>alert(1)</script>",
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          {...cbs}
        />
      );

      expect(screen.queryByTestId("milestone-open-in-tracker")).toBeNull();
    });

    it("renders no unlink menu item for a non-project-admin, but still opens the tracker on click", () => {
      mockIsProjectAdmin = false;
      const openSpy = vi
        .spyOn(window, "open")
        .mockImplementation(() => null as any);
      const milestone = createMilestone({
        integrationId: 5,
        externalId: "10001",
        externalUrl: "https://jira.example.com/versions/10001",
      });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          projectId={42}
          {...cbs}
        />
      );

      expect(screen.queryByTestId("milestone-source-menu-unlink")).toBeNull();
      fireEvent.click(screen.getByTestId("milestone-source-badge"));
      expect(openSpy).toHaveBeenCalledWith(
        "https://jira.example.com/versions/10001",
        "_blank",
        "noopener,noreferrer"
      );
      openSpy.mockRestore();
    });
  });

  describe("level prop", () => {
    it("applies margin-left based on level prop", () => {
      const milestone = createMilestone();
      const cbs = mockCallbacks();
      const { container } = render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          level={2}
          {...cbs}
        />
      );
      const card = container.firstChild as HTMLElement;
      expect(card.style.marginInlineStart).toBe("40px");
    });

    it("applies no margin-left when level=0 (default)", () => {
      const milestone = createMilestone();
      const cbs = mockCallbacks();
      const { container } = render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          level={0}
          {...cbs}
        />
      );
      const card = container.firstChild as HTMLElement;
      expect(card.style.marginInlineStart).toBe("0px");
    });
  });

  describe("projectId prop", () => {
    it("renders with projectId when provided", () => {
      const milestone = createMilestone({ id: 5 });
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={milestone}
          session={adminSession}
          colorMap={mockColorMap}
          theme="light"
          projectId={42}
          {...cbs}
        />
      );
      const summary = screen.getByTestId("milestone-summary");
      expect(summary.getAttribute("data-milestone")).toBe("5");
    });
  });
  describe("status badge contrast", () => {
    // The badge is painted with an admin-chosen colour, so no fixed ink is
    // safe on it. This card was the one status surface still setting
    // `text-foreground`: in the dark themes that put the theme's own ink
    // (#bfd1e3) on the mid shade of every status colour, 2.4-3.0:1.
    it.each([
      ["light" as const],
      ["dark" as const],
      ["accessibledark" as const],
    ])("pairs ink with the fill in the %s theme", (theme) => {
      const cbs = mockCallbacks();
      render(
        <MilestoneItemCard
          milestone={createMilestone()}
          session={adminSession}
          colorMap={mockColorMap}
          theme={theme}
          {...cbs}
        />
      );
      const badge = screen.getByTestId("status-badge");

      // Ink is set alongside the fill, not inherited from the surface.
      expect(badge.style.color).not.toBe("");
      expect(badge.className).not.toContain("text-foreground");
      // ...and published for the accessible themes to re-derive strictly.
      expect(badge.getAttribute("data-status-surface")).not.toBeNull();

      expect(
        contrastRatio(badge.style.color, badge.style.backgroundColor)
      ).toBeGreaterThanOrEqual(4.5);
    });
  });
});
