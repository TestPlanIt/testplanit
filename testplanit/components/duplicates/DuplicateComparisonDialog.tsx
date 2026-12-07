"use client";

import { DateFormatter } from "@/components/DateFormatter";
import { CaseDisplay } from "@/components/tables/CaseDisplay";
import { RecordId } from "@/components/RecordId";
import { RECORD_TYPES } from "~/lib/recordKey";
import { UserDisplay } from "@/components/search/UserDisplay";
import { TagsListDisplay } from "@/components/tables/TagListDisplay";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import TextFromJson from "@/components/TextFromJson";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Loader2 } from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { scoreToConfidence } from "~/lib/utils/similarity";
import { wordDiffTokens } from "~/lib/utils/wordDiff";
import { apiFetch } from "~/lib/basePath";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { ApplicationArea } from "~/zenstack/models";

interface CaseDetails {
  id: number;
  name: string;
  createdAt: string;
  source: string | null;
  automated: boolean;
  creator: { id: string; name: string | null; image: string | null } | null;
  folder: { id: number; name: string } | null;
  steps: {
    id: number;
    step: string;
    expectedResult: string | null;
    order: number;
  }[];
  tags: { id: number; name: string }[];
  template?: {
    caseFields: Array<{
      caseFieldId: number;
      order: number;
      caseField: { type: { type: string } };
    }>;
  } | null;
  caseFieldValues: {
    id: number;
    value: any;
    field: {
      id: number;
      displayName: string;
      type?: { type: string };
      fieldOptions?: Array<{
        fieldOption: {
          id: number;
          name: string;
          icon?: { name: string } | null;
          iconColor?: { value: string } | null;
        };
      }>;
    };
  }[];
  _count: { attachments: number };
  /** The run where the case last had a result, tester or CI. */
  lastResult: {
    testRunId: number;
    testRunName: string;
    statusName: string | null;
    executedAt: string;
  } | null;
  projectId?: number;
}

interface CaseDetailsResponse {
  caseA: CaseDetails;
  caseB: CaseDetails;
}

/**
 * Non-string fields that differ between the two cases. String fields (name,
 * source, folder) get finer word-level highlighting via `WordDiff` instead.
 * Symmetric, so both panels use the same set.
 */
interface CaseDiff {
  creator: boolean;
  tags: boolean;
  attachments: boolean;
  steps: boolean;
  fieldValues: Set<number>;
}

const EMPTY_DIFF: CaseDiff = {
  creator: false,
  tags: false,
  attachments: false,
  steps: false,
  fieldValues: new Set(),
};

function computeDiff(a: CaseDetails, b: CaseDetails): CaseDiff {
  const tagSig = (c: CaseDetails) =>
    c.tags
      .map((t) => t.name)
      .sort()
      .join("");
  const stepSig = (c: CaseDetails) =>
    [...c.steps]
      .sort((x, y) => x.order - y.order)
      .map((s) => `${s.step}${s.expectedResult ?? ""}`)
      .join("");
  const valueById = (c: CaseDetails) =>
    new Map(
      c.caseFieldValues.map((v) => [
        v.field.id,
        JSON.stringify(v.value ?? null),
      ])
    );

  const va = valueById(a);
  const vb = valueById(b);
  const fieldValues = new Set<number>();
  for (const id of new Set([...va.keys(), ...vb.keys()])) {
    if (va.get(id) !== vb.get(id)) fieldValues.add(id);
  }

  return {
    creator: (a.creator?.id ?? "") !== (b.creator?.id ?? ""),
    tags: tagSig(a) !== tagSig(b),
    attachments: a._count.attachments !== b._count.attachments,
    steps: stepSig(a) !== stepSig(b),
    fieldValues,
  };
}

/**
 * Highlights differing content with the same `<mark>` treatment used for
 * unified-search matches (styled globally in globals.css).
 */
function Highlight({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <mark>{children}</mark> : <>{children}</>;
}

/**
 * Renders `mine` with the words that differ from `theirs` wrapped in the shared
 * search `<mark>`, so differences between two very similar strings (e.g.
 * near-duplicate names) are obvious at a glance. Whitespace is never marked.
 */
function WordDiff({ mine, theirs }: { mine: string; theirs: string }) {
  return (
    <>
      {wordDiffTokens(mine, theirs).map((tok, i) =>
        tok.changed && tok.text.trim() !== "" ? (
          <mark key={i}>{tok.text}</mark>
        ) : (
          <span key={i}>{tok.text}</span>
        )
      )}
    </>
  );
}

export interface DuplicateComparisonDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pair: {
    id: number;
    caseAId: number;
    caseBId: number;
    caseAName: string;
    caseBName: string;
    projectId: number;
    score: number;
    matchedFields: string[];
  } | null;
  onResolved: () => void;
}

function CasePanel({
  caseDetails,
  other,
  diff,
  isSelected,
  onSelect,
  projectId,
  t,
  tCommon,
  tRepo,
  testId,
}: {
  caseDetails: CaseDetails;
  /** The opposite case, used to word-diff this panel's string fields. */
  other: CaseDetails;
  diff: CaseDiff;
  isSelected: boolean;
  onSelect: () => void;
  projectId: number;
  t: ReturnType<typeof useTranslations<"repository.duplicates">>;
  tCommon: ReturnType<typeof useTranslations<"common">>;
  tRepo: ReturnType<typeof useTranslations<"repository">>;
  testId?: string;
}) {
  const { data: session } = useSession();
  const prefs = session?.user.preferences;
  const dateTimeFormat =
    prefs?.dateFormat && prefs?.timeFormat
      ? `${prefs.dateFormat} ${prefs.timeFormat}`
      : prefs?.dateFormat;
  const lastRun = caseDetails.lastResult;

  return (
    <div className="flex flex-col gap-2">
      {/* Primary badge outside the card */}
      <div className="h-6">
        {isSelected && (
          <Badge variant="default" className="text-xs">
            {t("selectedAsPrimary")}
          </Badge>
        )}
      </div>

      {/* Case card */}
      <div
        data-testid={testId}
        className={`cursor-pointer rounded-lg border-2 p-4 transition-colors ${
          isSelected
            ? "border-primary bg-primary/5"
            : "border-border hover:border-primary/50"
        }`}
        onClick={onSelect}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") onSelect();
        }}
      >
        <div className="mb-1">
          <RecordId
            type={RECORD_TYPES.TEST_CASE}
            id={caseDetails.id}
            projectId={projectId}
          />
        </div>
        <div className="mb-3 flex items-center gap-2">
          <CaseDisplay
            id={caseDetails.id}
            name={caseDetails.name}
            source={caseDetails.source as any}
            automated={caseDetails.automated}
            hasParameters={(caseDetails as any).hasParameters}
            size="large"
            nameNode={<WordDiff mine={caseDetails.name} theirs={other.name} />}
          />
          <a
            href={`/projects/repository/${projectId}/${caseDetails.id}`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="shrink-0 text-muted-foreground hover:text-foreground"
            title={t("viewCaseDetails")}
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>

        {/* Source + Folder + Created */}
        <div className="mb-3 space-y-1 text-sm">
          {caseDetails.source && (
            <div>
              <span className="font-medium text-muted-foreground">
                {t("sourceLabel")}
                {": "}
              </span>
              <WordDiff mine={caseDetails.source} theirs={other.source ?? ""} />
            </div>
          )}
          <div>
            <span className="font-medium text-muted-foreground">
              {tCommon("fields.folder")}
              {": "}
            </span>
            {caseDetails.folder?.name ? (
              <WordDiff
                mine={caseDetails.folder.name}
                theirs={other.folder?.name ?? ""}
              />
            ) : (
              <span>{t("noFolder")}</span>
            )}
          </div>
          <div>
            <span className="font-medium text-muted-foreground">
              {tCommon("fields.created")}
              {": "}
            </span>
            <DateFormatter
              date={caseDetails.createdAt}
              formatString={dateTimeFormat}
              timezone={prefs?.timezone}
            />
          </div>
          {caseDetails.creator && (
            <div>
              <Highlight on={diff.creator}>
                <UserDisplay
                  userId={caseDetails.creator.id}
                  userName={caseDetails.creator.name ?? undefined}
                  userImage={caseDetails.creator.image}
                  prefix={tCommon("fields.createdBy")}
                  size="small"
                />
              </Highlight>
            </div>
          )}
        </div>

        {/* Tags */}
        <div className="mb-3">
          <p className="mb-1 text-sm font-medium text-muted-foreground">
            <Highlight on={diff.tags}>{tCommon("fields.tags")}</Highlight>
          </p>
          {caseDetails.tags.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">
              {tRepo("views.noTags")}
            </p>
          ) : (
            <TagsListDisplay tags={caseDetails.tags} projectId={projectId} />
          )}
        </div>

        {/* All fields in template order (including Steps) */}
        <div className="mb-3 space-y-3">
          {(caseDetails.template?.caseFields ?? []).map((templateField) => {
            const fieldType = templateField.caseField.type.type;

            // Steps field — render the case's steps array
            if (fieldType === "Steps") {
              return (
                <div key={`steps-${templateField.caseFieldId}`}>
                  <p className="mb-1 text-sm font-medium text-muted-foreground">
                    <Highlight on={diff.steps}>
                      {tCommon("fields.steps")}
                    </Highlight>
                  </p>
                  {caseDetails.steps.length === 0 ? (
                    <p className="text-sm text-muted-foreground italic">
                      {tRepo("fields.noSteps")}
                    </p>
                  ) : (
                    <div className="max-h-48 space-y-2 overflow-y-auto">
                      {caseDetails.steps.map((step, i) => (
                        <div
                          key={step.id ?? i}
                          className="border-s-2 border-muted ps-2 text-sm"
                        >
                          <div className="font-medium">
                            {`${i + 1}. `}
                            <TextFromJson
                              jsonString={step.step}
                              room={`compare-step-${caseDetails.id}-${step.id}`}
                            />
                          </div>
                          {step.expectedResult && (
                            <div className="mt-0.5 text-xs text-muted-foreground">
                              <TextFromJson
                                jsonString={step.expectedResult}
                                room={`compare-er-${caseDetails.id}-${step.id}`}
                              />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            }

            // Regular field — find the value
            const fv = caseDetails.caseFieldValues.find(
              (v) => v.field.id === templateField.caseFieldId
            );
            if (!fv || fv.value == null) return null;

            const options = (fv.field.fieldOptions ?? []).map(
              (a) => a.fieldOption
            );

            return (
              <div key={fv.id} className="text-sm">
                <span className="font-medium text-muted-foreground">
                  {fv.field.displayName}
                  {": "}
                </span>
                <Highlight on={diff.fieldValues.has(fv.field.id)}>
                  {fieldType === "Text Long" ? (
                    <TextFromJson
                      jsonString={fv.value}
                      room={`compare-field-${caseDetails.id}-${fv.id}`}
                    />
                  ) : fieldType === "Checkbox" ? (
                    <span>{fv.value ? "✓" : "✗"}</span>
                  ) : fieldType === "Dropdown" ? (
                    <span>
                      {options.find((o) => o.id === Number(fv.value))?.name ??
                        String(fv.value)}
                    </span>
                  ) : fieldType === "Multi-Select" ? (
                    <span>
                      {(Array.isArray(fv.value) ? fv.value : [])
                        .map(
                          (id: number) =>
                            options.find((o) => o.id === id)?.name ?? String(id)
                        )
                        .join(", ")}
                    </span>
                  ) : fieldType === "Link" ? (
                    <a
                      href={String(fv.value)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary underline"
                    >
                      {String(fv.value)}
                    </a>
                  ) : fieldType === "Date" ? (
                    <DateFormatter
                      date={String(fv.value)}
                      formatString={dateTimeFormat}
                      timezone={prefs?.timezone}
                    />
                  ) : (
                    <span>{String(fv.value)}</span>
                  )}
                </Highlight>
              </div>
            );
          })}
        </div>

        {/* Attachments */}
        <div className="mb-3 text-sm">
          <span className="font-medium text-muted-foreground">
            {tCommon("fields.attachments")}
            {": "}
          </span>
          <Highlight on={diff.attachments}>
            <span>{caseDetails._count.attachments}</span>
          </Highlight>
        </div>

        {/* Last Run */}
        <div className="text-sm">
          <p className="mb-1 font-medium text-muted-foreground">
            {t("lastRunLabel")}
          </p>
          {lastRun ? (
            <div>
              <span className="font-medium">{lastRun.testRunName}</span>
              <span className="ms-2 text-muted-foreground">
                {lastRun.statusName ?? ""}
                {" — "}
                <DateFormatter
                  date={lastRun.executedAt}
                  formatString={dateTimeFormat}
                  timezone={prefs?.timezone}
                />
              </span>
            </div>
          ) : (
            <p className="text-muted-foreground italic">{t("noLastRun")}</p>
          )}
        </div>
      </div>
    </div>
  );
}

export function DuplicateComparisonDialog({
  open,
  onOpenChange,
  pair,
  onResolved,
}: DuplicateComparisonDialogProps) {
  const t = useTranslations("repository.duplicates");
  const tCommon = useTranslations("common");
  const tRepo = useTranslations("repository");
  const [primaryId, setPrimaryId] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activeAction, setActiveAction] = useState<
    "merge" | "link" | "dismiss" | null
  >(null);
  // A merge deletes the case that is not kept, which takes Delete for the
  // Test Case Repository.
  const { permissions: repositoryPermissions } = useProjectPermissions(
    pair?.projectId ?? 0,
    ApplicationArea.TestCaseRepository
  );
  const canMerge = repositoryPermissions?.canDelete ?? false;

  const { data, isLoading, isError } = useQuery<CaseDetailsResponse>({
    queryKey: ["duplicate-case-details", pair?.caseAId, pair?.caseBId],
    queryFn: async () => {
      const res = await apiFetch(
        `/api/duplicate-scan/case-details?caseAId=${pair!.caseAId}&caseBId=${pair!.caseBId}`
      );
      if (!res.ok) throw new Error("Failed to fetch case details");
      return res.json();
    },
    enabled: open && pair !== null,
  });

  const confidence = pair ? scoreToConfidence(pair.score) : null;
  const diff = data ? computeDiff(data.caseA, data.caseB) : EMPTY_DIFF;

  const handleResolve = async (action: "merge" | "link" | "dismiss") => {
    if (!pair) return;
    if (action === "merge" && primaryId === null) return;

    setIsSubmitting(true);
    setActiveAction(action);

    try {
      let body: Record<string, unknown>;
      if (action === "merge") {
        const victimId =
          primaryId === pair.caseAId ? pair.caseBId : pair.caseAId;
        body = {
          action: "merge",
          survivorId: primaryId,
          victimId,
          projectId: pair.projectId,
        };
      } else if (action === "link") {
        body = {
          action: "link",
          caseAId: pair.caseAId,
          caseBId: pair.caseBId,
          projectId: pair.projectId,
        };
      } else {
        body = {
          action: "dismiss",
          caseAId: pair.caseAId,
          caseBId: pair.caseBId,
          projectId: pair.projectId,
        };
      }

      const res = await apiFetch("/api/duplicate-scan/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        throw new Error("Failed to resolve duplicate pair");
      }

      const result = await res.json();

      if (action === "merge") {
        toast.success(
          t("mergeSuccess", {
            runsTransferred: result.summary?.runsTransferred ?? 0,
          })
        );
      } else if (action === "link") {
        toast.success(t("linkSuccess"));
      } else {
        toast.success(t("dismissSuccess"));
      }

      setPrimaryId(null);
      onResolved();
      onOpenChange(false);
    } catch {
      toast.error(t("resolveError"));
    } finally {
      setIsSubmitting(false);
      setActiveAction(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="comparison-dialog"
        className="max-h-[85vh] max-w-5xl overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <span>
              {pair
                ? t("comparisonTitle", {
                    caseA: pair.caseAName,
                    caseB: pair.caseBName,
                  })
                : ""}
            </span>
            {confidence && (
              <Badge
                variant={
                  confidence === "HIGH"
                    ? "destructive"
                    : confidence === "MEDIUM"
                      ? "default"
                      : "secondary"
                }
              >
                {confidence}
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription>{t("comparisonDescription")}</DialogDescription>
          {pair && pair.matchedFields.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {pair.matchedFields.map((field) => (
                <Badge key={field} variant="outline" className="text-xs">
                  {field}
                </Badge>
              ))}
            </div>
          )}
        </DialogHeader>

        {/* Content area */}
        <div className="flex-1">
          {isLoading && (
            <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span className="text-sm">{t("loadingDetails")}</span>
            </div>
          )}

          {isError && (
            <div className="py-12 text-center text-sm text-destructive">
              {t("caseDetailsError")}
            </div>
          )}

          {!isLoading && !isError && data && (
            <>
              <p className="mb-3 text-xs text-muted-foreground">
                {t("selectPrimary")}
              </p>
              <div className="grid grid-cols-2 gap-4">
                <CasePanel
                  caseDetails={data.caseA}
                  other={data.caseB}
                  diff={diff}
                  isSelected={primaryId === data.caseA.id}
                  onSelect={() => setPrimaryId(data.caseA.id)}
                  projectId={pair!.projectId}
                  t={t}
                  tCommon={tCommon}
                  tRepo={tRepo}
                  testId="case-panel-a"
                />
                <CasePanel
                  caseDetails={data.caseB}
                  other={data.caseA}
                  diff={diff}
                  isSelected={primaryId === data.caseB.id}
                  onSelect={() => setPrimaryId(data.caseB.id)}
                  projectId={pair!.projectId}
                  t={t}
                  tCommon={tCommon}
                  tRepo={tRepo}
                  testId="case-panel-b"
                />
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="mt-4 flex justify-between border-t pt-4">
          <Button
            data-testid="dismiss-button"
            variant="outline"
            onClick={() => handleResolve("dismiss")}
            disabled={isSubmitting || isLoading}
          >
            {isSubmitting && activeAction === "dismiss" ? (
              <>
                <Loader2 className="me-2 h-4 w-4 animate-spin" />
                {t("dismissing")}
              </>
            ) : (
              t("dismissButton")
            )}
          </Button>

          <div className="flex gap-2">
            <Button
              data-testid="link-button"
              variant="outline"
              onClick={() => handleResolve("link")}
              disabled={isSubmitting || isLoading}
            >
              {isSubmitting && activeAction === "link" ? (
                <>
                  <Loader2 className="me-2 h-4 w-4 animate-spin" />
                  {t("linking")}
                </>
              ) : (
                t("linkButton")
              )}
            </Button>
            {canMerge && (
              <Button
                data-testid="merge-button"
                variant="destructive"
                onClick={() => handleResolve("merge")}
                disabled={isSubmitting || isLoading || primaryId === null}
              >
                {isSubmitting && activeAction === "merge" ? (
                  <>
                    <Loader2 className="me-2 h-4 w-4 animate-spin" />
                    {t("merging")}
                  </>
                ) : (
                  t("mergeButton")
                )}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
