"use client";
/* eslint-disable react-hooks/incompatible-library */
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { ProjectAccessType } from "~/zenstack/models";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm, type UseFormReturn } from "react-hook-form";
import { z } from "zod/v4";
import { optionalImageUrlSchema } from "~/lib/schemas/imageUrl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HelpPopover } from "@/components/ui/help-popover";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

import { Asterisk, Star } from "lucide-react";

import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";

import { DatePickerField } from "@/components/forms/DatePickerField";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import UploadProjectIcon from "@/components/UploadProjectIcon";
import { toast } from "sonner";
import { ExtendedProjects } from "./columns";
import { ProjectGroupPermissions } from "./ProjectGroupPermissions";
import { ProjectUserPermissions } from "./ProjectUserPermissions";
import { isUniqueConstraintError } from "~/lib/utils/errors";
import {
  buildProjectAccessFormState,
  useSaveProjectAccess,
  type ProjectAccessFormData,
  type ProjectAccessFormEntry,
} from "~/hooks/useProjectAccessForm";

export type EditProjectTab = "details" | "users" | "groups";

interface EditProjectModalProps {
  project: ExtendedProjects;
  isOpen: boolean;
  onClose: () => void;
  initialTab?: EditProjectTab;
}

function buildEditProjectFormSchema(t: (key: any) => string) {
  return z.object({
    iconUrl: optionalImageUrlSchema,
    name: z.string().min(1, {
      error: t("common.errors.projectNameRequired"),
    }),
    note: z.string().optional(),
    isCompleted: z.boolean(),
    completedAt: z.date().optional().nullable(),
    defaultAccessType: z.enum(ProjectAccessType),
    defaultRoleId: z.string().nullable(),
    userPermissions: z
      .record(
        z.string(),
        z.object({
          accessType: z.string(),
          roleId: z.string().nullable(),
        })
      )
      .optional(),
    groupPermissions: z
      .record(
        z.string(),
        z.object({
          accessType: z.string(),
          roleId: z.string().nullable(),
        })
      )
      .optional(),
  });
}

type UserPermissionFormState = ProjectAccessFormEntry;
type GroupPermissionFormState = ProjectAccessFormEntry;

// Use inferred type from Zod schema directly
type EditProjectFormData = z.infer<
  ReturnType<typeof buildEditProjectFormSchema>
>;

// --- Export Types Needed by Child Component ---
export type {
  EditProjectFormData,
  UserPermissionFormState,
  GroupPermissionFormState,
};

export function EditProjectModal({
  project,
  isOpen,
  onClose,
  initialTab = "details",
}: EditProjectModalProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activeTab, setActiveTab] = useState<string>(initialTab);

  const { mutateAsync: updateProject } =
    useClientQueries(schema).projects.useUpdate();
  const { data: roles, isLoading: rolesLoading } = useClientQueries(
    schema
  ).roles.useFindMany(
    {
      where: { isDeleted: false },
      orderBy: { name: "asc" },
    },
    { enabled: isOpen }
  );

  const { data: userPermissionsData, isLoading: userPermsLoading } =
    useClientQueries(schema).userProjectPermission.useFindMany(
      {
        where: { projectId: project.id },
      },
      { enabled: isOpen }
    );
  const { data: groupPermissionsData } = useClientQueries(
    schema
  ).groupProjectPermission.useFindMany(
    {
      where: { projectId: project.id },
      include: { group: true, role: true },
    },
    { enabled: isOpen }
  );

  const { data: projectAssignments, isLoading: assignmentsLoading } =
    useClientQueries(schema).projectAssignment.useFindMany(
      {
        where: { projectId: project.id },
        select: { userId: true },
      },
      { enabled: isOpen }
    );

  const { data: allUsers, isLoading: allUsersLoading } = useClientQueries(
    schema
  ).user.useFindMany(
    {
      where: { isActive: true, isDeleted: false },
      include: { role: true },
      orderBy: { name: "asc" },
    },
    { enabled: isOpen }
  );

  const { data: allGroups, isLoading: groupsLoading } = useClientQueries(
    schema
  ).groups.useFindMany(
    {
      where: { isDeleted: false },
      orderBy: { name: "asc" },
      include: {
        assignedUsers: {
          where: { user: { isActive: true, isDeleted: false } },
          select: { userId: true },
        },
      },
    },
    { enabled: isOpen }
  );

  const saveProjectAccess = useSaveProjectAccess(project.id);

  const handleCancel = () => onClose();

  const t = useTranslations("admin.projects.edit");
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common");

  // Use inferred type for useForm
  const formSchema = useMemo(
    () => buildEditProjectFormSchema(tGlobal),
    [tGlobal]
  );
  const form = useForm<EditProjectFormData>({
    resolver: standardSchemaResolver(formSchema),
    defaultValues: {
      iconUrl: project.iconUrl ?? null,
      name: project.name ?? "",
      note: project.note ?? "",
      isCompleted: project.isCompleted ?? false,
      completedAt: project.completedAt ?? null,
      defaultAccessType:
        project.defaultAccessType ?? ProjectAccessType.GLOBAL_ROLE,
      defaultRoleId: project.defaultRoleId?.toString() ?? "NONE",
      userPermissions: {},
      groupPermissions: {},
    },
  });

  const {
    watch,
    setValue,
    control,
    formState: { errors },
    reset,
    handleSubmit,
    setError,
    getValues,
  } = form;

  // The access editors read and write only the two permission maps, a slice
  // of this form.
  const accessForm = { control, setValue, watch, getValues } as unknown as Pick<
    UseFormReturn<ProjectAccessFormData>,
    "control" | "setValue" | "watch" | "getValues"
  >;

  const isCompleted = watch("isCompleted");
  const defaultAccessType = watch("defaultAccessType");

  // Store initial permissions to compare against on submit
  const [initialUserPermissions, setInitialUserPermissions] = useState<Record<
    string,
    UserPermissionFormState
  > | null>(null);
  const [initialGroupPermissions, setInitialGroupPermissions] = useState<Record<
    string,
    GroupPermissionFormState
  > | null>(null);

  // --- Effect to Reset Form when Project or Permissions Data Changes ---
  const filledForProjectRef = useRef<number | null>(null);
  useEffect(() => {
    // Filled once: a later refresh of any of these lists must not replace
    // what has been typed or picked.
    if (filledForProjectRef.current === project?.id) return;
    // Wait for project, assignments, and initial permissions data to load
    if (
      project &&
      projectAssignments &&
      userPermissionsData &&
      groupPermissionsData &&
      allGroups
    ) {
      const {
        userPermissions: processedUserPerms,
        groupPermissions: processedGroupPerms,
      } = buildProjectAccessFormState({
        assignments: projectAssignments,
        userPermissions: userPermissionsData,
        groupPermissions: groupPermissionsData,
        groups: allGroups,
      });

      filledForProjectRef.current = project.id;
      reset(
        {
          iconUrl: project.iconUrl ?? null,
          name: project.name ?? "",
          note: project.note ?? "",
          isCompleted: project.isCompleted ?? false,
          completedAt: project.completedAt ?? null,
          defaultAccessType:
            project.defaultAccessType ?? ProjectAccessType.GLOBAL_ROLE,
          defaultRoleId: project.defaultRoleId?.toString() ?? "NONE",
          userPermissions: processedUserPerms,
          groupPermissions: processedGroupPerms,
        },
        { keepDirtyValues: true }
      );

      // Store the initial state *after* processing and setting defaults
      setInitialUserPermissions(processedUserPerms);
      setInitialGroupPermissions(processedGroupPerms);
    }
  }, [
    project,
    reset,
    userPermissionsData,
    projectAssignments,
    groupPermissionsData,
    allGroups,
  ]);

  useEffect(() => {
    if (defaultAccessType !== ProjectAccessType.SPECIFIC_ROLE) {
      setValue("defaultRoleId", "NONE");
    }
  }, [defaultAccessType, setValue]);

  useEffect(() => {
    if (!isCompleted) {
      setValue("completedAt", null);
    }
  }, [isCompleted, setValue]);

  // --- onSubmit (use inferred type) ---
  async function onSubmit(data: EditProjectFormData) {
    // --- Pre-checks ---
    if (!initialUserPermissions) {
      console.error("Initial user permissions not loaded.");
      toast.error(tCommon("errors.unknown"));
      return;
    }
    if (!initialGroupPermissions) {
      console.error("Initial group permissions not loaded.");
      toast.error(tCommon("errors.unknown"));
      return;
    }

    setIsSubmitting(true);
    try {
      const roleIdToSend =
        data.defaultRoleId === "NONE" || data.defaultRoleId === null
          ? null
          : parseInt(data.defaultRoleId, 10);
      if (
        data.defaultAccessType === ProjectAccessType.SPECIFIC_ROLE &&
        roleIdToSend === null &&
        data.defaultRoleId !== "NONE"
      ) {
        setError("defaultRoleId", {
          type: "manual",
          message: tCommon("errors.invalidRoleId"),
        });
        setIsSubmitting(false);
        return;
      }

      await updateProject({
        where: { id: project.id },
        data: {
          iconUrl: data.iconUrl || undefined,
          name: data.name,
          note: data.note,
          isCompleted: data.isCompleted,
          completedAt: data.isCompleted ? data.completedAt : null,
          defaultAccessType: data.defaultAccessType,
          ...(roleIdToSend !== null
            ? {
                defaultRole: {
                  connect: { id: roleIdToSend },
                },
              }
            : {
                defaultRole: {
                  disconnect: true,
                },
              }),
        },
      });

      const accessSaved = await saveProjectAccess({
        initial: {
          userPermissions: initialUserPermissions,
          groupPermissions: initialGroupPermissions,
        },
        submitted: data,
        assignedUserIds: projectAssignments?.map((a) => a.userId) ?? [],
      });

      // --- Final Feedback & Closing ---
      if (!accessSaved) {
        toast.error(tCommon("messages.projectUpdateError")); // Use user's specific error message
        // Keep dialog open on error
      } else {
        toast.success(tCommon("messages.projectUpdated"));
        setIsSubmitting(false); // Stop loading on success
        onClose(); // Use props.onClose
      }
    } catch (err: any) {
      console.error("Failed to update project or permissions:", err);
      if (isUniqueConstraintError(err)) {
        setError("name", {
          type: "custom",
          message: tCommon("errors.projectNameExists"),
        });
      } else {
        setError("root", {
          type: "custom",
          message: tCommon("errors.unknown"),
        });
      }
      setIsSubmitting(false); // Stop loading on error
      // Keep dialog open on error
    }
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(newOpenState) => {
        // Only allow changing the state (closing via overlay/escape) if NOT submitting
        // Also check if the new state is actually false (attempting to close)
        if (!isSubmitting && !newOpenState) {
          onClose(); // Use props.onClose
        }
      }}
    >
      <DialogContent className="flex h-[90vh] flex-col overflow-hidden sm:max-w-[600px] lg:max-w-[1000px]">
        <Form {...form}>
          <form onSubmit={handleSubmit(onSubmit)} className="mt-4 space-y-4">
            <DialogHeader>
              <DialogTitle>{t("title")}</DialogTitle>
              <DialogDescription className="sr-only">
                {t("title")}
              </DialogDescription>
            </DialogHeader>

            <Tabs
              value={activeTab}
              onValueChange={setActiveTab}
              className="w-full"
            >
              <TabsList className="grid w-full grid-cols-3">
                <TabsTrigger value="details">
                  {tGlobal("admin.imports.testmo.mapping.columnSourceDetails")}
                </TabsTrigger>
                <TabsTrigger value="users">
                  {tGlobal("common.fields.users")}
                </TabsTrigger>
                <TabsTrigger value="groups">
                  {tGlobal("common.fields.groups")}
                </TabsTrigger>
              </TabsList>

              <TabsContent value="details" className="space-y-4 pt-4">
                <FormField
                  control={control}
                  name="iconUrl"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {tCommon("fields.icon")}
                        <HelpPopover helpKey="project.icon" />
                      </FormLabel>
                      <FormControl>
                        <UploadProjectIcon
                          onUpload={field.onChange}
                          initialUrl={field.value ?? undefined}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {tCommon("name")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                        <HelpPopover helpKey="project.name" />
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
                  name="note"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {tCommon("fields.description")}
                        <HelpPopover helpKey="project.description" />
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder={tCommon("placeholders.projectNotes")}
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* --- Combined Default Permissions Section --- */}
                <div className="space-y-4 border-t pt-4">
                  <FormLabel className="flex items-center">
                    {tGlobal("common.labels.defaultProjectAccess")}
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                    <HelpPopover helpKey="project.defaultAccess" />
                  </FormLabel>{" "}
                  <FormField
                    control={control}
                    name="defaultAccessType"
                    render={() => {
                      const currentAccessType =
                        form.getValues("defaultAccessType");
                      const currentRoleId = form.getValues("defaultRoleId");
                      let combinedValue = "";
                      if (currentAccessType === ProjectAccessType.NO_ACCESS) {
                        combinedValue = "NO_ACCESS";
                      } else if (
                        currentAccessType === ProjectAccessType.GLOBAL_ROLE
                      ) {
                        combinedValue = "GLOBAL_ROLE";
                      } else if (
                        currentAccessType === ProjectAccessType.SPECIFIC_ROLE &&
                        currentRoleId &&
                        currentRoleId !== "NONE"
                      ) {
                        combinedValue = `ROLE_${currentRoleId}`;
                      } else {
                        combinedValue = "GLOBAL_ROLE";
                      }

                      const handleAccessChange = (value: string) => {
                        if (value === "NO_ACCESS") {
                          setValue(
                            "defaultAccessType",
                            ProjectAccessType.NO_ACCESS,
                            { shouldValidate: true }
                          );
                          setValue("defaultRoleId", "NONE", {
                            shouldValidate: true,
                          });
                        } else if (value === "GLOBAL_ROLE") {
                          setValue(
                            "defaultAccessType",
                            ProjectAccessType.GLOBAL_ROLE,
                            { shouldValidate: true }
                          );
                          setValue("defaultRoleId", "NONE", {
                            shouldValidate: true,
                          });
                        } else if (value.startsWith("ROLE_")) {
                          const roleId = value.substring(5);
                          setValue(
                            "defaultAccessType",
                            ProjectAccessType.SPECIFIC_ROLE,
                            { shouldValidate: true }
                          );
                          setValue("defaultRoleId", roleId, {
                            shouldValidate: true,
                          });
                        }
                      };

                      // Determine which hint to show based on current access type
                      const getAccessHintKey = () => {
                        if (currentAccessType === ProjectAccessType.NO_ACCESS) {
                          return "labels.accessHints.noAccess";
                        } else if (
                          currentAccessType === ProjectAccessType.GLOBAL_ROLE
                        ) {
                          return "labels.accessHints.globalRole";
                        } else {
                          return "labels.accessHints.specificRole";
                        }
                      };

                      return (
                        <FormItem>
                          <Select
                            onValueChange={handleAccessChange}
                            value={combinedValue}
                            disabled={rolesLoading}
                          >
                            <FormControl>
                              <SelectTrigger>
                                <SelectValue
                                  placeholder={t(
                                    "placeholders.selectDefaultAccess"
                                  )}
                                />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="NO_ACCESS">
                                {tGlobal("common.labels.access.noAccess")}
                              </SelectItem>
                              <SelectItem value="GLOBAL_ROLE">
                                {tGlobal("common.labels.access.globalRole")}
                              </SelectItem>
                              <SelectSeparator />
                              {roles?.map((role) => (
                                <SelectItem
                                  key={role.id}
                                  value={`ROLE_${role.id}`}
                                >
                                  {role.name}
                                  {role.isDefault && (
                                    <Tooltip>
                                      <TooltipTrigger className="ms-1" asChild>
                                        <Badge variant="secondary">
                                          <Star className="h-3 w-3 fill-current" />
                                        </Badge>
                                      </TooltipTrigger>
                                      <TooltipContent>
                                        {tCommon("defaultOption")}
                                      </TooltipContent>
                                    </Tooltip>
                                  )}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormDescription className="text-xs">
                            {t(getAccessHintKey() as any)}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      );
                    }}
                  />
                </div>

                {/* isCompleted Switch (Moved Back Here) */}
                <FormField
                  control={control}
                  name="isCompleted"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <FormLabel className="flex items-center">
                        {tCommon("fields.completed")}
                        <HelpPopover helpKey="project.completed" />
                      </FormLabel>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* completedAt Date Picker (Moved Back Here) */}
                {isCompleted && (
                  <DatePickerField
                    control={control}
                    name="completedAt"
                    label={tCommon("fields.completedOn")}
                    placeholder={tCommon("placeholders.date")}
                    helpKey="project.completedAt"
                  />
                )}
              </TabsContent>

              <TabsContent value="users" className="space-y-4 pt-4">
                <ProjectUserPermissions
                  projectId={project.id}
                  allUsers={allUsers}
                  defaultProjectAccessType={defaultAccessType}
                  defaultProjectRoleId={form.getValues("defaultRoleId")}
                  roles={roles}
                  {...accessForm}
                  isLoading={
                    assignmentsLoading ||
                    allUsersLoading ||
                    userPermsLoading ||
                    rolesLoading
                  }
                  assignedUsersList={projectAssignments}
                />
              </TabsContent>

              <TabsContent value="groups" className="space-y-4 pt-4">
                <ProjectGroupPermissions
                  projectId={project.id}
                  allGroups={allGroups?.map((g) => ({
                    ...g,
                    users: g.assignedUsers,
                  }))}
                  defaultProjectAccessType={defaultAccessType}
                  defaultProjectRoleId={form.getValues("defaultRoleId")}
                  roles={roles}
                  {...accessForm}
                  isLoading={groupsLoading || rolesLoading}
                />
              </TabsContent>
            </Tabs>

            <DialogFooter>
              {errors.root && (
                <div className="rounded p-2 text-sm text-destructive">
                  {errors.root.message}
                </div>
              )}
              <Button variant="outline" type="button" onClick={handleCancel}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting
                  ? tCommon("actions.saving")
                  : tCommon("actions.save")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
