"use client";

import { Text } from "@/components/ui/typography";
import { createContext, useContext, type ReactNode } from "react";
import type { UseFormReturn } from "react-hook-form";

import type {
  ProjectWizardValues,
  WizardSectionId,
} from "./projectWizardModel";
import { ProjectWizardRail, type WizardRailSection } from "./ProjectWizardRail";

export interface WizardSectionProps {
  form: UseFormReturn<ProjectWizardValues>;
  /** The message to show under a field, once it should be shown. */
  errorFor: (field: keyof ProjectWizardValues) => string | undefined;
}

/** The sections down the left, and the open one beside them. */
export function WizardBody({
  sections,
  current,
  onSelect,
  children,
}: {
  sections: WizardRailSection[];
  current: WizardSectionId;
  onSelect: (id: WizardSectionId) => void;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
      <ProjectWizardRail
        sections={sections}
        current={current}
        onSelect={onSelect}
      />
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <h2
          className="text-lg font-semibold"
          data-testid="project-wizard-section-title"
        >
          {sections.find((section) => section.id === current)?.label}
        </h2>
        <div
          key={current}
          className="min-h-0 flex-1 overflow-y-auto pe-2"
          data-testid={`project-wizard-panel-${current}`}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** Whether the sections are setting up a new project or changing one. */
export type WizardMode = "create" | "edit";

const WizardModeContext = createContext<WizardMode>("create");

export const WizardModeProvider = WizardModeContext.Provider;

export function useWizardMode(): WizardMode {
  return useContext(WizardModeContext);
}

/**
 * What the section decides and what happens if it is left alone. `createOnly`
 * marks text about a new project's starting values, which is left out when an
 * existing project is edited.
 */
export function SectionIntro({
  children,
  createOnly = false,
}: {
  children: ReactNode;
  createOnly?: boolean;
}) {
  const mode = useWizardMode();
  if (createOnly && mode === "edit") return null;
  return <Text variant="muted">{children}</Text>;
}

export function SettingsGroup({
  title,
  description,
  children,
  "data-testid": testId,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <section className="space-y-4 rounded-lg border p-4" data-testid={testId}>
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {description && <Text variant="muted">{description}</Text>}
      </div>
      {children}
    </section>
  );
}

export function FieldError({
  message,
  "data-testid": testId,
}: {
  message?: string;
  "data-testid"?: string;
}) {
  if (!message) return null;
  return (
    <p className="text-sm text-destructive" data-testid={testId}>
      {message}
    </p>
  );
}
