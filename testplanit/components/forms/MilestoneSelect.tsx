import DynamicIcon from "@/components/DynamicIcon";
import { MilestoneSourceBadge } from "@/components/MilestoneSourceBadge";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { Trash } from "lucide-react";
import { useTranslations } from "next-intl";
import React from "react";
import { IconName } from "~/types/globals";

// Utility function to transform milestones into milestonesOptions
export const transformMilestones = (
  milestones: {
    id: number;
    name: string;
    milestoneType?: {
      icon?: { name: string } | null;
    };
    parentId: number | null;
    // Tracker-linkage fields (optional — options without them just don't
    // show the source badge, or show it with fewer segments).
    integrationId?: number | null;
    externalKind?: string | null;
    externalState?: string | null;
    externalUrl?: string | null;
    detachedAt?: Date | string | null;
    mergedToExternalId?: string | null;
  }[]
) => {
  return (
    milestones?.map((milestone) => ({
      value: milestone.id.toString(),
      label: milestone.name,
      milestoneType: {
        icon: milestone.milestoneType?.icon
          ? { name: milestone.milestoneType.icon.name as IconName }
          : null,
      },
      parentId: milestone.parentId,
      integrationId: milestone.integrationId,
      externalKind: milestone.externalKind,
      externalState: milestone.externalState,
      externalUrl: milestone.externalUrl,
      detachedAt: milestone.detachedAt,
      mergedToExternalId: milestone.mergedToExternalId,
    })) || []
  );
};

export interface MilestoneSelectOption {
  value: string;
  label: string;
  milestoneType?: {
    icon?: { name?: IconName } | null;
  };
  parentId: number | null;
  integrationId?: number | null;
  externalKind?: string | null;
  externalState?: string | null;
  externalUrl?: string | null;
  detachedAt?: Date | string | null;
  mergedToExternalId?: string | null;
  /** Nesting depth while browsing the tree; absent/0 for search results and
   *  the trigger's selected-value rendering. */
  level?: number;
  /** Set on the selected value only: a deleted milestone is never an option. */
  isDeleted?: boolean;
}

export interface MilestoneSelectProps {
  value: string | number | null | undefined;
  onChange: (value: string | number | null | undefined) => void;
  milestones: MilestoneSelectOption[];
  isLoading?: boolean;
  placeholder?: string;
  disabled?: boolean;
  /**
   * The record's current milestone when it is deleted. A deleted milestone is
   * not among `milestones`, so the trigger shows it struck through while
   * `value` still points at it.
   */
  deletedSelection?: { id: number; name: string } | null;
}

/**
 * Depth-first flatten preserving the parent → children ordering the old
 * recursive <SelectItem> render produced, with the nesting level kept for
 * indentation while browsing. A milestone whose parent is not in the list is
 * top-level. Exported for the requirements page's milestone scope picker,
 * which browses the same tree shape.
 */
export const flattenMilestoneTree = (
  milestones: MilestoneSelectOption[]
): MilestoneSelectOption[] => {
  const ids = new Set(milestones.map((milestone) => Number(milestone.value)));
  const visit = (
    siblings: MilestoneSelectOption[],
    level: number
  ): MilestoneSelectOption[] =>
    siblings.flatMap((milestone) => [
      { ...milestone, level },
      ...visit(
        milestones.filter((m) => m.parentId === Number(milestone.value)),
        level + 1
      ),
    ]);
  return visit(
    milestones.filter((m) => m.parentId == null || !ids.has(m.parentId)),
    0
  );
};

/**
 * The source badge here is decoration, not a control: the option's own click
 * has to select the milestone, and on the trigger it would nest a menu inside
 * a button. `interactive={false}` keeps the segments and their collapse while
 * dropping the menu and the tracker link.
 */
export const MilestoneOptionContent = ({
  milestone,
}: {
  milestone: MilestoneSelectOption;
}) => (
  <div
    className="flex min-w-0 flex-1 items-center gap-1"
    style={
      milestone.level
        ? { paddingInlineStart: `${milestone.level * 20}px` }
        : undefined
    }
  >
    {milestone.isDeleted ? (
      <Trash className="h-4 w-4 shrink-0 text-muted-foreground/50" />
    ) : (
      milestone.milestoneType?.icon?.name && (
        <DynamicIcon
          className="h-4 w-4 shrink-0"
          name={milestone.milestoneType.icon.name as IconName}
        />
      )
    )}
    <span
      className={
        milestone.isDeleted
          ? "truncate text-muted-foreground/50 line-through"
          : "truncate"
      }
    >
      {milestone.label}
    </span>
    <MilestoneSourceBadge
      milestone={{
        id: Number(milestone.value),
        integrationId: milestone.integrationId ?? null,
        externalKind: milestone.externalKind ?? null,
        externalState: milestone.externalState ?? null,
        externalUrl: milestone.externalUrl ?? null,
        detachedAt: milestone.detachedAt ?? null,
        mergedToExternalId: milestone.mergedToExternalId ?? null,
      }}
      interactive={false}
    />
  </div>
);

/**
 * Searchable milestone picker — a thin wrapper over the shared
 * `AsyncCombobox`, fed by a LOCAL option source (the callers all have the
 * full, small milestone list in memory): `fetchOptions` filters the
 * flattened tree by the typed query and ignores paging. Browsing (empty
 * query) keeps the parent → child indentation; an active search renders
 * matches flat, since a child whose parent didn't match would indent under
 * nothing. The external API is unchanged from the old Radix Select version.
 */
export const MilestoneSelect: React.FC<MilestoneSelectProps> = ({
  value,
  onChange,
  milestones,
  isLoading = false,
  placeholder: _placeholder = "Select Milestone",
  disabled = false,
  deletedSelection = null,
}) => {
  const tCommon = useTranslations("common");

  const flattened = React.useMemo(
    () => flattenMilestoneTree(milestones),
    [milestones]
  );

  const fetchOptions = React.useCallback(
    async (query: string): Promise<MilestoneSelectOption[]> => {
      const q = query.trim().toLowerCase();
      if (!q) return flattened;
      return flattened
        .filter((m) => m.label.toLowerCase().includes(q))
        .map((m) => ({ ...m, level: 0 }));
    },
    [flattened]
  );

  const selectedValue =
    value !== null && value !== undefined ? value.toString() : null;
  const deletedOption: MilestoneSelectOption | null =
    deletedSelection && deletedSelection.id.toString() === selectedValue
      ? {
          value: selectedValue,
          label: deletedSelection.name,
          parentId: null,
          isDeleted: true,
        }
      : null;
  const selected = selectedValue
    ? (milestones.find((m) => m.value === selectedValue) ?? deletedOption)
    : null;
  const hasNothingToPick =
    (!milestones || milestones.length === 0) && !deletedOption;

  return (
    <AsyncCombobox<MilestoneSelectOption>
      value={selected}
      onValueChange={(option) => onChange(option ? option.value : null)}
      fetchOptions={fetchOptions}
      renderOption={(option) => <MilestoneOptionContent milestone={option} />}
      getOptionValue={(option) => option.value}
      placeholder={tCommon("placeholders.selectMilestone")}
      ariaLabel={tCommon("fields.milestone")}
      disabled={disabled || isLoading || hasNothingToPick}
      className="w-full justify-between bg-transparent font-normal hover:bg-muted"
      showUnassigned
      unassignedLabel={tCommon("access.none")}
      unassignedIcon={<React.Fragment />}
      showPagination={false}
      minDropdownWidth={200}
      pageSize={10000}
    />
  );
};
