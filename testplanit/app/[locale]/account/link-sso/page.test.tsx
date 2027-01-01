import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "~/test/test-utils";
import LinkSSOPage from "./page";

const mockUseFindManySsoProvider = vi.fn();
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    ssoProvider: {
      useFindMany: (...args: any[]) => mockUseFindManySsoProvider(...args),
    },
  }),
}));

vi.mock("~/lib/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const provider = (type: string, name: string) => ({
  id: `provider-${type}`,
  type,
  name,
  enabled: true,
  samlConfig: null,
});

const offeredProviders = () =>
  screen.queryAllByRole("heading", { level: 4 }).map((h) => h.textContent);

describe("LinkSSOPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("offers Google, Microsoft and SAML, and leaves out Apple and Magic Link", () => {
    mockUseFindManySsoProvider.mockReturnValue({
      data: [
        provider("GOOGLE", "Google Workspace"),
        provider("APPLE", "Apple ID"),
        provider("MICROSOFT", "Entra ID"),
        provider("SAML", "Okta"),
        provider("MAGIC_LINK", "Magic Link"),
      ],
    });

    render(<LinkSSOPage />);

    expect(offeredProviders()).toEqual([
      "Google Workspace",
      "Entra ID",
      "Okta",
    ]);
    expect(
      screen.queryByText("account.linkSso.noProvidersContactAdmin")
    ).not.toBeInTheDocument();
  });

  it("says no provider is available when only Apple and Magic Link are enabled", () => {
    mockUseFindManySsoProvider.mockReturnValue({
      data: [
        provider("APPLE", "Apple ID"),
        provider("MAGIC_LINK", "Magic Link"),
      ],
    });

    render(<LinkSSOPage />);

    expect(offeredProviders()).toEqual([]);
    expect(
      screen.getByText("account.linkSso.noProvidersContactAdmin")
    ).toBeInTheDocument();
  });
});
