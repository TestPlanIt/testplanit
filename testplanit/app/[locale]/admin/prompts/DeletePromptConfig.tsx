"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { PromptConfig } from "~/zenstack/models";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

interface DeletePromptConfigProps {
  config: PromptConfig;
  open: boolean;
  onClose: () => void;
}

export function DeletePromptConfig({
  config,
  open,
  onClose,
}: DeletePromptConfigProps) {
  const t = useTranslations("admin.prompts.delete");
  const tCommon = useTranslations("common");
  const [loading, setLoading] = useState(false);

  const { mutateAsync: updatePromptConfig } =
    useClientQueries(schema).promptConfig.useUpdate();
  const { mutateAsync: updateManyProjects } =
    useClientQueries(schema).projects.useUpdateMany();
  const { mutateAsync: updateManyTemplates } =
    useClientQueries(schema).templates.useUpdateMany();

  const handleDelete = async () => {
    setLoading(true);

    try {
      // Unassign any projects using this config (set to null = use system default)
      await updateManyProjects({
        where: { promptConfigId: config.id },
        data: { promptConfigId: null },
      });
      // And any templates that name it (null = the project's configuration)
      await updateManyTemplates({
        where: { promptConfigId: config.id },
        data: { promptConfigId: null },
      });

      // Soft delete the prompt config
      await updatePromptConfig({
        where: { id: config.id },
        data: { isDeleted: true },
      });

      toast.success(tCommon("fields.success"));

      onClose();
    } catch (error: any) {
      console.error("Error deleting prompt config:", error);
      toast.error(tCommon("errors.error"), {
        description:
          error?.info?.message || error?.message || tCommon("errors.error"),
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !loading) onClose();
      }}
    >
      <AlertDialogContent className="border-destructive">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t.rich("confirmMessage", {
              name: config.name,
              strong: (chunks: any) => (
                <span className="font-bold break-all">{chunks}</span>
              ),
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="rounded border border-yellow-300 bg-yellow-100 p-3 text-yellow-900 dark:border-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-200">
          <p className="text-sm">{t("warning")}</p>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={loading}>
            {tCommon("cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={(event) => {
              event.preventDefault();
              void handleDelete();
            }}
            disabled={loading}
          >
            {loading && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {tCommon("actions.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
