import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The hover popover asks the tracker for live details through the
 * provider-neutral route, whatever the provider. Jira keeps the fields it
 * has always shown; a tracker that reports labels, a milestone or several
 * assignees gets those rows too.
 */

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("~/lib/navigation", () => ({
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

vi.mock("~/hooks/useIssueUpdateStream", () => ({
  useIssueUpdateStream: () => undefined,
}));

vi.mock("@/hooks/useIssueColors", () => ({
  useIssueColors: () => ({
    getStatusColor: () => "#888",
    getPriorityColor: () => "#888",
    getPriorityStyle: () => ({}),
    getStatusStyle: () => ({}),
  }),
}));

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    issue: { useFindUnique: () => ({ data: undefined }) },
    integration: { useFindUnique: () => ({ data: undefined }) },
  }),
}));

vi.mock("~/zenstack/schema", () => ({ schema: {} }));

import { IssuesDisplay } from "./IssuesDisplay";

const jiraDetails = {
  key: "PROJ-1",
  url: "https://example.atlassian.net/browse/PROJ-1",
  summary: "Sample",
  description: "<p>Steps</p>",
  status: { name: "In Progress", color: "blue" },
  priority: { name: "High" },
  assignee: { displayName: "Ada" },
  assignees: [{ displayName: "Ada" }],
  reporter: null,
  issueType: { name: "Bug" },
  labels: ["auth"],
  milestone: null,
  commentCount: null,
  updated: "2026-10-02T00:00:00.000Z",
};

const githubDetails = {
  key: "#7",
  url: "https://github.com/acme/app/issues/7",
  summary: "Crash on upload",
  description: "Steps",
  status: { name: "open", color: "blue" },
  priority: null,
  assignee: { displayName: "ada" },
  assignees: [{ displayName: "ada" }, { displayName: "grace" }],
  reporter: null,
  issueType: { name: "Issue" },
  labels: ["bug", "P1"],
  milestone: { name: "v1.2", state: "open" },
  commentCount: 2,
  updated: "2026-10-02T00:00:00.000Z",
};

function hover(text: string) {
  const badge = screen.getByText(text);
  fireEvent.mouseEnter(badge.closest(".group") ?? badge);
}

const detailsCalls = () =>
  mockFetch.mock.calls
    .map(([url]: any[]) => String(url))
    .filter((url) => url.includes("/issue-details"));

describe("IssuesDisplay — tracker details popover", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("fetches a Jira issue through the neutral route and renders its fields", async () => {
    mockFetch.mockImplementation(async (url: string) =>
      String(url).includes("/issue-details")
        ? { ok: true, json: async () => jiraDetails }
        : { ok: true, json: async () => ({}) }
    );

    render(
      <IssuesDisplay
        id={1}
        name="PROJ-1"
        externalId="PROJ-1"
        externalUrl="https://example.atlassian.net/browse/PROJ-1"
        title="Sample"
        integrationProvider="JIRA"
        integrationId={4}
        projectIds={[1]}
        lastSyncedAt={new Date()}
      />
    );
    hover("PROJ-1: Sample");

    expect(await screen.findByText("High")).toBeInTheDocument();
    expect(detailsCalls()).toEqual([
      "/api/integrations/issue-details?issueKey=PROJ-1&integrationId=4",
    ]);
    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("In Progress")).toBeInTheDocument();
    // Jira's popover never listed labels; it still does not.
    expect(screen.queryByText("auth")).not.toBeInTheDocument();
  });

  it("shows a GitHub issue's assignees, labels and milestone once the tracker answers", async () => {
    mockFetch.mockImplementation(async (url: string) =>
      String(url).includes("/issue-details")
        ? { ok: true, json: async () => githubDetails }
        : { ok: true, json: async () => ({}) }
    );

    render(
      <IssuesDisplay
        id={2}
        name="#7"
        externalId="7"
        externalUrl="https://github.com/acme/app/issues/7"
        title="Crash on upload"
        status="open"
        integrationProvider="GITHUB"
        integrationId={3}
        projectIds={[1]}
        lastSyncedAt={new Date()}
      />
    );
    hover("#7: Crash on upload");

    expect(await screen.findByText("v1.2")).toBeInTheDocument();
    expect(detailsCalls()).toEqual([
      "/api/integrations/issue-details?issueKey=%237&integrationId=3",
    ]);
    expect(screen.getByText("bug")).toBeInTheDocument();
    expect(screen.getByText("P1")).toBeInTheDocument();
    expect(screen.getByText("ada, grace")).toBeInTheDocument();
  });

  it("keeps the local popover when the tracker cannot be reached", async () => {
    mockFetch.mockImplementation(async (url: string) =>
      String(url).includes("/issue-details")
        ? { ok: false, status: 500, json: async () => ({ error: "boom" }) }
        : { ok: true, json: async () => ({}) }
    );

    render(
      <IssuesDisplay
        id={3}
        name="#8"
        externalUrl="https://github.com/acme/app/issues/8"
        title="Flaky"
        status="closed"
        integrationProvider="GITHUB"
        integrationId={3}
        projectIds={[1]}
        lastSyncedAt={new Date()}
      />
    );
    hover("#8: Flaky");

    await waitFor(() => expect(detailsCalls()).toHaveLength(1));
    expect(await screen.findByText("Closed")).toBeInTheDocument();
    expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
  });

  it("shows a GitLab issue's labels in their colours once the tracker answers", async () => {
    mockFetch.mockImplementation(async (url: string) =>
      String(url).includes("/issue-details")
        ? {
            ok: true,
            json: async () => ({
              ...githubDetails,
              key: "acme/app#12",
              url: "https://gitlab.com/acme/app/-/issues/12",
              labels: ["bug", "P1"],
              labelColors: { P1: "#ff0000" },
              milestone: null,
            }),
          }
        : { ok: true, json: async () => ({}) }
    );

    render(
      <IssuesDisplay
        id={8}
        name="acme/app#12"
        externalUrl="https://gitlab.com/acme/app/-/issues/12"
        title="Settings do not save"
        description="Steps"
        status="opened"
        integrationProvider="GITLAB"
        integrationId={7}
        projectIds={[1]}
        lastSyncedAt={new Date()}
      />
    );
    hover("acme/app#12: Settings do not save");

    const colored = await screen.findByText("P1");
    expect(detailsCalls()).toEqual([
      "/api/integrations/issue-details?issueKey=acme%2Fapp%2312&integrationId=7",
    ]);
    expect(colored).toHaveStyle({ borderColor: "rgb(255, 0, 0)" });
    expect(screen.getByText("bug").style.borderColor).toBe("");
  });

  it("shows the labels the last sync stored before the tracker answers", async () => {
    let answer: (response: unknown) => void = () => {};
    mockFetch.mockImplementation((url: string) =>
      String(url).includes("/issue-details")
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : Promise.resolve({ ok: true, json: async () => ({}) })
    );

    render(
      <IssuesDisplay
        id={9}
        name="acme/app#13"
        externalUrl="https://gitlab.com/acme/app/-/issues/13"
        title="Export is empty"
        description="Steps"
        status="opened"
        integrationProvider="GITLAB"
        integrationId={7}
        projectIds={[1]}
        lastSyncedAt={new Date()}
        data={{ labels: ["bug", "P1"], labelColors: { P1: "#ff0000" } }}
      />
    );
    hover("acme/app#13: Export is empty");

    expect(await screen.findByText("P1")).toHaveStyle({
      borderColor: "rgb(255, 0, 0)",
    });
    expect(screen.getByText("bug")).toBeInTheDocument();
    await waitFor(() => expect(detailsCalls()).toHaveLength(1));

    answer({
      ok: true,
      json: async () => ({
        ...githubDetails,
        key: "acme/app#13",
        url: "https://gitlab.com/acme/app/-/issues/13",
        labels: ["bug", "regression"],
        labelColors: { regression: "#00ff00" },
        milestone: null,
      }),
    });

    expect(await screen.findByText("regression")).toHaveStyle({
      borderColor: "rgb(0, 255, 0)",
    });
    expect(screen.getByText("bug")).toBeInTheDocument();
    expect(screen.queryByText("P1")).not.toBeInTheDocument();
  });

  it("renders a GitLab description's Markdown in the hover preview", async () => {
    mockFetch.mockImplementation(async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: "Issue not found" }),
    }));
    render(
      <IssuesDisplay
        id={6}
        name="acme/app#12"
        externalUrl="https://gitlab.com/acme/app/-/issues/12"
        title="Settings do not save"
        description={
          "## Steps to reproduce\n\n1. Open the **Settings** page.\n2. Click **Save**."
        }
        status="opened"
        integrationProvider="GITLAB"
        integrationId={7}
        projectIds={[1]}
        lastSyncedAt={new Date()}
      />
    );
    hover("acme/app#12: Settings do not save");

    const heading = await screen.findByRole("heading", {
      name: "Steps to reproduce",
    });
    const preview = heading.parentElement!;
    expect(preview.querySelectorAll("ol > li")).toHaveLength(2);
    expect(
      Array.from(preview.querySelectorAll("strong")).map((el) => el.textContent)
    ).toEqual(["Settings", "Save"]);
    expect(preview.textContent).not.toContain("**");
    expect(preview.textContent).not.toContain("##");
  });

  it("lists no stored labels for a tracker that is not asked for details", async () => {
    render(
      <IssuesDisplay
        id={10}
        name="#4521"
        externalUrl="https://redmine.example/issues/4521"
        title="Printing fails"
        status="New"
        integrationProvider="REDMINE"
        integrationId={11}
        projectIds={[1]}
        lastSyncedAt={new Date()}
        data={{ labels: ["printer"] }}
      />
    );
    hover("#4521: Printing fails");

    expect(
      await screen.findByText("common.ui.issues.openInExternalSystem")
    ).toBeInTheDocument();
    expect(detailsCalls()).toHaveLength(0);
    expect(screen.queryByText("printer")).not.toBeInTheDocument();
  });

  it("asks nothing of a plain URL link", () => {
    render(
      <IssuesDisplay
        id={4}
        name="EXT-1"
        externalUrl="https://tracker.example/EXT-1"
        title="Linked"
        integrationProvider="SIMPLE_URL"
        integrationId={5}
        projectIds={[1]}
        lastSyncedAt={new Date()}
      />
    );
    hover("EXT-1: Linked");

    expect(detailsCalls()).toHaveLength(0);
  });
});
