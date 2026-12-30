import DynamicIcon from "@/components/DynamicIcon";
import { MilestoneSourceIcon } from "@/components/MilestoneSourceIcon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { LinkIcon, Trash } from "lucide-react";
import { useLocale } from "next-intl";
import { Link } from "~/lib/navigation";
import { IconName } from "~/types/globals";
import { formatDateRange } from "~/utils/dateFormat";

interface MilestoneIconAndNameProps {
  milestone: {
    id: number;
    name: string;
    /** A deleted milestone is struck through and is not a link. */
    isDeleted?: boolean;
    milestoneType: {
      icon?: {
        name: string;
      } | null;
    };
    // Tracker-linkage fields (optional — callers with narrower selections
    // simply don't show the source icon).
    integrationId?: number | null;
    externalKind?: string | null;
    detachedAt?: Date | string | null;
    // Window dates (optional) — shown as a hover tooltip when present.
    startedAt?: Date | string | null;
    completedAt?: Date | string | null;
  };
  projectId?: number;
  /** Set false where the full MilestoneSourceBadge renders adjacently
   *  (milestone list cards) to avoid a duplicate tracker glyph. */
  showSourceIcon?: boolean;
  /**
   * Drop the type glyph as the nearest `@container` ancestor narrows, so the
   * name keeps its room. Opt-in and container-dependent: without a container
   * ancestor the `@`-variant never matches and the icon would stay hidden.
   */
  collapsibleIcon?: boolean;
  /**
   * Icon size: `md` (24px, default) for milestone lists and headers, `sm`
   * (16px) to sit level with case and run names in a compact table row.
   */
  size?: "sm" | "md";
}

export const MilestoneIconAndName: React.FC<MilestoneIconAndNameProps> = ({
  milestone,
  projectId,
  showSourceIcon = true,
  collapsibleIcon = false,
  size = "md",
}) => {
  const iconSize = size === "sm" ? "w-4 h-4" : "w-6 h-6";
  // Determine the appropriate link based on whether projectId is provided
  const href = projectId
    ? `/projects/milestones/${projectId}/${milestone.id}`
    : `/milestone/${milestone.id}`;

  const locale = useLocale();
  const dateRange = formatDateRange(
    milestone.startedAt,
    milestone.completedAt,
    { locale }
  );

  const iconClassName = collapsibleIcon
    ? `${iconSize} hidden shrink-0 @xl:block`
    : `${iconSize} shrink-0`;

  const nameEl = milestone.isDeleted ? (
    <span className="flex max-w-full min-w-0 items-center gap-1 overflow-hidden text-muted-foreground/50 line-through">
      <Trash className={iconClassName} />
      <span className="truncate">{milestone.name}</span>
      {showSourceIcon && <MilestoneSourceIcon milestone={milestone} />}
    </span>
  ) : (
    <Link href={href} className="group max-w-full min-w-0 overflow-hidden">
      <span className="flex min-w-0 items-center gap-1">
        <DynamicIcon
          name={
            (milestone.milestoneType?.icon?.name as IconName) || "milestone"
          }
          className={iconClassName}
        />
        <span className="truncate">{milestone.name}</span>
        {showSourceIcon && <MilestoneSourceIcon milestone={milestone} />}
        <LinkIcon className="ms-1 inline h-4 w-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
      </span>
    </Link>
  );

  if (!dateRange) return nameEl;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{nameEl}</TooltipTrigger>
      <TooltipContent>{dateRange}</TooltipContent>
    </Tooltip>
  );
};
