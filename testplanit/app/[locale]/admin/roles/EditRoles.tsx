"use client";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { ApplicationArea } from "~/zenstack/models";
import type { Roles } from "~/zenstack/models";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";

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
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { AlertDescription, AlertTitle } from "@/components/ui/alert";
import { WarningAlert } from "@/components/ui/warning-alert";
import { Asterisk, TriangleAlert } from "lucide-react";
import { isUniqueConstraintError } from "~/lib/utils/errors";
import { RolePermissionsGrid } from "./RolePermissionsGrid";

// Helper to get enum values safely
const applicationAreaValues = Object.values(ApplicationArea);

interface EditRoleProps {
  role: Roles;
  open: boolean;
  onClose: () => void;
}

// Define Zod schema for the form including permissions
function buildEditRoleFormSchema(t: (key: any) => string) {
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

type EditRoleFormData = z.infer<ReturnType<typeof buildEditRoleFormSchema>>;

export function EditRole({ role, open, onClose }: EditRoleProps) {
  const t = useTranslations();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { mutateAsync: updateRole } =
    useClientQueries(schema).roles.useUpdate();
  const { mutateAsync: upsertRolePermission } =
    useClientQueries(schema).rolePermission.useUpsert();

  // Fetch existing permissions for this role
  const { data: existingPermissions, isLoading: isLoadingPermissions } =
    useClientQueries(schema).rolePermission.useFindMany({
      where: { roleId: role.id },
    });

  // Prepare default form values, including permissions
  const defaultFormValues = useMemo(() => {
    // Initialize all areas with default false values first
    const initialPermissions = applicationAreaValues.reduce(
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
      {} as EditRoleFormData["permissions"]
    );

    // Populate with existing permissions, overwriting defaults
    existingPermissions?.forEach((perm) => {
      // Check if the area from the DB is a valid key in our enum-based object
      if (perm.area in initialPermissions) {
        initialPermissions[perm.area] = {
          canAddEdit: perm.canAddEdit,
          canDelete: perm.canDelete,
          canClose: perm.canClose,
          canApprove: perm.canApprove,
          canReadSensitive: perm.canReadSensitive,
        };
      }
    });

    return {
      name: role.name,
      isDefault: role.isDefault,
      permissions: initialPermissions, // Should now match the required type
    };
  }, [role.name, role.isDefault, existingPermissions]);

  const formSchema = useMemo(() => buildEditRoleFormSchema(t), [t]);
  const form = useForm<EditRoleFormData>({
    resolver: standardSchemaResolver(formSchema),
    defaultValues: defaultFormValues, // Use pre-calculated defaults
  });
  const {
    control,
    reset,
    handleSubmit,
    formState: { errors },
    setError,
  } = form;

  // Reset the form ONCE per dialog open — when existingPermissions first
  // resolves. Re-running reset on every defaultFormValues identity change
  // wipes mid-edit input if React Query refetches in the background and
  // returns a new array reference (same values, fresh ref). A ref guard
  // ensures we only seed the form once per mount, and keepDirtyValues keeps
  // anything the user typed (e.g. a new name) while permissions were loading.
  const hasSeededRef = useRef(false);
  useEffect(() => {
    if (!isLoadingPermissions && !hasSeededRef.current) {
      reset(defaultFormValues, { keepDirtyValues: true });
      hasSeededRef.current = true;
    }
  }, [defaultFormValues, reset, isLoadingPermissions]);

  async function onSubmit(data: EditRoleFormData) {
    setIsSubmitting(true);
    try {
      // 1. Update Role name and isDefault status. The single-default DB trigger
      // (tpl_single_default_roles) clears the previous default atomically.
      await updateRole({
        where: { id: role.id },
        data: {
          name: data.name,
          isDefault: data.isDefault,
        },
      });

      // 2. Upsert permissions for each ApplicationArea
      const permissionPromises = applicationAreaValues.map(async (area) => {
        const perms = data.permissions[area];
        if (!perms) {
          // Should not happen with current default value logic, but good practice
          console.warn(`Permissions data missing for area: ${area}`);
          return;
        }
        await upsertRolePermission({
          where: { roleId_area: { roleId: role.id, area: area } },
          create: { roleId: role.id, area: area, ...perms },
          update: perms, // Update with the submitted values
        });
      });

      // Wait for all permission updates to complete
      await Promise.all(permissionPromises);

      onClose();
      setIsSubmitting(false);
    } catch (err: any) {
      // Handle potential errors (e.g., unique constraint on name)
      if (isUniqueConstraintError(err)) {
        setError("name", {
          type: "custom",
          message: t("admin.roles.add.errors.nameExists"),
        });
      } else {
        console.error("Error updating role or permissions:", err); // Log other errors
        setError("root", {
          type: "custom",
          message: t("common.errors.unknown"),
        });
      }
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
              <DialogTitle>{t("admin.roles.edit.title")}</DialogTitle>
              <DialogDescription className="sr-only">
                {t("admin.roles.edit.title")}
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
                    <Input {...field} />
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
                        disabled={role.isDefault}
                      />
                    </FormControl>
                    <FormLabel className="mt-0! flex items-center">
                      {t("common.fields.default")}
                      <HelpPopover helpKey="role.isDefault" />
                    </FormLabel>
                  </div>
                  {role.isDefault ? (
                    <WarningAlert data-testid="role-default-locked-warning">
                      <TriangleAlert className="h-4 w-4" />
                      <AlertTitle>{t("common.fields.defaultRole")}</AlertTitle>
                      <AlertDescription>
                        {t("admin.roles.defaultLockedDescription")}
                      </AlertDescription>
                    </WarningAlert>
                  ) : (
                    field.value && (
                      <WarningAlert data-testid="role-set-default-warning">
                        <TriangleAlert className="h-4 w-4" />
                        <AlertTitle>
                          {t("admin.roles.confirmDefaultDescription")}
                        </AlertTitle>
                        <AlertDescription>
                          {t("admin.roles.defaultWarning")}
                        </AlertDescription>
                      </WarningAlert>
                    )
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Permissions Section */}
            <div className="space-y-4 border-t pt-4">
              <SectionTitle>
                {t("admin.roles.edit.permissionsTitle")}
              </SectionTitle>
              {isLoadingPermissions ? (
                // Loading Skeleton
                <div className="space-y-3">
                  {applicationAreaValues.map((area) => (
                    <div
                      key={area}
                      className="flex items-center justify-between"
                    >
                      <Skeleton className="h-5 w-1/3" />
                      <div className="flex gap-4">
                        <Skeleton className="h-5 w-16" />
                        <Skeleton className="h-5 w-16" />
                        <Skeleton className="h-5 w-16" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <RolePermissionsGrid />
              )}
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
