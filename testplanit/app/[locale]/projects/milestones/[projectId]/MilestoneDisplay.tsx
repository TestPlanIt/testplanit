import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { Loading } from "@/components/Loading";
import { WindowVirtualizedList } from "@/components/WindowVirtualizedList";
import { useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { useTheme } from "next-themes";
import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "~/lib/navigation";
import {
  createColorMap,
  MilestonesWithTypes,
  sortMilestones,
} from "~/utils/milestoneUtils";
import { toCalendarDate } from "~/utils/calendarDate";
import { CompleteMilestoneDialog } from "../CompleteMilestoneDialog";
import { DeleteMilestoneModal } from "./DeleteMilestoneModal";
import MilestoneItemCard from "./MilestoneItemCard";

interface ColorMap {
  [key: string]: {
    dark: string;
    light: string;
  };
}

interface MilestoneDisplayProps {
  milestones: MilestonesWithTypes[];
  projectId?: number;
  /**
   * Mount only the cards near the viewport. For a list that scrolls with the
   * page: each card asks for its own summary and forecast when it mounts, so
   * a long list drawn whole sends two requests per milestone at once.
   */
  windowed?: boolean;
}

/** One card of the list: a milestone at its depth in the tree. */
interface MilestoneRow {
  milestone: MilestonesWithTypes;
  /** Depth under its ancestors; undefined for a completed milestone, which is
   * listed flat. */
  level?: number;
  /** The first completed milestone after open ones is set apart from them. */
  startsCompleted?: boolean;
}

/** `windowed` leaves a list of this many cards or fewer fully mounted. */
const WINDOWED_MILESTONES_MIN = 30;

/**
 * The list in display order: the open milestones as a tree read depth-first
 * from the roots, then the completed ones. An open milestone whose parent is
 * not among the open ones is a root. One pass builds the parent index;
 * walking the tree by filtering the whole list at every node compared each
 * milestone with every other.
 */
export function buildMilestoneRows(
  milestones: MilestonesWithTypes[]
): MilestoneRow[] {
  const sorted = sortMilestones([...milestones]);
  const openIds = new Set(
    sorted.filter((m) => !m.isCompleted).map((m) => m.id)
  );
  const openByParent = new Map<number | null, MilestonesWithTypes[]>();
  for (const milestone of sorted) {
    if (milestone.isCompleted) continue;
    const parentId =
      milestone.parentId != null && openIds.has(milestone.parentId)
        ? milestone.parentId
        : null;
    const siblings = openByParent.get(parentId);
    if (siblings) siblings.push(milestone);
    else openByParent.set(parentId, [milestone]);
  }

  const rows: MilestoneRow[] = [];
  const visit = (parentId: number | null, level: number) => {
    for (const milestone of openByParent.get(parentId) ?? []) {
      rows.push({ milestone, level });
      visit(milestone.id, level + 1);
    }
  };
  visit(null, 0);

  const openCount = rows.length;
  let firstCompleted = true;
  for (const milestone of sorted) {
    if (!milestone.isCompleted) continue;
    rows.push({
      milestone,
      startsCompleted: firstCompleted && openCount > 0,
    });
    firstCompleted = false;
  }
  return rows;
}

const MilestoneDisplay: React.FC<MilestoneDisplayProps> = ({
  milestones,
  projectId,
  windowed = false,
}) => {
  const { data: session } = useSession();
  const { resolvedTheme } = useTheme();
  const { data: colors, isLoading: isColorsLoading } = useClientQueries(
    schema
  ).color.useFindMany({
    include: { colorFamily: true },
    orderBy: { colorFamily: { order: "asc" } },
  });
  const { mutateAsync: updateMilestones } =
    useClientQueries(schema).milestones.useUpdate();
  const router = useRouter();
  const queryClient = useQueryClient();

  // Distinct synced-integration ids among these milestones, so the mapping
  // lookup below fires ONE request per integration for the whole list rather
  // than one per milestone (the milestones-page passive-refresh does the same).
  const integrationIds = React.useMemo(() => {
    const ids = new Set<number>();
    for (const m of milestones) {
      if (m.integrationId != null) ids.add(m.integrationId);
    }
    return Array.from(ids);
  }, [milestones]);

  // Active IntegrationProject mappings (key + full name) for those
  // integrations, scoped to THIS project so a shared integration doesn't leak
  // another project's mappings. Threaded to each card's source badge to
  // render the Jira project ("space") segment.
  const { data: integrationProjects } = useClientQueries(
    schema
  ).integrationProject.useFindMany(
    {
      where: {
        isActive: true,
        projectIntegration: {
          projectId,
          integrationId: { in: integrationIds },
        },
      },
      select: {
        externalProjectKey: true,
        externalProjectName: true,
        projectIntegration: {
          select: {
            integrationId: true,
            integration: { select: { provider: true } },
          },
        },
      },
    },
    { enabled: projectId != null && integrationIds.length > 0 }
  );

  const [colorMap, setColorMap] = useState<ColorMap | null>(null);
  const [selectedMilestoneForAction, setSelectedMilestoneForAction] =
    useState<MilestonesWithTypes | null>(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [isCompleteMilestoneDialogOpen, setIsCompleteMilestoneDialogOpen] =
    useState(false);

  useEffect(() => {
    if (colors) {
      const map = createColorMap(colors);
      setColorMap(map);
    }
  }, [colors]);

  const rows = useMemo(
    () => buildMilestoneRows(milestones ?? []),
    [milestones]
  );
  const completedById = useMemo(
    () => new Map((milestones ?? []).map((m) => [m.id, m.isCompleted])),
    [milestones]
  );

  if (isColorsLoading || !colorMap) return <Loading />;
  if (milestones?.length === 0) return null;

  if (!session) return null;

  const handleOpenCompleteDialog = (milestone: MilestonesWithTypes) => {
    setSelectedMilestoneForAction(milestone);
    setIsCompleteMilestoneDialogOpen(true);
  };

  const handleStartMilestone = async (milestone: MilestonesWithTypes) => {
    // `startedAt` is a calendar date, so today's date rather than this instant:
    // storing the raw time would read back as tomorrow for an evening click
    // west of Greenwich, since the field renders without tz conversion.
    const startDate = toCalendarDate(new Date());
    await updateMilestones({
      where: { id: milestone.id },
      data: { isStarted: true, startedAt: startDate },
    });
  };

  const handleStopMilestone = async (milestone: MilestonesWithTypes) => {
    await updateMilestones({
      where: { id: milestone.id },
      data: { isStarted: false, startedAt: null },
    });
  };

  const handleReopenMilestone = async (milestone: MilestonesWithTypes) => {
    await updateMilestones({
      where: { id: milestone.id },
      data: { isCompleted: false, completedAt: null },
    });
  };

  const openEditModal = (milestone: MilestonesWithTypes) => {
    router.push(`/projects/milestones/${projectId}/${milestone.id}?edit=true`);
  };

  const openDeleteModal = (milestone: MilestonesWithTypes) => {
    setSelectedMilestoneForAction(milestone);
    setDeleteModalOpen(true);
  };

  const isParentCompleted = (parentId: number | null): boolean => {
    if (!parentId) return false;
    return completedById.get(parentId) ?? false;
  };

  const renderRow = (row: MilestoneRow) => {
    const card = (
      <MilestoneItemCard
        milestone={row.milestone}
        projectId={projectId}
        integrationProjects={integrationProjects}
        theme={resolvedTheme}
        colorMap={colorMap}
        session={session}
        isParentCompleted={isParentCompleted}
        onOpenCompleteDialog={handleOpenCompleteDialog}
        onStartMilestone={handleStartMilestone}
        onStopMilestone={handleStopMilestone}
        onReopenMilestone={handleReopenMilestone}
        onOpenEditModal={openEditModal}
        onOpenDeleteModal={openDeleteModal}
        level={row.level}
      />
    );
    // Padding, not a margin: a windowed row's height is measured from its
    // box, and a margin would fall outside it.
    return row.startsCompleted ? <div className="pt-8">{card}</div> : card;
  };

  return (
    <div className="flex w-full flex-col items-center">
      <div className="relative w-full">
        {windowed && rows.length > WINDOWED_MILESTONES_MIN ? (
          <WindowVirtualizedList
            items={rows}
            getKey={(row) => row.milestone.id}
            renderItem={renderRow}
            data-testid="milestone-list"
          />
        ) : (
          <div className="flex w-full flex-col" data-testid="milestone-list">
            {rows.map((row) => (
              <React.Fragment key={row.milestone.id}>
                {renderRow(row)}
              </React.Fragment>
            ))}
          </div>
        )}
      </div>

      {selectedMilestoneForAction && (
        <CompleteMilestoneDialog
          open={isCompleteMilestoneDialogOpen}
          onOpenChange={setIsCompleteMilestoneDialogOpen}
          milestoneToComplete={selectedMilestoneForAction}
          onCompleteSuccess={() => {
            setSelectedMilestoneForAction(null);
            void queryClient.invalidateQueries({
              predicate: (query) =>
                JSON.stringify(query.queryKey).includes("Milestones"),
            });
            router.refresh();
          }}
        />
      )}

      {selectedMilestoneForAction && (
        <DeleteMilestoneModal
          milestone={selectedMilestoneForAction}
          open={deleteModalOpen}
          onOpenChange={setDeleteModalOpen}
          milestones={milestones}
        />
      )}
    </div>
  );
};

export default MilestoneDisplay;
