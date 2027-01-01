import { AttachmentsCarousel } from "@/components/AttachmentsCarousel";
import { AttachmentsListDisplay } from "@/components/tables/AttachmentsListDisplay";
import {
  AttachmentChanges,
  AttachmentsDisplay,
} from "@/components/AttachmentsDisplay";
import { CreationInfo } from "@/components/CreationInfo";
import { DurationDisplay } from "@/components/DurationDisplay";
import { UnifiedIssueManager } from "@/components/issues/UnifiedIssueManager";
import { ManageTags } from "@/components/ManageTags";
import { IssuesDisplay } from "@/components/tables/IssuesDisplay";
import { TagsDisplay } from "@/components/tables/TagDisplay";
import { Badge } from "@/components/ui/badge";
import { FormControl, FormField, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import UploadAttachments, {
  type LinkAttachmentInput,
} from "@/components/UploadAttachments";
import type { Attachments, Tags } from "~/zenstack/models";
import { RiskScoreCell } from "@/components/risk/RiskScoreCell";
import { useLocale, useTranslations } from "next-intl";
import React, { useMemo } from "react";
import { CommentsSection } from "~/components/comments/CommentsSection";
import { ForecastDisplay } from "~/components/ForecastDisplay";
import { toHumanReadable } from "~/utils/duration";
import { isAutomatedCaseSource } from "~/utils/testResultTypes";
import { caseAuthorship, type VersionAuthor } from "./caseAuthorship";

interface TestCaseFormControlsProps {
  isEditMode: boolean;
  isSubmitting: boolean;
  testcase: any;
  setSelectedFiles: React.Dispatch<React.SetStateAction<File[]>>;
  selectedFiles: File[];
  setSelectedLinks?: React.Dispatch<
    React.SetStateAction<LinkAttachmentInput[]>
  >;
  selectedLinks?: LinkAttachmentInput[];
  handleSelect: (attachments: Attachments[], index: number) => void;
  selectedAttachmentIndex: number | null;
  selectedAttachments: Attachments[];
  handleClose: () => void;
  errors: Record<string, any>;
  projectIntegration?: any;
  canAddEdit: boolean;
  canCreateTags?: boolean;
  session?: any;
  onAttachmentPendingChanges?: (changes: AttachmentChanges) => void;
  /** When true (narrow pane), the read-only Attachments section collapses to a
   * compact paperclip-count popover. Edit mode is unaffected. */
  compact?: boolean;
  /** Project-level Risk Score switch. The read-only Risk Score item renders
   * only when this is on and the case has actually been scored. */
  riskScoringEnabled?: boolean;
  /** The case's versions: who created the case and who last updated it. */
  versions?: readonly VersionAuthor[];
}

const TestCaseFormControls: React.FC<TestCaseFormControlsProps> = ({
  isEditMode,
  isSubmitting,
  testcase,
  setSelectedFiles,
  selectedFiles: _selectedFiles,
  setSelectedLinks,
  selectedLinks: _selectedLinks,
  handleSelect,
  selectedAttachmentIndex,
  selectedAttachments,
  handleClose,
  errors,
  projectIntegration,
  canAddEdit,
  canCreateTags = false,
  session,
  onAttachmentPendingChanges,
  compact = false,
  riskScoringEnabled = false,
  versions,
}) => {
  const t = useTranslations();
  const locale = useLocale();
  const authorship = useMemo(
    () => caseAuthorship(testcase ?? {}, versions),
    [testcase, versions]
  );

  const testcaseTags: Tags[] = (testcase?.caseTags ?? []).map(
    (ct: any) => ct.tag
  );
  const testcaseIssues: any[] = (testcase?.caseIssues ?? []).map(
    (ci: any) => ci.issue
  );

  return (
    <div role="region" aria-label={t("repository.version.detailsRegion")}>
      <ul className="ms-1 list-none" role="list">
        {isEditMode && !isSubmitting ? (
          <>
            <FormField
              name="estimate"
              render={({ field }) => (
                <li className="me-6 mb-2">
                  <label htmlFor="estimate" className="font-bold">
                    {t("common.fields.estimate")}
                  </label>
                  <FormControl>
                    <Input
                      id="estimate"
                      type="text"
                      placeholder={t("common.fields.estimate")}
                      {...field}
                      disabled={
                        isSubmitting ||
                        (isEditMode && isAutomatedCaseSource(testcase?.source))
                      }
                    />
                  </FormControl>
                  {errors["estimate"] && (
                    <FormMessage>{errors["estimate"].message}</FormMessage>
                  )}
                  <Separator
                    orientation="horizontal"
                    className="mt-2 bg-primary/30"
                  />
                </li>
              )}
            />
            <FormField
              name="automated"
              render={({ field }) => (
                <li className="me-6 mb-2">
                  <div className="flex items-center gap-1">
                    <label htmlFor="automated" className="font-bold">
                      {t("common.fields.automated")}
                    </label>
                    <FormControl>
                      <Switch
                        id="automated"
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        aria-label={t("common.fields.automated")}
                        disabled={
                          isSubmitting ||
                          (isEditMode &&
                            isAutomatedCaseSource(testcase?.source))
                        }
                      />
                    </FormControl>
                    {errors["automated"] && (
                      <FormMessage>{errors["automated"].message}</FormMessage>
                    )}
                  </div>
                  <Separator
                    orientation="horizontal"
                    className="mt-2 bg-primary/30"
                  />
                </li>
              )}
            />
            <FormField
              name="tags"
              render={({ field }) => (
                <li className="mt-2">
                  <div id="tags-label" className="mb-1 font-bold">
                    {t("common.fields.tags")}
                  </div>
                  <div aria-labelledby="tags-label">
                    <ManageTags
                      selectedTags={field.value}
                      setSelectedTags={field.onChange}
                      canCreateTags={canCreateTags}
                    />
                  </div>
                  {errors["tags"] && (
                    <FormMessage>{errors["tags"].message}</FormMessage>
                  )}
                  <Separator
                    orientation="horizontal"
                    className="bg-primary/30"
                  />
                </li>
              )}
            />
            <FormField
              name="issues"
              render={({ field }) => (
                <li className="mt-2">
                  <div id="issues-label" className="mb-1 font-bold">
                    {t("common.fields.issues")}
                  </div>
                  <div aria-labelledby="issues-label">
                    <UnifiedIssueManager
                      projectId={testcase.projectId}
                      linkedIssueIds={field.value || []}
                      setLinkedIssueIds={field.onChange}
                      entityType="testCase"
                      entityId={testcase.id}
                    />
                    {!projectIntegration && (
                      <div className="text-sm text-muted-foreground">
                        {t("common.errors.issueTrackerNotConfigured")}
                      </div>
                    )}
                  </div>
                  {errors["issues"] && (
                    <FormMessage>{errors["issues"].message}</FormMessage>
                  )}
                  <Separator
                    orientation="horizontal"
                    className="bg-primary/30"
                  />
                </li>
              )}
            />
            <li className="mt-2">
              <div id="attachments-label" className="mt-2 font-bold">
                {t("common.fields.attachments")}
              </div>
              <div aria-labelledby="attachments-label">
                <UploadAttachments
                  onFileSelect={(files: File[]) => {
                    setSelectedFiles(files);
                  }}
                  allowLinks={!!setSelectedLinks}
                  onLinksChange={setSelectedLinks}
                />
              </div>
              {testcase.attachments.length > 0 && (
                <div className="mt-4">
                  <AttachmentsDisplay
                    attachments={testcase.attachments}
                    onSelect={handleSelect}
                    preventEditing={!canAddEdit}
                    deferredMode={true}
                    onPendingChanges={onAttachmentPendingChanges}
                  />
                </div>
              )}
            </li>
          </>
        ) : (
          <>
            {testcase.estimate != null && testcase.estimate > 0 && (
              <li className="me-6 mb-2">
                <div id="estimate-display" className="font-bold">
                  {t("common.fields.estimate")}
                </div>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div
                      aria-labelledby="estimate-display"
                      className="w-fit cursor-default"
                    >
                      <DurationDisplay seconds={testcase.estimate} />
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t("common.labels.estimateEntered", {
                      value: toHumanReadable(testcase.estimate, {
                        isSeconds: true,
                        locale,
                      }),
                    })}
                  </TooltipContent>
                </Tooltip>
                <Separator
                  orientation="horizontal"
                  className="mt-2 bg-primary/30"
                />
              </li>
            )}

            {((testcase.forecastManual != null &&
              testcase.forecastManual > 0) ||
              (testcase.forecastAutomated != null &&
                testcase.forecastAutomated > 0)) && (
              <li className="me-6 mb-2">
                <div id="forecast-display" className="font-bold">
                  {t("common.fields.forecast")}
                </div>
                {testcase.forecastManual != null &&
                  testcase.forecastManual > 0 && (
                    <div aria-labelledby="forecast-display">
                      <ForecastDisplay seconds={testcase.forecastManual} />
                    </div>
                  )}
                {testcase.forecastAutomated != null &&
                  testcase.forecastAutomated > 0 && (
                    <div aria-labelledby="forecast-display">
                      <ForecastDisplay
                        seconds={testcase.forecastAutomated}
                        round={false}
                        type="automated"
                      />
                    </div>
                  )}
                <Separator
                  orientation="horizontal"
                  className="mt-2 bg-primary/30"
                />
              </li>
            )}

            {riskScoringEnabled && testcase?.riskScore != null && (
              <li className="me-6 mb-2">
                <div id="risk-score-display" className="font-bold">
                  {t("risk.score")}
                </div>
                <div aria-labelledby="risk-score-display">
                  <RiskScoreCell
                    score={testcase.riskScore}
                    reasons={testcase.riskReasons ?? null}
                  />
                </div>
                <Separator
                  orientation="horizontal"
                  className="mt-2 bg-primary/30"
                />
              </li>
            )}

            <li className="mb-2 items-center">
              <div id="automated-display" className="font-bold">
                {t("common.fields.automated")}
              </div>
              <Badge
                variant={testcase.automated ? "default" : "secondary"}
                aria-labelledby="automated-display"
              >
                {testcase.automated
                  ? t("common.fields.automated")
                  : t("common.fields.manual")}
              </Badge>
            </li>
            <Separator
              orientation="horizontal"
              className="mt-2 bg-primary/30"
            />
            {testcaseTags.length > 0 && (
              <li className="mt-2">
                <div id="tags-display" className="mb-1 font-bold">
                  {t("common.fields.tags")}
                </div>
                <div
                  className="mb-4 flex w-fit flex-wrap"
                  aria-labelledby="tags-display"
                  role="list"
                >
                  {testcaseTags.map((tag: Tags) => (
                    <div
                      key={tag.id}
                      className={
                        isSubmitting ? "cursor-not-allowed opacity-50" : ""
                      }
                      role="listitem"
                    >
                      <TagsDisplay
                        id={tag.id}
                        name={tag.name}
                        link={`/projects/tags/${testcase.projectId}/${tag.id}`}
                        size="small"
                      />
                    </div>
                  ))}
                </div>
                <Separator
                  orientation="horizontal"
                  className="mt-2 bg-primary/30"
                />
              </li>
            )}
            {testcaseIssues.length > 0 && (
              <li className="mt-2">
                <div id="issues-display" className="mb-1 font-bold">
                  {t("common.fields.issues")}
                </div>
                <div
                  className="mb-4 flex w-full max-w-full flex-col gap-2"
                  aria-labelledby="issues-display"
                  role="list"
                >
                  {testcaseIssues.map((issue: any) => (
                    <div
                      key={issue.id}
                      className={
                        isSubmitting
                          ? "w-full cursor-not-allowed opacity-50"
                          : "w-full"
                      }
                      role="listitem"
                    >
                      <IssuesDisplay
                        id={issue.id}
                        name={issue.name}
                        externalId={issue.externalId}
                        externalUrl={issue.externalUrl}
                        title={issue.title}
                        status={issue.externalStatus}
                        projectIds={[testcase.projectId]}
                        size="small"
                        data={issue.data}
                        integrationProvider={issue.integration?.provider}
                        integrationId={
                          issue.integrationId || issue.integration?.id
                        }
                        issueTypeName={issue.issueTypeName}
                        issueTypeIconUrl={issue.issueTypeIconUrl}
                      />
                    </div>
                  ))}
                </div>
                <Separator
                  orientation="horizontal"
                  className="mt-2 bg-primary/30"
                />
              </li>
            )}
            {testcase.attachments.length > 0 && (
              <li className="mt-2">
                <div id="attachments-display" className="mt-2 font-bold">
                  {t("common.fields.attachments")}
                </div>
                <div aria-labelledby="attachments-display">
                  {compact ? (
                    <AttachmentsListDisplay
                      attachments={testcase.attachments}
                      onSelect={handleSelect}
                    />
                  ) : (
                    <AttachmentsDisplay
                      attachments={testcase.attachments}
                      onSelect={handleSelect}
                      preventEditing={!canAddEdit}
                    />
                  )}
                  {selectedAttachmentIndex !== null && (
                    <AttachmentsCarousel
                      attachments={selectedAttachments}
                      initialIndex={selectedAttachmentIndex}
                      onClose={handleClose}
                      canEdit={canAddEdit}
                    />
                  )}
                </div>
              </li>
            )}
            {!isEditMode &&
              !isSubmitting &&
              (authorship.created.userId || authorship.created.at) && (
                <li className="mt-3">
                  <CreationInfo
                    userId={authorship.created.userId}
                    createdAt={authorship.created.at}
                    stagedAt={testcase.stagedAt}
                  />
                  {authorship.updated && (
                    <CreationInfo
                      variant="updated"
                      className="mt-3"
                      userId={authorship.updated.userId}
                      createdAt={authorship.updated.at}
                    />
                  )}
                  <Separator
                    orientation="horizontal"
                    className="mt-4 bg-primary/30"
                  />
                </li>
              )}
            {!isEditMode && !isSubmitting && session?.user && (
              <li id="comments" className="me-1 mt-2">
                <CommentsSection
                  projectId={testcase.projectId}
                  entityType="repositoryCase"
                  entityId={testcase.id}
                  currentUserId={session.user.id}
                  isAdmin={session.user.access === "ADMIN"}
                />
              </li>
            )}
          </>
        )}
      </ul>
    </div>
  );
};

export default TestCaseFormControls;
