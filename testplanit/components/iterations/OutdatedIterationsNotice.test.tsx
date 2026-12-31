import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen, waitFor } from "~/test/test-utils";

const mocks = vi.hoisted(() => ({
  changes: null as unknown,
  canAddEdit: true,
  lockedAt: null as Date | null,
  apiFetch: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

// The real en-US strings, so the test reads as the notice does.
vi.mock("next-intl", async () => {
  const messages = (await import("~/messages/en-US.json")).default as Record<
    string,
    Record<string, unknown>
  >;
  return {
    useTranslations:
      (namespace: string) => (key: string, values?: Record<string, unknown>) =>
        String(messages[namespace][key]).replace(/\{(\w+)\}/g, (_, name) =>
          String(values?.[name])
        ),
  };
});
vi.mock("~/hooks/useOutdatedRunIterations", () => ({
  OUTDATED_ITERATIONS_QUERY_ROOT: "run-outdated-iterations",
  useOutdatedRunCase: (_run: number, _case: number, enabled: boolean) =>
    enabled ? mocks.changes : null,
}));
vi.mock("~/hooks/useProjectPermissions", () => ({
  useProjectPermissions: () => ({
    permissions: { canAddEdit: mocks.canAddEdit },
  }),
}));
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    testRuns: {
      useFindFirst: () => ({ data: { compositionLockedAt: mocks.lockedAt } }),
    },
  }),
}));
vi.mock("~/zenstack/schema", () => ({ schema: {} }));
vi.mock("~/lib/basePath", () => ({ apiFetch: mocks.apiFetch }));
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

import { OutdatedIterationsNotice } from "./OutdatedIterationsNotice";

const changed = {
  testRunCaseId: 9,
  repositoryCaseId: 3,
  parametersAdded: ["locale", "region"],
  parametersRemoved: ["legacy"],
  parametersChanged: [],
  rowsBefore: 3,
  rowsNow: 4,
  rowValuesChanged: false,
};

function renderNotice(
  props: Partial<React.ComponentProps<typeof OutdatedIterationsNotice>> = {}
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <OutdatedIterationsNotice
        testRunId={42}
        testRunCaseId={9}
        projectId={7}
        hasResults={false}
        isRunCompleted={false}
        {...props}
      />
    </QueryClientProvider>
  );
}

describe("OutdatedIterationsNotice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.changes = changed;
    mocks.canAddEdit = true;
    mocks.lockedAt = null;
    mocks.apiFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
  });

  it("shows nothing while the run's copy is up to date", () => {
    mocks.changes = null;
    renderNotice();

    expect(screen.queryByTestId("outdated-iterations-notice")).toBeNull();
  });

  it("shows nothing on a completed run", () => {
    renderNotice({ isRunCompleted: true });

    expect(screen.queryByTestId("outdated-iterations-notice")).toBeNull();
  });

  it("says what changed and offers the update", () => {
    renderNotice();

    expect(screen.getByTestId("outdated-iterations-details")).toHaveTextContent(
      "Parameters added: locale, region · Parameters removed: legacy · Dataset rows: 3 → 4"
    );
    expect(screen.getByTestId("outdated-iterations-update")).toBeEnabled();
    expect(screen.queryByTestId("outdated-iterations-blocked")).toBeNull();
  });

  it("mentions changed values only when the row count is the same", () => {
    mocks.changes = {
      ...changed,
      parametersAdded: [],
      parametersRemoved: [],
      rowsNow: 3,
      rowValuesChanged: true,
    };
    renderNotice();

    expect(screen.getByTestId("outdated-iterations-details")).toHaveTextContent(
      "Dataset row values changed"
    );
  });

  it("asks for a reset in place of the update once the case has results", () => {
    renderNotice({ hasResults: true });

    expect(screen.getByTestId("outdated-iterations-blocked")).toHaveTextContent(
      "Reset the recorded results to update."
    );
    expect(screen.queryByTestId("outdated-iterations-update")).toBeNull();
  });

  it("says that the run's cases are locked in place of the update", () => {
    mocks.lockedAt = new Date();
    renderNotice();

    expect(screen.getByTestId("outdated-iterations-blocked")).toHaveTextContent(
      "This run's cases are locked."
    );
    expect(screen.queryByTestId("outdated-iterations-update")).toBeNull();
  });

  it("only informs a user who cannot change the run", () => {
    mocks.canAddEdit = false;
    renderNotice();

    expect(screen.getByTestId("outdated-iterations-notice")).toBeVisible();
    expect(screen.queryByTestId("outdated-iterations-update")).toBeNull();
    expect(screen.queryByTestId("outdated-iterations-blocked")).toBeNull();
  });

  it("updates the case after the user confirms", async () => {
    renderNotice();

    fireEvent.click(screen.getByTestId("outdated-iterations-update"));
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("outdated-iterations-confirm-update"));

    await waitFor(() =>
      expect(mocks.apiFetch).toHaveBeenCalledWith(
        "/api/test-runs/42/cases/9/refresh-iterations",
        { method: "POST" }
      )
    );
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith("Iterations updated")
    );
  });

  it("shows the server's reason when the update is refused", async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      json: async () => ({ error: "This test run's cases are locked" }),
    });
    renderNotice();

    fireEvent.click(screen.getByTestId("outdated-iterations-update"));
    fireEvent.click(screen.getByTestId("outdated-iterations-confirm-update"));

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Could not update the iterations",
        { description: "This test run's cases are locked" }
      )
    );
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });
});
