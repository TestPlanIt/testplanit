"use client";

import { ProjectAccessType } from "~/zenstack/models";
import type { Groups as DbGroups, Roles } from "~/zenstack/models";
import { useTranslations } from "next-intl";
import {
  Control,
  UseFormGetValues,
  UseFormSetValue,
  UseFormWatch,
} from "react-hook-form";
import type { ProjectAccessFormData } from "~/hooks/useProjectAccessForm";

// UI Imports
import { GroupNameCell } from "@/components/tables/GroupNameCell"; // Corrected import path
import { RoleNameCell } from "@/components/tables/RoleNameCell"; // Import RoleNameCell
import { UserListDisplay } from "@/components/tables/UserListDisplay"; // Import UserListDisplay
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Star } from "lucide-react";
import { AccessLockedHint } from "./AccessLockedHint";

// Define the type for Group with included users
type GroupWithUsers = DbGroups & {
  users: { userId: string }[];
};

interface ProjectGroupPermissionsProps {
  projectId: number;
  allGroups: GroupWithUsers[] | undefined; // Use the extended type
  roles: Roles[] | undefined; // All available roles
  control: Control<ProjectAccessFormData>;
  setValue: UseFormSetValue<ProjectAccessFormData>;
  watch: UseFormWatch<ProjectAccessFormData>;
  getValues: UseFormGetValues<ProjectAccessFormData>;
  isLoading?: boolean; // Optional loading state for groups/roles
  defaultProjectAccessType: ProjectAccessType;
  defaultProjectRoleId: string | null; // "NONE" or roleId string
  /** Groups whose access only a system admin changes. */
  lockedGroupIds?: ReadonlySet<string>;
  /** Roles the viewer may not hand out. */
  restrictedRoleIds?: ReadonlySet<number>;
  /** Groups that may not be given their members' own global roles. */
  noGlobalRoleGroupIds?: ReadonlySet<string>;
}

export function ProjectGroupPermissions({
  projectId: _projectId,
  allGroups,
  roles,
  control: _control,
  setValue,
  watch,
  getValues: _getValues,
  isLoading,
  defaultProjectAccessType,
  defaultProjectRoleId,
  lockedGroupIds,
  restrictedRoleIds,
  noGlobalRoleGroupIds,
}: ProjectGroupPermissionsProps) {
  const t = useTranslations("admin.projects.edit");
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common"); // Assuming Shared translations exist

  const groupPermissionsState = watch("groupPermissions");

  // Handler for Combined Select change for a specific group
  const handleCombinedGroupAccessChange = (
    groupId: string,
    combinedValue: string
  ) => {
    let accessType: string;
    let roleId: string | null;

    if (combinedValue === "PROJECT_DEFAULT") {
      accessType = "PROJECT_DEFAULT";
      roleId = "NONE";
    } else if (combinedValue === "NO_ACCESS") {
      accessType = ProjectAccessType.NO_ACCESS; // Use enum value
      roleId = "NONE";
    } else if (combinedValue === "GLOBAL_ROLE") {
      // For groups, GLOBAL_ROLE means each user in the group uses their own global role
      accessType = ProjectAccessType.GLOBAL_ROLE; // Use enum value
      roleId = "NONE";
    } else if (combinedValue.startsWith("ROLE_")) {
      accessType = ProjectAccessType.SPECIFIC_ROLE; // Use enum value
      roleId = combinedValue.substring(5);
    } else {
      // Fallback
      accessType = "PROJECT_DEFAULT";
      roleId = "NONE";
    }

    setValue(`groupPermissions.${groupId}.accessType`, accessType, {
      shouldDirty: true,
    });
    setValue(`groupPermissions.${groupId}.roleId`, roleId, {
      shouldDirty: true,
    });
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-1/4" />
        <div className="space-y-3 rounded-md border p-4">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-full" />
        </div>
      </div>
    );
  }

  if (!allGroups || allGroups.length === 0) {
    return <div>{t("messages.noGroupsFound")}</div>; // Assuming this key exists
  }

  return (
    <div className="space-y-4">
      {/* List of Groups */}
      <div className="max-h-[55vh] overflow-y-auto rounded-md border">
        <table className="w-full caption-bottom text-sm">
          <thead className="sticky top-0 z-10 bg-background [&_tr]:border-b">
            <tr className="border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted">
              <th className="h-12 px-4 text-start align-middle font-medium text-muted-foreground">
                {tCommon("aria.group")}
              </th>
              {/* Add Members Header */}
              <th className="h-12 px-4 text-start align-middle font-medium text-muted-foreground">
                {tCommon("fields.members")}
              </th>
              <th className="h-12 px-4 text-start align-middle font-medium text-muted-foreground">
                {t("tableHeaders.projectAccess")}
              </th>
            </tr>
          </thead>
          <tbody className="[&_tr:last-child]:border-0">
            {allGroups.map((group) => {
              const groupIdStr = group.id.toString();
              const permission = groupPermissionsState?.[groupIdStr];

              // Should always have a permission state due to initialization logic
              if (!permission) {
                console.warn(
                  `No permission state found for group ${groupIdStr}, skipping render.`
                );
                return null;
              }

              let combinedValue = ""; // For the Select component value

              const currentAccessType = permission.accessType;
              const currentRoleId = permission.roleId;

              // Determine the current combined value for the select dropdown
              if (currentAccessType === "PROJECT_DEFAULT") {
                combinedValue = "PROJECT_DEFAULT";
              } else if (currentAccessType === ProjectAccessType.NO_ACCESS) {
                combinedValue = "NO_ACCESS";
              } else if (currentAccessType === ProjectAccessType.GLOBAL_ROLE) {
                combinedValue = "GLOBAL_ROLE";
              } else if (
                currentAccessType === ProjectAccessType.SPECIFIC_ROLE &&
                currentRoleId &&
                currentRoleId !== "NONE"
              ) {
                combinedValue = `ROLE_${currentRoleId}`;
              } else {
                // Fallback or inconsistent state - default to Project Default display
                console.warn(
                  `Inconsistent permission state for group ${groupIdStr}: accessType=${currentAccessType}, roleId=${currentRoleId}`
                );
                combinedValue = "PROJECT_DEFAULT";
              }

              const offersGlobalRole =
                combinedValue === "GLOBAL_ROLE" ||
                !noGlobalRoleGroupIds?.has(groupIdStr);

              return (
                <tr
                  key={groupIdStr}
                  className="border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted"
                  data-testid={`project-group-access-row-${groupIdStr}`}
                >
                  <td className="px-4 align-middle font-medium">
                    <GroupNameCell groupId={groupIdStr} />
                  </td>
                  {/* Add Members Cell */}
                  <td className="px-4 align-middle">
                    <UserListDisplay
                      filter={{ groups: { some: { groupId: group.id } } }}
                    />
                  </td>
                  <td className="px-1 align-middle">
                    {/* Wrap Select and Effective Access in a flex container */}
                    <div className="flex items-center space-x-2">
                      <Select
                        onValueChange={(value) =>
                          handleCombinedGroupAccessChange(groupIdStr, value)
                        }
                        value={combinedValue}
                        // Disabled until roles load, and for a grant the
                        // viewer may not change.
                        disabled={!roles || lockedGroupIds?.has(groupIdStr)}
                      >
                        <SelectTrigger
                          className="w-[200px]"
                          data-testid={`project-group-access-select-${groupIdStr}`}
                        >
                          <SelectValue
                            placeholder={t("placeholders.selectAccess")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="PROJECT_DEFAULT">
                            {tGlobal("common.labels.access.projectDefault")}
                          </SelectItem>
                          {/* A group cannot deny access, so No Access is
                              listed only for a group that already has it. */}
                          {(combinedValue === "NO_ACCESS" ||
                            offersGlobalRole) && <SelectSeparator />}
                          {combinedValue === "NO_ACCESS" && (
                            <SelectItem value="NO_ACCESS">
                              {tGlobal("common.labels.access.noAccess")}
                            </SelectItem>
                          )}
                          {offersGlobalRole && (
                            <SelectItem value="GLOBAL_ROLE">
                              {tGlobal("common.labels.access.usersGlobalRole")}
                            </SelectItem>
                          )}
                          <SelectSeparator />
                          {roles
                            ?.filter(
                              (role) =>
                                combinedValue === `ROLE_${role.id}` ||
                                !restrictedRoleIds?.has(role.id)
                            )
                            .map((role) => (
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
                      {lockedGroupIds?.has(groupIdStr) && (
                        <AccessLockedHint
                          testId={`project-group-access-locked-${groupIdStr}`}
                        />
                      )}
                      {/* What the group's members end up with on this project */}
                      <div className="flex items-center text-xs whitespace-nowrap text-muted-foreground">
                        <span className="me-1">{t("labels.membersGet")}:</span>
                        {/* Render RoleNameCell or text based on logic */}
                        {currentAccessType ===
                          ProjectAccessType.SPECIFIC_ROLE &&
                          currentRoleId &&
                          currentRoleId !== "NONE" && (
                            <RoleNameCell roleId={currentRoleId} />
                          )}
                        {currentAccessType ===
                          ProjectAccessType.GLOBAL_ROLE && (
                          <span className="ms-1 text-muted-foreground italic">
                            {tGlobal("common.labels.access.usersGlobalRole")}
                          </span>
                        )}
                        {currentAccessType === "PROJECT_DEFAULT" &&
                          defaultProjectAccessType ===
                            ProjectAccessType.SPECIFIC_ROLE &&
                          defaultProjectRoleId &&
                          defaultProjectRoleId !== "NONE" && (
                            <RoleNameCell roleId={defaultProjectRoleId} />
                          )}
                        {currentAccessType === "PROJECT_DEFAULT" &&
                          defaultProjectAccessType ===
                            ProjectAccessType.GLOBAL_ROLE && (
                            <span className="ms-1 text-muted-foreground italic">
                              {tGlobal("common.labels.access.usersGlobalRole")}
                            </span>
                          )}
                        {/* Handle text-based displays for other cases */}
                        {(currentAccessType === ProjectAccessType.NO_ACCESS ||
                          (currentAccessType === "PROJECT_DEFAULT" &&
                            (defaultProjectAccessType ===
                              ProjectAccessType.NO_ACCESS ||
                              defaultProjectAccessType ===
                                ProjectAccessType.DEFAULT)) ||
                          (currentAccessType ===
                            ProjectAccessType.SPECIFIC_ROLE &&
                            (!currentRoleId || currentRoleId === "NONE"))) && (
                          <span className="ms-1 text-muted-foreground italic">
                            {t("labels.noAccessFromGroup")}
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// --- Type for Group Permission in Form State --- Need to export this
export type GroupPermissionFormState = {
  accessType: string; // ProjectAccessType | "PROJECT_DEFAULT"
  roleId: string | null;
};
