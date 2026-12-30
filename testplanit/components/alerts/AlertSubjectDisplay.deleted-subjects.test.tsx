import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useLocale: () => "en-US",
  useTranslations: () =>
    Object.assign((key: string) => key, { has: () => false }),
}));
vi.mock("~/lib/navigation", () => ({
  Link: ({ href, children }: any) => <a href={href}>{children}</a>,
}));
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({}),
}));
vi.mock("@/components/admin/useQueueDisplayName", () => ({
  useQueueDisplayName: () => (name: string) => name,
}));
vi.mock("@/components/DynamicIcon", () => ({
  default: () => <span data-testid="type-icon" />,
}));

import { AlertSubjectType } from "~/zenstack/models";
import {
  AlertSubjectDisplay,
  type AlertSubjectMeta,
} from "./AlertSubjectDisplay";

const meta = (isDeleted: boolean): AlertSubjectMeta => ({
  cases: new Map(),
  runs: new Map(),
  milestones: new Map([[5, { isDeleted }]]),
  sessions: new Map([[5, { isDeleted }]]),
  projects: new Map(),
});

const subject = (subjectType: AlertSubjectType, isDeleted: boolean) =>
  render(
    <AlertSubjectDisplay
      subjectType={subjectType}
      subjectId={5}
      subjectName="Checkout"
      projectId={7}
      meta={meta(isDeleted)}
    />
  ).container;

// A subject in the Trash has no page to open: its name is struck through and
// is not a link.
describe("AlertSubjectDisplay for a deleted subject", () => {
  it.each([
    [AlertSubjectType.SESSION, "/projects/sessions/7/5"],
    [AlertSubjectType.MILESTONE, "/projects/milestones/7/5"],
  ])("links a live %s and not a deleted one", (subjectType, href) => {
    const live = subject(subjectType, false);
    expect(live.querySelector("a")?.getAttribute("href")).toBe(href);
    expect(live.querySelector(".line-through")).toBeNull();

    const deleted = subject(subjectType, true);
    expect(deleted.querySelector("a")).toBeNull();
    expect(deleted.querySelector(".line-through")).not.toBeNull();
    expect(deleted.textContent).toContain("Checkout");
  });
});
