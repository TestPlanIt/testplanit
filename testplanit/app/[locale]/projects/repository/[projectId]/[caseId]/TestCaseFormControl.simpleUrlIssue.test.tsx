import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * The case view hands the issue chip what the issue row holds. A Simple URL
 * issue's row has no URL, so the view used to show its ID alone, as plain
 * text, where the edit form showed "ID: Title" as a link.
 */

vi.mock("@zenstackhq/tanstack-query/react", () => {
  const simpleUrlIntegration = {
    provider: "SIMPLE_URL",
    settings: { baseUrl: "https://linear.app/acme/issue/{issueId}" },
  };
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
                ? (args: any, options: any) => ({
                    data:
                      options?.enabled && args.where.id === 7
                        ? simpleUrlIntegration
                        : undefined,
                  })
                : inert,
          }
        ),
    }
  );
  return { useClientQueries: () => models };
});

vi.mock("next-intl", () => ({
  useTranslations: vi.fn(() => (key: string) => key),
  useLocale: vi.fn(() => "en-US"),
}));

vi.mock("next-auth/react", () => ({
  useSession: vi.fn(() => ({
    data: { user: { id: "user-1", preferences: {} } },
    status: "authenticated",
    update: vi.fn(),
  })),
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

vi.mock("~/components/comments/CommentsSection", () => ({
  CommentsSection: () => null,
}));
vi.mock("@/components/AttachmentsDisplay", () => ({
  AttachmentsDisplay: () => null,
}));
vi.mock("@/components/tables/AttachmentsListDisplay", () => ({
  AttachmentsListDisplay: () => null,
}));
vi.mock("@/components/AttachmentsCarousel", () => ({
  AttachmentsCarousel: () => null,
}));
vi.mock("@/components/tables/TagDisplay", () => ({ TagsDisplay: () => null }));
vi.mock("@/components/issues/UnifiedIssueManager", () => ({
  UnifiedIssueManager: () => null,
}));
vi.mock("@/components/ManageTags", () => ({ ManageTags: () => null }));
vi.mock("@/components/UploadAttachments", () => ({ default: () => null }));

import TestCaseFormControls from "./TestCaseFormControl";

describe("TestCaseFormControls — linked Simple URL issue on the view page", () => {
  it('shows the issue as "ID: Title" linked to the tracker', () => {
    render(
      <TestCaseFormControls
        isEditMode={false}
        isSubmitting={false}
        testcase={{
          id: 1,
          projectId: 1,
          automated: false,
          riskScore: null,
          riskReasons: null,
          caseTags: [],
          // What the page's query returns for the issue: no stored URL.
          caseIssues: [
            {
              issue: {
                id: 42,
                name: "STO-2",
                title: "Saved cards",
                externalId: "STO-2",
                externalUrl: null,
                integrationId: 7,
                integration: { id: 7, provider: "SIMPLE_URL", name: "Linear" },
              },
            },
          ],
          attachments: [],
        }}
        setSelectedFiles={vi.fn()}
        selectedFiles={[]}
        handleSelect={vi.fn()}
        selectedAttachmentIndex={null}
        selectedAttachments={[]}
        handleClose={vi.fn()}
        errors={{}}
        canAddEdit={false}
        riskScoringEnabled={false}
      />
    );

    const chip = screen.getByText("STO-2: Saved cards");
    expect(chip.closest("a")?.getAttribute("href")).toBe(
      "https://linear.app/acme/issue/STO-2"
    );
  });
});
