"use client";

import { ParameterAddForm } from "@/components/parameters/ParameterAddForm";
import { ParameterRow } from "@/components/parameters/ParameterRow";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import type { ParameterWithLookup } from "@/components/parameters/useParametersWithLookup";
import { useQueryClient } from "@tanstack/react-query";
import { SquareStack } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { apiFetch } from "~/lib/basePath";

export interface ParametersTabProps {
  caseId: number;
  projectId: number;
  parameters: ParameterWithLookup[];
  currentCaseVersion?: number;
}

export function ParametersTab({
  caseId,
  projectId,
  parameters: storedParameters,
  currentCaseVersion = 1,
}: ParametersTabProps) {
  const t = useTranslations("parameters");
  const queryClient = useQueryClient();
  // The order just dragged to, shown until the stored one is read again.
  const [draggedOrder, setDraggedOrder] = useState<number[] | null>(null);
  const parameters = useMemo(() => {
    if (!draggedOrder) return storedParameters;
    const place = new Map(draggedOrder.map((id, index) => [id, index]));
    return [...storedParameters].sort(
      (a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0)
    );
  }, [draggedOrder, storedParameters]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const handleDragEnd = async (event: DragEndEvent) => {
    if (!event.over || event.active.id === event.over.id) return;
    const oldIndex = parameters.findIndex((p) => p.id === event.active.id);
    const newIndex = parameters.findIndex((p) => p.id === event.over!.id);
    if (oldIndex === -1 || newIndex === -1) return;
    const reordered = arrayMove(parameters, oldIndex, newIndex);

    const parameterIds = reordered.map((p) => p.id);
    setDraggedOrder(parameterIds);
    const res = await apiFetch(`/api/repository/cases/${caseId}/parameters`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parameterIds }),
    }).catch(() => null);
    if (!res?.ok) toast.error(t("editError"));
    await queryClient.invalidateQueries({
      queryKey: ["zenstack", "TestCaseParameter"],
    });
    setDraggedOrder(null);
    void queryClient.invalidateQueries({
      queryKey: ["zenstack", "RepositoryCases"],
    });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="sticky top-0 z-10 border-b bg-card p-6">
        <ParameterAddForm
          caseId={caseId}
          projectId={projectId}
          existingCount={parameters.length}
        />
      </div>

      <div className="flex-1 px-6 py-2">
        {parameters.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center gap-2 py-12 text-center"
            data-testid="parameters-tab-empty"
          >
            <SquareStack className="h-8 w-8 text-muted-foreground" />
            <h3 className="text-base font-semibold">{t("emptyHeading")}</h3>
            <p className="text-sm text-muted-foreground">{t("emptyBody")}</p>
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
            modifiers={[restrictToVerticalAxis]}
          >
            <SortableContext
              items={parameters.map((p) => p.id)}
              strategy={verticalListSortingStrategy}
            >
              <div className="flex flex-col gap-3">
                {parameters.map((p) => (
                  <ParameterRow
                    key={p.id}
                    parameter={p}
                    caseId={caseId}
                    projectId={projectId}
                    currentCaseVersion={currentCaseVersion}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}
      </div>
    </div>
  );
}
