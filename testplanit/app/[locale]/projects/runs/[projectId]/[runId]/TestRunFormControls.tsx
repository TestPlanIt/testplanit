import {
  AttachmentChanges,
  AttachmentsDisplay,
} from "@/components/AttachmentsDisplay";
import { ConfigurationNameDisplay } from "@/components/ConfigurationNameDisplay";
import { CreationInfo } from "@/components/CreationInfo";
import { ResultDatesInfo } from "@/components/ResultDatesInfo";
import DynamicIcon from "@/components/DynamicIcon";
import { ConfigurationSelect } from "@/components/forms/ConfigurationSelect";
import { MilestoneSelect } from "@/components/forms/MilestoneSelect";
import { UnifiedIssueManager } from "@/components/issues/UnifiedIssueManager";
import { MilestoneNameDisplay } from "@/components/MilestoneNameDisplay";
import { Button } from "@/components/ui/button";
import { ManageTags } from "@/components/ManageTags";
import { IssuesDisplay } from "@/components/tables/IssuesDisplay";
import { TagsDisplay } from "@/components/tables/TagDisplay";
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import UploadAttachments, {
  type LinkAttachmentInput,
} from "@/components/UploadAttachments";
import { WorkflowStateDisplay } from "@/components/WorkflowStateDisplay";
import type { Attachments, Tags } from "~/zenstack/models";
import { Asterisk, Paperclip } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useTestRunResultWindow } from "~/hooks/useResultWindow";
import { IconName } from "~/types/globals";
import { liveOnly } from "~/utils/softDeleted";
import { SelectedConfigurationInfo } from "./TestCasesSection";

type MilestoneWithType = {
  id: number;
  name: string;
  isDeleted?: boolean;
  projectId: number;
  milestoneType: {
    id: number;
    name: string;
    isDeleted: boolean;
    iconId: number | null;
    isDefault: boolean;
    icon: {
      id: number;
      name: string;
    } | null;
  } | null;
};

type IssueType = {
  id: number;
  name: string;
  externalId: string | null;
  externalUrl?: string | null;
  externalKey?: string | null;
  title?: string | null;
  externalStatus?: string | null;
  data?: any;
  integrationId?: number | null;
  lastSyncedAt?: Date | null;
  issueTypeName?: string | null;
  issueTypeIconUrl?: string | null;
  integration?: {
    id: number;
    provider: string;
    name: string;
  } | null;
};

type WorkflowStateWithRelations = {
  id: number;
  name: string;
  order: number;
  iconId: number;
  colorId: number;
  isEnabled: boolean;
  isDeleted: boolean;
  isDefault: boolean;
  workflowType: string;
  scope: string;
  requiresReview?: boolean | null;
  icon: {
    id: number;
    name: string;
  } | null;
  color: {
    id: number;
    order: number;
    value: string;
    colorFamilyId: number;
  } | null;
};

type TransitionCheck = {
  allowed: boolean;
  blockingGate: { id: number; name: string } | null;
};

type TestRunWithRelations = {
  id: number;
  name: string;
  configId: number | null;
  milestoneId: number | null;
  stateId: number;
  note: any;
  docs: any;
  createdAt: Date;
  isDeleted: boolean;
  isCompleted: boolean;
  completedAt: Date | null;
  forecastManual: number | null;
  forecastAutomated: number | null;
  project: { id: number; name: string };
  configuration: { id: number; name: string } | null;
  milestone: MilestoneWithType | null;
  state: WorkflowStateWithRelations;
  createdBy: { id: string; name: string };
  attachments: Attachments[];
  testCases: Array<{
    id: number;
    order: number;
    repositoryCaseId: number;
    totalIterations: number;
    status: {
      id: number;
      name: string;
      color: {
        value: string;
      };
    } | null;
  }>;
  tags: Tags[];
  issues: IssueType[];
};

type MilestoneOption = {
  value: string;
  label: string;
  milestoneType?: {
    icon?: { name?: IconName } | null;
  };
  parentId: number | null;
};

interface TestRunFormControlsProps {
  isEditMode: boolean;
  isSubmitting: boolean;
  testRun: TestRunWithRelations | null;
  control: any;
  errors: any;
  workflows: WorkflowStateWithRelations[] | undefined;
  milestones: MilestoneOption[];
  selectedTags: number[];
  setSelectedTags: (tags: number[]) => void;
  projectId: string | string[];
  handleFileSelect: (files: File[]) => void;
  handleLinksChange?: (links: LinkAttachmentInput[]) => void;
  handleSelect: (attachments: Attachments[], index: number) => void;
  selectedIssues: number[];
  setSelectedIssues: (ids: number[]) => void;
  canAddEdit: boolean;
  canCreateTags?: boolean;
  selectedConfigurationsForDisplay?: SelectedConfigurationInfo[];
  /** Rendered between Configuration and Milestone — the configuration-group
   *  link belongs with the configuration it qualifies. Passed as a slot so
   *  this component stays free of the group's state and mutations. */
  configurationGroupSlot?: React.ReactNode;
  onAttachmentPendingChanges?: (changes: AttachmentChanges) => void;
  transitionCheck?: TransitionCheck;
  /**
   * A completed run is frozen, but evidence can still be added to it: issues
   * linked and files or links attached, none removed. These two callbacks
   * save straight away, since a completed run has no edit mode to save from.
   */
  onLinkIssues?: (issueIds: number[]) => void | Promise<void>;
  onAttachEvidence?: () => Promise<boolean>;
}

function TestRunFormControls({
  isEditMode,
  isSubmitting,
  testRun,
  control,
  errors: _errors,
  workflows,
  milestones,
  selectedTags,
  setSelectedTags,
  projectId,
  handleFileSelect,
  handleLinksChange,
  handleSelect,
  selectedIssues,
  setSelectedIssues,
  canAddEdit,
  canCreateTags = false,
  selectedConfigurationsForDisplay = [],
  configurationGroupSlot,
  onAttachmentPendingChanges,
  transitionCheck,
  onLinkIssues,
  onAttachEvidence,
}: TestRunFormControlsProps) {
  const t = useTranslations();
  // What is staged in the attach control of a completed run, and a key that
  // empties the control once it has been saved.
  const [stagedEvidence, setStagedEvidence] = useState({ files: 0, links: 0 });
  const [evidenceKey, setEvidenceKey] = useState(0);
  const [isAttaching, setIsAttaching] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);

  // Execution window, read from the summary the page's progress bar already
  // holds. Called above the early return so the hook order stays stable.
  const { startDate, endDate } = useTestRunResultWindow({
    testRunId: testRun?.id ?? 0,
    isCompleted: !!testRun?.isCompleted,
  });

  if (!testRun) return null;

  // Deleted tags and attachments stay linked to the run, so the view filters
  // them. Issues are not filtered: a re-linked tracker issue keeps its
  // deleted flag, so its link decides whether it shows.
  const liveTags = liveOnly(testRun.tags);
  const liveAttachments = liveOnly(testRun.attachments);

  // Evidence can be added to a completed run, by a user who may edit runs.
  const canAddEvidence = !isEditMode && !!testRun.isCompleted && canAddEdit;
  const linkedIssueIds = (testRun.issues ?? []).map((issue) => issue.id);

  // Closes the attach control and drops what was staged in it.
  const closeEvidence = () => {
    handleFileSelect([]);
    handleLinksChange?.([]);
    setStagedEvidence({ files: 0, links: 0 });
    setEvidenceKey((key) => key + 1);
    setEvidenceOpen(false);
  };

  const attachEvidence = async () => {
    if (!onAttachEvidence) return;
    setIsAttaching(true);
    try {
      if (await onAttachEvidence()) closeEvidence();
    } finally {
      setIsAttaching(false);
    }
  };

  return (
    <div className="space-y-4 [&_label]:text-base [&_label]:font-bold">
      {/* State */}
      <FormField
        control={control}
        name="stateId"
        render={({ field }) => {
          return (
            <FormItem>
              <FormLabel className="flex items-center">
                {t("common.fields.state")}
                {isEditMode && (
                  <sup>
                    <Asterisk className="h-3 w-3 text-destructive" />
                  </sup>
                )}
              </FormLabel>
              <FormControl>
                {isEditMode ? (
                  <Select
                    onValueChange={(val) => field.onChange(Number(val))}
                    value={field.value?.toString()}
                    disabled={isSubmitting || !canAddEdit}
                  >
                    <SelectTrigger className="w-fit">
                      <SelectValue
                        placeholder={t("common.placeholders.selectState")}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {workflows?.map((workflow) => (
                          <SelectItem
                            key={workflow.id}
                            value={workflow.id.toString()}
                          >
                            <WorkflowStateDisplay
                              state={{
                                name: workflow.name,
                                icon: {
                                  name: (workflow.icon?.name ??
                                    "circle") as IconName,
                                },
                                color: {
                                  value: workflow.color?.value ?? "",
                                },
                                requiresReview: workflow.requiresReview,
                              }}
                              size="sm"
                            />
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                ) : (
                  <WorkflowStateDisplay
                    state={{
                      name: testRun.state.name,
                      icon: testRun?.state.icon
                        ? { name: testRun.state.icon.name as IconName }
                        : { name: "circle" as IconName },
                      color: testRun.state.color || { value: "" },
                      requiresReview: testRun.state.requiresReview,
                    }}
                  />
                )}
              </FormControl>
              <FormMessage />
              {isEditMode &&
                transitionCheck &&
                !transitionCheck.allowed &&
                transitionCheck.blockingGate && (
                  <p className="mt-1 text-[0.8rem] font-medium text-destructive">
                    {t("reviews.transitionGate.blockedByGate", {
                      gateName: transitionCheck.blockingGate.name,
                    })}
                  </p>
                )}
            </FormItem>
          );
        }}
      />
      {/* Configuration */}
      <FormField
        control={control}
        name="configId"
        render={({ field }) => (
          <FormItem>
            <FormLabel>
              {!isEditMode && selectedConfigurationsForDisplay.length > 1
                ? t("common.fields.configurations")
                : t("common.fields.configuration")}
            </FormLabel>
            <FormControl>
              {isEditMode ? (
                <ConfigurationSelect
                  value={field.value}
                  onChange={(val) => field.onChange(val)}
                  disabled={isSubmitting || !canAddEdit}
                  projectId={Number(projectId)}
                />
              ) : selectedConfigurationsForDisplay.length > 1 ? (
                <div className="flex flex-col gap-1">
                  {selectedConfigurationsForDisplay.map((config) => (
                    <ConfigurationNameDisplay
                      key={config.id}
                      name={config.configuration?.name || config.name}
                      iconClassName="mt-0.5 shrink-0"
                      truncate
                    />
                  ))}
                </div>
              ) : (
                <ConfigurationNameDisplay
                  name={testRun?.configuration?.name}
                  className="items-start"
                  iconClassName="mt-0.5"
                />
              )}
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      {configurationGroupSlot}
      {/* Milestone */}
      <FormField
        control={control}
        name="milestoneId"
        render={({ field }) => {
          return (
            <FormItem>
              <FormLabel>{t("common.fields.milestone")}</FormLabel>
              <FormControl>
                {isEditMode ? (
                  <MilestoneSelect
                    value={field.value}
                    onChange={(val) =>
                      field.onChange(val === "none" ? null : Number(val))
                    }
                    milestones={milestones}
                    disabled={!canAddEdit}
                    deletedSelection={
                      testRun?.milestone?.isDeleted ? testRun.milestone : null
                    }
                  />
                ) : testRun?.milestone?.isDeleted ? (
                  <MilestoneNameDisplay milestone={testRun.milestone} />
                ) : (
                  <div className="flex items-start gap-1">
                    <DynamicIcon
                      name={
                        (testRun?.milestone?.milestoneType?.icon?.name ||
                          "milestone") as IconName
                      }
                      className="mt-0.5 h-4 w-4 shrink-0"
                    />
                    {testRun?.milestone?.name || t("common.access.none")}
                  </div>
                )}
              </FormControl>
              <FormMessage />
            </FormItem>
          );
        }}
      />
      {/* Issues */}
      <div className="space-y-2">
        <FormLabel>{t("common.fields.issues")}</FormLabel>
        {isEditMode ? (
          <UnifiedIssueManager
            projectId={Number(projectId)}
            linkedIssueIds={selectedIssues}
            setLinkedIssueIds={setSelectedIssues}
            entityType="testRun"
            entityId={testRun?.id}
          />
        ) : canAddEvidence && onLinkIssues ? (
          <div data-testid="completed-run-link-issues">
            <UnifiedIssueManager
              projectId={Number(projectId)}
              linkedIssueIds={linkedIssueIds}
              setLinkedIssueIds={(ids) => {
                const added = ids.filter((id) => !linkedIssueIds.includes(id));
                if (added.length > 0) void onLinkIssues(added);
              }}
              entityType="testRun"
              entityId={testRun.id}
              addOnly
            />
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {testRun?.issues && testRun.issues.length > 0 ? (
              testRun.issues.map((issue) => (
                <IssuesDisplay
                  key={issue.id}
                  id={issue.id}
                  name={issue.name}
                  externalId={issue.externalId}
                  externalUrl={issue.externalUrl}
                  title={issue.title}
                  status={issue.externalStatus}
                  projectIds={[Number(projectId)]}
                  size="small"
                  data={issue.data}
                  integrationProvider={issue.integration?.provider}
                  integrationId={
                    issue.integration?.id ?? issue.integrationId ?? undefined
                  }
                  issueTypeName={issue.issueTypeName}
                  issueTypeIconUrl={issue.issueTypeIconUrl}
                />
              ))
            ) : (
              <span className="text-sm text-muted-foreground">
                {t("common.access.none")}
              </span>
            )}
          </div>
        )}
      </div>
      {/* Tags */}
      <div className="space-y-2">
        <FormLabel>{t("common.fields.tags")}</FormLabel>
        {isEditMode ? (
          <ManageTags
            selectedTags={selectedTags}
            setSelectedTags={setSelectedTags}
            canCreateTags={canCreateTags}
          />
        ) : (
          <div className="flex flex-wrap gap-2">
            {liveTags.length > 0 ? (
              liveTags.map((tag) => (
                <TagsDisplay
                  key={tag.id}
                  size="small"
                  id={tag.id}
                  name={tag.name}
                  link={`/projects/tags/${projectId}/${tag.id}`}
                />
              ))
            ) : (
              <span className="text-sm text-muted-foreground">
                {t("common.access.none")}
              </span>
            )}
          </div>
        )}
      </div>
      {/* Attachments */}
      <FormField
        control={control}
        name="attachments"
        render={({ field }) => {
          return (
            <FormItem>
              <FormLabel>{t("common.fields.attachments")}</FormLabel>
              <FormControl>
                <div className="space-y-4">
                  {isEditMode && (
                    <UploadAttachments
                      onFileSelect={handleFileSelect}
                      allowLinks={!!handleLinksChange}
                      onLinksChange={handleLinksChange}
                      disabled={!canAddEdit}
                    />
                  )}
                  <AttachmentsDisplay
                    attachments={
                      isEditMode
                        ? (field.value as Attachments[]) || []
                        : liveAttachments
                    }
                    preventEditing={
                      !canAddEdit || (!isEditMode && !!testRun.isCompleted)
                    }
                    onSelect={(attachments, index) => {
                      handleSelect(attachments, index);
                    }}
                    deferredMode={isEditMode}
                    onPendingChanges={onAttachmentPendingChanges}
                  />
                  {!isEditMode && liveAttachments.length === 0 && (
                    <p className="text-sm text-muted-foreground">
                      {t("common.access.none")}
                    </p>
                  )}
                  {canAddEvidence && onAttachEvidence && !evidenceOpen && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="flex w-fit"
                      data-testid="completed-run-attach-open"
                      onClick={() => setEvidenceOpen(true)}
                    >
                      <Paperclip className="h-4 w-4" />
                      {t("runs.completedEvidence.attach")}
                    </Button>
                  )}
                  {canAddEvidence && onAttachEvidence && evidenceOpen && (
                    <div
                      className="space-y-2"
                      data-testid="completed-run-attach-evidence"
                    >
                      <p className="text-xs text-muted-foreground">
                        {t("runs.completedEvidence.hint")}
                      </p>
                      <UploadAttachments
                        key={evidenceKey}
                        onFileSelect={(files) => {
                          handleFileSelect(files);
                          setStagedEvidence((staged) => ({
                            ...staged,
                            files: files.length,
                          }));
                        }}
                        allowLinks={!!handleLinksChange}
                        onLinksChange={(links) => {
                          handleLinksChange?.(links);
                          setStagedEvidence((staged) => ({
                            ...staged,
                            links: links.length,
                          }));
                        }}
                        disabled={isAttaching}
                      />
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          size="sm"
                          data-testid="completed-run-attach-button"
                          disabled={
                            isAttaching ||
                            stagedEvidence.files + stagedEvidence.links === 0
                          }
                          onClick={() => void attachEvidence()}
                        >
                          {t("runs.completedEvidence.attach")}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="completed-run-attach-cancel"
                          disabled={isAttaching}
                          onClick={closeEvidence}
                        >
                          {t("common.cancel")}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </FormControl>
              <FormMessage />
            </FormItem>
          );
        }}
      />
      {/* Execution dates + Created By - only shown in view mode */}
      {!isEditMode && (
        <>
          <ResultDatesInfo
            startDate={startDate}
            endDate={endDate}
            className="w-fit"
          />
          <CreationInfo
            userId={testRun?.createdBy.id}
            createdAt={testRun?.createdAt}
            className="w-fit"
          />
        </>
      )}
    </div>
  );
}

export default TestRunFormControls;
