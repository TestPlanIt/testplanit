"use client";

import {
  AlertCircle,
  Boxes,
  ClipboardCheck,
  LayoutList,
  Plug,
  ToggleRight,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";

import { cn } from "~/utils";

import type { WizardSectionId } from "./projectWizardModel";

export const WIZARD_SECTION_ICONS: Record<WizardSectionId, LucideIcon> = {
  details: Boxes,
  templates: LayoutList,
  workflows: Workflow,
  integrations: Plug,
  rules: ClipboardCheck,
  features: ToggleRight,
  access: Users,
};

export interface WizardRailSection {
  id: WizardSectionId;
  label: string;
  icon: LucideIcon;
  summary: string;
  hasError: boolean;
}

export function ProjectWizardRail({
  sections,
  current,
  onSelect,
}: {
  sections: WizardRailSection[];
  current: WizardSectionId;
  onSelect: (id: WizardSectionId) => void;
}) {
  const t = useTranslations("admin.projects.wizard");

  return (
    <nav
      aria-label={t("sectionsLabel")}
      className="shrink-0 md:w-64 md:border-e md:pe-3"
      data-testid="project-wizard-rail"
    >
      <ol className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
        {sections.map((section) => {
          const isCurrent = section.id === current;
          const Icon = section.hasError ? AlertCircle : section.icon;
          return (
            <li key={section.id} className="shrink-0 md:shrink">
              <button
                type="button"
                onClick={() => onSelect(section.id)}
                aria-current={isCurrent ? "step" : undefined}
                data-testid={`project-wizard-section-${section.id}`}
                className={cn(
                  "flex w-full items-start gap-3 rounded-md px-3 py-2 text-start transition-colors",
                  isCurrent ? "bg-primary/10" : "hover:bg-muted"
                )}
              >
                <Icon
                  className={cn(
                    "mt-0.5 h-4 w-4 shrink-0",
                    section.hasError
                      ? "text-destructive"
                      : isCurrent
                        ? "text-primary"
                        : "text-muted-foreground"
                  )}
                />
                <span className="min-w-0">
                  <span
                    className={cn(
                      "block text-sm font-medium",
                      isCurrent && "text-primary"
                    )}
                  >
                    {section.label}
                  </span>
                  <span
                    className="hidden truncate text-xs text-muted-foreground md:block"
                    data-testid={`project-wizard-summary-${section.id}`}
                  >
                    {section.summary}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
