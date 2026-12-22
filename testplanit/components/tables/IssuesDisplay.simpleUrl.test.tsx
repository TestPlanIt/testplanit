import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A Simple URL issue is stored without a URL: its link is the integration's
 * URL pattern with the issue's id filled in. A caller that hands the chip
 * only what the issue row holds must still get "ID: Title" as a link.
 */

const { integrationQuery } = vi.hoisted(() => ({ integrationQuery: vi.fn() }));

vi.mock("@zenstackhq/tanstack-query/react", () => {
  const inert = () => ({ data: undefined, isLoading: false });
  const models = new Proxy(
    {},
    {
      get: (_t, model) =>
        new Proxy(
          {},
          {
            get: (_o, op) =>
              model === "integration" && op === "useFindUnique"
                ? integrationQuery
                : inert,
          }
        ),
    }
  );
  return { useClientQueries: () => models };
});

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
  }),
}));

import { IssuesDisplay } from "./IssuesDisplay";

const simpleUrlIntegration = {
  provider: "SIMPLE_URL",
  settings: { baseUrl: "https://linear.app/acme/issue/{issueId}" },
};

/** Answers the integration query only when the chip enables it. */
function integrationIs(integration: unknown) {
  integrationQuery.mockImplementation((_args: any, options: any) => ({
    data: options?.enabled ? integration : undefined,
  }));
}

function chipLink(container: HTMLElement) {
  return container.querySelector("a[href]");
}

describe("IssuesDisplay — Simple URL issues", () => {
  beforeEach(() => {
    integrationQuery.mockReset();
    integrationIs(simpleUrlIntegration);
  });

  it("shows the title and links to the tracker from what the issue row holds", () => {
    const { container } = render(
      <IssuesDisplay
        id={6001}
        name="STO-2"
        externalId="STO-2"
        externalUrl={null}
        title="Saved cards"
        integrationProvider="SIMPLE_URL"
        integrationId={7}
        projectIds={[1]}
      />
    );

    expect(screen.getByText("STO-2: Saved cards")).toBeInTheDocument();
    expect(chipLink(container)?.getAttribute("href")).toBe(
      "https://linear.app/acme/issue/STO-2"
    );
    expect(integrationQuery.mock.calls[0][0]).toEqual({
      where: { id: 7 },
      select: { provider: true, settings: true },
    });
  });

  it("does the same when the caller guessed the provider or did not load it", () => {
    for (const provider of ["JIRA", undefined]) {
      const { container, unmount } = render(
        <IssuesDisplay
          id={6002}
          name="STO-2"
          externalId="STO-2"
          title="Saved cards"
          integrationProvider={provider}
          integrationId={7}
          projectIds={[1]}
        />
      );

      expect(screen.getByText("STO-2: Saved cards")).toBeInTheDocument();
      expect(chipLink(container)?.getAttribute("href")).toBe(
        "https://linear.app/acme/issue/STO-2"
      );
      unmount();
    }
  });

  it("links by the current pattern when an older issue stored a URL", () => {
    const { container } = render(
      <IssuesDisplay
        id={6006}
        name="STO-2"
        externalId="STO-2"
        externalUrl="https://old.example.com/STO-2"
        title="Saved cards"
        integrationProvider="SIMPLE_URL"
        integrationId={7}
        projectIds={[1]}
      />
    );

    expect(screen.getByText("STO-2: Saved cards")).toBeInTheDocument();
    expect(chipLink(container)?.getAttribute("href")).toBe(
      "https://linear.app/acme/issue/STO-2"
    );
  });

  it("does not ask for the integration when a tracker issue has its own URL", () => {
    const { container } = render(
      <IssuesDisplay
        id={6003}
        name="PROJ-10"
        externalId="PROJ-10"
        externalUrl="https://example.com/browse/PROJ-10"
        title="Real"
        integrationProvider="GITHUB"
        integrationId={3}
        projectIds={[1]}
      />
    );

    expect(integrationQuery.mock.calls[0][1].enabled).toBe(false);
    expect(chipLink(container)?.getAttribute("href")).toBe(
      "https://example.com/browse/PROJ-10"
    );
  });

  it("leaves a tracker issue that has no URL as it was", () => {
    integrationIs({ provider: "GITHUB", settings: { baseUrl: "ignored" } });
    const { container } = render(
      <IssuesDisplay
        id={6004}
        name="#12"
        externalId="acme/shop#12"
        title="No link stored"
        integrationProvider="GITHUB"
        integrationId={3}
        projectIds={[1]}
      />
    );

    expect(chipLink(container)).toBeNull();
    expect(screen.getByText("#12")).toBeInTheDocument();
  });

  it("stays plain text when the integration has no URL pattern", () => {
    integrationIs({ provider: "SIMPLE_URL", settings: null });
    const { container } = render(
      <IssuesDisplay
        id={6005}
        name="STO-2"
        externalId="STO-2"
        title="Saved cards"
        integrationProvider="SIMPLE_URL"
        integrationId={7}
        projectIds={[1]}
      />
    );

    expect(chipLink(container)).toBeNull();
    expect(screen.getByText("STO-2")).toBeInTheDocument();
  });
});
