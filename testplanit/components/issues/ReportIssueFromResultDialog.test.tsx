import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const { mockIntegration, mockApiFetch, toast, jiraProps, dialogProps } =
  vi.hoisted(() => ({
    mockIntegration: vi.fn(),
    mockApiFetch: vi.fn(),
    toast: { success: vi.fn(), error: vi.fn() },
    jiraProps: vi.fn(),
    dialogProps: vi.fn(),
  }));

vi.mock("sonner", () => ({ toast }));
vi.mock("~/zenstack/schema", () => ({ schema: {} }));
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    projectIntegration: {
      useFindFirst: (...args: unknown[]) => mockIntegration(...args),
    },
  }),
}));
vi.mock("~/lib/basePath", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));
vi.mock("./create-issue-dialog", () => ({
  CreateIssueDialog: (props: any) => {
    dialogProps(props);
    return (
      <button
        data-testid="create-issue"
        onClick={() => props.onOpenChange(false)}
      />
    );
  },
}));
vi.mock("./create-issue-jira-form", () => ({
  CreateIssueJiraForm: (props: any) => {
    jiraProps(props);
    return (
      <button
        data-testid="create-jira-issue"
        onClick={() =>
          props.onIssueCreated({
            key: "TPI-7",
            id: 10007,
            title: "Failed: Checkout total",
            url: "https://jira.example.com/browse/TPI-7",
          })
        }
      />
    );
  },
}));

import { ReportIssueFromResultDialog } from "./ReportIssueFromResultDialog";

const prefill = {
  title: "Failed: Checkout total",
  description: { type: "doc", content: [] },
  trackerMilestone: {
    integrationId: 58,
    externalId: "ms-12",
    kind: "ITERATION",
    name: "Sprint 12",
  },
};

const integration = (provider: string) => ({
  data: { id: "pi-1", integrationId: 58, integration: { provider } },
});

const answer = (body: unknown, ok = true) => ({
  ok,
  status: ok ? 200 : 500,
  json: async () => body,
});

const renderDialog = () => {
  const onClose = vi.fn();
  render(
    <ReportIssueFromResultDialog
      projectId={7}
      resultId={501}
      onClose={onClose}
    />
  );
  return { onClose };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockIntegration.mockReturnValue(integration("GITLAB"));
  mockApiFetch.mockResolvedValue(answer(prefill));
});

describe("ReportIssueFromResultDialog", () => {
  it("opens the form filled in from the result and linked to it", async () => {
    renderDialog();

    await screen.findByTestId("create-issue");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/test-runs/results/501/issue-body"
    );
    expect(dialogProps.mock.calls.at(-1)![0]).toMatchObject({
      open: true,
      projectId: 7,
      entityType: "testRunResult",
      entityId: 501,
      defaultValues: {
        title: "Failed: Checkout total",
        description: prefill.description,
      },
      trackerMilestone: prefill.trackerMilestone,
    });
  });

  it("shows nothing until the text for the form has arrived", () => {
    mockApiFetch.mockReturnValue(new Promise(() => {}));
    renderDialog();

    expect(screen.queryByTestId("create-issue")).not.toBeInTheDocument();
  });

  it("asks only for the project's active integration", () => {
    renderDialog();

    expect(mockIntegration.mock.calls[0][0].where).toEqual({
      projectId: 7,
      isActive: true,
      integration: { status: "ACTIVE", isDeleted: false },
    });
  });

  it("tells its opener when the form is closed", async () => {
    const { onClose } = renderDialog();

    (await screen.findByTestId("create-issue")).click();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("still opens the form, empty and linked, when the result could not be read", async () => {
    mockApiFetch.mockResolvedValue(answer({}, false));
    renderDialog();

    await screen.findByTestId("create-issue");
    expect(toast.error).toHaveBeenCalledWith("runs.resultIssue.prefillFailed");
    expect(dialogProps.mock.calls.at(-1)![0]).toMatchObject({
      entityType: "testRunResult",
      entityId: 501,
      defaultValues: { title: undefined },
    });
  });

  describe("on Jira", () => {
    beforeEach(() => {
      mockIntegration.mockReturnValue(integration("JIRA"));
    });

    it("uses the Jira form with the same text and milestone", async () => {
      renderDialog();

      await screen.findByTestId("create-jira-issue");
      expect(jiraProps.mock.calls.at(-1)![0]).toMatchObject({
        projectId: 7,
        integrationId: 58,
        projectIntegrationId: "pi-1",
        defaultValues: { title: "Failed: Checkout total" },
        trackerMilestone: prefill.trackerMilestone,
      });
      expect(screen.queryByTestId("create-issue")).not.toBeInTheDocument();
    });

    it("links the new issue to the result, which the Jira form does not do", async () => {
      renderDialog();
      mockApiFetch.mockResolvedValue(answer({}));

      (await screen.findByTestId("create-jira-issue")).click();

      await waitFor(() =>
        expect(mockApiFetch).toHaveBeenCalledWith(
          "/api/integrations/jira/link-issue",
          expect.objectContaining({ method: "POST" })
        )
      );
      const body = JSON.parse(mockApiFetch.mock.calls.at(-1)![1].body);
      expect(body).toEqual({
        testRunResultId: 501,
        jiraIssueKey: "TPI-7",
        jiraIssueId: "10007",
        integrationId: 58,
        issueTitle: "Failed: Checkout total",
        issueUrl: "https://jira.example.com/browse/TPI-7",
      });
      expect(toast.success).toHaveBeenCalled();
    });

    it("says so when the new issue could not be linked", async () => {
      renderDialog();
      const form = await screen.findByTestId("create-jira-issue");
      mockApiFetch.mockResolvedValue(answer({}, false));

      form.click();

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          "common.errors.issueManagement.linkError"
        )
      );
    });
  });
});
