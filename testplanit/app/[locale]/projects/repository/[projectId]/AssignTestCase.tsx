"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { UserNameCell } from "@/components/tables/UserNameCell";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { searchProjectMembers } from "~/app/actions/searchProjectMembers";
import { invalidateRepositoryCasesQueries } from "~/hooks/useRepositoryCasesQuery";
import type { SelectedRunCase } from "~/lib/runs/fetchSelectedRunCases";

interface AssignTestCaseModalProps {
  isOpen: boolean;
  onClose: () => void;
  testRunId: number;
  testRunCaseId?: number;
  caseId: number;
  caseName: string;
  currentAssigneeId?: string | null;
  projectId: number;
  isBulkAssign?: boolean;
  selectedCases?: SelectedRunCase[];
}

/** Run cases assigned by one request. */
const RUN_CASES_PER_REQUEST = 2000;

export function AssignTestCaseModal({
  isOpen,
  onClose,
  testRunId: _testRunId,
  testRunCaseId,
  caseId: _caseId,
  caseName,
  currentAssigneeId,
  projectId,
  isBulkAssign = false,
  selectedCases = [],
}: AssignTestCaseModalProps) {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [selectedUser, setSelectedUser] = useState<{
    id: string;
    name: string;
    email: string | null;
    image: string | null;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // AsyncCombobox refetches whenever `fetchOptions` changes identity, so an
  // inline arrow would refetch on every render of this component.
  const fetchMemberOptions = useCallback(
    (query: string, page: number, pageSize: number) =>
      searchProjectMembers(projectId, query, page, pageSize),
    [projectId]
  );

  // Update mutation
  const { mutateAsync: updateTestRunCase } =
    useClientQueries(schema).testRunCases.useUpdate();
  const { mutateAsync: updateTestRunCases } =
    useClientQueries(schema).testRunCases.useUpdateMany();

  const handleAssign = async () => {
    setIsSubmitting(true);

    try {
      const selectedUserId = selectedUser?.id || null;

      if (isBulkAssign && selectedCases && selectedCases.length > 0) {
        // Bulk assignment. The server notifies the assignee once per request.
        const runCaseIds = selectedCases.flatMap((c) => c.testRunCaseId ?? []);
        let updated = 0;
        for (
          let start = 0;
          start < runCaseIds.length;
          start += RUN_CASES_PER_REQUEST
        ) {
          const result = await updateTestRunCases({
            where: {
              id: {
                in: runCaseIds.slice(start, start + RUN_CASES_PER_REQUEST),
              },
            },
            data: { assignedToId: selectedUserId },
          });
          updated += result?.count ?? 0;
        }
        // The save is over for the reader once the list shows the assignee.
        await invalidateRepositoryCasesQueries(queryClient);

        // A batch skips the cases the caller may not change, without an error.
        if (updated < runCaseIds.length) {
          toast.error(
            t("common.bulk.partialFailure", {
              failedCount: runCaseIds.length - updated,
              totalCount: runCaseIds.length,
            })
          );
          onClose();
          return;
        }

        toast.success(
          selectedUserId
            ? t("common.success.bulkAssigned", {
                count: selectedCases.length,
              })
            : t("common.success.bulkUnassigned", {
                count: selectedCases.length,
              })
        );
      } else {
        // Single case assignment
        if (!testRunCaseId) {
          toast.error(t("common.errors.missingTestRunCase"));
          return;
        }

        // The server notifies the new assignee.
        await updateTestRunCase({
          where: {
            id: testRunCaseId,
          },
          data: {
            assignedToId: selectedUserId,
          },
        });
        await invalidateRepositoryCasesQueries(queryClient);

        toast.success(
          selectedUserId
            ? t("common.success.assigned")
            : t("common.success.unassigned")
        );
      }

      onClose();
    } catch (error) {
      console.error("Error assigning user:", error);
      toast.error(t("common.errors.somethingWentWrong"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // Get the appropriate dialog description based on selection mode
  const getDialogDescription = () => {
    if (isBulkAssign && selectedCases && selectedCases.length > 0) {
      return t("common.dialogs.assignBulk.description", {
        count: selectedCases.length,
      });
    }
    return t("common.dialogs.assign.description", { testCase: caseName });
  };

  // Determine if the assign button should be disabled
  const isAssignButtonDisabled = () => {
    const selectedUserId = selectedUser?.id || null;

    if (isBulkAssign) {
      // For bulk assignment, we only care if we're submitting or if there are no selected cases
      return isSubmitting || !(selectedCases && selectedCases.length > 0);
    }

    // For single assignment, use the original logic
    return (
      isSubmitting ||
      selectedUserId === currentAssigneeId ||
      (selectedUserId === null && currentAssigneeId === null)
    );
  };

  // Add effect to handle keyboard event propagation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isOpen) {
        e.stopPropagation();
      }
    };

    if (isOpen) {
      document.addEventListener("keydown", handleKeyDown, true);
    }

    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen]);

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => !open && !isSubmitting && onClose()}
    >
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>
            {isBulkAssign
              ? t("common.dialogs.assignBulk.title")
              : t("common.dialogs.assign.title")}
          </DialogTitle>
          <DialogDescription>{getDialogDescription()}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-4">
          <div className="items-center gap-4">
            <Label className="items-center justify-between whitespace-nowrap">
              <AsyncCombobox
                value={selectedUser}
                onValueChange={setSelectedUser}
                fetchOptions={fetchMemberOptions}
                renderOption={(user) => (
                  <UserNameCell userId={user.id} hideLink />
                )}
                getOptionValue={(user) => user.id}
                placeholder={t("sessions.placeholders.selectUser")}
                disabled={isSubmitting}
                className="w-full"
                pageSize={20}
                showTotal={true}
                showUnassigned={true}
              />
            </Label>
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
              onClick={handleAssign}
              disabled={isAssignButtonDisabled()}
            >
              {isSubmitting
                ? t("common.actions.saving")
                : t("common.actions.save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
