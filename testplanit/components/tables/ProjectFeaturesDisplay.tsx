"use client";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ClipboardList,
  Fingerprint,
  Gauge,
  Inbox,
  Radio,
  ScrollText,
  type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";

export interface ProjectFeatureFlags {
  requirementsEnabled: boolean;
  reviewWorkflowEnabled: boolean;
  failureTriageEnabled: boolean;
  riskScoringEnabled: boolean;
  quickScriptEnabled: boolean;
  impactEnabled: boolean;
}

const FEATURES: {
  field: keyof ProjectFeatureFlags;
  icon: LucideIcon;
  labelKey:
    | "common.fields.requirements"
    | "projects.settings.advanced.sections.reviews"
    | "common.pageTitles.triage"
    | "common.pageTitles.riskScoring"
    | "common.pageTitles.quickscript"
    | "common.pageTitles.impact";
}[] = [
  {
    field: "requirementsEnabled",
    icon: ClipboardList,
    labelKey: "common.fields.requirements",
  },
  {
    field: "reviewWorkflowEnabled",
    icon: Inbox,
    labelKey: "projects.settings.advanced.sections.reviews",
  },
  {
    field: "failureTriageEnabled",
    icon: Fingerprint,
    labelKey: "common.pageTitles.triage",
  },
  {
    field: "riskScoringEnabled",
    icon: Gauge,
    labelKey: "common.pageTitles.riskScoring",
  },
  {
    field: "quickScriptEnabled",
    icon: ScrollText,
    labelKey: "common.pageTitles.quickscript",
  },
  {
    field: "impactEnabled",
    icon: Radio,
    labelKey: "common.pageTitles.impact",
  },
];

/** One icon per feature switched on for the project; the icon names it on hover. */
export function ProjectFeaturesDisplay({
  project,
}: {
  project: ProjectFeatureFlags;
}) {
  const t = useTranslations();
  const enabled = FEATURES.filter((feature) => project[feature.field]);

  if (enabled.length === 0) {
    return (
      <span
        className="text-sm text-muted-foreground"
        data-testid="project-features"
      >
        {t("common.access.none")}
      </span>
    );
  }

  return (
    <span className="flex items-center gap-2" data-testid="project-features">
      {enabled.map(({ field, icon: Icon, labelKey }) => (
        <Tooltip key={field}>
          <TooltipTrigger asChild>
            <span
              role="img"
              aria-label={t(labelKey)}
              className="flex shrink-0"
              data-testid={`project-feature-${field}`}
            >
              <Icon className="h-4 w-4" />
            </span>
          </TooltipTrigger>
          <TooltipContent>{t(labelKey)}</TooltipContent>
        </Tooltip>
      ))}
    </span>
  );
}
