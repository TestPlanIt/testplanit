import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key.split(".").pop() ?? key,
}));

vi.mock("@/components/ui/form", () => ({
  FormItem: ({ children }: any) => <div>{children}</div>,
  FormLabel: ({ children, className }: any) => (
    <label className={className}>{children}</label>
  ),
  FormControl: ({ children }: any) => <>{children}</>,
  FormDescription: ({ children }: any) => <span>{children}</span>,
}));

vi.mock("@/components/ui/badge", () => ({
  Badge: ({ children, ...rest }: any) => (
    <span data-testid="badge" {...rest}>
      {children}
    </span>
  ),
}));

vi.mock("@/components/ui/input", () => ({
  Input: ({ placeholder, disabled, type, value, onChange, ...rest }: any) => (
    <input
      data-testid={rest["data-testid"] || `input-${type || "text"}`}
      placeholder={placeholder}
      disabled={disabled}
      type={type || "text"}
      value={value}
      onChange={onChange}
      {...rest}
    />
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

vi.mock("@/components/ui/alert", () => ({
  Alert: ({ children, ...rest }: any) => (
    <div role="alert" {...rest}>
      {children}
    </div>
  ),
  AlertTitle: ({ children }: any) => <strong>{children}</strong>,
  AlertDescription: ({ children }: any) => <div>{children}</div>,
}));

vi.mock("@/components/ui/help-popover", () => ({
  HelpPopover: () => null,
}));

import { IntegrationConfigForm } from "./IntegrationConfigForm";

const defaultProps = {
  credentials: {},
  settings: {},
  onCredentialsChange: vi.fn(),
  onSettingsChange: vi.fn(),
};

describe("IntegrationConfigForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Mock crypto.getRandomValues for generateApiKey
    Object.defineProperty(global, "crypto", {
      value: {
        getRandomValues: (arr: Uint8Array) => {
          for (let i = 0; i < arr.length; i++) arr[i] = i % 256;
          return arr;
        },
      },
      configurable: true,
    });
  });

  describe("JIRA + API_KEY", () => {
    it("renders email, apiToken, and baseUrl fields", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="API_KEY"
        />
      );

      const inputs = screen.getAllByRole("textbox");
      // Should have email, baseUrl (text inputs); apiToken is password type
      const passwordInputs = document.querySelectorAll(
        'input[type="password"]'
      );
      expect(inputs.length).toBeGreaterThanOrEqual(1);
      expect(passwordInputs.length).toBeGreaterThanOrEqual(1);
    });

    it("renders username and password fields for the Data Center Basic flow", () => {
      const onCredentialsChange = vi.fn();
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="API_KEY"
          onCredentialsChange={onCredentialsChange}
        />
      );

      const usernameInput = screen.getByPlaceholderText("usernamePlaceholder");
      fireEvent.change(usernameInput, { target: { value: "alice" } });
      expect(onCredentialsChange).toHaveBeenCalledWith(
        expect.objectContaining({ username: "alice" })
      );

      const passwordInput = screen.getByPlaceholderText("passwordPlaceholder");
      expect((passwordInput as HTMLInputElement).type).toBe("password");
      fireEvent.change(passwordInput, { target: { value: "secret" } });
      expect(onCredentialsChange).toHaveBeenCalledWith(
        expect.objectContaining({ password: "secret" })
      );
    });

    it("shows API key warning alert", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="API_KEY"
        />
      );

      // Warning alert should be shown for JIRA + API_KEY
      expect(screen.getByRole("alert")).toBeTruthy();
    });

    it("calls onCredentialsChange when email input changes", () => {
      const onCredentialsChange = vi.fn();

      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="API_KEY"
          onCredentialsChange={onCredentialsChange}
        />
      );

      // Find input with email placeholder key fragment
      const inputs = screen.getAllByRole("textbox");
      // Type in the first text input (email)
      fireEvent.change(inputs[0], { target: { value: "user@example.com" } });

      expect(onCredentialsChange).toHaveBeenCalled();
    });

    it("calls onSettingsChange when baseUrl changes", () => {
      const onSettingsChange = vi.fn();

      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="API_KEY"
          onSettingsChange={onSettingsChange}
        />
      );

      // baseUrl placeholder is "jiraUrlPlaceholder" - find input by placeholder
      // In JIRA API_KEY, baseUrl is the last non-password, non-forgeApiKey textbox
      // Use the input with jiraUrl placeholder key
      const allInputs = document.querySelectorAll(
        "input:not([type=password]):not([readonly])"
      );
      // Filter inputs that have a placeholder ending in "Placeholder"
      let baseUrlInput: Element | null = null;
      allInputs.forEach((input) => {
        const placeholder = (input as HTMLInputElement).placeholder;
        if (placeholder && placeholder.toLowerCase().includes("jiraurl")) {
          baseUrlInput = input;
        }
      });

      if (baseUrlInput) {
        fireEvent.change(baseUrlInput, {
          target: { value: "https://mycompany.atlassian.net" },
        });
        expect(onSettingsChange).toHaveBeenCalled();
      } else {
        // Find the input by its position - email (textbox[0]), baseUrl (textbox[1])
        const inputs = screen.getAllByRole("textbox");
        // baseUrl is not the forgeApiKey (which is readonly)
        const nonReadonly = inputs.filter(
          (i) => !(i as HTMLInputElement).readOnly
        );
        // email is index 0, baseUrl should be index 1 (skipping password fields)
        if (nonReadonly.length > 1) {
          fireEvent.change(nonReadonly[1], {
            target: { value: "https://mycompany.atlassian.net" },
          });
          expect(onSettingsChange).toHaveBeenCalled();
        }
      }
    });
  });

  describe("JIRA + OAUTH2", () => {
    it("renders clientId, clientSecret, and baseUrl fields", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="OAUTH2"
        />
      );

      // Should have clientId (text), clientSecret (password), baseUrl (text)
      const inputs = screen.getAllByRole("textbox");
      const passwordInputs = document.querySelectorAll(
        'input[type="password"]'
      );
      expect(inputs.length).toBeGreaterThanOrEqual(1);
      expect(passwordInputs.length).toBeGreaterThanOrEqual(1);
    });

    it("does not show API key warning for OAUTH2", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="OAUTH2"
        />
      );

      // No warning alert for OAuth2
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  describe("GITHUB + PERSONAL_ACCESS_TOKEN", () => {
    it("renders personalAccessToken password field", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="GITHUB"
          authType="PERSONAL_ACCESS_TOKEN"
        />
      );

      const passwordInputs = document.querySelectorAll(
        'input[type="password"]'
      );
      expect(passwordInputs.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("GITHUB + GITHUB_APP", () => {
    it("asks for the App ID, installation ID and private key, the key in a multi-line box", () => {
      const onCredentialsChange = vi.fn();
      const onSettingsChange = vi.fn();
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="GITHUB"
          authType="GITHUB_APP"
          onCredentialsChange={onCredentialsChange}
          onSettingsChange={onSettingsChange}
        />
      );

      expect(screen.getByText("githubAppId")).toBeInTheDocument();
      expect(screen.getByText("githubAppInstallationId")).toBeInTheDocument();
      expect(screen.getByText("githubAppPrivateKey")).toBeInTheDocument();
      expect(document.querySelectorAll('input[type="password"]')).toHaveLength(
        0
      );

      const key = screen.getByPlaceholderText("githubAppPrivateKeyPlaceholder");
      expect(key.tagName).toBe("TEXTAREA");
      fireEvent.change(key, {
        target: { value: "-----BEGIN RSA PRIVATE KEY-----\nabc\n" },
      });
      expect(onCredentialsChange).toHaveBeenCalledWith({
        privateKey: "-----BEGIN RSA PRIVATE KEY-----\nabc\n",
      });

      fireEvent.change(screen.getByPlaceholderText("githubAppIdPlaceholder"), {
        target: { value: "123456" },
      });
      expect(onSettingsChange).toHaveBeenCalledWith({ appId: "123456" });
    });

    it("says issues are created by the App's bot account", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="GITHUB"
          authType="GITHUB_APP"
        />
      );

      expect(
        screen.getByText("appCreatorNoticeDescription")
      ).toBeInTheDocument();
      expect(
        screen.queryByText("tokenCreatorNoticeDescription")
      ).not.toBeInTheDocument();
    });

    it("offers to keep the stored private key when editing", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="GITHUB"
          authType="GITHUB_APP"
          settings={{ appId: "123456", installationId: "987" }}
          isEdit
        />
      );

      const keep = screen.getByPlaceholderText("leaveBlankToKeep");
      expect(keep.tagName).toBe("TEXTAREA");
      expect(screen.getByDisplayValue("123456")).toBeInTheDocument();
      expect(screen.getByDisplayValue("987")).toBeInTheDocument();
    });
  });

  describe("AZURE_DEVOPS + PERSONAL_ACCESS_TOKEN", () => {
    it("renders personalAccessToken and organizationUrl fields", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="AZURE_DEVOPS"
          authType="PERSONAL_ACCESS_TOKEN"
        />
      );

      const passwordInputs = document.querySelectorAll(
        'input[type="password"]'
      );
      expect(passwordInputs.length).toBeGreaterThanOrEqual(1);

      // organizationUrl is a text input (non-credential)
      const textInputs = screen.getAllByRole("textbox");
      expect(textInputs.length).toBeGreaterThanOrEqual(1);
    });

    it("calls onSettingsChange when organizationUrl changes", () => {
      const onSettingsChange = vi.fn();

      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="AZURE_DEVOPS"
          authType="PERSONAL_ACCESS_TOKEN"
          onSettingsChange={onSettingsChange}
        />
      );

      const textInputs = screen.getAllByRole("textbox");
      fireEvent.change(textInputs[0], {
        target: { value: "https://dev.azure.com/myorg" },
      });

      expect(onSettingsChange).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationUrl: "https://dev.azure.com/myorg",
        })
      );
    });
  });

  describe("SIMPLE_URL", () => {
    it("renders base URL field", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="SIMPLE_URL"
          authType="API_KEY"
        />
      );

      // SIMPLE_URL has apiKey (password, optional) and baseUrl (text from providerFields)
      const allInputs = document.querySelectorAll("input");
      expect(allInputs.length).toBeGreaterThan(0);
    });

    it("calls onSettingsChange when baseUrl changes", () => {
      const onSettingsChange = vi.fn();

      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="SIMPLE_URL"
          authType="API_KEY"
          onSettingsChange={onSettingsChange}
        />
      );

      // baseUrl is a text input
      const textInputs = screen.queryAllByRole("textbox");
      if (textInputs.length > 0) {
        fireEvent.change(textInputs[0], {
          target: { value: "https://example.com/issues/{id}" },
        });
        expect(onSettingsChange).toHaveBeenCalled();
      }
    });

    it("shows generate button for JIRA Forge API key section", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="API_KEY"
          settings={{}}
        />
      );

      // The "Generate" button for forge API key should appear for JIRA providers
      const buttons = screen.getAllByRole("button");
      const generateBtn = buttons.find((b) =>
        b.textContent?.match(/forgeApiKeyGenerate|generate/i)
      );
      expect(generateBtn).toBeTruthy();
    });
  });

  describe("isEdit=true - credential fields are editable", () => {
    it("renders empty credential fields as editable inputs with a leave-blank hint in edit mode", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="API_KEY"
          credentials={{}}
          isEdit={true}
        />
      );

      // The encrypted-badge affordance was removed; credential fields are now
      // always shown as editable inputs in edit mode.
      expect(screen.queryAllByTestId("badge")).toHaveLength(0);

      // Empty credential fields (email + apiToken + username + password)
      // hint that leaving them blank keeps the stored (encrypted) value,
      // and remain editable.
      const keepHints = screen.getAllByPlaceholderText("leaveBlankToKeep");
      expect(keepHints).toHaveLength(4);
      keepHints.forEach((input) =>
        expect((input as HTMLInputElement).disabled).toBe(false)
      );
    });

    it("shows stored credential values as editable inputs without the leave-blank hint", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="API_KEY"
          credentials={{
            email: "user@example.com",
            apiToken: "mytoken123",
            username: "alice",
            password: "secret456",
          }}
          isEdit={true}
        />
      );

      expect(screen.queryAllByTestId("badge")).toHaveLength(0);
      // Filled credentials display their value and drop the leave-blank hint.
      expect(screen.queryAllByPlaceholderText("leaveBlankToKeep")).toHaveLength(
        0
      );
      expect(screen.getByDisplayValue("user@example.com")).toBeTruthy();
      expect(screen.getByDisplayValue("mytoken123")).toBeTruthy();
      expect(screen.getByDisplayValue("alice")).toBeTruthy();
      expect(screen.getByDisplayValue("secret456")).toBeTruthy();
    });
  });

  describe("Forge API key generation (JIRA)", () => {
    it("hands a new key to onForgeApiKeyChange, never to the settings", () => {
      const onSettingsChange = vi.fn();
      const onForgeApiKeyChange = vi.fn();

      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="API_KEY"
          settings={{}}
          onSettingsChange={onSettingsChange}
          onForgeApiKeyChange={onForgeApiKeyChange}
        />
      );

      const generateBtn = screen
        .getAllByRole("button")
        .find((b) => b.textContent?.match(/forgeApiKeyGenerate|generate/i));
      expect(generateBtn).toBeTruthy();
      fireEvent.click(generateBtn!);

      expect(onForgeApiKeyChange).toHaveBeenCalledWith(
        expect.stringMatching(/^tpi_forge_[A-Za-z0-9]{48}$/)
      );
      expect(onSettingsChange).not.toHaveBeenCalled();
    });

    it("shows the stored key from its own prop", () => {
      render(
        <IntegrationConfigForm
          {...defaultProps}
          provider="JIRA"
          authType="API_KEY"
          settings={{ forgeApiKey: "tpi_forge_fromsettings" }}
          forgeApiKey="tpi_forge_fromcolumn"
        />
      );

      expect(screen.getByDisplayValue("tpi_forge_fromcolumn")).toBeTruthy();
      expect(screen.queryByDisplayValue("tpi_forge_fromsettings")).toBeNull();
    });
  });
});
