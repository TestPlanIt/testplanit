"use client";
import { Checkbox } from "@/components/ui/checkbox";
import { FormControl, FormField, FormItem } from "@/components/ui/form";
import { HelpPopover } from "@/components/ui/help-popover";
import { Switch } from "@/components/ui/switch";
import { useTranslations } from "next-intl";
import { Label } from "radix-ui";
import { Fragment, useEffect, useRef, useState } from "react";
import { useFormContext } from "react-hook-form";
import { toast } from "sonner";
import {
  completeNeedsAddEdit,
  permissionAppliesToArea,
  ROLE_PERMISSION_FIELDS,
  ROLE_PERMISSION_GROUPS,
  type RolePermissionField,
  type RolePermissionGroupKey,
} from "~/lib/utils/rolePermissionAreas";
import type { ApplicationArea } from "~/zenstack/models";

/** The part of the Add Role and Edit Role forms this grid reads and writes. */
type RolePermissionsFormValues = {
  permissions: Partial<
    Record<ApplicationArea, Record<RolePermissionField, boolean>>
  >;
};

const ALL_AREAS = ROLE_PERMISSION_GROUPS.flatMap((group) => group.areas);

/**
 * The role editor's permission grid: application areas grouped under
 * headings, one row each with its own help, and a column per permission.
 * Lives inside the dialog's `<Form>`, whose `permissions` field it edits.
 */
export function RolePermissionsGrid() {
  const t = useTranslations();
  const tAreas = useTranslations("enums.ApplicationArea");
  const { control, getValues, setValue, watch } =
    useFormContext<RolePermissionsFormValues>();
  const permissions = watch("permissions");

  // The group headings stick just below the column headers, whose height
  // depends on the dialog's width and the language.
  const headerRef = useRef<HTMLTableSectionElement>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    // The header is pinned one pixel above the top edge, and the heading
    // tucks one more pixel under it, so no sliver of the rows shows between
    // them.
    const measure = () =>
      setHeaderHeight(
        Math.max(0, Math.floor(header.getBoundingClientRect().height) - 2)
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  const columns: Record<
    RolePermissionField,
    { label: string; selectAllLabel: string }
  > = {
    canAddEdit: {
      label: t("common.permissions.addEdit"),
      selectAllLabel: t("common.aria.selectDeselectAllAddEdit"),
    },
    canDelete: {
      label: t("common.actions.delete"),
      selectAllLabel: t("common.aria.selectDeselectAllDelete"),
    },
    canClose: {
      label: t("common.actions.complete"),
      selectAllLabel: t("common.aria.selectDeselectAllClose"),
    },
    canApprove: {
      label: t("common.permissions.approve"),
      selectAllLabel: t("common.aria.selectDeselectAllApprove"),
    },
    canReadSensitive: {
      label: t("common.permissions.readSensitive"),
      selectAllLabel: t("common.aria.selectDeselectAllReadSensitive"),
    },
  };

  const groupLabels: Record<RolePermissionGroupKey, string> = {
    testCases: t("common.fields.testCases"),
    testRuns: t("common.fields.testRuns"),
    sessions: t("common.fields.sessions"),
    planning: t("admin.roles.permissionGroups.planning"),
    administration: t("navigation.menu.admin"),
  };

  /**
   * Sets one switch. Complete needs Add/Edit on the same area, so turning
   * Complete on turns Add/Edit on, turning Add/Edit off turns Complete off,
   * and the user is told which switch moved with theirs.
   */
  const setPermission = (
    area: ApplicationArea,
    field: RolePermissionField,
    checked: boolean
  ) => {
    setValue(`permissions.${area}.${field}`, checked, { shouldDirty: true });
    if (!completeNeedsAddEdit(area)) return;
    if (
      field === "canClose" &&
      checked &&
      !getValues(`permissions.${area}.canAddEdit`)
    ) {
      setValue(`permissions.${area}.canAddEdit`, true, { shouldDirty: true });
      toast.info(
        t("admin.roles.permissionNotices.addEditTurnedOn", {
          area: tAreas(area),
        })
      );
    }
    if (
      field === "canAddEdit" &&
      !checked &&
      getValues(`permissions.${area}.canClose`)
    ) {
      setValue(`permissions.${area}.canClose`, false, { shouldDirty: true });
      toast.info(
        t("admin.roles.permissionNotices.completeTurnedOff", {
          area: tAreas(area),
        })
      );
    }
  };

  const selectAll = (field: RolePermissionField, checked: boolean) => {
    for (const area of ALL_AREAS) {
      if (permissionAppliesToArea(field, area)) {
        setPermission(area, field, checked);
      }
    }
  };

  const columnState = (field: RolePermissionField) => {
    const areas = ALL_AREAS.filter((area) =>
      permissionAppliesToArea(field, area)
    );
    const checked = areas.filter((area) => permissions?.[area]?.[field]).length;
    if (checked === 0) return "unchecked";
    return checked === areas.length ? "checked" : "indeterminate";
  };

  return (
    <div
      className="max-h-[50vh] overflow-y-auto rounded-md border-2"
      data-testid="role-permissions-grid"
    >
      <table className="w-full border-collapse">
        {/* Pinned one pixel above the scroll area's top edge, so no sliver of
            the rows shows between the grid's border and the header. */}
        <thead ref={headerRef} className="sticky -top-px z-20 bg-background">
          <tr className="border-b bg-primary/10">
            <th scope="col" className="p-2 text-start text-sm font-medium">
              {t("admin.roles.edit.areaHeader")}
            </th>
            {ROLE_PERMISSION_FIELDS.map((field) => {
              const state = columnState(field);
              return (
                <th
                  key={field}
                  scope="col"
                  className="p-2 text-center text-sm font-medium"
                >
                  <Label.Root className="flex items-center justify-center gap-1">
                    <Checkbox
                      checked={state === "checked"}
                      onCheckedChange={(checked) => selectAll(field, !!checked)}
                      aria-label={columns[field].selectAllLabel}
                      data-state={state}
                    />
                    <span className="flex items-center">
                      {columns[field].label}
                      <HelpPopover helpKey={`role.permissions.${field}`} />
                    </span>
                  </Label.Root>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {ROLE_PERMISSION_GROUPS.map((group) => (
            <Fragment key={group.key}>
              <tr
                className="border-b bg-muted"
                data-testid={`role-permissions-group-${group.key}`}
              >
                <th
                  scope="colgroup"
                  colSpan={ROLE_PERMISSION_FIELDS.length + 1}
                  // The line under a stuck heading is a shadow: a collapsed
                  // table border stays behind when the cell sticks.
                  className="sticky z-10 bg-muted px-2 py-1.5 text-start text-xs font-semibold tracking-wide text-muted-foreground uppercase shadow-[inset_0_-1px_0_var(--color-border)]"
                  style={{ top: headerHeight }}
                >
                  {groupLabels[group.key]}
                </th>
              </tr>
              {group.areas.map((area) => (
                <tr
                  key={area}
                  className="border-b last:border-b-0 hover:bg-muted/50"
                  data-testid={`role-permissions-row-${area}`}
                >
                  <th
                    scope="row"
                    className="p-2 ps-4 text-start align-middle font-medium"
                  >
                    <span className="flex items-center">
                      {tAreas(area)}
                      <HelpPopover helpKey={`role.areas.${area}`} />
                    </span>
                  </th>
                  {ROLE_PERMISSION_FIELDS.map((field) => (
                    <td key={field} className="p-2 text-center align-middle">
                      {permissionAppliesToArea(field, area) ? (
                        <FormField
                          control={control}
                          name={`permissions.${area}.${field}`}
                          render={({ field: input }) => (
                            <FormItem className="flex items-center justify-center space-y-0 space-x-0">
                              <FormControl>
                                <Switch
                                  checked={input.value ?? false}
                                  onCheckedChange={(checked) =>
                                    setPermission(area, field, checked)
                                  }
                                  aria-label={`${tAreas(area)} ${columns[field].label}`}
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
