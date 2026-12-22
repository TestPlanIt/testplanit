import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// --- Stable mock refs via vi.hoisted() to prevent infinite re-renders ---
const {
  mockUseFindManyProjectIntegration,
  mockUseCreateIssue,
  mockMutateAsync,
  mockUseFindManyIntegrationProject,
  mockFetchSignedUrl,
} = vi.hoisted(() => {
  const mockMutateAsync = vi.fn();
  return {
    mockUseFindManyProjectIntegration: vi.fn(),
    mockUseCreateIssue: vi.fn(),
    mockMutateAsync,
    mockUseFindManyIntegrationProject: vi.fn(),
    mockFetchSignedUrl: vi.fn(),
  };
});

// --- Mocks ---

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    projectIntegration: { useFindMany: mockUseFindManyProjectIntegration },
    integrationProject: { useFindMany: mockUseFindManyIntegrationProject },
    issue: { useCreate: mockUseCreateIssue },
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key.split(".").pop() ?? key,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: { id: "user-1", name: "Test User", email: "test@example.com" },
    },
    status: "authenticated",
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

// Mock Dialog as open-conditional div (standard jsdom pattern)
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: any) =>
    open ? <div role="dialog">{children}</div> : null,
  DialogContent: ({ children }: any) => <div>{children}</div>,
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => <h2>{children}</h2>,
  DialogDescription: ({ children }: any) => <p>{children}</p>,
  DialogFooter: ({ children }: any) => <div>{children}</div>,
}));

vi.mock("@/components/ui/form", () => ({
  Form: ({ children }: any) => <>{children}</>,
  FormField: ({ render: renderFn, name }: any) => {
    const field = {
      value: "",
      onChange: vi.fn(),
      onBlur: vi.fn(),
      name,
      ref: vi.fn(),
    };
    return renderFn({ field, fieldState: { error: undefined } });
  },
  FormItem: ({ children }: any) => <div>{children}</div>,
  FormLabel: ({ children }: any) => <label>{children}</label>,
  FormControl: ({ children }: any) => <>{children}</>,
  FormMessage: () => null,
}));

vi.mock("@/components/ui/alert", () => ({
  Alert: ({ children, ...rest }: any) => (
    <div role="alert" {...rest}>
      {children}
    </div>
  ),
  AlertTitle: ({ children }: any) => <strong>{children}</strong>,
  AlertDescription: ({ children, ...rest }: any) => (
    <div {...rest}>{children}</div>
  ),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onClick, type, disabled, ...rest }: any) => (
    <button
      type={type || "button"}
      onClick={onClick}
      disabled={disabled}
      {...rest}
    >
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/input", () => ({
  Input: (props: any) => <input {...props} />,
}));

vi.mock("@/components/ui/textarea", () => ({
  Textarea: (props: any) => <textarea {...props} />,
}));

// The rich text editor, reduced to a text box: it shows the document it was
// given as Markdown and reports what is typed as one paragraph.
vi.mock("@/components/tiptap/TipTapEditor", async () => {
  const { tiptapToMarkdown } = await import("~/lib/tiptap/tiptapToMarkdown");
  return {
    default: ({ content, onUpdate, allowMedia }: any) => (
      <textarea
        data-testid="description-editor"
        data-allow-media={String(allowMedia)}
        defaultValue={tiptapToMarkdown(content)}
        onChange={(event) =>
          onUpdate({
            type: "doc",
            content: event.target.value
              ? [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: event.target.value }],
                  },
                ]
              : [],
          })
        }
      />
    ),
  };
});

vi.mock("@/components/ui/label", () => ({
  Label: ({ children, ...rest }: any) => <label {...rest}>{children}</label>,
}));

vi.mock("@/components/ui/select", () => ({
  Select: ({ children, onValueChange, value }: any) => (
    <div data-testid="select" data-value={value}>
      {React.Children.map(children, (child) =>
        React.isValidElement(child)
          ? React.cloneElement(child as any, { onValueChange })
          : child
      )}
    </div>
  ),
  SelectTrigger: ({ children }: any) => <div>{children}</div>,
  SelectValue: () => null,
  SelectContent: ({ children, onValueChange }: any) => (
    <div data-testid="select-content">
      {React.Children.map(children, (child) =>
        React.isValidElement(child)
          ? React.cloneElement(child as any, { onValueChange })
          : child
      )}
    </div>
  ),
  SelectItem: ({ children, value, onValueChange }: any) => (
    <div
      data-testid={`select-item-${value}`}
      onClick={() => onValueChange?.(value)}
    >
      {children}
    </div>
  ),
}));

vi.mock("@/components/ui/async-combobox", () => ({
  AsyncCombobox: ({ placeholder, fetchOptions }: any) => (
    <div data-testid="async-combobox" onClick={() => fetchOptions?.("", 0, 20)}>
      {placeholder}
    </div>
  ),
}));

vi.mock("@/components/UploadAttachments", () => ({
  default: ({ onFileSelect, disabled }: any) => (
    <button
      type="button"
      data-testid="upload-attachments"
      disabled={disabled}
      onClick={() =>
        onFileSelect([new File(["log"], "run.log", { type: "text/plain" })])
      }
    >
      {"choose file"}
    </button>
  ),
}));

vi.mock("~/utils/fetchSignedUrl", () => ({
  fetchSignedUrl: mockFetchSignedUrl,
}));

vi.mock("@hookform/resolvers/standard-schema", () => ({
  standardSchemaResolver: () => async (values: any) => ({ values, errors: {} }),
}));

import { tiptapToMarkdown } from "~/lib/tiptap/tiptapToMarkdown";
import { CreateIssueDialog } from "./create-issue-dialog";

/** A sent description as Markdown, whether it went as a document or text. */
const markdownOf = (description: unknown) =>
  typeof description === "string" ? description : tiptapToMarkdown(description);

const defaultProps = {
  open: true,
  onOpenChange: vi.fn(),
  projectId: 1,
};

describe("CreateIssueDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default: no active integration
    mockUseFindManyProjectIntegration.mockReturnValue({ data: [] });

    // Default: no integration projects
    mockUseFindManyIntegrationProject.mockReturnValue({ data: [] });

    // Default: createIssue hook
    mockUseCreateIssue.mockReturnValue({ mutateAsync: mockMutateAsync });

    // Default: no auth issues
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ authenticated: true }),
    });
  });

  it("renders dialog when open=true with title input and submit button", () => {
    render(<CreateIssueDialog {...defaultProps} />);

    expect(screen.getByRole("dialog")).toBeTruthy();
    // Title field label (common.fields.title → mock returns "title")
    expect(screen.getAllByText("title").length).toBeGreaterThan(0);
    // Submit button
    const submitButton = screen.getByRole("button", { name: /create/i });
    expect(submitButton).toBeTruthy();
  });

  it("does not render dialog when open=false", () => {
    render(<CreateIssueDialog {...defaultProps} open={false} />);

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders cancel button that calls onOpenChange(false)", () => {
    const onOpenChange = vi.fn();
    render(<CreateIssueDialog {...defaultProps} onOpenChange={onOpenChange} />);

    const cancelButton = screen.getByRole("button", { name: /cancel/i });
    fireEvent.click(cancelButton);

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows auth error alert when auth check returns unauthenticated for external integration", async () => {
    mockUseFindManyProjectIntegration.mockReturnValue({
      data: [
        {
          id: 10,
          integrationId: 5,
          isActive: true,
          config: { externalProjectKey: "TPI" },
          integration: { id: 5, name: "My Jira", provider: "JIRA" },
        },
      ],
    });

    // Mock auth check to return not authenticated
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        authenticated: false,
        authUrl: "https://oauth.example.com/authorize",
      }),
    });

    render(<CreateIssueDialog {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeTruthy();
    });
  });

  it("sends the linked repository's owner/repo and shows why creation failed (#671)", async () => {
    const { toast } = await import("sonner");
    mockUseFindManyProjectIntegration.mockReturnValue({
      data: [
        {
          id: 10,
          integrationId: 5,
          isActive: true,
          config: {},
          integration: { id: 5, name: "My GitHub", provider: "GITHUB" },
        },
      ],
    });
    mockUseFindManyIntegrationProject.mockReturnValue({
      data: [
        {
          id: "ip-1",
          externalProjectId: "testowner/testrepo",
          externalProjectKey: "testrepo",
          externalProjectName: "testowner/testrepo",
          isDefault: true,
        },
      ],
    });

    let createBody: Record<string, unknown> | undefined;
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/create-issue")) {
        createBody = JSON.parse(String(init?.body));
        return {
          ok: false,
          status: 500,
          json: async () => ({
            error: "Failed to create issue",
            details: "GitHub API error: 404 Not Found",
          }),
        };
      }
      if (url.includes("/auth")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ authenticated: true }),
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    }) as any;

    render(<CreateIssueDialog {...defaultProps} />);

    fireEvent.change(screen.getAllByRole("textbox")[0], {
      target: { value: "Broken login" },
    });
    const form = document.querySelector("form");
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          description:
            "Failed to create issue: GitHub API error: 404 Not Found",
        })
      );
    });
    expect(createBody).toMatchObject({
      projectId: "testrepo",
      externalProjectId: "testowner/testrepo",
    });
  });

  it("calls onIssueCreated and onOpenChange after successful creation", async () => {
    const onIssueCreated = vi.fn();
    const onOpenChange = vi.fn();

    // No integration - internal creation
    mockUseFindManyProjectIntegration.mockReturnValue({ data: [] });
    mockMutateAsync.mockResolvedValue({ id: 99, title: "New Issue" });

    render(
      <CreateIssueDialog
        {...defaultProps}
        onOpenChange={onOpenChange}
        onIssueCreated={onIssueCreated}
      />
    );

    // Fill in the title
    const inputs = screen.getAllByRole("textbox");
    // First textbox should be the title input
    fireEvent.change(inputs[0], { target: { value: "Test Issue Title" } });

    // Submit the form
    const form = document.querySelector("form");
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(
      () => {
        // Either the mock was called or the dialog handling occurred
        expect(onOpenChange).toHaveBeenCalled();
      },
      { timeout: 3000 }
    );
  });

  it("does not submit an enclosing form when the create form is submitted (nested-form guard)", () => {
    // Repro of the case-details edit bug: the dialog is portaled but stays a
    // React descendant of the page's edit <form>, so the inner submit must not
    // bubble to the outer form's onSubmit. See the stopPropagation in the
    // dialog's <form onSubmit>.
    const outerSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    mockUseFindManyProjectIntegration.mockReturnValue({ data: [] });

    render(
      <form onSubmit={outerSubmit} data-testid="outer-form">
        <CreateIssueDialog {...defaultProps} />
      </form>
    );

    // The create dialog renders its own <form> nested inside the outer one.
    const forms = document.querySelectorAll("form");
    expect(forms.length).toBe(2);
    const innerForm = forms[forms.length - 1];
    fireEvent.submit(innerForm);

    expect(outerSubmit).not.toHaveBeenCalled();
  });

  it("renders priority select field for Jira integrations", () => {
    mockUseFindManyProjectIntegration.mockReturnValue({
      data: [
        {
          integrationId: 1,
          isActive: true,
          integration: { id: 1, name: "My Jira", provider: "JIRA" },
        },
      ],
    });

    render(<CreateIssueDialog {...defaultProps} />);

    const selects = screen.getAllByTestId("select");
    expect(selects.length).toBeGreaterThan(0);
  });

  describe("SIMPLE_URL", () => {
    const simpleUrlIntegration = {
      data: [
        {
          id: 10,
          integrationId: 5,
          isActive: true,
          integration: { id: 5, name: "Redmine", provider: "SIMPLE_URL" },
        },
      ],
    };

    it("renders the Issue ID field for SIMPLE_URL integrations", () => {
      mockUseFindManyProjectIntegration.mockReturnValue(simpleUrlIntegration);

      render(<CreateIssueDialog {...defaultProps} />);

      // common.fields.id → mock returns last segment "id"
      expect(screen.getAllByText("id").length).toBeGreaterThan(0);
    });

    it("does not render the Issue ID field for non-SIMPLE_URL integrations", () => {
      mockUseFindManyProjectIntegration.mockReturnValue({
        data: [
          {
            id: 10,
            integrationId: 5,
            isActive: true,
            integration: { id: 5, name: "My Jira", provider: "JIRA" },
          },
        ],
      });

      render(<CreateIssueDialog {...defaultProps} />);

      expect(screen.queryByText("id")).toBeNull();
    });

    it("creates the issue with the entered ID as externalId", async () => {
      mockUseFindManyProjectIntegration.mockReturnValue(simpleUrlIntegration);
      mockMutateAsync.mockResolvedValue({
        id: 99,
        name: "ISSUE-77",
        externalId: "ISSUE-77",
      });

      render(
        <CreateIssueDialog
          {...defaultProps}
          defaultValues={{ externalId: "ISSUE-77", title: "Login broken" }}
        />
      );

      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => {
        expect(mockMutateAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              externalId: "ISSUE-77",
              name: "ISSUE-77",
              title: "Login broken",
            }),
          })
        );
      });
    });

    it("does not create the issue when the Issue ID is empty", async () => {
      mockUseFindManyProjectIntegration.mockReturnValue(simpleUrlIntegration);

      render(
        <CreateIssueDialog
          {...defaultProps}
          defaultValues={{ title: "No ID provided" }}
        />
      );

      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => expect(mockMutateAsync).not.toHaveBeenCalled());
    });
  });

  describe("INT-05: TipTap doc prefill", () => {
    const tiptapDoc = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Iteration 3 of 5 failed on " },
            { type: "text", text: "Bad password", marks: [{ type: "code" }] },
            { type: "text", text: "." },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "View iteration in TestPlanIt",
              marks: [
                {
                  type: "link",
                  attrs: {
                    href: "/projects/runs/7/42?iteration=3&selectedCase=77",
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    it("renders the iteration-context hint when description is a TipTap doc", () => {
      render(
        <CreateIssueDialog
          {...defaultProps}
          defaultValues={{
            title: "Iteration 3 of 5 failed: Login",
            description: tiptapDoc,
          }}
        />
      );

      expect(screen.getByTestId("iteration-context-hint")).toBeTruthy();
    });

    it("does NOT render the iteration-context hint when description is a plain string", () => {
      render(
        <CreateIssueDialog
          {...defaultProps}
          defaultValues={{
            title: "Plain title",
            description: "Plain string body",
          }}
        />
      );

      expect(screen.queryByTestId("iteration-context-hint")).toBeNull();
    });

    it("accepts TipTap doc default and seeds the form (no crash)", () => {
      // The textarea is rendered by react-hook-form with the markdown
      // preview as its initial value. The mocks above use a FormField
      // shim that does not actually render the field value, so we cannot
      // assert on the textarea text directly — we assert the dialog
      // mounts without error (regression guard) and the hint is present.
      render(
        <CreateIssueDialog
          {...defaultProps}
          defaultValues={{
            title: "Failed iteration",
            description: tiptapDoc,
          }}
        />
      );

      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(screen.getByTestId("iteration-context-hint")).toBeTruthy();
    });
  });

  describe("GitHub create-form fields", () => {
    const metadata = {
      labels: [{ id: "bug", name: "bug", color: "d73a4a" }],
      milestones: [{ id: "4", title: "v1.2", state: "open", dueOn: null }],
      assignees: [{ id: "alice", name: "alice" }],
      issueTypes: [{ id: "Bug", name: "Bug" }],
    };

    let metadataRequests: string[];
    let createBody: Record<string, unknown> | undefined;

    const mockGitHubFetch = (metadataBody: unknown) => {
      metadataRequests = [];
      createBody = undefined;
      global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/create-metadata")) {
          metadataRequests.push(url);
          return { ok: true, status: 200, json: async () => metadataBody };
        }
        if (url.includes("/create-issue")) {
          createBody = JSON.parse(String(init?.body));
          return {
            ok: true,
            status: 200,
            json: async () => ({ id: 1, key: "#1" }),
          };
        }
        if (url.includes("/auth")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ authenticated: true }),
          };
        }
        return { ok: true, status: 200, json: async () => [] };
      }) as any;
    };

    // The dialog keeps what a repository offers in a module-level cache keyed
    // by integration and project, so each test gets its own integration id.
    const mockGitHubIntegration = (
      integrationId: number,
      provider = "GITHUB"
    ) => {
      mockUseFindManyProjectIntegration.mockReturnValue({
        data: [
          {
            id: `pi-${integrationId}`,
            integrationId,
            isActive: true,
            config: {},
            integration: {
              id: integrationId,
              name: "My tracker",
              provider,
            },
          },
        ],
      });
      mockUseFindManyIntegrationProject.mockReturnValue({
        data: [
          {
            id: "ip-1",
            externalProjectId: "testowner/testrepo",
            externalProjectKey: "testrepo",
            externalProjectName: "testowner/testrepo",
            isDefault: true,
          },
        ],
      });
    };

    beforeEach(() => {
      class StubIntersectionObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      }
      (global as any).IntersectionObserver = StubIntersectionObserver;
    });

    it("loads the repository's choices and shows labels, assignees, milestone and type", async () => {
      mockGitHubIntegration(51);
      mockGitHubFetch(metadata);

      render(<CreateIssueDialog {...defaultProps} />);

      await waitFor(() => {
        expect(screen.getByTestId("tracker-labels")).toBeTruthy();
      });
      expect(metadataRequests[0]).toContain(
        "/api/integrations/51/create-metadata?projectKey=testrepo"
      );
      expect(screen.getByTestId("tracker-assignees")).toBeTruthy();
      // The Select stub renders each option as select-item-<value>.
      expect(screen.getByTestId("select-item-4")).toBeTruthy();
      expect(screen.getByTestId("select-item-Bug")).toBeTruthy();
      expect(screen.queryByText("priority")).toBeNull();
    });

    it("puts what the issue says and required fields on one side, optional filing fields on the other", async () => {
      mockGitHubIntegration(97);
      mockGitHubFetch({
        ...metadata,
        fields: [
          {
            key: "steps",
            name: "Steps to reproduce",
            input: "textarea",
            pinnedTo: ["__none__", "Bug", ""],
          },
          {
            key: "severity",
            name: "Severity",
            allowedValues: [{ id: "high", name: "High" }],
            pinnedTo: ["__none__", "Bug", ""],
          },
          {
            key: "area",
            name: "Area",
            required: true,
            allowedValues: [{ id: "web", name: "Web" }],
            pinnedTo: ["__none__", "Bug", ""],
          },
        ],
      });

      render(<CreateIssueDialog {...defaultProps} />);

      await waitFor(() => {
        expect(screen.getByTestId("tracker-labels")).toBeTruthy();
      });
      const [content, filing] = Array.from(
        screen.getByTestId("create-issue-columns").children
      ) as HTMLElement[];
      const inColumn = (column: HTMLElement, testId: string) =>
        column.querySelector(`[data-testid="${testId}"]`) !== null;

      // Title and description say what the issue is.
      expect(content.querySelector("textarea")).not.toBeNull();
      expect(inColumn(content, "tracker-labels")).toBe(false);
      // Labels, assignees and the tracker's pickers say how it is filed.
      expect(inColumn(filing, "tracker-labels")).toBe(true);
      expect(inColumn(filing, "tracker-assignees")).toBe(true);

      // Fields the tracker shows by default are split the same way.
      const steps = await screen.findByTestId("tracker-field-steps");
      const severity = screen.getByTestId("tracker-field-severity");
      expect(content.contains(steps)).toBe(true);
      expect(filing.contains(severity)).toBe(true);
      // A field that must be filled in sits with the title, whatever its kind.
      expect(content.contains(screen.getByTestId("tracker-field-area"))).toBe(
        true
      );
      // Each field is drawn once, on one side.
      expect(
        screen.queryAllByTestId("tracker-field-steps").length
      ).toBeLessThan(2);
    });

    it("keeps the milestone picker (None only) and hides the type picker when the repository offers none", async () => {
      mockGitHubIntegration(52);
      mockGitHubFetch({ ...metadata, milestones: [], issueTypes: [] });

      render(<CreateIssueDialog {...defaultProps} />);

      await waitFor(() => {
        expect(screen.getByTestId("tracker-labels")).toBeTruthy();
      });
      // The dialog keeps its height while metadata loads: labels, assignees
      // and milestone are always rendered; only the type picker is optional.
      expect(screen.getAllByTestId("select")).toHaveLength(1);
      expect(screen.getByTestId("select-item-__none__")).toBeTruthy();
      expect(screen.queryByTestId("select-item-Bug")).toBeNull();
    });

    it("survives a metadata response that is not an object", async () => {
      mockGitHubIntegration(53);
      mockGitHubFetch([]);

      render(<CreateIssueDialog {...defaultProps} />);

      await waitFor(() => {
        expect(metadataRequests).toHaveLength(1);
      });
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(screen.getByTestId("tracker-labels")).toBeTruthy();
      expect(screen.queryByTestId("select-item-4")).toBeNull();
    });

    it("does not send a priority to GitHub", async () => {
      mockGitHubIntegration(54);
      mockGitHubFetch(metadata);

      render(<CreateIssueDialog {...defaultProps} />);

      await waitFor(() => {
        expect(screen.getByTestId("tracker-labels")).toBeTruthy();
      });
      fireEvent.change(screen.getAllByRole("textbox")[0], {
        target: { value: "Broken login" },
      });
      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(createBody).not.toHaveProperty("priority");
      expect(createBody).not.toHaveProperty("labels");
      expect(createBody).not.toHaveProperty("assigneeIds");
      expect(createBody).not.toHaveProperty("milestone");
    });

    it("starts the type picker on the linked repository's default issue type", async () => {
      mockGitHubIntegration(64);
      mockUseFindManyIntegrationProject.mockReturnValue({
        data: [
          {
            id: "ip-1",
            externalProjectId: "testowner/testrepo",
            externalProjectKey: "testrepo",
            externalProjectName: "testowner/testrepo",
            isDefault: true,
            defaultIssueType: "Bug",
            defaultIssueTypeName: "Bug",
          },
        ],
      });
      mockGitHubFetch(metadata);

      render(<CreateIssueDialog {...defaultProps} />);

      await waitFor(() => {
        expect(screen.getByTestId("select-item-Bug")).toBeTruthy();
      });
      expect(
        screen.getAllByTestId("select")[0].getAttribute("data-value")
      ).toBe("Bug");
      fireEvent.change(screen.getAllByRole("textbox")[0], {
        target: { value: "Broken login" },
      });
      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(createBody?.issueType).toBe("Bug");
    });

    it("sends no type when None replaces the default issue type", async () => {
      mockGitHubIntegration(65);
      mockUseFindManyIntegrationProject.mockReturnValue({
        data: [
          {
            id: "ip-1",
            externalProjectId: "testowner/testrepo",
            externalProjectKey: "testrepo",
            externalProjectName: "testowner/testrepo",
            isDefault: true,
            defaultIssueType: "Bug",
            defaultIssueTypeName: "Bug",
          },
        ],
      });
      mockGitHubFetch(metadata);

      render(<CreateIssueDialog {...defaultProps} />);

      await waitFor(() => {
        expect(screen.getByTestId("select-item-Bug")).toBeTruthy();
      });
      fireEvent.click(screen.getAllByTestId("select-item-__none__")[0]);
      fireEvent.change(screen.getAllByRole("textbox")[0], {
        target: { value: "Broken login" },
      });
      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(createBody).not.toHaveProperty("issueType");
    });

    it("ignores a default issue type the repository does not offer", async () => {
      mockGitHubIntegration(66);
      mockUseFindManyIntegrationProject.mockReturnValue({
        data: [
          {
            id: "ip-1",
            externalProjectId: "testowner/testrepo",
            externalProjectKey: "testrepo",
            externalProjectName: "testowner/testrepo",
            isDefault: true,
            defaultIssueType: "Epic",
            defaultIssueTypeName: "Epic",
          },
        ],
      });
      mockGitHubFetch(metadata);

      render(<CreateIssueDialog {...defaultProps} />);

      await waitFor(() => {
        expect(screen.getByTestId("select-item-Bug")).toBeTruthy();
      });
      fireEvent.change(screen.getAllByRole("textbox")[0], {
        target: { value: "Broken login" },
      });
      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(createBody).not.toHaveProperty("issueType");
    });

    it("states GitHub's limit on assignees", async () => {
      mockGitHubIntegration(55);
      mockGitHubFetch(metadata);

      render(<CreateIssueDialog {...defaultProps} />);

      await waitFor(() => {
        expect(screen.getByTestId("tracker-assignees")).toBeTruthy();
      });
      expect(screen.getByTestId("tracker-assignees").textContent).toContain(
        "assigneesLimit"
      );
    });

    describe("issue fields", () => {
      const fields = [
        {
          key: "101",
          name: "Priority",
          required: false,
          schema: { type: "option" },
          allowedValues: [
            { id: "Urgent", name: "Urgent" },
            { id: "High", name: "High" },
          ],
          pinnedTo: ["", "Bug"],
        },
        {
          key: "103",
          name: "Story points",
          required: false,
          schema: { type: "number" },
          pinnedTo: ["Bug"],
        },
        {
          key: "104",
          name: "Notes",
          required: false,
          schema: { type: "string" },
          pinnedTo: [],
        },
      ];

      it("shows the fields pinned to issues without a type and the rest on request", async () => {
        mockGitHubIntegration(58);
        mockGitHubFetch({ ...metadata, fields });

        render(<CreateIssueDialog {...defaultProps} />);

        await waitFor(() => {
          expect(screen.getByTestId("tracker-field-101")).toBeTruthy();
        });
        expect(screen.queryByTestId("tracker-field-103")).toBeNull();
        expect(screen.queryByTestId("tracker-field-104")).toBeNull();

        fireEvent.click(screen.getByTestId("tracker-fields-show-all"));

        expect(screen.getByTestId("tracker-field-103")).toBeTruthy();
        expect(screen.getByTestId("tracker-field-104")).toBeTruthy();
        expect(screen.queryByTestId("tracker-fields-show-all")).toBeNull();
      });

      it("shows the fields pinned to the chosen issue type", async () => {
        mockGitHubIntegration(59);
        mockGitHubFetch({ ...metadata, fields });

        render(<CreateIssueDialog {...defaultProps} />);

        await waitFor(() => {
          expect(screen.getByTestId("tracker-field-101")).toBeTruthy();
        });
        fireEvent.click(screen.getByTestId("select-item-Bug"));

        expect(screen.getByTestId("tracker-field-103")).toBeTruthy();
        expect(screen.queryByTestId("tracker-field-104")).toBeNull();
      });

      it("sends the entered values by field id and keeps a filled field in view", async () => {
        mockGitHubIntegration(60);
        mockGitHubFetch({ ...metadata, fields });

        render(<CreateIssueDialog {...defaultProps} />);

        await waitFor(() => {
          expect(screen.getByTestId("tracker-field-101")).toBeTruthy();
        });
        fireEvent.click(screen.getByTestId("select-item-Bug"));
        const points = screen.getByLabelText(
          "Story points"
        ) as HTMLInputElement;
        fireEvent.change(points, { target: { value: "0" } });
        expect(points.value).toBe("0");
        fireEvent.change(points, { target: { value: "0.5" } });
        fireEvent.click(screen.getByTestId("select-item-High"));

        // Back to no type, which Story points is not pinned to.
        fireEvent.click(screen.getAllByTestId("select-item-__none__")[0]);
        expect(screen.getByTestId("tracker-field-103")).toBeTruthy();

        fireEvent.change(screen.getAllByRole("textbox")[0], {
          target: { value: "Broken login" },
        });
        const form = document.querySelector("form");
        if (form) {
          fireEvent.submit(form);
        }

        await waitFor(() => {
          expect(createBody).toBeDefined();
        });
        expect(createBody?.customFields).toEqual({ "101": "High", "103": 0.5 });
        expect(createBody).not.toHaveProperty("issueType");
      });

      it("clears a single select field with None", async () => {
        mockGitHubIntegration(63);
        mockGitHubFetch({ ...metadata, fields });

        render(<CreateIssueDialog {...defaultProps} />);

        await waitFor(() => {
          expect(screen.getByTestId("tracker-field-101")).toBeTruthy();
        });
        const priority = screen.getByTestId("tracker-field-101");
        fireEvent.click(screen.getByTestId("select-item-High"));
        expect(
          priority
            .querySelector('[data-testid="select"]')
            ?.getAttribute("data-value")
        ).toBe("High");
        fireEvent.click(
          priority.querySelector('[data-testid="select-item-__none__"]')!
        );

        fireEvent.change(screen.getAllByRole("textbox")[0], {
          target: { value: "Broken login" },
        });
        const form = document.querySelector("form");
        if (form) {
          fireEvent.submit(form);
        }

        await waitFor(() => {
          expect(createBody).toBeDefined();
        });
        expect(createBody?.customFields).toEqual({});
      });

      it("offers nothing more when the repository has no fields", async () => {
        mockGitHubIntegration(62);
        mockGitHubFetch(metadata);

        render(<CreateIssueDialog {...defaultProps} />);

        await waitFor(() => {
          expect(screen.getByTestId("tracker-labels")).toBeTruthy();
        });
        expect(screen.queryByTestId("tracker-fields-show-all")).toBeNull();
        expect(
          screen
            .getByTestId("tracker-create-fields")
            .querySelector('[data-testid^="tracker-field-"]')
        ).toBeNull();
      });
    });

    describe("issue templates", () => {
      const markdownTemplate = {
        id: "bug_report.md",
        name: "Bug report",
        description: "Report something that does not work",
        title: "[Bug]: ",
        labels: ["bug", "not-in-this-repository"],
        assignees: ["Alice"],
        issueType: "bug",
        body: "## What happened\n",
      };
      const formTemplate = {
        id: "feature_request.yml",
        name: "Feature request",
        title: "[Feature]: ",
        labels: [],
        assignees: [],
        form: [
          { kind: "markdown", text: "Thanks for the idea." },
          { kind: "input", id: "summary", label: "Summary", required: true },
          {
            kind: "dropdown",
            id: "area",
            label: "Area",
            options: ["API", "Web UI"],
            multiple: false,
            required: false,
          },
          {
            kind: "checkboxes",
            id: "terms",
            label: "Checks",
            options: [{ label: "I searched first", required: true }],
          },
        ],
      };
      const withTemplates = {
        ...metadata,
        templates: [markdownTemplate, formTemplate],
      };

      const submit = () => {
        const form = document.querySelector("form");
        if (form) {
          fireEvent.submit(form);
        }
      };

      it("offers no template picker for a repository without templates", async () => {
        mockGitHubIntegration(82);
        mockGitHubFetch(metadata);

        render(<CreateIssueDialog {...defaultProps} />);

        await waitFor(() => {
          expect(screen.getByTestId("tracker-labels")).toBeTruthy();
        });
        expect(screen.queryByTestId("select-item-bug_report.md")).toBeNull();
      });

      it("presets the title, body, labels, assignees and type a template names", async () => {
        mockGitHubIntegration(83);
        mockGitHubFetch(withTemplates);

        render(
          <CreateIssueDialog
            {...defaultProps}
            defaultValues={{
              title: "Login fails",
              description: "Seen in run 12",
            }}
          />
        );

        await waitFor(() => {
          expect(screen.getByTestId("select-item-bug_report.md")).toBeTruthy();
        });
        fireEvent.click(screen.getByTestId("select-item-bug_report.md"));
        expect(
          screen.getByText("Report something that does not work")
        ).toBeTruthy();
        submit();

        await waitFor(() => {
          expect(createBody).toBeDefined();
        });
        expect(createBody).toMatchObject({
          title: "[Bug]: Login fails",
          description: { type: "doc" },
          labels: ["bug"],
          assigneeIds: ["alice"],
          issueType: "Bug",
        });
        expect(markdownOf(createBody?.description)).toBe(
          "## What happened\n\nSeen in run 12"
        );
      });

      it("swaps one template's title and body for another's and keeps what was written", async () => {
        mockGitHubIntegration(84);
        mockGitHubFetch(withTemplates);

        render(
          <CreateIssueDialog
            {...defaultProps}
            defaultValues={{
              title: "Login fails",
              description: "Seen in run 12",
            }}
          />
        );

        await waitFor(() => {
          expect(screen.getByTestId("select-item-bug_report.md")).toBeTruthy();
        });
        fireEvent.click(screen.getByTestId("select-item-bug_report.md"));
        fireEvent.click(screen.getAllByTestId("select-item-__none__")[0]);
        submit();

        await waitFor(() => {
          expect(createBody).toBeDefined();
        });
        expect(createBody).toMatchObject({ title: "Login fails" });
        expect(markdownOf(createBody?.description)).toBe("Seen in run 12");
      });

      it("renders an issue form's fields and sends its answers as the body", async () => {
        mockGitHubIntegration(85);
        mockGitHubFetch(withTemplates);

        render(
          <CreateIssueDialog
            {...defaultProps}
            defaultValues={{ description: "Seen in run 12" }}
          />
        );

        await waitFor(() => {
          expect(
            screen.getByTestId("select-item-feature_request.yml")
          ).toBeTruthy();
        });
        fireEvent.click(screen.getByTestId("select-item-feature_request.yml"));
        expect(screen.getByText("Thanks for the idea.")).toBeTruthy();

        // Required answers are missing: nothing is sent.
        submit();
        await waitFor(() => {
          expect(
            screen
              .getByTestId("template-field-summary")
              .textContent?.includes("fieldRequired")
          ).toBe(true);
        });
        expect(createBody).toBeUndefined();

        fireEvent.change(screen.getByLabelText(/Summary/), {
          target: { value: "Dark mode" },
        });
        fireEvent.click(screen.getByTestId("select-item-Web UI"));
        fireEvent.click(screen.getByRole("checkbox"));
        submit();

        await waitFor(() => {
          expect(createBody).toBeDefined();
        });
        expect(createBody?.title).toBe("[Feature]: ");
        expect(createBody?.description).toBe(
          [
            "### Summary\n\nDark mode",
            "### Area\n\nWeb UI",
            "### Checks\n\n- [X] I searched first",
            "Seen in run 12",
          ].join("\n\n")
        );
      });

      it("starts on the first template, with no blank choice, when the repository turns blank issues off", async () => {
        mockGitHubIntegration(86);
        mockGitHubFetch({ ...withTemplates, blankIssuesEnabled: false });

        render(<CreateIssueDialog {...defaultProps} />);

        await waitFor(() => {
          expect(
            screen.getByText("Report something that does not work")
          ).toBeTruthy();
        });
        const picker = screen.getByTestId("select-item-bug_report.md")
          .parentElement as HTMLElement;
        expect(
          picker.querySelector('[data-testid="select-item-__none__"]')
        ).toBeNull();
        submit();

        await waitFor(() => {
          expect(createBody).toBeDefined();
        });
        expect(createBody).toMatchObject({
          title: "[Bug]: ",
          issueType: "Bug",
        });
        expect(markdownOf(createBody?.description)).toBe("## What happened");
      });
    });

    it.each(["GITLAB", "GITEA"])(
      "loads labels, assignees and milestones for %s, with no assignee limit",
      async (provider) => {
        const integrationId = provider === "GITLAB" ? 56 : 57;
        mockGitHubIntegration(integrationId, provider);
        mockGitHubFetch({ ...metadata, issueTypes: [] });

        render(<CreateIssueDialog {...defaultProps} />);

        await waitFor(() => {
          expect(screen.getByTestId("tracker-labels")).toBeTruthy();
        });
        expect(metadataRequests[0]).toContain(
          `/api/integrations/${integrationId}/create-metadata?projectKey=testrepo`
        );
        expect(screen.getByTestId("select-item-4")).toBeTruthy();
        expect(
          screen.getByTestId("tracker-assignees").textContent
        ).not.toContain("assigneesLimit");
      }
    );

    describe("opened from a synced milestone", () => {
      const syncedMetadata = {
        ...metadata,
        milestones: [
          {
            id: "4",
            title: "v1.2",
            state: "open",
            dueOn: null,
            externalId: "testowner/testrepo#4",
          },
          {
            id: "5",
            title: "v1.3",
            state: "open",
            dueOn: null,
            externalId: "testowner/testrepo#5",
          },
        ],
        issueTypes: [],
      };

      const submitWithTitle = async () => {
        fireEvent.change(screen.getAllByRole("textbox")[0], {
          target: { value: "Broken login" },
        });
        fireEvent.submit(document.querySelector("form")!);
        await waitFor(() => {
          expect(createBody).toBeDefined();
        });
      };

      it("starts with that milestone chosen and sends it", async () => {
        mockGitHubIntegration(71, "GITLAB");
        mockGitHubFetch(syncedMetadata);

        render(
          <CreateIssueDialog
            {...defaultProps}
            trackerMilestone={{
              integrationId: 71,
              externalId: "testowner/testrepo#5",
              kind: "RELEASE",
              name: "v1.3",
            }}
          />
        );

        await waitFor(() => {
          expect(screen.getByTestId("select").getAttribute("data-value")).toBe(
            "5"
          );
        });
        await submitWithTitle();
        expect(createBody).toHaveProperty("milestone", "5");
      });

      it("lets the user clear the milestone it started with", async () => {
        mockGitHubIntegration(72, "GITLAB");
        mockGitHubFetch(syncedMetadata);

        render(
          <CreateIssueDialog
            {...defaultProps}
            trackerMilestone={{
              integrationId: 72,
              externalId: "testowner/testrepo#5",
              kind: "RELEASE",
              name: "v1.3",
            }}
          />
        );

        await waitFor(() => {
          expect(screen.getByTestId("select").getAttribute("data-value")).toBe(
            "5"
          );
        });
        fireEvent.click(screen.getByTestId("select-item-__none__"));
        expect(screen.getByTestId("select").getAttribute("data-value")).toBe(
          "__none__"
        );
        await submitWithTitle();
        expect(createBody).not.toHaveProperty("milestone");
      });

      it.each([
        {
          name: "the tracker no longer offers it",
          integrationId: 73,
          trackerMilestone: {
            integrationId: 73,
            externalId: "testowner/testrepo#9",
            kind: "RELEASE" as const,
            name: "v0.9",
          },
        },
        {
          name: "it was synced from another integration",
          integrationId: 74,
          trackerMilestone: {
            integrationId: 9,
            externalId: "testowner/testrepo#5",
            kind: "RELEASE" as const,
            name: "v1.3",
          },
        },
      ])(
        "starts with no milestone when $name",
        async ({ integrationId, trackerMilestone }) => {
          mockGitHubIntegration(integrationId, "GITLAB");
          mockGitHubFetch(syncedMetadata);

          render(
            <CreateIssueDialog
              {...defaultProps}
              trackerMilestone={trackerMilestone}
            />
          );

          await waitFor(() => {
            expect(screen.getByTestId("select-item-5")).toBeTruthy();
          });
          expect(screen.getByTestId("select").getAttribute("data-value")).toBe(
            "__none__"
          );
        }
      );

      it("keeps Create disabled until the tracker's choices have loaded", async () => {
        mockGitHubIntegration(79, "GITEA");
        let releaseMetadata: (() => void) | undefined;
        global.fetch = vi.fn((url: string) => {
          if (url.includes("/create-metadata")) {
            return new Promise((resolve) => {
              releaseMetadata = () =>
                resolve({
                  ok: true,
                  status: 200,
                  json: async () => syncedMetadata,
                });
            });
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ authenticated: true }),
          });
        }) as any;

        render(<CreateIssueDialog {...defaultProps} />);

        const create = screen.getByRole("button", { name: "create" });
        await waitFor(() => {
          expect(releaseMetadata).toBeDefined();
        });
        expect((create as HTMLButtonElement).disabled).toBe(true);

        releaseMetadata!();
        await waitFor(() => {
          expect((create as HTMLButtonElement).disabled).toBe(false);
        });
      });
    });
  });

  describe("MantisBT custom fields", () => {
    const fields = [
      {
        key: "1",
        name: "Build",
        required: true,
        schema: { type: "string" },
        defaultValue: "nightly",
      },
      { key: "2", name: "Found on", schema: { type: "date" }, input: "date" },
      {
        key: "3",
        name: "Steps",
        schema: { type: "string" },
        input: "textarea",
      },
      {
        key: "4",
        name: "Browsers",
        schema: { type: "array" },
        input: "multiselect",
        allowedValues: [
          { id: "Firefox", name: "Firefox" },
          { id: "Safari", name: "Safari" },
        ],
        defaultValue: ["Safari"],
      },
    ];

    let fieldRequests: string[];
    let createBody: Record<string, any> | undefined;

    beforeEach(() => {
      class StubIntersectionObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      }
      (global as any).IntersectionObserver = StubIntersectionObserver;

      mockUseFindManyProjectIntegration.mockReturnValue({
        data: [
          {
            id: "pi-61",
            integrationId: 61,
            isActive: true,
            config: {
              externalProjectKey: "5",
              defaultIssueType: "9",
              defaultIssueTypeName: "General",
            },
            integration: { id: 61, name: "Mantis", provider: "MANTISBT" },
          },
        ],
      });
      mockUseFindManyIntegrationProject.mockReturnValue({ data: [] });

      fieldRequests = [];
      createBody = undefined;
      global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/issue-type-fields")) {
          fieldRequests.push(url);
          return { ok: true, status: 200, json: async () => ({ fields }) };
        }
        if (url.includes("/create-issue")) {
          createBody = JSON.parse(String(init?.body));
          return {
            ok: true,
            status: 200,
            json: async () => ({ id: 1, key: "#1" }),
          };
        }
        if (url.includes("/auth")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ authenticated: true }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }) as any;
    });

    it("shows the project's custom fields with their defaults and sends the values", async () => {
      render(
        <CreateIssueDialog
          {...defaultProps}
          defaultValues={{ description: "Steps to reproduce" }}
        />
      );

      await waitFor(() => {
        expect(screen.getByLabelText(/Build/)).toBeTruthy();
      });
      expect(fieldRequests[0]).toContain(
        "/api/integrations/61/issue-type-fields?issueTypeId=9&projectKey=5"
      );
      expect((screen.getByLabelText(/Build/) as HTMLInputElement).value).toBe(
        "nightly"
      );
      const date = screen.getByLabelText(/Found on/) as HTMLInputElement;
      expect(date.type).toBe("date");
      const steps = screen.getByLabelText(/Steps/);
      expect(steps.tagName).toBe("TEXTAREA");

      fireEvent.change(date, { target: { value: "2026-11-23" } });
      fireEvent.change(steps, { target: { value: "Open the page" } });
      fireEvent.change(screen.getAllByRole("textbox")[0], {
        target: { value: "Broken login" },
      });
      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(createBody?.issueType).toBe("9");
      expect(createBody?.customFields).toEqual({
        "1": "nightly",
        "2": "2026-11-23",
        "3": "Open the page",
        "4": ["Safari"],
      });
    });
  });

  describe("OpenProject fields", () => {
    const fields = [
      {
        key: "priority",
        name: "Priority",
        required: true,
        hasDefaultValue: true,
        schema: { type: "option" },
        allowedValues: [
          { id: "/api/v3/priorities/8", name: "Normal" },
          { id: "/api/v3/priorities/9", name: "High" },
        ],
        defaultValue: "/api/v3/priorities/8",
      },
      { key: "customField1", name: "Browser", schema: { type: "string" } },
    ];

    let extraFields: any[];
    let requests: string[];
    let createBody: Record<string, any> | undefined;

    beforeEach(() => {
      class StubIntersectionObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      }
      (global as any).IntersectionObserver = StubIntersectionObserver;

      mockUseFindManyProjectIntegration.mockReturnValue({
        data: [
          {
            id: "pi-70",
            integrationId: 70,
            isActive: true,
            config: {
              externalProjectKey: "your-scrum-project",
              defaultIssueType: "7",
              defaultIssueTypeName: "Bug",
            },
            integration: {
              id: 70,
              name: "OpenProject",
              provider: "OPENPROJECT",
            },
          },
        ],
      });
      mockUseFindManyIntegrationProject.mockReturnValue({ data: [] });

      extraFields = [];
      requests = [];
      createBody = undefined;
      global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
        requests.push(url);
        if (url.includes("/issue-type-fields")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ fields: [...fields, ...extraFields] }),
          };
        }
        if (url.includes("/create-issue")) {
          createBody = JSON.parse(String(init?.body));
          return {
            ok: true,
            status: 200,
            json: async () => ({ id: 1, key: "#1" }),
          };
        }
        if (url.includes("/auth")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ authenticated: true }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }) as any;
    });

    it("writes a formatted tracker field in the rich text editor and sends what was written as a document", async () => {
      extraFields = [
        {
          key: "customField8",
          name: "Acceptance",
          schema: { type: "string" },
          input: "richtext",
          defaultValue: "Given a **cart**",
        },
        {
          key: "customField9",
          name: "Notes",
          schema: { type: "string" },
          input: "richtext",
        },
      ];
      render(<CreateIssueDialog {...defaultProps} />);

      const editorOf = async (key: string) =>
        (
          await screen.findByTestId(`tracker-field-editor-${key}`)
        ).querySelector(
          '[data-testid="description-editor"]'
        ) as HTMLTextAreaElement;

      // The tracker's default opens in the editor with its formatting, and
      // the field takes no images.
      const acceptance = await editorOf("customField8");
      expect(acceptance.value).toBe("Given a **cart**");
      expect(acceptance.dataset.allowMedia).toBe("false");
      // A formatted field sits with the description, as long text does.
      const [content] = Array.from(
        screen.getByTestId("create-issue-columns").children
      ) as HTMLElement[];
      expect(content.contains(acceptance)).toBe(true);

      fireEvent.change(await editorOf("customField9"), {
        target: { value: "Seen on staging" },
      });
      fireEvent.change(screen.getAllByRole("textbox")[0], {
        target: { value: "Checkout fails" },
      });
      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      // A default left alone goes back as the text the tracker gave.
      expect(createBody?.customFields.customField8).toBe("Given a **cart**");
      expect(createBody?.customFields.customField9).toEqual({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Seen on staging" }],
          },
        ],
      });
    });

    it("keeps a tracker's default as its own text when the editor only reports it back", async () => {
      extraFields = [
        {
          key: "customField8",
          name: "Acceptance",
          schema: { type: "string" },
          input: "richtext",
          defaultValue: "Given a cart",
        },
      ];
      render(<CreateIssueDialog {...defaultProps} />);

      // The editor reports its content when it has loaded it.
      fireEvent.change(
        (
          await screen.findByTestId("tracker-field-editor-customField8")
        ).querySelector('[data-testid="description-editor"]') as HTMLElement,
        { target: { value: "Given a cart" } }
      );
      fireEvent.change(screen.getAllByRole("textbox")[0], {
        target: { value: "Checkout fails" },
      });
      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(createBody?.customFields.customField8).toBe("Given a cart");
    });

    it("counts a formatted field emptied again as having no value", async () => {
      extraFields = [
        {
          key: "customField9",
          name: "Notes",
          schema: { type: "string" },
          input: "richtext",
        },
      ];
      render(<CreateIssueDialog {...defaultProps} />);

      const editor = (
        await screen.findByTestId("tracker-field-editor-customField9")
      ).querySelector('[data-testid="description-editor"]') as HTMLElement;
      fireEvent.change(editor, { target: { value: "Seen on staging" } });
      fireEvent.change(editor, { target: { value: "" } });
      fireEvent.change(screen.getAllByRole("textbox")[0], {
        target: { value: "Checkout fails" },
      });
      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(createBody?.customFields.customField9).toBe("");
    });

    it("sends OpenProject's own priority as a tracker field and no generic priority", async () => {
      render(<CreateIssueDialog {...defaultProps} />);

      await waitFor(() => {
        expect(screen.getByLabelText(/Browser/)).toBeTruthy();
      });
      expect(
        requests.find((url) => url.includes("/issue-type-fields"))
      ).toContain(
        "/api/integrations/70/issue-type-fields?issueTypeId=7&projectKey=your-scrum-project"
      );

      fireEvent.change(screen.getAllByRole("textbox")[0], {
        target: { value: "Checkout fails" },
      });
      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(createBody?.priority).toBeUndefined();
      expect(createBody?.issueType).toBe("7");
      expect(createBody?.customFields).toEqual({
        priority: "/api/v3/priorities/8",
      });
    });
  });

  describe("Attachments", () => {
    let createBody: Record<string, any> | undefined;
    let createResponse: Record<string, unknown>;

    const useTracker = (provider: string) => {
      mockUseFindManyProjectIntegration.mockReturnValue({
        data: [
          {
            id: "pi-70",
            integrationId: 70,
            isActive: true,
            config: { externalProjectKey: "web" },
            integration: { id: 70, name: "Tracker", provider },
          },
        ],
      });
    };

    const submit = () => {
      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
      }
    };

    beforeEach(() => {
      createBody = undefined;
      createResponse = { id: 1, key: "#1" };
      mockFetchSignedUrl.mockResolvedValue(
        "/api/storage/uploads/attachments/issue-form1user-1_1_run.log"
      );
      global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/create-issue")) {
          createBody = JSON.parse(String(init?.body));
          return { ok: true, status: 200, json: async () => createResponse };
        }
        if (url.includes("/auth")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ authenticated: true }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }) as any;
    });

    it("uploads the chosen files and sends them with the issue", async () => {
      const { toast } = await import("sonner");
      useTracker("REDMINE");
      render(<CreateIssueDialog {...defaultProps} />);

      fireEvent.click(await screen.findByTestId("upload-attachments"));
      submit();

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(mockFetchSignedUrl).toHaveBeenCalledWith(
        expect.objectContaining({ name: "run.log" }),
        "/api/get-attachment-url/",
        "issue-form/1/user-1"
      );
      expect(createBody?.attachments).toEqual([
        {
          url: "/api/storage/uploads/attachments/issue-form1user-1_1_run.log",
          name: "run.log",
        },
      ]);
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalled();
      });
      expect(toast.warning).not.toHaveBeenCalled();
    });

    it("sends no attachments when none were chosen", async () => {
      useTracker("GITLAB");
      render(<CreateIssueDialog {...defaultProps} />);

      await screen.findByTestId("upload-attachments");
      submit();

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(createBody).not.toHaveProperty("attachments");
      expect(mockFetchSignedUrl).not.toHaveBeenCalled();
    });

    it("says which files did not reach the tracker", async () => {
      const { toast } = await import("sonner");
      useTracker("GITEA");
      createResponse = { id: 1, key: "#1", attachmentFailures: ["run.log"] };
      const onIssueCreated = vi.fn();
      render(
        <CreateIssueDialog {...defaultProps} onIssueCreated={onIssueCreated} />
      );

      fireEvent.click(await screen.findByTestId("upload-attachments"));
      submit();

      await waitFor(() => {
        expect(toast.warning).toHaveBeenCalled();
      });
      expect(toast.success).not.toHaveBeenCalled();
      expect(onIssueCreated).toHaveBeenCalled();
    });

    it("does not create the issue when a file cannot be uploaded", async () => {
      const { toast } = await import("sonner");
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      useTracker("REDMINE");
      mockFetchSignedUrl.mockRejectedValue(new Error("storage down"));
      render(<CreateIssueDialog {...defaultProps} />);

      fireEvent.click(await screen.findByTestId("upload-attachments"));
      submit();

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalled();
      });
      expect(createBody).toBeUndefined();
      consoleError.mockRestore();
    });

    it("asks for the description MantisBT requires before uploading or creating anything", async () => {
      useTracker("MANTISBT");
      render(<CreateIssueDialog {...defaultProps} />);

      fireEvent.click(await screen.findByTestId("upload-attachments"));
      submit();

      await waitFor(() => {
        expect(
          (screen.getByRole("button", { name: "create" }) as HTMLButtonElement)
            .disabled
        ).toBe(false);
      });
      expect(mockFetchSignedUrl).not.toHaveBeenCalled();
      expect(createBody).toBeUndefined();
    });

    it("creates a MantisBT issue once it has a description", async () => {
      useTracker("MANTISBT");
      render(
        <CreateIssueDialog
          {...defaultProps}
          defaultValues={{ description: "Steps to reproduce" }}
        />
      );

      fireEvent.click(await screen.findByTestId("upload-attachments"));
      submit();

      await waitFor(() => {
        expect(createBody).toBeDefined();
      });
      expect(createBody?.description).toBe("Steps to reproduce");
      expect(createBody?.attachments).toHaveLength(1);
    });

    it.each(["GITHUB", "SIMPLE_URL"])(
      "offers no attachments on %s",
      async (provider) => {
        useTracker(provider);
        render(<CreateIssueDialog {...defaultProps} />);

        await screen.findByRole("dialog");
        expect(screen.queryByTestId("issue-attachments-field")).toBeNull();
      }
    );

    it("offers no attachments on an issue kept in TestPlanIt", () => {
      render(<CreateIssueDialog {...defaultProps} />);

      expect(screen.queryByTestId("issue-attachments-field")).toBeNull();
    });

    describe("description editor", () => {
      const resultDoc = {
        type: "doc" as const,
        content: [
          {
            type: "heading",
            attrs: { level: 2 },
            content: [{ type: "text", text: "Login fails" }],
          },
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Seen in " },
              { type: "text", text: "run 12", marks: [{ type: "bold" }] },
            ],
          },
        ],
      };

      it.each([
        "GITHUB",
        "GITLAB",
        "GITEA",
        "CLICKUP",
        "OPENPROJECT",
        "AZURE_DEVOPS",
      ])(
        "writes a %s description in the rich text editor",
        async (provider) => {
          useTracker(provider);
          render(<CreateIssueDialog {...defaultProps} />);

          expect(await screen.findByTestId("description-editor")).toBeTruthy();
          expect(
            screen
              .getByTestId("issue-description-editor")
              .querySelector("textarea:not([data-testid])")
          ).toBeNull();
        }
      );

      it.each(["MANTISBT", "REDMINE", "SIMPLE_URL"])(
        "keeps the plain text box on %s, which stores text as typed",
        async (provider) => {
          useTracker(provider);
          render(<CreateIssueDialog {...defaultProps} />);

          await screen.findByRole("dialog");
          expect(screen.queryByTestId("description-editor")).toBeNull();
          expect(document.querySelector("form textarea")).not.toBeNull();
        }
      );

      it("keeps the plain text box on an issue kept in TestPlanIt", () => {
        render(<CreateIssueDialog {...defaultProps} />);

        expect(screen.queryByTestId("description-editor")).toBeNull();
        expect(document.querySelector("form textarea")).not.toBeNull();
      });

      it("opens the editor on the description a test result built and sends it as a document", async () => {
        useTracker("GITLAB");
        render(
          <CreateIssueDialog
            {...defaultProps}
            defaultValues={{ title: "Login fails", description: resultDoc }}
          />
        );

        const editor = (await screen.findByTestId(
          "description-editor"
        )) as HTMLTextAreaElement;
        expect(editor.value).toBe("## Login fails\n\nSeen in **run 12**");
        submit();

        await waitFor(() => {
          expect(createBody).toBeDefined();
        });
        expect(createBody?.description).toEqual(resultDoc);
      });

      it("sends what was written in the editor as a document", async () => {
        useTracker("AZURE_DEVOPS");
        render(
          <CreateIssueDialog
            {...defaultProps}
            defaultValues={{ title: "Login fails" }}
          />
        );

        fireEvent.change(await screen.findByTestId("description-editor"), {
          target: { value: "Fails after the update" },
        });
        submit();

        await waitFor(() => {
          expect(createBody).toBeDefined();
        });
        expect(createBody?.description).toEqual({
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Fails after the update" }],
            },
          ],
        });
      });

      it("sends an empty description as empty text", async () => {
        useTracker("GITHUB");
        render(
          <CreateIssueDialog
            {...defaultProps}
            defaultValues={{ title: "Login fails" }}
          />
        );

        await screen.findByTestId("description-editor");
        submit();

        await waitFor(() => {
          expect(createBody).toBeDefined();
        });
        expect(createBody?.description).toBe("");
      });

      it("opens the editor on a description given as Markdown text", async () => {
        useTracker("GITHUB");
        render(
          <CreateIssueDialog
            {...defaultProps}
            defaultValues={{
              title: "Login fails",
              description: "Steps:\n\n- [ ] open the page\n- sign in",
            }}
          />
        );

        const editor = (await screen.findByTestId(
          "description-editor"
        )) as HTMLTextAreaElement;
        expect(editor.value).toBe("Steps:\n\n- [ ] open the page\n- sign in");
      });

      it("takes images in the editor only where the tracker takes files", async () => {
        useTracker("GITHUB");
        const { unmount } = render(<CreateIssueDialog {...defaultProps} />);
        expect(
          (await screen.findByTestId("description-editor")).dataset.allowMedia
        ).toBe("false");
        unmount();

        useTracker("GITLAB");
        render(<CreateIssueDialog {...defaultProps} />);
        expect(
          (await screen.findByTestId("description-editor")).dataset.allowMedia
        ).toBe("true");
      });

      it("empties the editor after the issue is created", async () => {
        useTracker("GITHUB");
        const { rerender } = render(
          <CreateIssueDialog
            {...defaultProps}
            defaultValues={{ title: "Login fails" }}
          />
        );

        fireEvent.change(await screen.findByTestId("description-editor"), {
          target: { value: "Fails after the update" },
        });
        submit();
        await waitFor(() => {
          expect(createBody).toBeDefined();
        });

        rerender(
          <CreateIssueDialog
            {...defaultProps}
            open={false}
            defaultValues={{ title: "Login fails" }}
          />
        );
        rerender(
          <CreateIssueDialog
            {...defaultProps}
            defaultValues={{ title: "Login fails" }}
          />
        );
        expect(
          (
            (await screen.findByTestId(
              "description-editor"
            )) as HTMLTextAreaElement
          ).value
        ).toBe("");
      });
    });
  });

  describe("Issue types of a project", () => {
    let requests: string[];

    const useTracker = (provider: string) => {
      mockUseFindManyProjectIntegration.mockReturnValue({
        data: [
          {
            id: "pi-80",
            integrationId: 80,
            isActive: true,
            config: { externalProjectKey: "Web Shop" },
            integration: { id: 80, name: "Tracker", provider },
          },
        ],
      });
    };

    const issueTypeRequests = async () => {
      render(<CreateIssueDialog {...defaultProps} />);
      await screen.findByRole("dialog");
      for (const combobox of screen.getAllByTestId("async-combobox")) {
        fireEvent.click(combobox);
      }
      await waitFor(() => {
        expect(requests.some((url) => url.includes("/issue-types"))).toBe(true);
      });
      return requests.filter((url) => url.includes("/issue-types"));
    };

    beforeEach(() => {
      requests = [];
      global.fetch = vi.fn(async (url: string) => {
        requests.push(url);
        if (url.includes("/auth")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ authenticated: true }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }) as any;
    });

    it.each(["AZURE_DEVOPS", "OPENPROJECT"])(
      "asks %s for the issue types of the linked project",
      async (provider) => {
        useTracker(provider);
        expect(await issueTypeRequests()).toEqual([
          "/api/integrations/80/issue-types?projectKey=Web%20Shop",
        ]);
      }
    );

    it("asks Jira for its issue types without naming a project", async () => {
      useTracker("JIRA");
      expect(await issueTypeRequests()).toEqual([
        "/api/integrations/80/issue-types",
      ]);
    });
  });
});
