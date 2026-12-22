import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// --- vi.hoisted for variables used in vi.mock factories ---
const mockUseSession = vi.hoisted(() => vi.fn());
const mockUseTranslations = vi.hoisted(() => vi.fn());
const mockUseParams = vi.hoisted(() => vi.fn());
const mockUsePathname = vi.hoisted(() => vi.fn());
const mockUseProjectPermissions = vi.hoisted(() => vi.fn());
const projectFlags = vi.hoisted(() => ({ requirementsEnabled: true }));

// Stable return object for useProjectPermissions — prevents infinite re-renders
const stablePermissions = vi.hoisted(() => ({
  permissions: { canAddEdit: true, canDelete: true, canClose: true },
  isProjectAdmin: true,
  isLoading: false,
  error: null,
}));

// --- Mocks ---
vi.mock("next-auth/react", () => ({
  useSession: mockUseSession,
}));

vi.mock("next-intl", () => ({
  useTranslations: mockUseTranslations,
}));

vi.mock("next/navigation", () => ({
  useParams: mockUseParams,
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("~/lib/navigation", () => ({
  Link: ({ href, id, className, children, ...rest }: any) => (
    <a href={href} id={id} className={className} {...rest}>
      {children}
    </a>
  ),
  usePathname: mockUsePathname,
}));

vi.mock("~/hooks/useProjectPermissions", () => ({
  useProjectPermissions: mockUseProjectPermissions,
}));

// The Requirements entry is gated on the project's own opt-in, so the menu
// reads one field off the project. Held in a mutable box rather than a fixed
// return so a single test can flip it and assert the entry disappears.
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    projects: {
      useFindUnique: () => ({
        data: { requirementsEnabled: projectFlags.requirementsEnabled },
      }),
    },
  }),
}));

// Mock ProjectDropdownMenu as a simple div
vi.mock("@/components/ProjectDropdownMenu", () => ({
  ProjectDropdownMenu: ({ isCollapsed }: any) => (
    <div
      data-testid="project-dropdown-menu"
      data-collapsed={String(isCollapsed)}
    />
  ),
}));

// Mock shadcn/ui card
vi.mock("@/components/ui/card", () => ({
  Card: ({ className, children, shadow }: any) => (
    <div data-testid="menu-card" data-shadow={shadow} className={className}>
      {children}
    </div>
  ),
  CardContent: ({ className, children }: any) => (
    <div className={className}>{children}</div>
  ),
  CardHeader: ({ className, children }: any) => (
    <div className={className}>{children}</div>
  ),
  CardTitle: ({ children }: any) => <div>{children}</div>,
}));

// Mock Accordion components
vi.mock("@/components/ui/accordion", () => ({
  Accordion: ({ children, value, onValueChange }: any) => (
    <div
      data-testid="accordion"
      data-value={JSON.stringify(value)}
      onClick={() => onValueChange?.([])}
    >
      {children}
    </div>
  ),
  AccordionItem: ({ children, value, "data-testid": testId }: any) => (
    <div data-testid={testId || `accordion-item-${value}`} data-value={value}>
      {children}
    </div>
  ),
  AccordionTrigger: ({ children, className }: any) => (
    <button data-testid="accordion-trigger" className={className}>
      {children}
    </button>
  ),
  AccordionContent: ({ children }: any) => (
    <div data-testid="accordion-content">{children}</div>
  ),
}));

// Mock button variants
vi.mock("@/components/ui/button", () => ({
  buttonVariants: () => "btn",
}));

// Mock Tooltip
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: any) => <div>{children}</div>,
  TooltipProvider: ({ children }: any) => <div>{children}</div>,
  TooltipTrigger: ({ children, asChild }: any) => (
    <div data-asChild={asChild}>{children}</div>
  ),
  TooltipContent: ({ children }: any) => (
    <div data-testid="tooltip-content">{children}</div>
  ),
}));

import ProjectsMenu from "./ProjectMenu";

const mockAdminSession = {
  data: {
    user: {
      id: "user-admin",
      access: "ADMIN",
      preferences: {},
    },
  },
  status: "authenticated",
};

const mockRegularSession = {
  data: {
    user: {
      id: "user-regular",
      access: "USER",
      preferences: {},
    },
  },
  status: "authenticated",
};

beforeEach(() => {
  // Default: admin user so settings section is visible
  mockUseSession.mockReturnValue(mockAdminSession);

  // useTranslations returns last key segment
  mockUseTranslations.mockReturnValue((key: string, _opts?: any) => {
    const parts = key.split(".");
    return parts[parts.length - 1];
  });

  mockUseParams.mockReturnValue({ projectId: "42" });
  mockUsePathname.mockReturnValue("/en-US/projects/overview/42");

  // Default permissions: canAddEdit=true => show shared steps, reports, settings
  mockUseProjectPermissions.mockReturnValue(stablePermissions);

  // Mock localStorage — empty store simulates first-visit; component defaults to all expanded
  const store: Record<string, string> = {};
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, val: string) => {
      store[key] = val;
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      Object.keys(store).forEach((k) => delete store[k]);
    },
  });
});

describe("ProjectsMenu", () => {
  describe("basic rendering", () => {
    it("renders ProjectDropdownMenu", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.getByTestId("project-dropdown-menu")).toBeDefined();
    });

    it("renders accordion menu when projectId is valid", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.getByTestId("accordion")).toBeDefined();
    });

    it("does not render accordion menu when projectId is missing", () => {
      mockUseParams.mockReturnValue({ projectId: undefined });
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.queryByTestId("accordion")).toBeNull();
    });

    it("does not render accordion menu when projectId is non-numeric", () => {
      mockUseParams.mockReturnValue({ projectId: "abc" });
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.queryByTestId("accordion")).toBeNull();
    });
  });

  describe("menu sections", () => {
    it("renders project section", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.getByTestId("project-menu-section-project")).toBeDefined();
    });

    it("renders management section", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(
        screen.getByTestId("project-menu-section-management")
      ).toBeDefined();
    });

    it("renders settings section for ADMIN user", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.getByTestId("project-menu-section-settings")).toBeDefined();
    });

    it("hides settings section for USER without settings permissions", () => {
      mockUseSession.mockReturnValue(mockRegularSession);
      // Return false permissions for all calls (SharedSteps, Reporting, Settings)
      mockUseProjectPermissions.mockReturnValue({
        permissions: { canAddEdit: false, canDelete: false, canClose: false },
        isProjectAdmin: false,
        isLoading: false,
        error: null,
      });
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.queryByTestId("project-menu-section-settings")).toBeNull();
    });

    it("shows settings section for a USER the server resolves as a project admin", () => {
      // `isProjectAdmin` is the server's own resolution
      // (`authorizeProjectAdminForProject`), which admits project creators and
      // holders of a role with Settings canAddEdit regardless of system access.
      mockUseSession.mockReturnValue(mockRegularSession);
      mockUseProjectPermissions.mockReturnValue({
        permissions: { canAddEdit: false, canDelete: false, canClose: false },
        isProjectAdmin: true,
        isLoading: false,
        error: null,
      });
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.getByTestId("project-menu-section-settings")).toBeDefined();
    });

    it("keys off the server's isProjectAdmin flag, not the raw Settings area bits", () => {
      // The server folds `Settings.canAddEdit` into `isProjectAdmin`; the
      // menu never re-derives it from the permission grid.
      mockUseSession.mockReturnValue(mockRegularSession);
      mockUseProjectPermissions.mockImplementation(
        (_projectId: unknown, area: string) => ({
          permissions:
            area === "Settings"
              ? { canAddEdit: true, canDelete: true, canClose: true }
              : { canAddEdit: false, canDelete: false, canClose: false },
          isProjectAdmin: false,
          isLoading: false,
          error: null,
        })
      );
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.queryByTestId("project-menu-section-settings")).toBeNull();
    });

    it("shows only the Access link to a USER whose role grants Project Access Control", () => {
      mockUseSession.mockReturnValue(mockRegularSession);
      mockUseProjectPermissions.mockImplementation(
        (_projectId: unknown, area: string) => ({
          permissions:
            area === "ProjectAccessControl"
              ? { canAddEdit: true, canDelete: false, canClose: false }
              : { canAddEdit: false, canDelete: false, canClose: false },
          isProjectAdmin: false,
          isLoading: false,
          error: null,
        })
      );
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.getByTestId("project-menu-section-settings")).toBeDefined();
      expect(document.getElementById("settings-access-link")).not.toBeNull();
      expect(document.getElementById("settings-integrations-link")).toBeNull();
    });

    it("shows settings section for PROJECTADMIN user", () => {
      mockUseSession.mockReturnValue({
        data: {
          user: { id: "pa-user", access: "PROJECTADMIN", preferences: {} },
        },
        status: "authenticated",
      });
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(screen.getByTestId("project-menu-section-settings")).toBeDefined();
    });
  });

  describe("menu items", () => {
    it("renders overview link in project section", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const overviewLink = document.getElementById("overview-link");
      expect(overviewLink).toBeDefined();
      expect(overviewLink?.getAttribute("href")).toContain(
        "/projects/overview/42"
      );
    });

    it("renders test-cases link in management section", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const link = document.getElementById("test-cases-link");
      expect(link).toBeDefined();
      expect(link?.getAttribute("href")).toContain("/projects/repository/42");
    });

    it("renders runs link in management section", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const link = document.getElementById("test-runs-link");
      expect(link).toBeDefined();
      expect(link?.getAttribute("href")).toContain("/projects/runs/42");
    });

    it("renders shared-steps link when canSeeSharedSteps is true", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const link = document.getElementById("shared-steps-link");
      expect(link).toBeDefined();
    });

    it("hides shared-steps link when permissions deny it", () => {
      // First call (SharedSteps): deny. Second (Reporting): allow. Third (Settings): allow.
      let callCount = 0;
      mockUseProjectPermissions.mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          // SharedSteps area
          return {
            permissions: {
              canAddEdit: false,
              canDelete: false,
              canClose: false,
            },
            isProjectAdmin: false,
            isLoading: false,
            error: null,
          };
        }
        return stablePermissions;
      });
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      expect(document.getElementById("shared-steps-link")).toBeNull();
    });

    it("renders reports link when canSeeReports is true", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const link = document.getElementById("reports-link");
      expect(link).toBeDefined();
    });

    it("renders settings integrations link for admin", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const link = document.getElementById("settings-integrations-link");
      expect(link).toBeDefined();
      expect(link?.getAttribute("href")).toContain(
        "/projects/settings/42/integrations"
      );
    });

    it("renders the Access settings link first in the settings section for admin", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const link = document.getElementById("settings-access-link");
      expect(link).not.toBeNull();
      expect(link?.getAttribute("href")).toContain(
        "/projects/settings/42/access"
      );
      const settingsLinks = Array.from(
        document.querySelectorAll('a[id^="settings-"]')
      ).map((a) => a.id);
      expect(settingsLinks[0]).toBe("settings-access-link");
    });

    it("renders the Impact settings link after QuickScript for admin", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const link = document.getElementById("settings-impact-link");
      expect(link).not.toBeNull();
      expect(link?.getAttribute("href")).toContain(
        "/projects/settings/42/impact"
      );
      const quickScript = document.getElementById("settings-quickscript-link");
      expect(quickScript).not.toBeNull();
      expect(
        quickScript!.compareDocumentPosition(link!) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });

    it("renders milestones link", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const link = document.getElementById("milestones-link");
      expect(link).toBeDefined();
      expect(link?.getAttribute("href")).toContain("/projects/milestones/42");
    });

    it("renders a Requirements entry linking to /projects/requirements/[projectId]", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const link = document.getElementById("project-requirements-link");
      expect(link).not.toBeNull();
      expect(link?.getAttribute("href")).toContain("/projects/requirements/42");
    });

    it("omits the Requirements entry when the project has not opted in", () => {
      // Requirements is opt-in: a team whose requirements live in their tracker
      // should not carry a permanently empty section in the project menu.
      projectFlags.requirementsEnabled = false;
      try {
        render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
        expect(document.getElementById("project-requirements-link")).toBeNull();
        // The neighbouring entry still renders, so this proves the gate rather
        // than a menu that failed to build at all.
        expect(document.getElementById("project-issues-link")).not.toBeNull();
      } finally {
        projectFlags.requirementsEnabled = true;
      }
    });
  });

  describe("collapsed state", () => {
    it("passes isCollapsed=true to ProjectDropdownMenu", () => {
      render(<ProjectsMenu isCollapsed={true} onToggleCollapse={vi.fn()} />);
      const dropdown = screen.getByTestId("project-dropdown-menu");
      expect(dropdown.getAttribute("data-collapsed")).toBe("true");
    });

    it("passes isCollapsed=false to ProjectDropdownMenu when expanded", () => {
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const dropdown = screen.getByTestId("project-dropdown-menu");
      expect(dropdown.getAttribute("data-collapsed")).toBe("false");
    });

    it("applies collapsed styles to AccordionTrigger when isCollapsed=true", () => {
      render(<ProjectsMenu isCollapsed={true} onToggleCollapse={vi.fn()} />);
      const triggers = screen.getAllByTestId("accordion-trigger");
      // Each visible trigger should have the md:max-h-0 collapsed class
      triggers.forEach((trigger) => {
        expect(trigger.className).toContain("md:max-h-0");
      });
    });
  });

  describe("localStorage persistence", () => {
    it("expands all sections on first visit when no localStorage value exists", () => {
      // Empty store → no stored preference → component defaults to all sections open
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const accordion = screen.getByTestId("accordion");
      const openSections = JSON.parse(
        accordion.getAttribute("data-value") ?? "[]"
      ) as string[];
      expect(openSections).toContain("project");
      expect(openSections).toContain("management");
      expect(openSections).toContain("settings");
    });

    it("restores only the sections saved in localStorage on subsequent visits", () => {
      // Pre-seed localStorage as if the user previously collapsed management and settings
      localStorage.setItem(
        "projectMenu:openSections",
        JSON.stringify(["project"])
      );
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);
      const accordion = screen.getByTestId("accordion");
      const openSections = JSON.parse(
        accordion.getAttribute("data-value") ?? "[]"
      ) as string[];
      expect(openSections).toContain("project");
      expect(openSections).not.toContain("management");
      expect(openSections).not.toContain("settings");
    });
  });

  describe("active link highlighting", () => {
    it("highlights the overview link when on overview path", () => {
      mockUsePathname.mockReturnValue("/en-US/projects/overview/42");
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);

      const overviewLink = document.getElementById("overview-link");
      expect(overviewLink).toBeDefined();
      // Active link should have bg-primary class
      expect(overviewLink?.className).toContain("bg-primary");
    });

    it("highlights the runs link when on runs path", () => {
      mockUsePathname.mockReturnValue("/en-US/projects/runs/42");
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);

      const runsLink = document.getElementById("test-runs-link");
      expect(runsLink?.className).toContain("bg-primary");
    });

    it("does not highlight overview link when on a different path", () => {
      mockUsePathname.mockReturnValue("/en-US/projects/runs/42");
      render(<ProjectsMenu isCollapsed={false} onToggleCollapse={vi.fn()} />);

      const overviewLink = document.getElementById("overview-link");
      // Active links get "bg-primary text-primary-foreground"; inactive links only get "hover:bg-primary/10"
      // The class "bg-primary" (not as part of hover:bg-primary/10) indicates active state
      const classes = overviewLink?.className ?? "";
      const isActive = classes.split(" ").some((cls) => cls === "bg-primary");
      expect(isActive).toBe(false);
    });
  });
});
