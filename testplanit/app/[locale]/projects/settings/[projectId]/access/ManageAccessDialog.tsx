"use client";
import { Loading } from "@/components/Loading";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useQueryClient } from "@tanstack/react-query";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { ProjectGroupPermissions } from "~/app/[locale]/admin/projects/ProjectGroupPermissions";
import { ProjectUserPermissions } from "~/app/[locale]/admin/projects/ProjectUserPermissions";
import {
  buildProjectAccessFormState,
  computeProjectAccessEditRestrictions,
  useSaveProjectAccess,
  type ProjectAccessFormData,
  type ProjectAccessFormState,
} from "~/hooks/useProjectAccessForm";
import { ProjectAccessType } from "~/zenstack/models";
import { schema } from "~/zenstack/schema";

interface ManageAccessDialogProps {
  projectId: number;
  /**
   * The viewer is a system admin. Anyone else works within the limits
   * `computeProjectAccessEditRestrictions` describes.
   */
  isSystemAdmin: boolean;
  onClose: () => void;
}

/**
 * Edits which users and groups have access to one project, and with which
 * role. Mounted only while open, so each opening starts from what is stored.
 */
export function ManageAccessDialog({
  projectId,
  isSystemAdmin,
  onClose,
}: ManageAccessDialogProps) {
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common");
  const queryClient = useQueryClient();
  const queries = useClientQueries(schema);
  const [activeTab, setActiveTab] = useState("users");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [initial, setInitial] = useState<ProjectAccessFormState | null>(null);

  const { data: project } = queries.projects.useFindFirst({
    where: { id: projectId },
    select: { id: true, defaultAccessType: true, defaultRoleId: true },
  });
  const { data: roles, isLoading: rolesLoading } = queries.roles.useFindMany({
    where: { isDeleted: false },
    orderBy: { name: "asc" },
    include: { rolePermissions: { select: { area: true, canAddEdit: true } } },
  });
  const { data: userPermissions } = queries.userProjectPermission.useFindMany({
    where: { projectId },
  });
  const { data: groupPermissions } = queries.groupProjectPermission.useFindMany(
    { where: { projectId } }
  );
  const { data: assignments } = queries.projectAssignment.useFindMany({
    where: { projectId },
    select: { userId: true },
  });
  const { data: allUsers, isLoading: usersLoading } = queries.user.useFindMany({
    where: { isActive: true, isDeleted: false },
    include: { role: true },
    orderBy: { name: "asc" },
  });
  const { data: allGroups, isLoading: groupsLoading } =
    queries.groups.useFindMany({
      where: { isDeleted: false },
      orderBy: { name: "asc" },
      include: {
        assignedUsers: {
          where: { user: { isActive: true, isDeleted: false } },
          select: { userId: true },
        },
      },
    });

  const form = useForm<ProjectAccessFormData>({
    defaultValues: { userPermissions: {}, groupPermissions: {} },
  });
  const { control, setValue, watch, getValues, reset, handleSubmit } = form;

  // Filled once: a later refresh of any of these lists must not replace what
  // has been picked.
  useEffect(() => {
    if (initial) return;
    if (!assignments || !userPermissions || !groupPermissions || !allGroups) {
      return;
    }
    const state = buildProjectAccessFormState({
      assignments,
      userPermissions,
      groupPermissions,
      groups: allGroups,
    });
    reset(state);
    setInitial(state);
  }, [
    initial,
    assignments,
    userPermissions,
    groupPermissions,
    allGroups,
    reset,
  ]);

  const saveProjectAccess = useSaveProjectAccess(projectId);

  const restrictions = useMemo(
    () =>
      computeProjectAccessEditRestrictions({
        isSystemAdmin,
        roles: roles ?? [],
        users: allUsers ?? [],
        groups: allGroups ?? [],
        userPermissions: userPermissions ?? [],
        groupPermissions: groupPermissions ?? [],
      }),
    [
      isSystemAdmin,
      roles,
      allUsers,
      allGroups,
      userPermissions,
      groupPermissions,
    ]
  );

  async function onSubmit(data: ProjectAccessFormData) {
    if (!initial || !assignments) return;
    setIsSubmitting(true);
    try {
      const saved = await saveProjectAccess({
        initial,
        submitted: data,
        assignedUserIds: assignments.map((a) => a.userId),
      });
      await queryClient.invalidateQueries({
        queryKey: ["projectAccessRoster", projectId],
      });
      if (saved) {
        toast.success(tGlobal("admin.groups.projectMappings.saved"));
        onClose();
      } else {
        toast.error(tGlobal("projects.settings.access.saveError"));
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  const defaultAccessType =
    project?.defaultAccessType ?? ProjectAccessType.GLOBAL_ROLE;
  const defaultRoleId = project?.defaultRoleId?.toString() ?? "NONE";
  const title = tGlobal("projects.settings.access.editButton");
  const ready = initial !== null && project != null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
    >
      <DialogContent
        className="flex max-h-[90vh] flex-col overflow-hidden sm:max-w-[600px] lg:max-w-[1000px]"
        data-testid="project-access-dialog"
      >
        <form
          onSubmit={handleSubmit(onSubmit)}
          className="mt-4 flex min-h-0 flex-1 flex-col gap-4"
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="sr-only">{title}</DialogDescription>
          </DialogHeader>

          {!ready ? (
            <div className="flex-1">
              <Loading />
            </div>
          ) : (
            <Tabs
              value={activeTab}
              onValueChange={setActiveTab}
              className="min-h-0 w-full flex-1"
            >
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger
                  value="users"
                  data-testid="project-access-tab-users"
                >
                  {tCommon("fields.users")}
                </TabsTrigger>
                <TabsTrigger
                  value="groups"
                  data-testid="project-access-tab-groups"
                >
                  {tCommon("fields.groups")}
                </TabsTrigger>
              </TabsList>

              <TabsContent
                value="users"
                className="space-y-4 pt-4"
                data-testid="project-access-users"
              >
                <ProjectUserPermissions
                  projectId={projectId}
                  allUsers={allUsers}
                  defaultProjectAccessType={defaultAccessType}
                  defaultProjectRoleId={defaultRoleId}
                  roles={roles}
                  control={control}
                  setValue={setValue}
                  watch={watch}
                  getValues={getValues}
                  isLoading={usersLoading || rolesLoading}
                  assignedUsersList={assignments}
                  lockedUserIds={restrictions.lockedUserIds}
                  restrictedRoleIds={restrictions.restrictedRoleIds}
                  noGlobalRoleUserIds={restrictions.noGlobalRoleUserIds}
                />
              </TabsContent>

              <TabsContent
                value="groups"
                className="space-y-4 pt-4"
                data-testid="project-access-groups"
              >
                <ProjectGroupPermissions
                  projectId={projectId}
                  allGroups={allGroups?.map((g) => ({
                    ...g,
                    users: g.assignedUsers,
                  }))}
                  defaultProjectAccessType={defaultAccessType}
                  defaultProjectRoleId={defaultRoleId}
                  roles={roles}
                  control={control}
                  setValue={setValue}
                  watch={watch}
                  getValues={getValues}
                  isLoading={groupsLoading || rolesLoading}
                  lockedGroupIds={restrictions.lockedGroupIds}
                  restrictedRoleIds={restrictions.restrictedRoleIds}
                  noGlobalRoleGroupIds={restrictions.noGlobalRoleGroupIds}
                />
              </TabsContent>
            </Tabs>
          )}

          <DialogFooter className="items-center sm:justify-between">
            {/* Only on Users: the tab lists direct members, the page behind
                lists everyone with access. */}
            <p
              className="text-start text-xs text-muted-foreground"
              data-testid="project-access-users-note"
            >
              {activeTab === "users" && ready
                ? tGlobal("projects.settings.access.usersTabNote")
                : null}
            </p>
            <div className="flex shrink-0 justify-end gap-2">
              <Button
                variant="outline"
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
                data-testid="project-access-cancel-button"
              >
                {tCommon("cancel")}
              </Button>
              <Button
                type="submit"
                disabled={!ready || isSubmitting}
                data-testid="project-access-save-button"
              >
                {isSubmitting
                  ? tCommon("actions.saving")
                  : tCommon("actions.save")}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
