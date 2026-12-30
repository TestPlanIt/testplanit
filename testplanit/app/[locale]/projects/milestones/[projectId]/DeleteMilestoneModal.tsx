"use client";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { Milestones } from "~/zenstack/models";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

interface DeleteMilestoneModalProps {
  milestone: Milestones;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  milestones: Milestones[];
  onDeleteSuccess?: () => void;
}

export function DeleteMilestoneModal({
  milestone,
  open,
  onOpenChange,
  milestones,
  onDeleteSuccess,
}: DeleteMilestoneModalProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { mutateAsync: updateMilestone } =
    useClientQueries(schema).milestones.useUpdate();
  const t = useTranslations("milestones.delete");
  const tCommon = useTranslations("common");

  // The caller's list holds one tab only. The descendants are taken from all
  // of the project's live milestones, open and completed, once they load.
  const { data: projectMilestones } = useClientQueries(
    schema
  ).milestones.useFindMany(
    {
      where: { projectId: milestone.projectId, isDeleted: false },
      select: { id: true, parentId: true },
    },
    { enabled: open }
  );
  const family: Array<Pick<Milestones, "id" | "parentId">> =
    projectMilestones ?? milestones;

  // Deleting a parent recursively soft-deletes every descendant (see
  // updateDescendants below) — count them so the confirmation says so.
  const descendantCount = useMemo(() => {
    let count = 0;
    const walk = (parentId: number) => {
      for (const m of family) {
        if (m.parentId === parentId) {
          count += 1;
          walk(m.id);
        }
      }
    };
    walk(milestone.id);
    return count;
  }, [milestone.id, family]);

  async function handleDelete() {
    setIsSubmitting(true);
    setError(null);
    try {
      await updateMilestone({
        where: { id: milestone.id },
        data: {
          isDeleted: true,
        },
      });

      const updateDescendants = async (parentId: number) => {
        const childMilestones = family.filter((m) => m.parentId === parentId);
        for (const child of childMilestones) {
          await updateMilestone({
            where: { id: child.id },
            data: { isDeleted: true },
          });
          await updateDescendants(child.id);
        }
      };

      await updateDescendants(milestone.id);

      if (onDeleteSuccess) {
        onDeleteSuccess();
      }

      onOpenChange(false);
    } catch {
      setError(tCommon("errors.unknown"));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="border-destructive sm:max-w-[425px] lg:max-w-[400px]">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center">
            <TriangleAlert className="me-2 h-6 w-6" />
            {t("title")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("confirmMessage", {
              name: milestone.name,
            })}
            {descendantCount > 0 && (
              <>
                {" "}
                <span className="font-semibold">
                  {t("childrenWarning", { count: descendantCount })}
                </span>
              </>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="bg-destructive p-2 text-destructive-foreground">
          {t("warning")}
        </div>
        <AlertDialogFooter>
          {error && (
            <div
              className="bg-destructive p-2 text-sm text-destructive-foreground"
              role="alert"
            >
              {error}
            </div>
          )}
          <AlertDialogCancel disabled={isSubmitting}>
            {tCommon("cancel")}
          </AlertDialogCancel>
          <Button
            variant="destructive"
            onClick={handleDelete}
            disabled={isSubmitting}
          >
            {isSubmitting
              ? tCommon("actions.deleting")
              : tCommon("actions.confirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
