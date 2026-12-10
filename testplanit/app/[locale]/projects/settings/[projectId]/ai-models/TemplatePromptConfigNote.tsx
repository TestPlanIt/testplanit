"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useTranslations } from "next-intl";
import { schema } from "~/zenstack/schema";

/**
 * Says which of the project's templates have a prompt configuration of
 * their own, because that configuration is used ahead of the project's.
 * Renders nothing when none has.
 */
export function TemplatePromptConfigNote({ projectId }: { projectId: number }) {
  const t = useTranslations("projects.settings.aiModels");
  const { data: templates } = useClientQueries(schema).templates.useFindMany({
    where: {
      isDeleted: false,
      projects: { some: { projectId } },
      promptConfig: { is: { isActive: true, isDeleted: false } },
    },
    select: { id: true, templateName: true },
    orderBy: { templateName: "asc" },
  });

  if (!templates || templates.length === 0) return null;

  return (
    <p
      className="mt-3 text-sm text-muted-foreground"
      data-testid="template-prompt-config-note"
    >
      {t("templateConfigNote", {
        count: templates.length,
        names: templates.map((template) => template.templateName).join(", "),
      })}
    </p>
  );
}
