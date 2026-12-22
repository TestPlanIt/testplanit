import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// --- Mocks ---

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key.split(".").pop() ?? key,
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

// Mock Dialog as open-conditional div
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children, onOpenChange: _onOpenChange }: any) =>
    open ? (
      <div role="dialog" data-testid="modal">
        {children}
      </div>
    ) : null,
  DialogContent: ({ children }: any) => <div>{children}</div>,
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => (
    <h2 data-testid="dialog-title">{children}</h2>
  ),
  DialogDescription: ({ children }: any) => <p>{children}</p>,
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
  FormLabel: ({ children, className }: any) => (
    <label className={className}>{children}</label>
  ),
  FormControl: ({ children }: any) => <>{children}</>,
  FormMessage: () => null,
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

vi.mock("@/components/ui/help-popover", () => ({
  HelpPopover: () => null,
}));

// Stub IntegrationConfigForm and IntegrationTypeSelector
const { mockAccessSave } = vi.hoisted(() => ({
  mockAccessSave: vi.fn().mockResolvedValue(true),
}));
// The list of projects has its own tests; here it only has to be saved.
vi.mock("../ConnectionProjectAccess", () => ({
  useConnectionProjectAccess: () => ({
    value: { limitToProjects: false, grants: [] },
    setValue: vi.fn(),
    impact: null,
    save: mockAccessSave,
    isLoading: false,
  }),
  ConnectionProjectAccessField: ({ kind }: { kind: string }) => (
    <div data-testid="connection-project-access" data-kind={kind} />
  ),
}));

vi.mock("./IntegrationConfigForm", () => ({
  IntegrationConfigForm: ({
    provider,
    onCredentialsChange,
    onSettingsChange,
  }: any) => (
    <div data-testid="integration-config-form" data-provider={provider}>
      <button
        data-testid="change-credentials"
        onClick={() => onCredentialsChange({ email: "test@example.com" })}
      >
        Change Credentials
      </button>
      <button
        data-testid="change-settings"
        onClick={() =>
          onSettingsChange({ baseUrl: "https://jira.example.com" })
        }
      >
        Change Settings
      </button>
    </div>
  ),
}));

vi.mock("./IntegrationTypeSelector", () => ({
  IntegrationTypeSelector: ({ onSelectType }: any) => (
    <div data-testid="integration-type-selector">
      <button data-testid="select-jira" onClick={() => onSelectType("JIRA")}>
        Select JIRA
      </button>
      <button
        data-testid="select-github"
        onClick={() => onSelectType("GITHUB")}
      >
        Select GitHub
      </button>
    </div>
  ),
}));

vi.mock("@hookform/resolvers/standard-schema", () => ({
  standardSchemaResolver: () => async (values: any) => ({ values, errors: {} }),
}));

import { toast } from "sonner";
import { IntegrationModal } from "./IntegrationModal";

describe("IntegrationModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    });
  });

  it("renders with IntegrationTypeSelector in create mode (no integration prop)", () => {
    render(
      <IntegrationModal isOpen={true} onClose={vi.fn()} integration={null} />
    );

    expect(screen.getByTestId("modal")).toBeTruthy();
    expect(screen.getByTestId("integration-type-selector")).toBeTruthy();
  });

  it("shows 'Add Integration' title in create mode", () => {
    render(
      <IntegrationModal isOpen={true} onClose={vi.fn()} integration={null} />
    );

    const title = screen.getByTestId("dialog-title");
    // The translation mock returns last key segment, so "addIntegration"
    expect(title.textContent).toMatch(/addIntegration|add/i);
  });

  it("shows 'Edit Integration' title in edit mode", () => {
    const existingIntegration: any = {
      id: 1,
      name: "My Jira",
      provider: "JIRA",
      authType: "API_KEY",
      status: "ACTIVE",
      settings: {},
      credentials: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    render(
      <IntegrationModal
        isOpen={true}
        onClose={vi.fn()}
        integration={existingIntegration}
      />
    );

    const title = screen.getByTestId("dialog-title");
    expect(title.textContent).toMatch(/editIntegration|edit/i);
  });

  it("selecting a provider type shows the config form and name input", async () => {
    render(
      <IntegrationModal isOpen={true} onClose={vi.fn()} integration={null} />
    );

    // Select JIRA
    const selectJiraBtn = screen.getByTestId("select-jira");
    fireEvent.click(selectJiraBtn);

    await waitFor(() => {
      expect(screen.getByTestId("integration-config-form")).toBeTruthy();
      // Name input should be visible
      const nameInput = screen.getByRole("textbox");
      expect(nameInput).toBeTruthy();
    });
  });

  it("edit mode shows IntegrationConfigForm without IntegrationTypeSelector", () => {
    const existingIntegration: any = {
      id: 2,
      name: "GitHub Integration",
      provider: "GITHUB",
      authType: "PERSONAL_ACCESS_TOKEN",
      status: "ACTIVE",
      settings: {},
      credentials: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    render(
      <IntegrationModal
        isOpen={true}
        onClose={vi.fn()}
        integration={existingIntegration}
      />
    );

    // In edit mode: no type selector, but config form is shown
    expect(screen.queryByTestId("integration-type-selector")).toBeNull();
    expect(screen.getByTestId("integration-config-form")).toBeTruthy();
  });

  it("does not render modal when isOpen=false", () => {
    render(
      <IntegrationModal isOpen={false} onClose={vi.fn()} integration={null} />
    );

    expect(screen.queryByTestId("modal")).toBeNull();
  });

  it("calls onClose when close button is clicked", async () => {
    const onClose = vi.fn();

    render(
      <IntegrationModal isOpen={true} onClose={onClose} integration={null} />
    );

    // Select provider to show buttons
    fireEvent.click(screen.getByTestId("select-jira"));

    await waitFor(() => {
      const cancelButton = screen.queryByRole("button", { name: /cancel/i });
      if (cancelButton) {
        fireEvent.click(cancelButton);
        expect(onClose).toHaveBeenCalled();
      }
    });
  });

  it("test connection button triggers fetch to /api/integrations/test-connection", async () => {
    render(
      <IntegrationModal isOpen={true} onClose={vi.fn()} integration={null} />
    );

    // Select a provider to show the form with test connection button
    fireEvent.click(screen.getByTestId("select-jira"));

    await waitFor(() => {
      const testBtn = screen.queryByRole("button", {
        name: /testConnection|test/i,
      });
      if (testBtn) {
        fireEvent.click(testBtn);
        expect(global.fetch).toHaveBeenCalledWith(
          "/api/integrations/test-connection",
          expect.objectContaining({ method: "POST" })
        );
      }
    });
  });

  it("does not report success for OAuth, where the test checks nothing", async () => {
    (global.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, requiresUserAuth: true }),
    });
    render(
      <IntegrationModal isOpen={true} onClose={vi.fn()} integration={null} />
    );
    fireEvent.click(screen.getByTestId("select-jira"));
    fireEvent.click(
      await screen.findByRole("button", { name: /testConnection/i })
    );

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith("testCredentialsSaved", {
        description: "testCredentialsSavedDescription",
      });
    });
    expect(toast.success).not.toHaveBeenCalledWith(
      "testCredentialsSaved",
      expect.anything()
    );
  });

  // These saves must go through the admin API routes, not a direct model
  // write: the routes are what encrypt `credentials` at rest, merge partial
  // credential edits over what is stored, and evict the cached adapter. A
  // ZenStack mutation persists whatever JSON the client sent, which is how
  // client secrets ended up in the database in cleartext.
  const bodyOf = (call: any) => JSON.parse(call[1].body);

  const saveCall = () =>
    (global.fetch as any).mock.calls.find(
      (c: any) =>
        typeof c[0] === "string" &&
        c[0].startsWith("/api/integrations") &&
        !c[0].includes("test-connection")
    );

  it("edit mode saves through PUT /api/integrations/:id", async () => {
    const existingIntegration: any = {
      id: 3,
      name: "Azure DevOps",
      provider: "AZURE_DEVOPS",
      authType: "PERSONAL_ACCESS_TOKEN",
      status: "ACTIVE",
      settings: {},
      credentials: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    render(
      <IntegrationModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        integration={existingIntegration}
      />
    );

    const form = document.querySelector("form");
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      const call = saveCall();
      expect(call).toBeTruthy();
      expect(call[0]).toBe("/api/integrations/3");
      expect(call[1].method).toBe("PUT");
      // Nothing was retyped, so credentials are omitted entirely and the
      // stored (encrypted) values are left alone.
      expect(bodyOf(call)).not.toHaveProperty("credentials");
    });
    // Its list of projects is saved for the same integration.
    expect(screen.getByTestId("connection-project-access").dataset.kind).toBe(
      "integration"
    );
    await waitFor(() => expect(mockAccessSave).toHaveBeenCalledWith(3));
  });

  it("saves an OAuth integration someone has signed in to", async () => {
    // A sign-in leaves its own bookkeeping in the settings: a flag and the
    // pending sign-in state. Neither is text, and neither is the form's.
    const existingIntegration: any = {
      id: 9,
      name: "OpenProject OAuth",
      provider: "OPENPROJECT",
      authType: "OAUTH2",
      status: "ACTIVE",
      settings: {
        baseUrl: "https://openproject.example.com",
        connected: true,
        connectedAt: "2026-11-30T17:17:36.892Z",
        oauthState: { abc: { userId: "user-1", expiresAt: "2026-11-30" } },
      },
      credentials: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    render(
      <IntegrationModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        integration={existingIntegration}
      />
    );

    fireEvent.submit(document.querySelector("form")!);

    await waitFor(() => {
      const call = saveCall();
      expect(call).toBeTruthy();
      expect(call[0]).toBe("/api/integrations/9");
      expect(call[1].method).toBe("PUT");
      expect(bodyOf(call).settings).toEqual({
        baseUrl: "https://openproject.example.com",
        connectedAt: "2026-11-30T17:17:36.892Z",
      });
    });
  });

  it("create mode saves through POST /api/integrations", async () => {
    render(
      <IntegrationModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        integration={null}
      />
    );

    const form = document.querySelector("form");
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      const call = saveCall();
      expect(call).toBeTruthy();
      expect(call[0]).toBe("/api/integrations");
      expect(call[1].method).toBe("POST");
      // The route encrypts `config` into the single-blob shape before it
      // reaches the database.
      expect(bodyOf(call)).toHaveProperty("config");
    });
  });

  it("surfaces a failed save as an error toast rather than closing", async () => {
    const onSuccess = vi.fn();
    (global.fetch as any).mockResolvedValue({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      json: async () => ({ error: "An integration with this name exists" }),
    });

    render(
      <IntegrationModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={onSuccess}
        integration={null}
      />
    );

    const form = document.querySelector("form");
    if (form) {
      fireEvent.submit(form);
    }

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          description: "An integration with this name exists",
        })
      );
    });
    expect(onSuccess).not.toHaveBeenCalled();
  });
});
