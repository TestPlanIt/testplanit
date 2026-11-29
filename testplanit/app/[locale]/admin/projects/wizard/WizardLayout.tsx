"use client";

import { Text } from "@/components/ui/typography";
import type { ReactNode } from "react";
import type { UseFormReturn } from "react-hook-form";

import type { ProjectWizardValues } from "./projectWizardModel";

export interface WizardSectionProps {
  form: UseFormReturn<ProjectWizardValues>;
  /** The message to show under a field, once it should be shown. */
  errorFor: (field: keyof ProjectWizardValues) => string | undefined;
}

/** What the section decides and what happens if it is left alone. */
export function SectionIntro({ children }: { children: ReactNode }) {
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
