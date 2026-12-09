"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useEffect, useMemo, useState } from "react";
import type { PendingReviewSummary } from "@/components/reviews/PendingReviewBadge";
import type { CaseAttentionKind } from "@/components/cases/CaseAttentionBadge";
import { schema } from "~/zenstack/schema";

/**
 * Case ids per lookup request. The lookups are GETs with the ids in the URL,
 * so a table that lists thousands of cases asks in groups of this size; a
 * single request for all of them is refused before it reaches the route.
 */
export const CASE_BADGE_LOOKUP_CHUNK = 200;

export type PendingCaseReview = PendingReviewSummary & { entityId: number };

export interface PendingCaseSuggestion {
  caseId: number;
  issueId: number | null;
  kind: CaseAttentionKind;
}

export interface CheckedCaseLink {
  caseId: number;
  issueId: number;
  alignedAt: Date | null;
  issue: { contentUpdatedAt: Date | null };
}

/** What the badge column needs to know about a group of cases. */
export interface CaseBadgeData {
  /** PENDING review requests. */
  reviews: PendingCaseReview[];
  /** AI-suggested changes waiting on a decision. */
  suggestions: PendingCaseSuggestion[];
  /** Ids of drafts AI wrote that still sit in a state for unreviewed drafts. */
  draftIds: number[];
  /** Issue links the case has been checked against. */
  checkedLinks: CheckedCaseLink[];
}

/** Whether two answers hold the same rows, whatever arrays carry them. */
function sameRows(
  a: readonly unknown[] | undefined,
  b: readonly unknown[] | undefined
) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

interface ChunkProps {
  index: number;
  caseIds: number[];
  reviewsEnabled: boolean;
  onData: (index: number, data: Partial<CaseBadgeData>) => void;
}

/** One group's lookups. Renders nothing; reports each answer as it arrives. */
function CaseBadgeLookupChunk({
  index,
  caseIds,
  reviewsEnabled,
  onData,
}: ChunkProps) {
  const queries = useClientQueries(schema);

  const { data: reviews } = queries.reviewRequest.useFindMany(
    {
      where: {
        entityType: "CASE",
        entityId: { in: caseIds },
        status: "PENDING",
        isDeleted: false,
      },
      select: {
        id: true,
        status: true,
        entityId: true,
        assigneeUserId: true,
        assigneeRoleId: true,
        assigneeUser: { select: { name: true } },
        assigneeRole: { select: { name: true } },
      },
    },
    { enabled: reviewsEnabled && caseIds.length > 0 }
  );
  const { data: suggestions } = queries.caseChangeSuggestion.useFindMany(
    {
      where: { caseId: { in: caseIds }, status: "PENDING" },
      select: { caseId: true, issueId: true, kind: true },
      orderBy: { createdAt: "asc" },
    },
    { enabled: caseIds.length > 0 }
  );
  const { data: drafts } = queries.repositoryCases.useFindMany(
    {
      where: {
        id: { in: caseIds },
        aiWrittenVersion: { not: null },
        state: { isAiDraft: true },
      },
      select: { id: true },
    },
    { enabled: caseIds.length > 0 }
  );
  const { data: checkedLinks } = queries.repositoryCaseIssue.useFindMany(
    {
      where: {
        caseId: { in: caseIds },
        alignedAt: { not: null },
        issue: { isDeleted: false },
      },
      select: {
        caseId: true,
        issueId: true,
        alignedAt: true,
        issue: { select: { contentUpdatedAt: true } },
      },
    },
    { enabled: caseIds.length > 0 }
  );

  useEffect(() => {
    if (reviews) onData(index, { reviews: reviews as PendingCaseReview[] });
  }, [index, reviews, onData]);
  useEffect(() => {
    if (suggestions) {
      onData(index, { suggestions: suggestions as PendingCaseSuggestion[] });
    }
  }, [index, suggestions, onData]);
  useEffect(() => {
    if (drafts) onData(index, { draftIds: drafts.map((row) => row.id) });
  }, [index, drafts, onData]);
  useEffect(() => {
    if (checkedLinks) {
      onData(index, { checkedLinks: checkedLinks as CheckedCaseLink[] });
    }
  }, [index, checkedLinks, onData]);

  return null;
}

/**
 * The badge column's lookups for the cases a table holds, asked for in groups
 * of `CASE_BADGE_LOOKUP_CHUNK` ids. Returns the merged answers and the element
 * that runs the lookups, which the caller renders anywhere in its tree.
 */
export function useCaseBadgeLookups(
  caseIds: number[],
  reviewsEnabled: boolean
): { data: CaseBadgeData; lookups: React.ReactNode } {
  const chunks = useMemo(() => {
    const groups: number[][] = [];
    for (let i = 0; i < caseIds.length; i += CASE_BADGE_LOOKUP_CHUNK) {
      groups.push(caseIds.slice(i, i + CASE_BADGE_LOOKUP_CHUNK));
    }
    return groups;
  }, [caseIds]);

  const [byChunk, setByChunk] = useState<
    Record<number, Partial<CaseBadgeData>>
  >({});
  // An answer that says what the last one said changes nothing: a hook that
  // hands back a new array for the same rows must not start a render loop.
  const [onData] = useState(
    () => (index: number, part: Partial<CaseBadgeData>) =>
      setByChunk((previous) => {
        const known = previous[index];
        const changed = (Object.keys(part) as Array<keyof CaseBadgeData>).some(
          (key) => !sameRows(known?.[key], part[key])
        );
        return changed
          ? { ...previous, [index]: { ...known, ...part } }
          : previous;
      })
  );

  const data = useMemo<CaseBadgeData>(() => {
    const merged: CaseBadgeData = {
      reviews: [],
      suggestions: [],
      draftIds: [],
      checkedLinks: [],
    };
    // Only the groups that exist now: a shorter list leaves answers behind
    // for groups it no longer has.
    for (let index = 0; index < chunks.length; index++) {
      const part = byChunk[index];
      if (!part) continue;
      if (part.reviews) merged.reviews.push(...part.reviews);
      if (part.suggestions) merged.suggestions.push(...part.suggestions);
      if (part.draftIds) merged.draftIds.push(...part.draftIds);
      if (part.checkedLinks) merged.checkedLinks.push(...part.checkedLinks);
    }
    return merged;
  }, [chunks, byChunk]);

  const lookups = (
    <>
      {chunks.map((ids, index) => (
        <CaseBadgeLookupChunk
          key={index}
          index={index}
          caseIds={ids}
          reviewsEnabled={reviewsEnabled}
          onData={onData}
        />
      ))}
    </>
  );

  return { data, lookups };
}
