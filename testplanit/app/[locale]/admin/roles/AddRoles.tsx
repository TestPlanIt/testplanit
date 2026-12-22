"use client";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { FirstDefaultNotice } from "@/components/admin/FirstDefaultNotice";
import { schema } from "~/zenstack/schema";
import { ApplicationArea } from "~/zenstack/models";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm } from "react-hook-form";
import { z } from "zod/v4";

import { Button } from "@/components/ui/button";
import { SectionTitle } from "@/components/ui/typography";
import { Input } from "@/components/ui/input";

import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HelpPopover } from "@/components/ui/help-popover";
import { Switch } from "@/components/ui/switch";
import { AlertDescription, AlertTitle } from "@/components/ui/alert";
import { WarningAlert } from "@/components/ui/warning-alert";
import { Asterisk, TriangleAlert } from "lucide-react";
import { isUniqueConstraintError } from "~/lib/utils/errors";
import { RolePermissionsGrid } from "./RolePermissionsGrid";

// Helper to get enum values safely (copied from EditRoles)
const applicationAreaValues = Object.values(ApplicationArea);

// Define Zod schema for the form including permissions (copied from EditRoles)
function buildAddRoleFormSchema(t: (key: any) => string) {
  return z.object({
    name: z.string().min(1, {
      error: t("common.errors.roleNameEmpty"),
    }),
    isDefault: z.boolean(),
    permissions: z.partialRecord(
      z.enum(ApplicationArea),
      z.object({
        canAddEdit: z.boolean(),
        canDelete: z.boolean(),
        canClose: z.boolean(),
        canApprove: z.boolean(),
        canReadSensitive: z.boolean(),
      })
    ),
  });
}

type AddRoleFormData = z.infer<ReturnType<typeof buildAddRoleFormSchema>>;

interface AddRoleProps {
  open: boolean;
  onClose: () => void;
}

export function AddRole({ open, onClose }: AddRoleProps) {
  const t = useTranslations();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { mutateAsync: createRole } =
    useClientQueries(schema).roles.useCreate();

  // The first row of a catalog with no default becomes it (the DB also
  // refuses to let a catalog lose its default once it has one).
  const { data: currentDefault, isLoading: defaultLoading } = useClientQueries(
    schema
  ).roles.useFindFirst({
    where: { isDefault: true, isDeleted: false },
  });
  const mustBeDefault = !defaultLoading && !currentDefault;
  const upsertRolePermission =
    useClientQueries(schema).rolePermission.useUpsert();

  // Initialize permissions with all false values
  const initialPermissions = useMemo(
    () =>
      applicationAreaValues.reduce(
        (acc, area) => {
          acc[area] = {
            canAddEdit: false,
            canDelete: false,
            canClose: false,
            canApprove: false,
            canReadSensitive: false,
          };
          return acc;
        },
        {} as AddRoleFormData["permissions"]
      ),
    []
  );

  const formSchema = useMemo(() => buildAddRoleFormSchema(t), [t]);
  const form = useForm<AddRoleFormData>({
    resolver: standardSchemaResolver(formSchema),
    defaultValues: {
      name: "",
      isDefault: false,
      permissions: initialPermissions,
    },
  });

  const {
    control,
    setValue,
    handleSubmit,
    formState: { errors },
    setError,
  } = form;

  useEffect(() => {
    if (mustBeDefault) {
      setValue("isDefault", true);
    }
  }, [mustBeDefault, setValue]);

  async function onSubmit(data: AddRoleFormData) {
    setIsSubmitting(true);
    let newRole: { id: number } | undefined;
    try {
      // 1. Create the new Role record (without permissions). The single-default
      // DB trigger (tpl_single_default_roles) clears the previous default
      // atomically when this role is created as the default.
      newRole = await createRole({
        data: {
          name: data.name,
          isDefault: data.isDefault || mustBeDefault,
          // Permissions are NOT included here
        },
      });

      if (!newRole?.id) {
        throw new Error("Failed to create role or retrieve its ID.");
      }

      // Assign to a new const after the null check for type safety within the map
      const createdRole = newRole;

      // 3. Create RolePermission records for the new role
      const permissionPromises = applicationAreaValues.map(async (area) => {
        const perms = data.permissions[area];
        if (!perms) {
          console.warn(`Permissions data missing for area: ${area}`);
          return;
        }
        await upsertRolePermission.mutateAsync({
          where: { roleId_area: { roleId: createdRole.id, area: area } },
          create: { roleId: createdRole.id, area: area, ...perms },
          update: perms, // Effectively ignored on create, but needed for upsert args
        });
      });

      // Wait for all permission creations to complete
      await Promise.all(permissionPromises);

      onClose();
      setIsSubmitting(false);
    } catch (err: any) {
      // Error Handling (check for unique constraint, log others)
      if (isUniqueConstraintError(err)) {
        setError("name", {
          type: "custom",
          message: t("admin.roles.add.errors.nameExists"),
        });
      } else {
        console.error("Error creating role or permissions:", err);
        setError("root", {
          type: "custom",
          message: t("common.errors.unknown"),
        });
      }
      // Optional: Rollback? If role was created but permissions failed?
      // Depends on desired transactionality. For now, we show an error.
      setIsSubmitting(false);
      return;
    }
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[600px] lg:max-w-[1000px]">
        <Form {...form}>
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{t("admin.roles.add.title")}</DialogTitle>
              <DialogDescription className="sr-only">
                {t("admin.roles.add.title")}
              </DialogDescription>
            </DialogHeader>
            <FormField
              control={control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {t("common.name")}
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                    <HelpPopover helpKey="role.name" />
                  </FormLabel>
                  <FormControl>
                    <Input placeholder={t("common.name")} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={control}
              name="isDefault"
              render={({ field }) => (
                <FormItem>
                  <div className="flex flex-row items-center space-y-0 space-x-3">
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        disabled={mustBeDefault}
                      />
                    </FormControl>
                    <FormLabel className="mt-0! flex items-center">
                      {t("common.fields.default")}
                      <HelpPopover helpKey="role.isDefault" />
                    </FormLabel>
                  </div>
                  {mustBeDefault && <FirstDefaultNotice />}
                  {field.value && !mustBeDefault && (
                    <WarningAlert data-testid="role-set-default-warning">
                      <TriangleAlert className="h-4 w-4" />
                      <AlertTitle>
                        {t("admin.roles.confirmDefaultDescription")}
                      </AlertTitle>
                      <AlertDescription>
                        {t("admin.roles.defaultWarning")}
                      </AlertDescription>
                    </WarningAlert>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />
            {/* Permissions Table Section (moved here) */}
            <div className="space-y-4 border-t pt-4">
              <SectionTitle>
                {t("admin.roles.edit.permissionsTitle")}
              </SectionTitle>
              <RolePermissionsGrid />
            </div>
            <DialogFooter>
              {errors.root && (
                <div
                  className="bg-destructive p-2 text-sm text-destructive-foreground"
                  role="alert"
                >
                  {errors.root.message}
                </div>
              )}
              <Button variant="outline" type="button" onClick={onClose}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting
                  ? t("common.actions.submitting")
                  : t("common.actions.submit")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
