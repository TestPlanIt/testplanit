"use client";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Lock } from "lucide-react";
import { useTranslations } from "next-intl";

/**
 * Marks a user's or group's access as one only a system admin changes: it
 * carries project administration or access control, belongs to a system
 * project admin, or came from a SCIM mapping.
 */
export function AccessLockedHint({ testId }: { testId: string }) {
  const t = useTranslations("projects.settings.access");
  const label = t("lockedRow");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          className="inline-flex text-muted-foreground"
          data-testid={testId}
        >
          <Lock className="h-4 w-4" aria-hidden="true" />
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
