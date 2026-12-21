"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import StatusDisplay from "@/components/StatusDisplay";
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
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { HelpPopover } from "@/components/ui/help-popover";
import { Switch } from "@/components/ui/switch";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { Asterisk } from "lucide-react";
import { useTranslations } from "next-intl";
import React, { useEffect, useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod/v4";
import LoadingSpinner from "~/components/LoadingSpinner";
import LoadingSpinnerAlert from "~/components/LoadingSpinnerAlert";
import { isUntestedStatus } from "~/utils/untestedStatus";

interface DuplicateTestRunDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  testRunId: number;
  testRunName: string;
  onPrepareCloneDataAndProceed: (props: AddTestRunModalInitProps) => void;
}

const FormSchema = z.object({
  statusesToInclude: z.array(z.number()),
  copyAssignments: z.boolean(),
  joinSourceGroup: z.boolean(),
});

type FormValues = z.infer<typeof FormSchema>;

export interface AddRunModalDuplicationPreset {
  originalRunId: number;
  copyAssignments: "copy" | "unassign";
  originalName: string;
  originalConfigId: number | null;
  originalMilestoneId: number | null;
  originalStateId: number | null;
  originalNote?: any;
  originalDocs?: any;
  /**
   * The user asked for the copies to join the source run's configuration
   * group instead of forming their own. `AddTestRunModal` resolves the group
   * id from this pair via `planDuplicationGroup`.
   */
  joinSourceGroup?: boolean;
  /** The source run's group at the time the duplicate options were confirmed. */
  originalConfigurationGroupId?: string | null;
}

export interface AddTestRunModalInitProps {
  initialSelectedCaseIds: number[];
  duplicationPreset: AddRunModalDuplicationPreset;
  defaultMilestoneId?: number;
}

const DuplicateTestRunDialog: React.FC<DuplicateTestRunDialogProps> = ({
  open,
  onOpenChange,
  testRunId,
  testRunName,
  onPrepareCloneDataAndProceed,
}) => {
  const t = useTranslations("runs.duplicateDialog");
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common");
  const [isSubmittingThisDialog, setIsSubmittingThisDialog] = useState(false);
  const [initialStatusesSet, setInitialStatusesSet] = useState(false);

  const form = useForm<FormValues>({
    resolver: standardSchemaResolver(FormSchema),
    defaultValues: {
      statusesToInclude: [],
      copyAssignments: false,
      // Off by default: duplicating keeps today's behaviour (the copies form
      // their own group) unless the user explicitly asks to join the source.
      joinSourceGroup: false,
    },
  });

  const { setValue, getValues, handleSubmit } = form;

  const { data: originalRunData, isLoading: isLoadingOriginalRun } =
    useClientQueries(schema).testRuns.useFindUnique(
      {
        where: { id: testRunId },
        select: {
          name: true,
          configId: true,
          milestoneId: true,
          stateId: true,
          note: true,
          docs: true,
          configurationGroupId: true,
          isCompleted: true,
          testCases: {
            where: {
              isDeleted: false,
              repositoryCase: {
                isDeleted: false,
              },
            },
            orderBy: [{ order: "asc" }, { id: "asc" }],
            select: {
              repositoryCaseId: true,
              statusId: true,
              status: { select: { systemName: true } },
              repositoryCase: {
                select: {
                  isDeleted: true,
                },
              },
              results: {
                where: { isDeleted: false },
                select: {
                  statusId: true,
                  status: { select: { systemName: true } },
                },
                orderBy: { executedAt: "desc" },
                take: 1,
              },
            },
          },
        },
      },
      { enabled: open }
    );

  const {
    data: testRunCasesDataForStatusList,
    isLoading: isLoadingCasesForStatusList,
  } = useClientQueries(schema).testRunCases.useFindMany(
    {
      where: {
        testRunId: testRunId,
        isDeleted: false,
        repositoryCase: {
          isDeleted: false,
        },
      },
      include: {
        repositoryCase: { select: { id: true } },
        status: {
          select: {
            id: true,
            name: true,
            order: true,
            systemName: true,
            color: { select: { value: true } },
          },
        },
        results: {
          where: { isDeleted: false },
          select: {
            status: {
              select: {
                id: true,
                name: true,
                order: true,
                systemName: true,
                color: { select: { value: true } },
              },
            },
          },
          orderBy: { executedAt: "desc" },
          take: 1,
        },
      },
    },
    { enabled: Boolean(open) }
  );

  const UNTESTED_STATUS_ID = 0;
  const DEFAULT_UNTESTED_COLOR = "#9ca3af";

  // A case with no status is Pending while the run is open; once the run is
  // completed it is Untested, the same as one recorded with that status, so
  // only then do the two share an entry.
  const mergeUntested = originalRunData?.isCompleted === true;

  const availableStatuses = React.useMemo(() => {
    if (!testRunCasesDataForStatusList) return [];
    const statusesMap = new Map<
      number,
      {
        id: number;
        name: string;
        order: number | null;
        colorValue: string | null;
        count: number;
      }
    >();
    let untestedCaseCount = 0;

    testRunCasesDataForStatusList.forEach((testCase) => {
      let effectiveStatus: {
        id: number;
        name: string;
        order: number | null;
        colorValue: string | null;
      } | null = null;

      if (testCase.results && testCase.results.length > 0) {
        const latestResult = testCase.results[0];
        if (
          latestResult.status &&
          !(mergeUntested && isUntestedStatus(latestResult.status))
        ) {
          effectiveStatus = {
            ...latestResult.status,
            order:
              typeof latestResult.status.order === "number"
                ? latestResult.status.order
                : Infinity,
            colorValue: latestResult.status.color?.value ?? null,
          };
        }
      } else if (
        testCase.status &&
        !(mergeUntested && isUntestedStatus(testCase.status))
      ) {
        effectiveStatus = {
          ...testCase.status,
          order:
            typeof testCase.status.order === "number"
              ? testCase.status.order
              : Infinity,
          colorValue: testCase.status.color?.value ?? null,
        };
      }

      if (effectiveStatus) {
        if (statusesMap.has(effectiveStatus.id)) {
          statusesMap.get(effectiveStatus.id)!.count++;
        } else {
          statusesMap.set(effectiveStatus.id, { ...effectiveStatus, count: 1 });
        }
      } else {
        untestedCaseCount++;
      }
    });

    const distinctStatuses = Array.from(statusesMap.values());

    if (untestedCaseCount > 0) {
      const existingUntestedFromMap = statusesMap.get(UNTESTED_STATUS_ID);
      if (existingUntestedFromMap) {
        existingUntestedFromMap.count += untestedCaseCount;
      } else {
        let alreadyPresentAsRealStatus = false;
        for (const s of distinctStatuses) {
          if (s.id === UNTESTED_STATUS_ID) {
            alreadyPresentAsRealStatus = true;
            s.count += untestedCaseCount;
            break;
          }
        }
        if (!alreadyPresentAsRealStatus) {
          distinctStatuses.push({
            id: UNTESTED_STATUS_ID,
            name: tGlobal(
              mergeUntested ? "common.labels.untested" : "common.status.pending"
            ),
            order: -1,
            colorValue: DEFAULT_UNTESTED_COLOR,
            count: untestedCaseCount,
          });
        }
      }
    }

    return distinctStatuses.sort((a, b) => {
      const orderA = a.order ?? Infinity;
      const orderB = b.order ?? Infinity;
      if (orderA !== orderB) {
        return orderA - orderB;
      }
      return a.name.localeCompare(b.name);
    });
  }, [
    testRunCasesDataForStatusList,
    mergeUntested,
    tGlobal,
    UNTESTED_STATUS_ID,
    DEFAULT_UNTESTED_COLOR,
  ]);

  useEffect(() => {
    if (open && !isLoadingCasesForStatusList && !initialStatusesSet) {
      if (availableStatuses.length > 0) {
        setValue(
          "statusesToInclude",
          availableStatuses.map((status) => status.id)
        );
      } else {
        setValue("statusesToInclude", []);
      }
      setInitialStatusesSet(true);
    }
    if (!open && initialStatusesSet) {
      setInitialStatusesSet(false);
    }
  }, [
    open,
    isLoadingCasesForStatusList,
    availableStatuses,
    setValue,
    initialStatusesSet,
  ]);

  const handleDuplicateOptionsSubmit = (data: FormValues) => {
    if (!originalRunData || !originalRunData.testCases) {
      toast.error(tCommon("errors.somethingWentWrong") + " (TRD001)");
      return;
    }
    setIsSubmittingThisDialog(true);

    try {
      const repositoryCaseIdsToDuplicate: number[] = [];
      originalRunData.testCases.forEach((tc) => {
        if (tc.repositoryCase && !tc.repositoryCase.isDeleted) {
          let effectiveStatusId: number | null = null;
          const latestResult = tc.results?.[0];
          if (latestResult?.statusId) {
            effectiveStatusId =
              mergeUntested && isUntestedStatus(latestResult.status)
                ? null
                : latestResult.statusId;
          } else if (
            tc.statusId &&
            !(mergeUntested && isUntestedStatus(tc.status))
          ) {
            effectiveStatusId = tc.statusId;
          }

          if (effectiveStatusId === null) {
            // No status: the entry labelled Pending (or Untested once the
            // run is completed)
            if (data.statusesToInclude.includes(UNTESTED_STATUS_ID)) {
              repositoryCaseIdsToDuplicate.push(tc.repositoryCaseId);
            }
          } else if (data.statusesToInclude.includes(effectiveStatusId)) {
            repositoryCaseIdsToDuplicate.push(tc.repositoryCaseId);
          }
        }
      });

      const propsForAddModal: AddTestRunModalInitProps = {
        initialSelectedCaseIds: repositoryCaseIdsToDuplicate,
        duplicationPreset: {
          originalRunId: testRunId,
          copyAssignments: data.copyAssignments ? "copy" : "unassign",
          originalName: originalRunData.name || testRunName,
          originalConfigId: originalRunData.configId,
          originalMilestoneId: originalRunData.milestoneId,
          originalStateId: originalRunData.stateId,
          originalNote: originalRunData.note,
          originalDocs: originalRunData.docs,
          joinSourceGroup: data.joinSourceGroup,
          originalConfigurationGroupId:
            originalRunData.configurationGroupId ?? null,
        },
        defaultMilestoneId: originalRunData.milestoneId ?? undefined,
      };

      onPrepareCloneDataAndProceed(propsForAddModal);
      onOpenChange(false); // This will trigger form.reset() via the Dialog's onOpenChange prop
    } catch (error) {
      console.error("Error in duplicate submission process:", error);
      toast.error(tCommon("errors.somethingWentWrong"));
    } finally {
      setIsSubmittingThisDialog(false);
    }
  };

  if (!open) return null;
  if (
    isLoadingOriginalRun ||
    (!testRunCasesDataForStatusList && isLoadingCasesForStatusList)
  ) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
          </DialogHeader>
          <div className="flex items-center justify-center p-4">
            <LoadingSpinner />
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          form.reset();
          setInitialStatusesSet(false);
        }
        onOpenChange(isOpen);
      }}
    >
      <DialogContent className="sm:max-w-[525px]">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {t.rich("description", {
              name: testRunName || "",
              nameStyle: (chunks: React.ReactNode) => (
                <span className="font-semibold">{chunks}</span>
              ),
            })}
          </DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form
            onSubmit={handleSubmit(handleDuplicateOptionsSubmit)}
            className="space-y-6"
          >
            <FormField
              control={form.control}
              name="statusesToInclude"
              render={() => (
                <FormItem>
                  <div className="mb-4">
                    <FormLabel className="flex items-center text-base">
                      {t("fields.statusesToInclude.label")}
                      {availableStatuses.length > 0 && (
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                      )}
                      <HelpPopover helpKey="testRun.duplicate.statusesToInclude" />
                    </FormLabel>
                    <FormDescription>
                      {t("fields.statusesToInclude.description")}
                    </FormDescription>
                  </div>
                  {isLoadingCasesForStatusList ? (
                    <LoadingSpinnerAlert />
                  ) : availableStatuses.length > 0 ? (
                    <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border p-2 pe-2">
                      {availableStatuses.map((status) => (
                        <FormField
                          key={status.id}
                          control={form.control}
                          name="statusesToInclude"
                          render={({ field: statusField }) => {
                            return (
                              <FormItem
                                key={status.id}
                                className="flex flex-row items-center space-y-0 space-x-2"
                              >
                                <FormControl>
                                  <Checkbox
                                    checked={statusField.value?.includes(
                                      status.id
                                    )}
                                    onCheckedChange={(checked) => {
                                      return checked
                                        ? statusField.onChange([
                                            ...(statusField.value || []),
                                            status.id,
                                          ])
                                        : statusField.onChange(
                                            statusField.value?.filter(
                                              (value) => value !== status.id
                                            )
                                          );
                                    }}
                                    disabled={isSubmittingThisDialog}
                                  />
                                </FormControl>
                                <FormLabel className="flex items-center font-normal">
                                  <StatusDisplay
                                    name={status.name}
                                    color={
                                      status.colorValue ||
                                      DEFAULT_UNTESTED_COLOR
                                    }
                                    variant="filled"
                                    unfilled={
                                      status.id === UNTESTED_STATUS_ID &&
                                      !mergeUntested
                                    }
                                  />
                                  <span className="ms-1.5 text-muted-foreground">
                                    {`(${status.count} ${tCommon("plural.case", { count: status.count })})`}
                                  </span>
                                </FormLabel>
                              </FormItem>
                            );
                          }}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {t("fields.statusesToInclude.noStatusesRecorded")}
                    </p>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="copyAssignments"
              render={({ field }) => (
                <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                  <div className="space-y-0.5">
                    <FormLabel className="flex items-center text-base">
                      {t("fields.copyAssignments.label")}
                      <HelpPopover helpKey="testRun.duplicate.copyAssignments" />
                    </FormLabel>
                    <FormDescription>
                      {field.value
                        ? t("fields.copyAssignments.assign")
                        : t("fields.copyAssignments.unassign")}
                    </FormDescription>
                  </div>
                  <FormControl>
                    <Switch
                      id="copy-assignments-switch"
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      disabled={isSubmittingThisDialog}
                      aria-label={t("fields.copyAssignments.label")}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="joinSourceGroup"
              render={({ field }) => (
                <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                  <div className="space-y-0.5">
                    <FormLabel className="flex items-center text-base">
                      {tCommon("configurationGroup.title")}
                      <HelpPopover helpKey="testRun.duplicate.configurationGroup" />
                    </FormLabel>
                    <FormDescription>
                      {field.value
                        ? t("fields.configurationGroup.join")
                        : t("fields.configurationGroup.separate")}
                    </FormDescription>
                  </div>
                  <FormControl>
                    <Switch
                      id="join-configuration-group-switch"
                      data-testid="join-configuration-group-switch"
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      disabled={isSubmittingThisDialog}
                      aria-label={tCommon("configurationGroup.title")}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={isSubmittingThisDialog}
              >
                {tCommon("cancel")}
              </Button>
              <Button
                type="submit"
                disabled={
                  isSubmittingThisDialog ||
                  isLoadingCasesForStatusList ||
                  isLoadingOriginalRun ||
                  (availableStatuses.length > 0 &&
                    (getValues("statusesToInclude") || []).length === 0)
                }
              >
                {isSubmittingThisDialog ? (
                  <div className="flex items-center justify-center gap-1">
                    <LoadingSpinner />
                    {tCommon("actions.next")}
                  </div>
                ) : (
                  tCommon("actions.next")
                )}
              </Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
};

export default DuplicateTestRunDialog;
