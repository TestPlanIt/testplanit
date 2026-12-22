import { render, screen } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Add/Edit on Issues in the project, which the issue controls ask for.
const issuePermission = vi.hoisted(() => ({ canEdit: true }));
vi.mock("~/hooks/useIssuePermission", () => ({
  useCanEditIssues: () => ({
    canEditIssues: issuePermission.canEdit,
    isLoading: false,
  }),
  useLinkableIssueIds: (_projectId: unknown, issueIds: number[]) => issueIds,
}));
beforeEach(() => {
  issuePermission.canEdit = true;
});

// --- Stable mock refs via vi.hoisted() to prevent infinite re-renders ---
const { mockUseFindFirstProjects, mockUseFindManyIssues } = vi.hoisted(() => ({
  mockUseFindFirstProjects: vi.fn(),
  mockUseFindManyIssues: vi.fn(),
}));

// --- Mocks ---

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    projects: { useFindFirst: mockUseFindFirstProjects },
    issue: { useFindMany: mockUseFindManyIssues },
  }),
}));

vi.mock("@/components/tables/IssuesDisplay", () => ({
  IssuesDisplay: ({ id, name }: any) => (
    <span data-testid="issue-display" data-issue-id={id}>
      {name}
    </span>
  ),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key.split(".").pop() ?? key,
}));

vi.mock("~/lib/navigation", () => ({
  Link: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// Mock child managers as simple stubs with data-testid
vi.mock("./ManageExternalIssues", () => ({
  ManageExternalIssues: ({ provider }: any) => (
    <div data-testid="manage-external-issues" data-provider={provider} />
  ),
}));

vi.mock("./ManageSimpleUrlIssues", () => ({
  ManageSimpleUrlIssues: () => <div data-testid="manage-simple-url-issues" />,
}));

vi.mock("./DeferredIssueManager", () => ({
  DeferredIssueManager: () => <div data-testid="deferred-issue-manager" />,
}));

vi.mock("@/components/ui/alert", () => ({
  Alert: ({ children, ...rest }: any) => (
    <div role="alert" {...rest}>
      {children}
    </div>
  ),
  AlertDescription: ({ children, ...rest }: any) => (
    <div data-testid="alert-description" {...rest}>
      {children}
    </div>
  ),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({ children, asChild, ...rest }: any) =>
    asChild ? (
      React.cloneElement(
        React.Children.only(children) as React.ReactElement,
        rest
      )
    ) : (
      <button {...rest}>{children}</button>
    ),
}));

import {
  SimpleUnifiedIssueManager,
  UnifiedIssueManager,
} from "./UnifiedIssueManager";

const defaultProps = {
  projectId: 1,
  linkedIssueIds: [],
  setLinkedIssueIds: vi.fn(),
  entityType: "testCase" as const,
  entityId: 42,
};

describe("UnifiedIssueManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows loading skeleton when isLoading is true", () => {
    mockUseFindFirstProjects.mockReturnValue({
      data: undefined,
      isLoading: true,
    });

    const { container } = render(<UnifiedIssueManager {...defaultProps} />);

    const skeleton = container.querySelector(".animate-pulse");
    expect(skeleton).toBeTruthy();
  });

  it("renders ManageSimpleUrlIssues when project has active SIMPLE_URL integration and entityId > 0", () => {
    mockUseFindFirstProjects.mockReturnValue({
      data: {
        projectIntegrations: [
          {
            id: 10,
            isActive: true,
            config: {},
            integration: {
              id: 5,
              name: "Simple Links",
              provider: "SIMPLE_URL",
            },
          },
        ],
      },
      isLoading: false,
    });

    render(<UnifiedIssueManager {...defaultProps} entityId={42} />);

    expect(screen.getByTestId("manage-simple-url-issues")).toBeTruthy();
    expect(screen.queryByTestId("manage-external-issues")).toBeNull();
    expect(screen.queryByTestId("deferred-issue-manager")).toBeNull();
  });

  it("renders ManageExternalIssues when project has active JIRA integration and entityId > 0", () => {
    mockUseFindFirstProjects.mockReturnValue({
      data: {
        projectIntegrations: [
          {
            id: 20,
            isActive: true,
            config: {},
            integration: { id: 7, name: "My Jira", provider: "JIRA" },
          },
        ],
      },
      isLoading: false,
    });

    render(<UnifiedIssueManager {...defaultProps} entityId={42} />);

    expect(screen.getByTestId("manage-external-issues")).toBeTruthy();
    expect(screen.queryByTestId("manage-simple-url-issues")).toBeNull();
    expect(screen.queryByTestId("deferred-issue-manager")).toBeNull();
  });

  it("renders DeferredIssueManager when project has active integration but no entityId", () => {
    mockUseFindFirstProjects.mockReturnValue({
      data: {
        projectIntegrations: [
          {
            id: 20,
            isActive: true,
            config: {},
            integration: { id: 7, name: "My Jira", provider: "JIRA" },
          },
        ],
      },
      isLoading: false,
    });

    render(<UnifiedIssueManager {...defaultProps} entityId={undefined} />);

    expect(screen.getByTestId("deferred-issue-manager")).toBeTruthy();
    expect(screen.queryByTestId("manage-external-issues")).toBeNull();
    expect(screen.queryByTestId("manage-simple-url-issues")).toBeNull();
  });

  it("renders DeferredIssueManager when entityId is 0", () => {
    mockUseFindFirstProjects.mockReturnValue({
      data: {
        projectIntegrations: [
          {
            id: 20,
            isActive: true,
            config: {},
            integration: { id: 7, name: "My Jira", provider: "JIRA" },
          },
        ],
      },
      isLoading: false,
    });

    render(<UnifiedIssueManager {...defaultProps} entityId={0} />);

    expect(screen.getByTestId("deferred-issue-manager")).toBeTruthy();
  });

  it("renders ManageSimpleUrlIssues (not DeferredIssueManager) for SIMPLE_URL when entityId is 0", () => {
    mockUseFindFirstProjects.mockReturnValue({
      data: {
        projectIntegrations: [
          {
            id: 10,
            isActive: true,
            config: {},
            integration: {
              id: 5,
              name: "Simple Links",
              provider: "SIMPLE_URL",
              settings: { baseUrl: "https://tracker/issues/{issueId}" },
            },
          },
        ],
      },
      isLoading: false,
    });

    render(<UnifiedIssueManager {...defaultProps} entityId={0} />);

    expect(screen.getByTestId("manage-simple-url-issues")).toBeTruthy();
    expect(screen.queryByTestId("deferred-issue-manager")).toBeNull();
  });

  it("renders ManageSimpleUrlIssues (not DeferredIssueManager) for SIMPLE_URL when entityId is undefined", () => {
    mockUseFindFirstProjects.mockReturnValue({
      data: {
        projectIntegrations: [
          {
            id: 10,
            isActive: true,
            config: {},
            integration: {
              id: 5,
              name: "Simple Links",
              provider: "SIMPLE_URL",
              settings: { baseUrl: "https://tracker/issues/{issueId}" },
            },
          },
        ],
      },
      isLoading: false,
    });

    render(<UnifiedIssueManager {...defaultProps} entityId={undefined} />);

    expect(screen.getByTestId("manage-simple-url-issues")).toBeTruthy();
    expect(screen.queryByTestId("deferred-issue-manager")).toBeNull();
  });

  it("renders alert with configure integration link when project has no active integrations", () => {
    mockUseFindFirstProjects.mockReturnValue({
      data: {
        projectIntegrations: [],
      },
      isLoading: false,
    });

    render(<UnifiedIssueManager {...defaultProps} />);

    expect(screen.getByRole("alert")).toBeTruthy();
    // Should show a link to integrations settings
    const link = screen.getByRole("link");
    expect(link).toBeTruthy();
    expect(link.getAttribute("href")).toContain("integrations");
  });

  it("renders alert when project is not found (data is undefined)", () => {
    mockUseFindFirstProjects.mockReturnValue({
      data: undefined,
      isLoading: false,
    });

    render(<UnifiedIssueManager {...defaultProps} />);

    expect(screen.getByRole("alert")).toBeTruthy();
  });
});

describe("SimpleUnifiedIssueManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const simpleUrlProjectData = {
    projectIntegrations: [
      {
        id: 10,
        isActive: true,
        integration: {
          id: 5,
          name: "Simple Links",
          provider: "SIMPLE_URL",
          settings: { baseUrl: "https://tracker/issues/{issueId}" },
        },
      },
    ],
  };

  const jiraProjectData = {
    projectIntegrations: [
      {
        id: 20,
        isActive: true,
        integration: { id: 7, name: "My Jira", provider: "JIRA" },
      },
    ],
  };

  const baseProps = {
    projectId: 1,
    linkedIssueIds: [],
    setLinkedIssueIds: vi.fn(),
    entityType: "testCase" as const,
  };

  it("renders ManageSimpleUrlIssues for SIMPLE_URL when entityId > 0", () => {
    render(
      <SimpleUnifiedIssueManager
        {...baseProps}
        projectData={simpleUrlProjectData as any}
        entityId={42}
      />
    );

    expect(screen.getByTestId("manage-simple-url-issues")).toBeTruthy();
    expect(screen.queryByTestId("deferred-issue-manager")).toBeNull();
  });

  it("renders ManageSimpleUrlIssues (not DeferredIssueManager) for SIMPLE_URL when entityId is 0", () => {
    render(
      <SimpleUnifiedIssueManager
        {...baseProps}
        projectData={simpleUrlProjectData as any}
        entityId={0}
      />
    );

    expect(screen.getByTestId("manage-simple-url-issues")).toBeTruthy();
    expect(screen.queryByTestId("deferred-issue-manager")).toBeNull();
  });

  it("renders ManageSimpleUrlIssues (not DeferredIssueManager) for SIMPLE_URL when entityId is undefined", () => {
    render(
      <SimpleUnifiedIssueManager
        {...baseProps}
        projectData={simpleUrlProjectData as any}
        entityId={undefined}
      />
    );

    expect(screen.getByTestId("manage-simple-url-issues")).toBeTruthy();
    expect(screen.queryByTestId("deferred-issue-manager")).toBeNull();
  });

  it("still defers external providers (JIRA) when entityId is 0", () => {
    render(
      <SimpleUnifiedIssueManager
        {...baseProps}
        projectData={jiraProjectData as any}
        entityId={0}
      />
    );

    expect(screen.getByTestId("deferred-issue-manager")).toBeTruthy();
    expect(screen.queryByTestId("manage-simple-url-issues")).toBeNull();
  });

  it("renders ManageExternalIssues for JIRA when entityId > 0", () => {
    render(
      <SimpleUnifiedIssueManager
        {...baseProps}
        projectData={jiraProjectData as any}
        entityId={42}
      />
    );

    expect(screen.getByTestId("manage-external-issues")).toBeTruthy();
    expect(screen.queryByTestId("deferred-issue-manager")).toBeNull();
  });
});

describe("without Add/Edit on Issues", () => {
  const jiraProject = {
    projectIntegrations: [
      {
        id: 7,
        isActive: true,
        integration: { id: 3, name: "Jira", provider: "JIRA" },
      },
    ],
  };
  const noControls = () => {
    for (const testId of [
      "manage-external-issues",
      "manage-simple-url-issues",
      "deferred-issue-manager",
    ]) {
      expect(screen.queryByTestId(testId)).toBeNull();
    }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    issuePermission.canEdit = false;
    mockUseFindFirstProjects.mockReturnValue({
      data: jiraProject,
      isLoading: false,
    });
    mockUseFindManyIssues.mockReturnValue({
      data: [
        { id: 11, name: "BUG-11", integration: { id: 3, provider: "JIRA" } },
      ],
      isLoading: false,
    });
  });

  it("shows the linked issues and no control to add or remove one", () => {
    render(<UnifiedIssueManager {...defaultProps} linkedIssueIds={[11]} />);

    expect(screen.getByTestId("linked-issues-read-only")).toBeTruthy();
    expect(screen.getByTestId("issue-display").textContent).toBe("BUG-11");
    expect(mockUseFindManyIssues).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: [11] } } }),
      { enabled: true }
    );
    noControls();
  });

  it("says there are none when nothing is linked, and asks for nothing", () => {
    mockUseFindManyIssues.mockReturnValue({
      data: undefined,
      isLoading: false,
    });

    render(<UnifiedIssueManager {...defaultProps} linkedIssueIds={[]} />);

    expect(screen.getByTestId("linked-issues-read-only").textContent).toBe(
      "none"
    );
    expect(mockUseFindManyIssues).toHaveBeenCalledWith(expect.anything(), {
      enabled: false,
    });
    noControls();
  });

  it("is read-only in the form variant too", () => {
    render(
      <SimpleUnifiedIssueManager
        {...defaultProps}
        projectData={jiraProject}
        linkedIssueIds={[11]}
      />
    );

    expect(screen.getByTestId("issue-display")).toBeTruthy();
    noControls();
  });
});
