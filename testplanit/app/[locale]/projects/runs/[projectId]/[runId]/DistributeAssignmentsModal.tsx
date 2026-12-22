"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { DurationDisplay } from "@/components/DurationDisplay";
import LoadingSpinner from "@/components/LoadingSpinner";
import StatusDisplay from "@/components/StatusDisplay";
import { UserNameCell } from "@/components/tables/UserNameCell";
import { AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HelpPopover } from "@/components/ui/help-popover";
import { Label } from "@/components/ui/label";
import { MultiAsyncCombobox } from "@/components/ui/multi-async-combobox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { WarningAlert } from "@/components/ui/warning-alert";
import { Asterisk, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  distributeRunCaseAssignments,
  type DistributeAssignmentsResult,
  type DistributeFacets,
} from "~/app/actions/distributeRunCaseAssignments";
import { searchProjectMembers } from "~/app/actions/searchProjectMembers";
import {
  buildConfigurationGroupMemberLabels,
  buildConfigurationGroupWhere,
  isConfigurationGroupQueryEnabled,
} from "~/lib/configurationGroupSwitcher";
import type {
  DistributePlan,
  DistributeStatusFilter,
  DistributeStrategy,
  ReassignMode,
  SkipReason,
  WeightBy,
} from "~/lib/services/distributeAssignments";

interface UserOption {
  id: string;
  name: string;
  email: string | null;
  image: string | null;
}

interface DistributeAssignmentsModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: number;
  runId: number;
  configurationGroupId: string | null;
  onDone?: () => void;
}

type Scope = "THIS_RUN" | "ALL_CONFIGS";

/** A status checkbox's key; a pending case has no status id. */
type StatusKey = number | "pending";
const DEFAULT_STATUS_KEYS: StatusKey[] = ["pending"];

export function DistributeAssignmentsModal({
  isOpen,
  onClose,
  projectId,
  runId,
  configurationGroupId,
  onDone,
}: DistributeAssignmentsModalProps) {
  const t = useTranslations();

  const errorMessage = (error: string): string => {
    switch (error) {
      case "runCompleted":
        return t("runs.distribute.errorRunCompleted");
      case "needUsers":
        return t("runs.distribute.errorNeedUsers");
      case "noAssignable":
        return t("runs.distribute.errorNoAssignable");
      default:
        return t("runs.distribute.errorGeneric");
    }
  };

  const [selectedUsers, setSelectedUsers] = useState<UserOption[]>([]);

  // MultiAsyncCombobox refetches whenever `fetchOptions` changes identity, so an
  // inline arrow would refetch on every render of this component.
  const fetchMemberOptions = useCallback(
    (query: string, page: number, pageSize: number) =>
      searchProjectMembers(projectId, query, page, pageSize),
    [projectId]
  );

  const [scope, setScope] = useState<Scope>("ALL_CONFIGS");
  const [strategy, setStrategy] =
    useState<DistributeStrategy>("SPLIT_BY_CONFIG");
  const [groupBySections, setGroupBySections] = useState(true);
  const [reassignMode, setReassignMode] =
    useState<ReassignMode>("ONLY_UNASSIGNED");
  const [weightBy, setWeightBy] = useState<WeightBy>("ESTIMATE");
  const [statusKeys, setStatusKeys] =
    useState<StatusKey[]>(DEFAULT_STATUS_KEYS);
  const [onlyManual, setOnlyManual] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [plan, setPlan] = useState<DistributePlan | null>(null);
  const [facets, setFacets] = useState<DistributeFacets | null>(null);
  const hasLoadedFacetsRef = useRef(false);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Reset state each time the modal opens.
  useEffect(() => {
    if (isOpen) {
      setSelectedUsers([]);
      setScope("ALL_CONFIGS");
      setStrategy("SPLIT_BY_CONFIG");
      setGroupBySections(true);
      setReassignMode("ONLY_UNASSIGNED");
      setWeightBy("ESTIMATE");
      setStatusKeys(DEFAULT_STATUS_KEYS);
      setOnlyManual(true);
      setPlan(null);
      setFacets(null);
      hasLoadedFacetsRef.current = false;
      setPreviewError(null);
    }
  }, [isOpen]);

  // Sibling runs when this run is part of a group. Group membership is
  // editable, so the query is scoped to this run's project — a stale or
  // hand-written group id must not reach into another project.
  const siblingQueryScope = { configurationGroupId, projectId };

  const { data: siblingRuns } = useClientQueries(schema).testRuns.useFindMany(
    {
      where: {
        ...buildConfigurationGroupWhere(siblingQueryScope),
        // Completed runs can't be modified — exclude them so "All
        // configurations" never blocks on a finished sibling config.
        isCompleted: false,
      },
      select: {
        id: true,
        name: true,
        configuration: { select: { id: true, name: true } },
      },
      // Members may share a configuration, so break ties on id for a stable
      // column order.
      orderBy: [{ configuration: { name: "asc" } }, { id: "asc" }],
    },
    { enabled: isOpen && isConfigurationGroupQueryEnabled(siblingQueryScope) }
  );

  const hasConfigGroup =
    !!configurationGroupId && (siblingRuns?.length ?? 0) > 1;

  const runIds = useMemo(() => {
    if (hasConfigGroup && scope === "ALL_CONFIGS" && siblingRuns) {
      return siblingRuns.map((r) => r.id);
    }
    return [runId];
  }, [hasConfigGroup, scope, siblingRuns, runId]);

  // Two runs in a group may share a configuration, so the column headers fall
  // back to the run name whenever the configuration alone is ambiguous.
  const configLabelByRun = useMemo(
    () =>
      buildConfigurationGroupMemberLabels(siblingRuns ?? [], {
        noConfiguration: t("common.labels.noConfiguration"),
        withMemberName: (values) =>
          t("common.labels.configurationWithName", values),
      }),
    [siblingRuns, t]
  );

  const effectiveStrategy: DistributeStrategy = hasConfigGroup
    ? strategy
    : "KEEP_CONFIGS_TOGETHER";

  const statusFilter = useMemo<DistributeStatusFilter>(
    () => ({
      includePending: statusKeys.includes("pending"),
      statusIds: statusKeys.filter(
        (key): key is number => typeof key === "number"
      ),
    }),
    [statusKeys]
  );

  // Debounced live preview via the same server action used to commit. It runs
  // before anyone is picked too: the response carries what the runs hold, which
  // the status list and the manual-only switch are built from.
  useEffect(() => {
    if (!isOpen) {
      setPlan(null);
      return;
    }
    let cancelled = false;
    setIsPreviewLoading(true);
    const handle = setTimeout(
      async () => {
        const result = await distributeRunCaseAssignments({
          runIds,
          projectId,
          options: {
            userIds: selectedUsers.map((u) => u.id),
            strategy: effectiveStrategy,
            groupBySections,
            reassignMode,
            weightBy,
            statusFilter,
            onlyManual,
          },
          dryRun: true,
        });
        if (cancelled) return;
        setPlan(result.success ? result.plan : null);
        if (result.success) {
          setFacets(result.facets);
          if (!hasLoadedFacetsRef.current) {
            // Work still to do is ticked to start with: the pending cases and
            // any recorded as Untested, whose id is only known now.
            const untestedIds = result.facets.statuses.flatMap((status) =>
              status.isUntested && status.id !== null ? [status.id] : []
            );
            if (untestedIds.length > 0) {
              setStatusKeys((current) => [
                ...current,
                ...untestedIds.filter((id) => !current.includes(id)),
              ]);
            }
          }
          hasLoadedFacetsRef.current = true;
        }
        setPreviewError(result.success ? null : result.error);
        setIsPreviewLoading(false);
      },
      hasLoadedFacetsRef.current ? 300 : 0
    );
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [
    isOpen,
    selectedUsers,
    runIds,
    projectId,
    effectiveStrategy,
    groupBySections,
    reassignMode,
    weightBy,
    statusFilter,
    onlyManual,
  ]);

  const hasAutomatedCases = (facets?.automatedCount ?? 0) > 0;

  const toggleStatusKey = (key: StatusKey, checked: boolean) =>
    setStatusKeys((current) =>
      checked
        ? [...current.filter((k) => k !== key), key]
        : current.filter((k) => k !== key)
    );

  const allStatusKeys: StatusKey[] =
    facets?.statuses.map((status) => status.id ?? "pending") ?? [];
  const allStatusesSelected =
    allStatusKeys.length > 0 &&
    allStatusKeys.every((key) => statusKeys.includes(key));

  const skippedCount = (reason: SkipReason): number =>
    plan?.skipped.filter((unit) => unit.reason === reason).length ?? 0;
  const skippedLines = [
    {
      reason: "status" as const,
      text: t("runs.distribute.previewSkippedStatus", {
        count: skippedCount("status"),
      }),
    },
    {
      reason: "automated" as const,
      text: t("runs.distribute.previewSkippedAutomated", {
        count: skippedCount("automated"),
      }),
    },
    {
      reason: "kept-assigned" as const,
      text: t("runs.distribute.previewSkippedAssigned", {
        count: skippedCount("kept-assigned"),
      }),
    },
  ].filter((line) => skippedCount(line.reason) > 0);

  const showEffort = plan?.hasEstimates ?? false;
  const showConfigColumns = runIds.length > 1;

  // Fixed widths (px) for the two pinned columns so the Cases column's sticky
  // `left` offset lines up exactly with the Team Member column's real width.
  const MEMBER_W = 210;
  const CASES_W = 72;

  const perUserById = useMemo(() => {
    const map = new Map<
      string,
      { caseCount: number; weight: number; effort: number }
    >();
    for (const p of plan?.perUser ?? []) {
      map.set(p.userId, {
        caseCount: p.caseCount,
        weight: p.weight,
        effort: p.effort,
      });
    }
    return map;
  }, [plan]);

  const configCountFor = (userId: string, rid: number): number =>
    plan?.perUserPerConfig.find((p) => p.userId === userId && p.runId === rid)
      ?.count ?? 0;

  const handleDistribute = async () => {
    setIsSubmitting(true);
    try {
      const result: DistributeAssignmentsResult =
        await distributeRunCaseAssignments({
          runIds,
          projectId,
          options: {
            userIds: selectedUsers.map((u) => u.id),
            strategy: effectiveStrategy,
            groupBySections,
            reassignMode,
            weightBy,
            statusFilter,
            onlyManual,
          },
          dryRun: false,
        });

      if (result.success) {
        toast.success(
          t("runs.distribute.success", {
            count: result.plan.assignments.length,
            users: selectedUsers.length,
          })
        );
        onDone?.();
        onClose();
      } else {
        toast.error(errorMessage(result.error));
      }
    } catch (error) {
      console.error("Error distributing assignments:", error);
      toast.error(t("runs.distribute.errorGeneric"));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={`max-h-[85vh] overflow-y-auto ${
          showConfigColumns ? "sm:max-w-[840px]" : "sm:max-w-[560px]"
        }`}
      >
        <DialogHeader>
          <DialogTitle>{t("runs.distribute.title")}</DialogTitle>
          <DialogDescription>
            {t("runs.distribute.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 gap-5 py-2">
          {/* Team members */}
          <div className="grid gap-2">
            <Label className="flex items-center">
              {t("runs.distribute.selectUsers")}
              <sup>
                <Asterisk className="h-3 w-3 text-destructive" />
              </sup>
            </Label>
            <MultiAsyncCombobox<UserOption>
              value={selectedUsers}
              onValueChange={setSelectedUsers}
              fetchOptions={fetchMemberOptions}
              renderOption={(user) => (
                <UserNameCell userId={user.id} hideLink />
              )}
              renderSelectedOption={(user) => <span>{user.name}</span>}
              getOptionValue={(user) => user.id}
              getOptionLabel={(user) => user.name}
              placeholder={t("runs.distribute.usersPlaceholder")}
              disabled={isSubmitting}
              className="w-full"
              pageSize={20}
              showTotal
            />
          </div>

          {/* Cases to include */}
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label className="flex items-center">
                {t("runs.duplicateDialog.fields.statusesToInclude.label")}
                <sup>
                  <Asterisk className="h-3 w-3 text-destructive" />
                </sup>
              </Label>
              {allStatusKeys.length > 1 && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0"
                  onClick={() =>
                    setStatusKeys(allStatusesSelected ? [] : allStatusKeys)
                  }
                  disabled={isSubmitting}
                  data-testid="distribute-status-select-all"
                >
                  {t(
                    allStatusesSelected
                      ? "common.actions.deselectAll"
                      : "common.actions.selectAll"
                  )}
                </Button>
              )}
            </div>
            {facets ? (
              <div
                className="grid max-h-40 grid-cols-1 gap-x-4 gap-y-2 overflow-y-auto rounded-md border p-2 sm:grid-cols-2"
                data-testid="distribute-status-list"
              >
                {facets.statuses.map((status) => {
                  const key: StatusKey = status.id ?? "pending";
                  const inputId = `distribute-status-${key}`;
                  return (
                    <div key={key} className="flex items-center gap-2">
                      <Checkbox
                        id={inputId}
                        data-testid={inputId}
                        checked={statusKeys.includes(key)}
                        onCheckedChange={(checked) =>
                          toggleStatusKey(key, checked === true)
                        }
                        disabled={isSubmitting}
                      />
                      <Label
                        htmlFor={inputId}
                        className="flex cursor-pointer items-center font-normal"
                      >
                        <StatusDisplay
                          name={status.name ?? t("common.status.pending")}
                          color={status.color ?? undefined}
                          variant="filled"
                          unfilled={status.id === null}
                        />
                        <span className="ms-1.5 text-muted-foreground">
                          {`(${status.count} ${t("common.plural.case", { count: status.count })})`}
                        </span>
                      </Label>
                    </div>
                  );
                })}
              </div>
            ) : previewError ? (
              <span className="text-sm text-destructive">
                {errorMessage(previewError)}
              </span>
            ) : (
              <LoadingSpinner />
            )}
          </div>

          {/* Manual only (runs holding automated cases) */}
          {hasAutomatedCases && (
            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center">
                  <Label htmlFor="distribute-only-manual">
                    {t("runs.distribute.onlyManualLabel")}
                  </Label>
                  <HelpPopover
                    helpKey={`## ${t("runs.distribute.onlyManualLabel")}\n\n${t("runs.distribute.onlyManualHint")}`}
                  />
                </div>
                <Switch
                  id="distribute-only-manual"
                  data-testid="distribute-only-manual"
                  checked={onlyManual}
                  onCheckedChange={setOnlyManual}
                  disabled={isSubmitting}
                />
              </div>
              {!onlyManual && facets?.executionInFlight && (
                <WarningAlert data-testid="distribute-execution-in-flight">
                  <TriangleAlert className="h-4 w-4" />
                  <AlertDescription>
                    {t("runs.distribute.executionInFlightHint")}
                  </AlertDescription>
                </WarningAlert>
              )}
            </div>
          )}

          {/* Scope (multi-config only) */}
          {hasConfigGroup && (
            <div className="grid gap-2">
              <Label>{t("common.fields.configurations")}</Label>
              <RadioGroup
                value={scope}
                onValueChange={(v) => setScope(v as Scope)}
                className="gap-2"
                disabled={isSubmitting}
              >
                <div className="flex items-center gap-2">
                  <RadioGroupItem
                    value="ALL_CONFIGS"
                    id="distribute-scope-all"
                  />
                  <Label
                    htmlFor="distribute-scope-all"
                    className="cursor-pointer font-normal"
                  >
                    {t("runs.distribute.scopeAllConfigs")}
                  </Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="THIS_RUN" id="distribute-scope-this" />
                  <Label
                    htmlFor="distribute-scope-this"
                    className="cursor-pointer font-normal"
                  >
                    {t("runs.distribute.scopeThisRun")}
                  </Label>
                </div>
              </RadioGroup>
            </div>
          )}

          {/* Strategy (multi-config only) */}
          {hasConfigGroup && (
            <div className="grid gap-2">
              <Label>{t("runs.distribute.strategyLabel")}</Label>
              <RadioGroup
                value={strategy}
                onValueChange={(v) => setStrategy(v as DistributeStrategy)}
                className="gap-2"
                disabled={isSubmitting}
              >
                <div className="flex items-start gap-2">
                  <RadioGroupItem
                    value="SPLIT_BY_CONFIG"
                    id="distribute-strategy-split"
                    className="mt-1"
                  />
                  <div className="flex-1">
                    <Label
                      htmlFor="distribute-strategy-split"
                      className="block cursor-pointer font-normal"
                    >
                      {t("runs.distribute.strategySplitByConfig")}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {t("runs.distribute.strategySplitByConfigHint")}
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-2">
                  <RadioGroupItem
                    value="KEEP_CONFIGS_TOGETHER"
                    id="distribute-strategy-keep"
                    className="mt-1"
                  />
                  <div className="flex-1">
                    <Label
                      htmlFor="distribute-strategy-keep"
                      className="block cursor-pointer font-normal"
                    >
                      {t("runs.distribute.strategyKeepTogether")}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {t("runs.distribute.strategyKeepTogetherHint")}
                    </p>
                  </div>
                </div>
              </RadioGroup>
            </div>
          )}

          {/* Grouping */}
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center">
              <Label htmlFor="distribute-grouping">
                {t("runs.distribute.groupingLabel")}
              </Label>
              <HelpPopover
                helpKey={`## ${t("runs.distribute.groupingLabel")}\n\n${t("runs.distribute.groupingHint")}`}
              />
            </div>
            <Switch
              id="distribute-grouping"
              checked={groupBySections}
              onCheckedChange={setGroupBySections}
              disabled={isSubmitting || effectiveStrategy === "SPLIT_BY_CONFIG"}
            />
          </div>

          {/* Balancing */}
          <div className="grid gap-2">
            <Label>{t("runs.distribute.balancingLabel")}</Label>
            <RadioGroup
              value={weightBy}
              onValueChange={(v) => setWeightBy(v as WeightBy)}
              className="gap-2"
              disabled={isSubmitting}
            >
              <div className="flex items-center gap-2">
                <RadioGroupItem
                  value="ESTIMATE"
                  id="distribute-weight-effort"
                />
                <Label
                  htmlFor="distribute-weight-effort"
                  className="cursor-pointer font-normal"
                >
                  {t("runs.distribute.balancingEffort")}
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="COUNT" id="distribute-weight-count" />
                <Label
                  htmlFor="distribute-weight-count"
                  className="cursor-pointer font-normal"
                >
                  {t("runs.distribute.balancingCount")}
                </Label>
              </div>
            </RadioGroup>
            {weightBy === "ESTIMATE" && plan?.hasEstimates === false && (
              <span className="text-xs text-muted-foreground">
                {t("runs.distribute.balancingFallbackHint")}
              </span>
            )}
          </div>

          {/* Existing assignments */}
          <div className="grid gap-2">
            <Label>{t("runs.distribute.existingLabel")}</Label>
            <RadioGroup
              value={reassignMode}
              onValueChange={(v) => setReassignMode(v as ReassignMode)}
              className="gap-2"
              disabled={isSubmitting}
            >
              <div className="flex items-center gap-2">
                <RadioGroupItem
                  value="ONLY_UNASSIGNED"
                  id="distribute-existing-unassigned"
                />
                <Label
                  htmlFor="distribute-existing-unassigned"
                  className="cursor-pointer font-normal"
                >
                  {t("runs.distribute.existingOnlyUnassigned")}
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem
                  value="REASSIGN_ALL"
                  id="distribute-existing-reassign"
                />
                <Label
                  htmlFor="distribute-existing-reassign"
                  className="cursor-pointer font-normal"
                >
                  {t("runs.distribute.existingReassignAll")}
                </Label>
              </div>
            </RadioGroup>
          </div>

          {/* Preview */}
          <div className="grid min-w-0 gap-2">
            <Label>{t("runs.distribute.previewTitle")}</Label>
            {selectedUsers.length === 0 ? (
              <span className="text-sm text-muted-foreground">
                {t("runs.distribute.previewNoUsers")}
              </span>
            ) : previewError ? (
              <span className="text-sm text-destructive">
                {errorMessage(previewError)}
              </span>
            ) : (
              <div className="min-w-0 rounded-md border">
                <div className="w-full overflow-x-auto">
                  {/* Header row — flex cells with explicit px widths so the two
                      pinned columns' sticky offsets stay exact (auto table layout
                      redistributes widths and breaks the offset). */}
                  <div className="flex w-max min-w-full border-b bg-muted text-xs font-medium">
                    <div
                      className="sticky left-0 z-10 shrink-0 bg-muted px-3 py-2 text-start"
                      style={{ width: MEMBER_W }}
                    >
                      {t("runs.distribute.previewUser")}
                    </div>
                    <div
                      className="sticky z-10 shrink-0 border-e bg-muted px-3 py-2 text-end"
                      style={{ width: CASES_W, left: MEMBER_W }}
                    >
                      {t("runs.distribute.previewCases")}
                    </div>
                    {showEffort && (
                      <div
                        className="shrink-0 px-3 py-2 text-end"
                        style={{ width: 210 }}
                      >
                        {t("common.fields.estimate")}
                      </div>
                    )}
                    {showConfigColumns &&
                      runIds.map((rid) => {
                        const name = configLabelByRun.get(rid) ?? `#${rid}`;
                        return (
                          <Tooltip key={rid}>
                            <TooltipTrigger asChild>
                              <div
                                className="shrink-0 truncate px-3 py-2 text-end"
                                style={{ width: 168 }}
                              >
                                {name}
                              </div>
                            </TooltipTrigger>
                            <TooltipContent>{name}</TooltipContent>
                          </Tooltip>
                        );
                      })}
                    <div className="flex-1" />
                  </div>
                  {/* Body rows */}
                  <div className={isPreviewLoading ? "opacity-50" : undefined}>
                    {selectedUsers.map((user) => {
                      const stat = perUserById.get(user.id);
                      return (
                        <div
                          key={user.id}
                          className="flex w-max min-w-full border-b text-sm last:border-b-0"
                        >
                          <div
                            className="sticky left-0 z-10 shrink-0 overflow-hidden bg-background px-3 py-2"
                            style={{ width: MEMBER_W }}
                          >
                            <UserNameCell userId={user.id} hideLink />
                          </div>
                          <div
                            className="sticky z-10 shrink-0 border-e bg-background px-3 py-2 text-end"
                            style={{ width: CASES_W, left: MEMBER_W }}
                            data-testid={`distribute-preview-cases-${user.id}`}
                          >
                            {stat?.caseCount ?? 0}
                          </div>
                          {showEffort && (
                            <div
                              className="shrink-0 truncate px-3 py-2 text-end"
                              style={{ width: 210 }}
                            >
                              <DurationDisplay seconds={stat?.effort ?? 0} />
                            </div>
                          )}
                          {showConfigColumns &&
                            runIds.map((rid) => (
                              <div
                                key={rid}
                                className="shrink-0 px-3 py-2 text-end text-muted-foreground"
                                style={{ width: 168 }}
                              >
                                {configCountFor(user.id, rid)}
                              </div>
                            ))}
                          <div className="flex-1" />
                        </div>
                      );
                    })}
                  </div>
                </div>
                {skippedLines.length > 0 && (
                  <div
                    className="grid gap-0.5 border-t px-3 py-2 text-xs text-muted-foreground"
                    data-testid="distribute-skipped"
                  >
                    {skippedLines.map((line) => (
                      <span key={line.reason}>{line.text}</span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="flex justify-between">
          <div></div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={isSubmitting}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              onClick={handleDistribute}
              disabled={
                isSubmitting ||
                selectedUsers.length === 0 ||
                statusKeys.length === 0 ||
                !plan ||
                plan.assignments.length === 0
              }
            >
              {isSubmitting
                ? t("runs.distribute.confirming")
                : t("common.actions.assign")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
