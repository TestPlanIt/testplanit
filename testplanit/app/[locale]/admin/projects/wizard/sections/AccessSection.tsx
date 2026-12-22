"use client";

import { Badge } from "@/components/ui/badge";
import { HelpPopover } from "@/components/ui/help-popover";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Text } from "@/components/ui/typography";
import { Asterisk, Star } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ComponentProps } from "react";

import { ProjectAccessType } from "~/zenstack/models";

import { ProjectGroupPermissions } from "../../ProjectGroupPermissions";
import { ProjectUserPermissions } from "../../ProjectUserPermissions";
import {
  FieldError,
  SectionIntro,
  SettingsGroup,
  type WizardSectionProps,
} from "../WizardLayout";

type UserPermissionsProps = ComponentProps<typeof ProjectUserPermissions>;
type GroupPermissionsProps = ComponentProps<typeof ProjectGroupPermissions>;

interface AccessSectionProps extends WizardSectionProps {
  roles: UserPermissionsProps["roles"];
  allUsers: UserPermissionsProps["allUsers"];
  allGroups: GroupPermissionsProps["allGroups"];
  /** The project being edited; left out while it does not exist yet. */
  projectId?: number;
  /** The new project's creator, listed to begin with. */
  creatorId?: string;
  rolesLoading: boolean;
  usersLoading: boolean;
  groupsLoading: boolean;
}

const ACCESS_HINTS = {
  [ProjectAccessType.NO_ACCESS]: "noAccess",
  [ProjectAccessType.GLOBAL_ROLE]: "globalRole",
  [ProjectAccessType.SPECIFIC_ROLE]: "specificRole",
} as const;

export function AccessSection({
  form,
  errorFor,
  roles,
  allUsers,
  allGroups,
  projectId = 0,
  creatorId,
  rolesLoading,
  usersLoading,
  groupsLoading,
}: AccessSectionProps) {
  const t = useTranslations();
  const { control, watch, setValue, getValues } = form;

  const defaultAccessType = watch("defaultAccessType");
  const defaultRoleId = watch("defaultRoleId");

  const accessValue =
    defaultAccessType === ProjectAccessType.NO_ACCESS
      ? "NO_ACCESS"
      : defaultAccessType === ProjectAccessType.SPECIFIC_ROLE &&
          defaultRoleId &&
          defaultRoleId !== "NONE"
        ? `ROLE_${defaultRoleId}`
        : "GLOBAL_ROLE";

  const handleAccessChange = (value: string) => {
    if (value.startsWith("ROLE_")) {
      setValue("defaultAccessType", ProjectAccessType.SPECIFIC_ROLE, {
        shouldDirty: true,
      });
      setValue("defaultRoleId", value.substring(5), { shouldDirty: true });
      return;
    }
    setValue(
      "defaultAccessType",
      value === "NO_ACCESS"
        ? ProjectAccessType.NO_ACCESS
        : ProjectAccessType.GLOBAL_ROLE,
      { shouldDirty: true }
    );
    setValue("defaultRoleId", "NONE", { shouldDirty: true });
  };

  const hintKey =
    ACCESS_HINTS[defaultAccessType as keyof typeof ACCESS_HINTS] ??
    "globalRole";

  const permissionForm = {
    control,
    setValue,
    watch,
    getValues,
  } as unknown as Pick<
    UserPermissionsProps,
    "control" | "setValue" | "watch" | "getValues"
  >;

  return (
    <div className="space-y-4">
      <SectionIntro>{t("admin.projects.wizard.intro.access")}</SectionIntro>

      <div className="space-y-2">
        <span className="flex items-center">
          <Label htmlFor="wizard-default-access-select">
            {t("common.labels.defaultProjectAccess")}
          </Label>
          <sup>
            <Asterisk className="h-3 w-3 text-destructive" />
          </sup>
          <HelpPopover helpKey="project.defaultAccess" />
        </span>
        <Select
          onValueChange={handleAccessChange}
          value={accessValue}
          disabled={rolesLoading}
        >
          <SelectTrigger
            id="wizard-default-access-select"
            className="max-w-xs"
            data-testid="wizard-default-access-select"
          >
            <SelectValue
              placeholder={t(
                "admin.projects.wizard.placeholders.selectDefaultAccess"
              )}
            />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="NO_ACCESS">
              {t("common.labels.access.noAccess")}
            </SelectItem>
            <SelectItem value="GLOBAL_ROLE">
              {t("common.labels.access.globalRole")}
            </SelectItem>
            <SelectSeparator />
            {roles?.map((role) => (
              <SelectItem key={role.id} value={`ROLE_${role.id}`}>
                {role.name}
                {role.isDefault && (
                  <Tooltip>
                    <TooltipTrigger className="ms-1" asChild>
                      <Badge variant="secondary">
                        <Star className="h-3 w-3 fill-current" />
                      </Badge>
                    </TooltipTrigger>
                    <TooltipContent>{t("common.defaultOption")}</TooltipContent>
                  </Tooltip>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Text variant="caption">
          {t(`admin.projects.edit.labels.accessHints.${hintKey}`)}
        </Text>
        <FieldError message={errorFor("defaultRoleId")} />
      </div>

      <SettingsGroup
        title={t("common.fields.users")}
        data-testid="wizard-access-users"
      >
        <ProjectUserPermissions
          projectId={projectId}
          allUsers={allUsers}
          defaultProjectAccessType={defaultAccessType}
          defaultProjectRoleId={defaultRoleId}
          roles={roles}
          {...permissionForm}
          isLoading={usersLoading || rolesLoading}
          assignedUsersList={creatorId ? [{ userId: creatorId }] : []}
        />
      </SettingsGroup>

      <SettingsGroup
        title={t("common.fields.groups")}
        data-testid="wizard-access-groups"
      >
        <ProjectGroupPermissions
          projectId={projectId}
          allGroups={allGroups}
          defaultProjectAccessType={defaultAccessType}
          defaultProjectRoleId={defaultRoleId}
          roles={roles}
          {...(permissionForm as unknown as Pick<
            GroupPermissionsProps,
            "control" | "setValue" | "watch" | "getValues"
          >)}
          isLoading={groupsLoading || rolesLoading}
        />
      </SettingsGroup>
    </div>
  );
}
