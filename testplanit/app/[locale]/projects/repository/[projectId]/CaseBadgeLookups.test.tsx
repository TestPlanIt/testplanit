import { render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reviews: vi.fn(),
  suggestions: vi.fn(),
  drafts: vi.fn(),
  links: vi.fn(),
}));

vi.mock("~/zenstack/schema", () => ({ schema: {} }));
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    reviewRequest: { useFindMany: mocks.reviews },
    caseChangeSuggestion: { useFindMany: mocks.suggestions },
    repositoryCases: { useFindMany: mocks.drafts },
    repositoryCaseIssue: { useFindMany: mocks.links },
  }),
}));

import {
  CASE_BADGE_LOOKUP_CHUNK,
  useCaseBadgeLookups,
  type CaseBadgeData,
} from "./CaseBadgeLookups";

const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

// What the host last rendered with, and how many times it committed.
const seen = { renders: 0, latest: null as CaseBadgeData | null };
const report = (data: CaseBadgeData) => {
  seen.renders++;
  seen.latest = data;
};

function Host({
  caseIds,
  reviewsEnabled = true,
}: {
  caseIds: number[];
  reviewsEnabled?: boolean;
}) {
  const { data, lookups } = useCaseBadgeLookups(caseIds, reviewsEnabled);
  // No dependency list: runs after every commit.
  useEffect(() => {
    report(data);
  });
  return <>{lookups}</>;
}

describe("useCaseBadgeLookups", () => {
  beforeEach(() => {
    seen.renders = 0;
    seen.latest = null;
    // A new array on every call, as a hook with no stable identity returns.
    mocks.reviews.mockImplementation(() => ({ data: [] }));
    mocks.suggestions.mockImplementation(() => ({ data: [] }));
    mocks.drafts.mockImplementation(() => ({ data: [] }));
    mocks.links.mockImplementation(() => ({ data: [] }));
  });

  it("asks about the cases in groups, never with every id in one request", () => {
    const caseIds = ids(CASE_BADGE_LOOKUP_CHUNK * 2 + 50);

    render(<Host caseIds={caseIds} />);

    const groups = new Map<string, number[]>();
    for (const [args] of mocks.reviews.mock.calls) {
      const group = args.where.entityId.in as number[];
      groups.set(group.join(","), group);
    }
    const asked = Array.from(groups.values());
    expect(asked.map((group) => group.length).sort((a, b) => b - a)).toEqual([
      CASE_BADGE_LOOKUP_CHUNK,
      CASE_BADGE_LOOKUP_CHUNK,
      50,
    ]);
    expect(asked.flat().sort((a, b) => a - b)).toEqual(caseIds);
    for (const lookup of [mocks.suggestions, mocks.drafts, mocks.links]) {
      for (const [args] of lookup.mock.calls) {
        const group = (args.where.caseId ?? args.where.id).in as number[];
        expect(group.length).toBeLessThanOrEqual(CASE_BADGE_LOOKUP_CHUNK);
      }
    }
  });

  it("merges the answers of every group", async () => {
    mocks.reviews.mockImplementation((args: any) => ({
      data: [
        {
          id: `r-${args.where.entityId.in[0]}`,
          entityId: args.where.entityId.in[0],
        },
      ],
    }));
    mocks.suggestions.mockImplementation((args: any) => ({
      data: [{ caseId: args.where.caseId.in[0], issueId: 1, kind: "UPDATE" }],
    }));
    mocks.drafts.mockImplementation((args: any) => ({
      data: [{ id: args.where.id.in[0] }],
    }));

    render(<Host caseIds={ids(CASE_BADGE_LOOKUP_CHUNK + 1)} />);

    await waitFor(() => expect(seen.latest?.reviews).toHaveLength(2));
    expect(seen.latest!.reviews.map((row) => row.entityId)).toEqual([
      1,
      CASE_BADGE_LOOKUP_CHUNK + 1,
    ]);
    expect(seen.latest!.suggestions).toHaveLength(2);
    expect(seen.latest!.draftIds).toEqual([1, CASE_BADGE_LOOKUP_CHUNK + 1]);
  });

  it("settles when the lookups hand back a new array for the same rows", async () => {
    render(<Host caseIds={ids(CASE_BADGE_LOOKUP_CHUNK * 3)} />);

    await waitFor(() => expect(seen.latest?.reviews).toEqual([]));
    const settled = seen.renders;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(seen.renders).toBe(settled);
    expect(seen.renders).toBeLessThan(20);
  });

  it("drops the answers of groups a shorter list no longer has", async () => {
    mocks.drafts.mockImplementation((args: any) => ({
      data: [{ id: args.where.id.in[0] }],
    }));
    const { rerender } = render(
      <Host caseIds={ids(CASE_BADGE_LOOKUP_CHUNK + 1)} />
    );
    await waitFor(() => expect(seen.latest?.draftIds).toHaveLength(2));

    rerender(<Host caseIds={ids(10)} />);

    await waitFor(() => expect(seen.latest?.draftIds).toEqual([1]));
  });

  it("leaves the review lookup off when reviews are not enabled", () => {
    render(<Host caseIds={ids(5)} reviewsEnabled={false} />);

    for (const [, options] of mocks.reviews.mock.calls) {
      expect(options.enabled).toBe(false);
    }
    for (const [, options] of mocks.drafts.mock.calls) {
      expect(options.enabled).toBe(true);
    }
  });

  it("asks nothing for an empty list", () => {
    render(<Host caseIds={[]} />);

    expect(mocks.reviews).not.toHaveBeenCalled();
    expect(seen.latest).toEqual({
      reviews: [],
      suggestions: [],
      draftIds: [],
      checkedLinks: [],
    });
  });
});
