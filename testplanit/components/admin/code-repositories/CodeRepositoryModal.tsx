"use client";
/* eslint-disable react-hooks/incompatible-library -- This file consumes a library API (TanStack Table / TanStack Virtual / react-hook-form watch) that returns unstable function references by design; React Compiler auto-skips memoization here and the lint rule reports it. */

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { HelpPopover } from "@/components/ui/help-popover";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { Asterisk, CheckCircle, Loader2, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import * as z from "zod/v4";
import { CodeRepositoryConfigForm } from "./CodeRepositoryConfigForm";
import { apiFetch } from "~/lib/basePath";
import {
  ConnectionProjectAccessField,
  useConnectionProjectAccess,
} from "../ConnectionProjectAccess";

const PROVIDERS = [
  { value: "GITHUB", label: "GitHub" },
  { value: "GITLAB", label: "GitLab" },
  { value: "BITBUCKET", label: "Bitbucket Cloud" },
  { value: "AZURE_DEVOPS", label: "Azure DevOps" },
  { value: "GITEA", label: "Gitea / Forgejo / Gogs" },
] as const;

/**
 * The repository form. `takenNames` are the live repositories this one may
 * not be named after; the save is an upsert on the unique name so that a
 * soft-deleted repository can be recreated, and without this check the
 * same upsert would silently overwrite a live one.
 */
export function createFormSchema(
  t: (key: string) => string,
  takenNames: string[]
) {
  const taken = new Set(takenNames.map((name) => name.trim().toLowerCase()));
  return z.object({
    name: z
      .string()
      .trim()
      .min(1, t("validation.nameRequired"))
      .refine((name) => !taken.has(name.toLowerCase()), {
        message: t("validation.nameUnique"),
      }),
    provider: z.enum([
      "GITHUB",
      "GITLAB",
      "BITBUCKET",
      "AZURE_DEVOPS",
      "GITEA",
    ]),
    credentials: z.record(z.string(), z.string().optional()).optional(),
    settings: z.record(z.string(), z.string().optional()).optional(),
    isActive: z.boolean().optional(),
  });
}

type FormData = z.infer<ReturnType<typeof createFormSchema>>;

/** Optional provider fields left blank must not be stored as empty strings. */
function compactRecord(
  record: Record<string, string | undefined> | undefined
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record ?? {}).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && entry[1].trim() !== ""
    )
  );
}

interface CodeRepositoryModalProps {
  repository?: {
    id: number;
    name: string;
    provider: string;
    settings: Record<string, string> | null;
    status: string;
  };
  onClose: () => void;
  onSaved: () => void;
}

export function CodeRepositoryModal({
  repository,
  onClose,
  onSaved,
}: CodeRepositoryModalProps) {
  const tCommon = useTranslations("common");
  const t = useTranslations("admin.codeRepositories");
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    success: boolean;
    error?: string;
  } | null>(null);

  // Which projects may use the connection. Stored through its own route,
  // after the connection itself is saved.
  const tAccess = useTranslations("admin.connectionAccess");
  const projectAccess = useConnectionProjectAccess(
    "codeRepository",
    repository?.id,
    true
  );

  const { mutateAsync: upsertRepository } =
    useClientQueries(schema).codeRepository.useUpsert();
  const { mutateAsync: updateRepository } =
    useClientQueries(schema).codeRepository.useUpdate();

  const { data: liveRepositories } = useClientQueries(
    schema
  ).codeRepository.useFindMany({
    where: { isDeleted: false },
    select: { id: true, name: true },
  });
  const takenNames = useMemo(
    () =>
      (liveRepositories ?? [])
        .filter((row) => row.id !== repository?.id)
        .map((row) => row.name),
    [liveRepositories, repository?.id]
  );
  const formSchema = useMemo(
    () => createFormSchema(t, takenNames),
    [t, takenNames]
  );

  const form = useForm<FormData>({
    resolver: standardSchemaResolver(formSchema),
    defaultValues: {
      name: repository?.name ?? "",
      provider: (repository?.provider as FormData["provider"]) ?? "GITHUB",
      // Secrets never come back to the browser; on edit the fields start
      // blank and a blank field keeps the stored value.
      credentials: {},
      settings: (repository?.settings as Record<string, string>) ?? {},
      isActive: repository ? repository.status !== "INACTIVE" : true,
    },
  });

  const selectedProvider = form.watch("provider");
  const prevProvider = useRef(selectedProvider);

  // Reset credentials and settings when provider changes to clear leftover field values
  useEffect(() => {
    if (prevProvider.current !== selectedProvider) {
      prevProvider.current = selectedProvider;
      form.setValue("credentials", {});
      form.setValue("settings", {});
      setTestResult(null);
    }
  }, [selectedProvider, form]);

  const handleTestConnection = async () => {
    const values = form.getValues();
    setIsTesting(true);
    setTestResult(null);

    try {
      const body: Record<string, unknown> = {
        provider: values.provider,
        credentials: compactRecord(values.credentials),
        settings: compactRecord(values.settings),
      };
      if (repository?.id) body.repositoryId = repository.id;

      const response = await apiFetch(
        "/api/code-repositories/test-connection",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      );

      const data = await response.json();
      setTestResult(data);
    } catch {
      setTestResult({ success: false, error: t("networkError") });
    } finally {
      setIsTesting(false);
    }
  };

  const onSubmit = async (values: FormData) => {
    try {
      let savedId: number | undefined = repository?.id;
      if (repository) {
        // Map isActive → status, preserving ERROR state if admin sets active
        const newStatus = values.isActive ? "ACTIVE" : "INACTIVE";
        const typed = compactRecord(values.credentials);
        await updateRepository({
          where: { id: repository.id },
          data: {
            name: values.name,
            settings: compactRecord(values.settings),
            // Only what was retyped; the server merges it over the stored
            // secrets and encrypts the result.
            ...(Object.keys(typed).length > 0 ? { credentials: typed } : {}),
            status: newStatus as any,
          },
        });
      } else {
        const created = await upsertRepository({
          where: { name: values.name },
          create: {
            name: values.name,
            provider: values.provider,
            credentials: compactRecord(values.credentials),
            settings: compactRecord(values.settings),
            isDeleted: false,
          },
          update: {
            provider: values.provider,
            credentials: compactRecord(values.credentials),
            settings: compactRecord(values.settings),
            isDeleted: false,
          },
        });
        savedId = (created as { id?: number } | undefined)?.id;
      }
      if (
        typeof savedId === "number" &&
        !(await projectAccess.save(savedId).catch(() => false))
      ) {
        toast.error(tAccess("saveFailed"));
      }
      toast.success(
        repository ? t("repositoryUpdated") : t("repositoryCreated")
      );
      onSaved();
      onClose();
    } catch (err: any) {
      toast.error(err?.info?.message ?? t("saveFailed"));
    }
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl lg:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            {repository ? t("editTitle") : t("addTitle")}
          </DialogTitle>
        </DialogHeader>

        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(onSubmit as any)}
            className="space-y-4"
          >
            {/* The connection on the left, who can use it on the right. */}
            <div className="grid gap-6 lg:grid-cols-2 lg:gap-8">
              <div className="min-w-0 space-y-4">
                <FormField
                  control={form.control as any}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {tCommon("name")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                        <HelpPopover helpKey="codeRepository.name" />
                      </FormLabel>
                      <FormControl>
                        <Input {...field} placeholder={t("namePlaceholder")} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {!repository && (
                  <FormField
                    control={form.control as any}
                    name="provider"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center">
                          {tCommon("fields.provider")}
                          <sup>
                            <Asterisk className="h-3 w-3 text-destructive" />
                          </sup>
                          <HelpPopover helpKey="codeRepository.provider" />
                        </FormLabel>
                        <Select
                          value={field.value}
                          onValueChange={field.onChange}
                        >
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder={t("selectProvider")} />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {PROVIDERS.map((p) => (
                              <SelectItem key={p.value} value={p.value}>
                                {p.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                <CodeRepositoryConfigForm
                  editing={!!repository}
                  provider={selectedProvider}
                  form={form}
                />

                {repository && (
                  <FormField
                    control={form.control as any}
                    name="isActive"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                        <FormControl>
                          <Switch
                            checked={field.value}
                            onCheckedChange={field.onChange}
                          />
                        </FormControl>
                        <FormLabel>{tCommon("fields.isActive")}</FormLabel>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}
              </div>
              <div
                className="min-w-0 lg:border-s lg:ps-8"
                data-testid="repository-project-access-column"
              >
                <ConnectionProjectAccessField
                  kind="codeRepository"
                  value={projectAccess.value}
                  onChange={projectAccess.setValue}
                  impact={projectAccess.impact}
                  disabled={
                    form.formState.isSubmitting || projectAccess.isLoading
                  }
                />
              </div>
            </div>

            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={handleTestConnection}
                disabled={isTesting}
              >
                {isTesting && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
                {t("testConnection")}
              </Button>
              {testResult && (
                <div className="flex items-center gap-2">
                  {testResult.success ? (
                    <>
                      <CheckCircle className="h-4 w-4 text-success" />
                      <span className="text-sm text-success">
                        {t("connectionSuccess")}
                      </span>
                    </>
                  ) : (
                    <>
                      <XCircle className="h-4 w-4 text-destructive" />
                      <span className="text-sm text-destructive">
                        {testResult.error ?? t("connectionFailed")}
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting && (
                  <Loader2 className="me-2 h-4 w-4 animate-spin" />
                )}
                {repository
                  ? tCommon("actions.saveChanges")
                  : t("addRepository")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
