"use client";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { useState } from "react";
import { Variant } from "./Categories";

import { useTranslations } from "next-intl";
import { useForm } from "react-hook-form";

import { Button } from "@/components/ui/button";
import { TriangleAlert } from "lucide-react";

import { Form } from "@/components/ui/form";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface DeleteVariantModalProps {
  variant: Variant;
  open: boolean;
  onClose: () => void;
  onDelete: (variantId: number) => void;
}

export function DeleteVariantModal({
  variant,
  open,
  onClose,
  onDelete,
}: DeleteVariantModalProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { mutateAsync: updateConfigVariants } =
    useClientQueries(schema).configVariants.useUpdate();
  const { mutateAsync: updateManyConfigurations } =
    useClientQueries(schema).configurations.useUpdateMany();
  const t = useTranslations("admin.configurations.variants.delete");
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common");

  const form = useForm();
  const {
    formState: { errors },
  } = form;

  async function onSubmit() {
    setIsSubmitting(true);
    try {
      await updateManyConfigurations({
        where: {
          variants: {
            some: {
              variantId: variant.id,
            },
          },
        },
        data: { isDeleted: true },
      });
      await updateConfigVariants({
        where: { id: variant.id },
        data: { isDeleted: true },
      });

      setIsSubmitting(false);
      onDelete(variant.id!);
      onClose();
    } catch (err: any) {
      console.error(
        `Failed during deletion process for variant ID: ${variant.id}`,
        err
      );
      form.setError("root", {
        type: "custom",
        message: tGlobal("common.errors.unknown"),
      });
      setIsSubmitting(false);
      return;
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={onClose}>
      <AlertDialogContent className="border-destructive sm:max-w-[425px] lg:max-w-[400px]">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center">
                <TriangleAlert className="me-2 h-6 w-6" />
                {t("title")}
              </AlertDialogTitle>
            </AlertDialogHeader>
            <AlertDialogDescription asChild>
              <div>
                {t.rich("message", {
                  name: variant.name,
                  strong: (chunks) => (
                    <strong className="break-all">{chunks}</strong>
                  ),
                })}
              </div>
            </AlertDialogDescription>
            <div className="bg-destructive p-2 text-destructive-foreground">
              {tGlobal("runs.delete.warning")}
            </div>
            <div>{t("suggestion")}</div>
            <AlertDialogFooter>
              {errors.root && (
                <div
                  className="bg-destructive p-2 text-sm text-destructive-foreground"
                  role="alert"
                >
                  {tGlobal("common.errors.unknown")}
                </div>
              )}
              <AlertDialogCancel type="button" onClick={onClose}>
                {tCommon("cancel")}
              </AlertDialogCancel>
              <Button
                type="submit"
                disabled={isSubmitting}
                variant="destructive"
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {isSubmitting
                  ? tCommon("actions.deleting")
                  : tCommon("actions.delete")}
              </Button>
            </AlertDialogFooter>
          </form>
        </Form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
