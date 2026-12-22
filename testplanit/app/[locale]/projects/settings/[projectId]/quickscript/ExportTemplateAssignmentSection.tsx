"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import {
  defaultAfterSelectionChange,
  ExportTemplatePicker,
  type ExportTemplateOption,
} from "@/components/project-settings/ExportTemplatePicker";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Loader2, Save } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

interface ExportTemplateAssignmentSectionProps {
  projectId: number;
  currentDefaultId: number | null;
}

export function ExportTemplateAssignmentSection({
  projectId,
  currentDefaultId,
}: ExportTemplateAssignmentSectionProps) {
  const t = useTranslations("projects.settings.quickScript");
  const tCommon = useTranslations("common");

  const { data: templates, isLoading: templatesLoading } = useClientQueries(
    schema
  ).caseExportTemplate.useFindMany({
    where: { isDeleted: false, isEnabled: true },
    select: {
      id: true,
      name: true,
      category: true,
      framework: true,
      language: true,
    },
  });

  const { data: assignments, isLoading: assignmentsLoading } = useClientQueries(
    schema
  ).caseExportTemplateProjectAssignment.useFindMany({
    where: { projectId },
    select: { templateId: true },
  });

  const { mutateAsync: deleteManyAssignment } =
    useClientQueries(
      schema
    ).caseExportTemplateProjectAssignment.useDeleteMany();
  const { mutateAsync: createManyAssignment } =
    useClientQueries(
      schema
    ).caseExportTemplateProjectAssignment.useCreateMany();
  const updateProject = useClientQueries(schema).projects.useUpdate();

  const [selectedTemplates, setSelectedTemplates] = useState<
    ExportTemplateOption[]
  >([]);
  const [selectedDefaultId, setSelectedDefaultId] = useState<number | null>(
    currentDefaultId
  );
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Initialize selectedTemplates from server data once loaded
  useEffect(() => {
    if (assignments && templates) {
      const assignedIds = new Set(assignments.map((a) => a.templateId));
      setSelectedTemplates(templates.filter((tpl) => assignedIds.has(tpl.id)));
      setIsDirty(false);
    }
  }, [assignments, templates]);

  // Initialize selectedDefaultId from prop
  useEffect(() => {
    setSelectedDefaultId(currentDefaultId);
  }, [currentDefaultId]);

  const selectedIds = useMemo(
    () => new Set(selectedTemplates.map((t) => t.id)),
    [selectedTemplates]
  );

  const handleTemplatesChange = useCallback(
    (newSelected: ExportTemplateOption[]) => {
      setSelectedTemplates(newSelected);
      // Clear default if it's no longer in the selected set
      setSelectedDefaultId(
        defaultAfterSelectionChange(selectedDefaultId, newSelected)
      );
      setIsDirty(true);
    },
    [selectedDefaultId]
  );

  const handleDefaultChange = (id: number | null) => {
    setSelectedDefaultId(id);
    setIsDirty(true);
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      // Step 1: Delete all existing assignments for this project
      await deleteManyAssignment({ where: { projectId } });

      // Step 2: Create new assignments
      const ids = Array.from(selectedIds);
      if (ids.length > 0) {
        await createManyAssignment({
          data: ids.map((templateId) => ({ templateId, projectId })),
        });
      }

      // Step 3: Update default (always — either set to selectedDefaultId or null)
      const defaultStillAssigned =
        selectedDefaultId != null && selectedIds.has(selectedDefaultId);
      await updateProject.mutateAsync({
        where: { id: projectId },
        data: {
          defaultCaseExportTemplateId: defaultStillAssigned
            ? selectedDefaultId
            : null,
        },
      });

      setIsDirty(false);
      toast.success(t("exportTemplates.saved"));
    } catch {
      toast.error(t("exportTemplates.saveError"));
    } finally {
      setIsSaving(false);
    }
  };

  const isLoading = templatesLoading || assignmentsLoading;

  return (
    <Card data-testid="export-template-assignment-section">
      <CardHeader>
        <CardTitle>{t("exportTemplates.title")}</CardTitle>
        <CardDescription>{t("exportTemplates.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : !templates || templates.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("exportTemplates.noTemplates")}
          </p>
        ) : (
          <>
            <ExportTemplatePicker
              templates={templates}
              selected={selectedTemplates}
              onSelectedChange={handleTemplatesChange}
              defaultId={selectedDefaultId}
              onDefaultChange={handleDefaultChange}
            />

            <div className="flex justify-end">
              <Button
                onClick={handleSave}
                disabled={!isDirty || isSaving}
                aria-label={t("exportTemplates.save")}
                className="group gap-0 transition-all duration-200 hover:gap-2"
              >
                {isSaving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                <span className="max-w-0 overflow-hidden whitespace-nowrap transition-all duration-200 group-hover:max-w-xs">
                  {isSaving
                    ? tCommon("actions.saving")
                    : t("exportTemplates.save")}
                </span>
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
