import DynamicIcon from "@/components/DynamicIcon";
import { Trash } from "lucide-react";
import { useTranslations } from "next-intl";
import { IconName } from "~/types/globals";
import { cn } from "~/utils";

interface MilestoneNameDisplayProps {
  milestone: {
    id: number | string;
    name: string;
    milestoneTypeIconName?: string;
    isDeleted?: boolean;
  };
  showIcon?: boolean;
  fallbackPrefix?: string;
}

export function MilestoneNameDisplay({
  milestone,
  showIcon = true,
  fallbackPrefix = "Milestone",
}: MilestoneNameDisplayProps) {
  const t = useTranslations("common.labels");

  // Extract the values
  const name = milestone.name;
  const id = milestone.id;
  const isDeleted = milestone.isDeleted || false;
  const iconName = milestone.milestoneTypeIconName;

  // Determine which icon to show
  let icon = null;
  if (showIcon) {
    if (isDeleted) {
      icon = <Trash className="mt-1 h-4 w-4 shrink-0" />;
    } else {
      icon = (
        <DynamicIcon
          name={(iconName as IconName) || "milestone"}
          className="mt-1 h-4 w-4 shrink-0"
        />
      );
    }
  }

  // Determine the display name
  const displayName = name || (id ? `${fallbackPrefix} ${id}` : t("unknown"));

  return (
    <span
      className={cn(
        "flex items-start gap-1",
        isDeleted && "text-muted-foreground/50 line-through"
      )}
    >
      {icon}
      {displayName}
    </span>
  );
}
