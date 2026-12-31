"use client";
/* eslint-disable react-hooks/incompatible-library -- This file consumes a library API (TanStack Table / TanStack Virtual / react-hook-form watch) that returns unstable function references by design; React Compiler auto-skips memoization here and the lint rule reports it. */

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
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApplicationArea, type TestCaseParameter } from "~/zenstack/models";
import { useQueryClient } from "@tanstack/react-query";
import { Asterisk } from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { apiFetch } from "~/lib/basePath";
import { LookupDatasetSelect } from "./LookupDatasetSelect";
import { ParameterDefaultInput } from "./ParameterDefaultInput";
import {
  parameterDefinitionPayload,
  type ParameterDefinitionValues,
} from "./parameterDefinition";

export interface ParameterEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  caseId: number;
  projectId: number;
  parameter: TestCaseParameter;
}

type FormValues = ParameterDefinitionValues;

function defaultsFromParameter(p: TestCaseParameter): FormValues {
  const isInline =
    p.type === "SELECT" &&
    Array.isArray(p.allowedValuesJson) &&
    p.lookupDataSetId == null;
  const allowedLines = Array.isArray(p.allowedValuesJson)
    ? (p.allowedValuesJson as string[]).join("\n")
    : "";
  const defaultValueStr =
    p.defaultValue == null
      ? ""
      : typeof p.defaultValue === "string"
        ? p.defaultValue
        : JSON.stringify(p.defaultValue);
  return {
    type: p.type,
    defaultValue: defaultValueStr,
    required: p.required,
    sensitive: p.sensitive,
    selectSource:
      p.type === "SELECT"
        ? p.lookupDataSetId != null
          ? "lookup"
          : "inline"
        : "inline",
    allowedValuesText: isInline ? allowedLines : "",
    lookupDataSetId: p.lookupDataSetId,
  };
}

export function ParameterEditDialog({
  open,
  onOpenChange,
  caseId,
  projectId,
  parameter,
}: ParameterEditDialogProps) {
  const t = useTranslations("parameters");
  const tCommon = useTranslations("common");
  const tGlobal = useTranslations();
  const queryClient = useQueryClient();
  const [submitting, setSubmitting] = useState(false);

  const { data: session } = useSession();
  const { permissions: restrictedFields } = useProjectPermissions(
    projectId,
    ApplicationArea.TestCaseRestrictedFields
  );
  const maySwitchSensitiveOff =
    !parameter.sensitive ||
    session?.user?.access === "ADMIN" ||
    restrictedFields?.canReadSensitive === true;

  const form = useForm<FormValues>({
    defaultValues: defaultsFromParameter(parameter),
    mode: "onSubmit",
  });

  useEffect(() => {
    if (open) {
      form.reset(defaultsFromParameter(parameter));
    }
  }, [open, parameter, form]);

  const type = form.watch("type");
  const selectSource = form.watch("selectSource");
  const allowedValuesText = form.watch("allowedValuesText");

  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (values: FormValues) => {
    const definition = parameterDefinitionPayload(values);
    if (!definition.ok) {
      setError(tGlobal(definition.error));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch(
        `/api/repository/cases/${caseId}/parameters/${parameter.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(definition.payload),
        }
      );
      if (!res.ok) {
        let message: string | undefined;
        try {
          const errBody = await res.json();
          message = errBody?.error;
        } catch {
          message = undefined;
        }
        toast.error(t("editError"), { description: message });
        return;
      }
      toast.success(t("editSuccess", { name: parameter.name }));
      void queryClient.invalidateQueries({
        queryKey: ["zenstack", "TestCaseParameter"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["zenstack", "RepositoryCases"],
      });
      onOpenChange(false);
    } catch {
      toast.error(t("editError"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-2xl"
        data-testid="parameter-edit-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {t("editDialogTitle", { name: parameter.name })}
          </DialogTitle>
          <DialogDescription>{t("editDialogDescription")}</DialogDescription>
        </DialogHeader>

        <form
          onSubmit={form.handleSubmit(onSubmit)}
          className="flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="text-xs font-medium">{tCommon("name")}</label>
              <Input value={parameter.name} disabled className="font-mono" />
              <p className="mt-1 text-xs text-muted-foreground">
                {t("editDialogRenameHint")}
              </p>
            </div>

            <div>
              <label
                className="flex items-center text-xs font-medium"
                htmlFor="parameter-edit-type"
              >
                {tCommon("fields.type")}
                <sup>
                  <Asterisk className="h-3 w-3 text-destructive" />
                </sup>
              </label>
              <Controller
                control={form.control}
                name="type"
                render={({ field }) => (
                  <Select
                    value={field.value}
                    onValueChange={(v) =>
                      field.onChange(v as FormValues["type"])
                    }
                  >
                    <SelectTrigger
                      id="parameter-edit-type"
                      data-testid="parameter-edit-type"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="STRING">{"STRING"}</SelectItem>
                      <SelectItem value="INTEGER">{"INTEGER"}</SelectItem>
                      <SelectItem value="BOOLEAN">{"BOOLEAN"}</SelectItem>
                      <SelectItem value="SELECT">{"SELECT"}</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
            </div>

            <div>
              <label
                className="text-xs font-medium"
                htmlFor="parameter-edit-default"
              >
                {tCommon("fields.default")}
              </label>
              <Controller
                control={form.control}
                name="defaultValue"
                render={({ field }) => (
                  <ParameterDefaultInput
                    id="parameter-edit-default"
                    type={type}
                    selectSource={selectSource}
                    allowedValuesText={allowedValuesText}
                    value={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
            </div>
          </div>

          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <Controller
                control={form.control}
                name="required"
                render={({ field }) => (
                  <Checkbox
                    id="parameter-edit-required"
                    data-testid="parameter-edit-required"
                    checked={field.value}
                    onCheckedChange={(v) => field.onChange(Boolean(v))}
                  />
                )}
              />
              <label
                htmlFor="parameter-edit-required"
                className="text-xs font-medium"
              >
                {tCommon("fields.required")}
              </label>
            </div>

            <div className="flex items-center gap-2">
              <Controller
                control={form.control}
                name="sensitive"
                render={({ field }) => (
                  <Checkbox
                    id="parameter-edit-sensitive"
                    data-testid="parameter-edit-sensitive"
                    checked={field.value}
                    disabled={!maySwitchSensitiveOff}
                    title={
                      maySwitchSensitiveOff
                        ? undefined
                        : t("datasetSensitiveDeniedTooltip")
                    }
                    onCheckedChange={(v) => field.onChange(Boolean(v))}
                  />
                )}
              />
              <label
                htmlFor="parameter-edit-sensitive"
                className="text-xs font-medium"
              >
                {t("formSensitive")}
              </label>
            </div>
          </div>

          {type === "SELECT" && (
            <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3">
              <Controller
                control={form.control}
                name="selectSource"
                render={({ field }) => (
                  <RadioGroup
                    value={field.value}
                    onValueChange={(v) =>
                      field.onChange(v as FormValues["selectSource"])
                    }
                    className="flex gap-4"
                  >
                    <div className="flex items-center gap-2">
                      <RadioGroupItem
                        value="inline"
                        id="parameter-edit-source-inline"
                        data-testid="parameter-edit-source-inline"
                      />
                      <label
                        htmlFor="parameter-edit-source-inline"
                        className="text-xs font-medium"
                      >
                        {t("selectSourceInline")}
                      </label>
                    </div>
                    <div className="flex items-center gap-2">
                      <RadioGroupItem
                        value="lookup"
                        id="parameter-edit-source-lookup"
                        data-testid="parameter-edit-source-lookup"
                      />
                      <label
                        htmlFor="parameter-edit-source-lookup"
                        className="text-xs font-medium"
                      >
                        {t("selectSourceLookup")}
                      </label>
                    </div>
                  </RadioGroup>
                )}
              />

              {selectSource === "inline" ? (
                <div>
                  <label
                    className="text-xs font-medium"
                    htmlFor="parameter-edit-allowed-values"
                  >
                    {t("selectAllowedValuesLabel")}
                  </label>
                  <Textarea
                    id="parameter-edit-allowed-values"
                    data-testid="parameter-edit-allowed-values"
                    rows={3}
                    {...form.register("allowedValuesText")}
                  />
                </div>
              ) : (
                <div>
                  <label
                    className="flex items-center text-xs font-medium"
                    htmlFor="parameter-edit-lookup-dataset"
                  >
                    {t("selectLookupDataSetLabel")}
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                  </label>
                  <Controller
                    control={form.control}
                    name="lookupDataSetId"
                    render={({ field }) => (
                      <LookupDatasetSelect
                        id="parameter-edit-lookup-dataset"
                        projectId={projectId}
                        value={field.value}
                        onChange={field.onChange}
                      />
                    )}
                  />
                </div>
              )}
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="text-xs text-destructive"
              data-testid="parameter-edit-error"
            >
              {error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              data-testid="parameter-edit-cancel"
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="submit"
              disabled={submitting}
              data-testid="parameter-edit-submit"
            >
              {t("editDialogSave")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
