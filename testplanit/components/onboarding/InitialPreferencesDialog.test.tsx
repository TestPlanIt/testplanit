import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useSession } from "next-auth/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InitialPreferencesDialog } from "./InitialPreferencesDialog";

const mockSetTheme = vi.fn();

vi.mock("next-auth/react", () => ({
  useSession: vi.fn(),
}));

const {
  useFindFirstUserPreferences,
  useUpdateUserPreferences,
  useFindUniqueUser,
  mockApiFetch,
} = vi.hoisted(() => ({
  useFindFirstUserPreferences: vi.fn(),
  useUpdateUserPreferences: vi.fn(),
  useFindUniqueUser: vi.fn(),
  mockApiFetch: vi.fn(),
}));
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    userPreferences: {
      useFindFirst: useFindFirstUserPreferences,
      useUpdate: useUpdateUserPreferences,
    },
    user: {
      useFindUnique: useFindUniqueUser,
    },
  }),
}));

vi.mock("~/lib/basePath", () => ({ apiFetch: mockApiFetch }));

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: vi.fn((namespace?: string) => {
    return (key: string) => (namespace ? `${namespace}.${key}` : key);
  }),
}));

vi.mock("next-themes", () => ({
  useTheme: vi.fn(() => ({ theme: "system", setTheme: mockSetTheme })),
}));

const mockUseSession = vi.mocked(useSession);
const mockUseFindFirstUserPreferences = vi.mocked(useFindFirstUserPreferences);
const mockUseUpdateUserPreferences = vi.mocked(useUpdateUserPreferences);

describe("InitialPreferencesDialog", () => {
  beforeEach(() => {
    mockSetTheme.mockClear();

    mockUseSession.mockReturnValue({
      data: {
        user: {
          id: "user-1",
        },
      },
      status: "authenticated",
      update: vi.fn(),
    } as any);

    mockUseFindFirstUserPreferences.mockReturnValue({
      data: {
        id: "pref-1",
        userId: "user-1",
        theme: "Purple",
        locale: "en_US",
        itemsPerPage: "P10",
        dateFormat: "MM_DD_YYYY_DASH",
        timeFormat: "HH_MM_A",
        timezone: "Etc/UTC",
        notificationMode: "USE_GLOBAL",
        hasCompletedWelcomeTour: false,
        hasCompletedInitialPreferencesSetup: false,
      },
      refetch: vi.fn(),
      isLoading: false,
    } as any);

    mockUseUpdateUserPreferences.mockReturnValue({
      mutateAsync: vi.fn(),
    } as any);

    useFindUniqueUser.mockReturnValue({
      data: { name: "new.tester", scimGivenName: null },
    });
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
  });

  it("offers the display name, prefilled with the current name", async () => {
    render(<InitialPreferencesDialog />);

    const input = await screen.findByTestId("initial-preferences-name-input");
    expect(input).toHaveValue("new.tester");
  });

  it("moves the cursor to the name field when it arrives after the dialog opens", async () => {
    useFindUniqueUser.mockReturnValue({ data: undefined });
    const { rerender } = render(<InitialPreferencesDialog />);
    await screen.findByTestId("initial-preferences-form");
    expect(
      screen.queryByTestId("initial-preferences-name-input")
    ).not.toBeInTheDocument();

    useFindUniqueUser.mockReturnValue({
      data: { name: "new.tester", scimGivenName: null },
    });
    rerender(<InitialPreferencesDialog />);

    const input = (await screen.findByTestId(
      "initial-preferences-name-input"
    )) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("new.tester".length);
  });

  it("hides the display name from a SCIM-managed user", async () => {
    useFindUniqueUser.mockReturnValue({
      data: { name: "Scim User", scimGivenName: "Scim" },
    });

    render(<InitialPreferencesDialog />);

    await screen.findByText("home.initialPreferences.title");
    expect(
      screen.queryByTestId("initial-preferences-name-input")
    ).not.toBeInTheDocument();
  });

  it("saves a changed name before the preferences", async () => {
    const order: string[] = [];
    mockApiFetch.mockImplementation(async () => {
      order.push("name");
      return { ok: true, json: async () => ({}) };
    });
    const mutateAsync = vi.fn(async () => {
      order.push("preferences");
    });
    mockUseUpdateUserPreferences.mockReturnValue({ mutateAsync } as any);

    render(<InitialPreferencesDialog />);

    const input = await screen.findByTestId("initial-preferences-name-input");
    fireEvent.change(input, { target: { value: "  Ada Lovelace  " } });
    fireEvent.submit(screen.getByTestId("initial-preferences-form"));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mockApiFetch).toHaveBeenCalledWith("/api/users/user-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Ada Lovelace" }),
    });
    expect(order).toEqual(["name", "preferences"]);
  });

  it("leaves the name alone when it did not change", async () => {
    const mutateAsync = vi.fn();
    mockUseUpdateUserPreferences.mockReturnValue({ mutateAsync } as any);

    render(<InitialPreferencesDialog />);

    await screen.findByTestId("initial-preferences-name-input");
    fireEvent.submit(screen.getByTestId("initial-preferences-form"));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it("keeps the preferences unsaved when the name is refused", async () => {
    mockApiFetch.mockResolvedValue({ ok: false, status: 403 });
    const mutateAsync = vi.fn();
    mockUseUpdateUserPreferences.mockReturnValue({ mutateAsync } as any);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    render(<InitialPreferencesDialog />);

    const input = await screen.findByTestId("initial-preferences-name-input");
    fireEvent.change(input, { target: { value: "Someone Else" } });
    fireEvent.submit(screen.getByTestId("initial-preferences-form"));

    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled());
    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(
      screen.getByText("home.initialPreferences.title")
    ).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it("renders the dialog when preferences are incomplete", async () => {
    render(<InitialPreferencesDialog />);

    expect(
      await screen.findByText("home.initialPreferences.title")
    ).toBeInTheDocument();
  });

  it("offers the details display preference", async () => {
    render(<InitialPreferencesDialog />);

    expect(
      await screen.findByTestId(
        "initial-preferences-details-display-mode-select"
      )
    ).toBeInTheDocument();
  });

  it("does not render when preferences are already completed", () => {
    mockUseFindFirstUserPreferences.mockReturnValue({
      data: {
        id: "pref-1",
        userId: "user-1",
        theme: "Purple",
        locale: "en_US",
        itemsPerPage: "P10",
        dateFormat: "MM_DD_YYYY_DASH",
        timeFormat: "HH_MM_A",
        timezone: "Etc/UTC",
        notificationMode: "USE_GLOBAL",
        hasCompletedWelcomeTour: false,
        hasCompletedInitialPreferencesSetup: true,
      },
      refetch: vi.fn(),
      isLoading: false,
    } as any);

    render(<InitialPreferencesDialog />);

    expect(
      screen.queryByText("home.initialPreferences.title")
    ).not.toBeInTheDocument();
  });
});
