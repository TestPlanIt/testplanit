"use client";

import { DateTextDisplay } from "@/components/DateTextDisplay";
import { RecordKeyMenuItem } from "@/components/RecordKeyMenuItem";
import { MilestoneForecastChips } from "@/components/MilestoneForecastChips";
import { MilestoneSummary } from "@/components/MilestoneSummary";
import { CalendarDisplay } from "@/components/DateCalendarDisplay";
import DynamicIcon from "@/components/DynamicIcon";
import { ItemRow } from "@/components/ItemRow";
import TextFromJson from "@/components/TextFromJson";
import { Badge } from "@/components/ui/badge";
import {
  MilestoneSourceBadge,
  type MilestoneIntegrationProject,
} from "@/components/MilestoneSourceBadge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { parseISO } from "date-fns";
import {
  CheckCircle,
  MoreVertical,
  RotateCcw,
  SquarePen,
  SquarePlay,
  StopCircle,
  Trash,
} from "lucide-react";
import type { Session } from "next-auth";
import { useTranslations } from "next-intl";
import React from "react";
import {
  contrastingTextColor,
  statusSurfaceVars,
} from "~/utils/contrastingTextColor";
import {
  ColorMap,
  getStatus,
  hasCalendarDates,
  isTrackerManaged,
  getStatusStyle,
  MilestonesWithTypes,
} from "~/utils/milestoneUtils";
import type { IconName } from "~/types/globals";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { ApplicationArea } from "~/zenstack/models";

interface MilestoneItemCardProps {
  milestone: MilestonesWithTypes;
  projectId?: number;
  /** Active IntegrationProject mappings, forwarded to the source badge to
   * render the Jira project ("space") segment. */
  integrationProjects?: MilestoneIntegrationProject[] | null;
  theme: string | undefined;
  colorMap: ColorMap | null;
  session: Session | null;
  isParentCompleted: (parentId: number | null) => boolean;
  onOpenCompleteDialog: (milestone: MilestonesWithTypes) => void;
  onStartMilestone: (milestone: MilestonesWithTypes) => Promise<void>;
  onStopMilestone: (milestone: MilestonesWithTypes) => Promise<void>;
  onReopenMilestone: (milestone: MilestonesWithTypes) => Promise<void>;
  onOpenEditModal: (milestone: MilestonesWithTypes) => void;
  onOpenDeleteModal: (milestone: MilestonesWithTypes) => void;
  level?: number;
}

const MilestoneItemCard: React.FC<MilestoneItemCardProps> = ({
  milestone,
  projectId,
  integrationProjects,
  theme,
  colorMap,
  session,
  isParentCompleted,
  onOpenCompleteDialog,
  onStartMilestone,
  onStopMilestone,
  onReopenMilestone,
  onOpenEditModal,
  onOpenDeleteModal,
  level = 0,
}) => {
  const t = useTranslations("milestones");
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common");
  // The row menu follows the user's Milestones permissions in this project.
  const { permissions: milestonePermissions } = useProjectPermissions(
    projectId ?? 0,
    ApplicationArea.Milestones
  );

  if (!session || !colorMap) return null;

  const startDate = milestone.startedAt
    ? parseISO(milestone.startedAt.toISOString())
    : null;
  const endDate = milestone.completedAt
    ? parseISO(milestone.completedAt.toISOString())
    : null;
  const status = getStatus(milestone);
  const { bg, border, badge } = getStatusStyle(
    status,
    theme || "light",
    colorMap
  );
  // Start/Stop/Complete/Reopen write isStarted/isCompleted/startedAt/
  // completedAt, all locked by @deny('update', integrationId != null) for
  // synced milestones — hide those actions instead of offering ones that
  // always fail. The tracker owns a synced milestone's lifecycle.
  const isSynced = isTrackerManaged(milestone);

  // Without a project to resolve permissions in, only a system
  // administrator is offered the menu.
  const isSystemAdmin = session.user.access === "ADMIN";
  const canAddEdit = milestonePermissions?.canAddEdit ?? isSystemAdmin;
  const canDelete = milestonePermissions?.canDelete ?? isSystemAdmin;
  const canClose = milestonePermissions?.canClose ?? isSystemAdmin;
  const canManage = canAddEdit || canDelete || canClose;

  return (
    // Nesting offset lives on a wrapper so the row itself stays a plain
    // full-width block — it is the query container, and its width has to be
    // the width the content actually gets.
    <div
      style={{
        marginInlineStart: `${level * 20}px`,
        width: `calc(100% - ${level * 20}px)`,
      }}
    >
      <ItemRow
        leading={
          startDate ? (
            <div className="flex max-w-0 shrink-0 overflow-hidden opacity-0 transition-all duration-200 ease-out motion-reduce:transition-none @2xl:me-3 @2xl:max-w-20 @2xl:opacity-100">
              <CalendarDisplay
                date={startDate}
                dateOnly={hasCalendarDates(milestone)}
              />
            </div>
          ) : null
        }
        trailing={
          endDate ? (
            <div className="flex max-w-0 shrink-0 overflow-hidden opacity-0 transition-all duration-200 ease-out motion-reduce:transition-none @2xl:ms-3 @2xl:max-w-20 @2xl:opacity-100">
              <CalendarDisplay
                date={endDate}
                showYear={milestone.isCompleted}
                dateOnly={hasCalendarDates(milestone)}
              />
            </div>
          ) : null
        }
        href={
          projectId
            ? `/projects/milestones/${projectId}/${milestone.id}`
            : `/milestone/${milestone.id}`
        }
        name={milestone.name}
        surface={{ background: bg, border }}
        icon={
          <DynamicIcon
            name={
              (milestone.milestoneType?.icon?.name as IconName) || "milestone"
            }
            className="h-5 w-5 shrink-0"
          />
        }
        adornments={[
          {
            key: "source",
            tier: "lg",
            // The badge measures itself and sheds segments down to its icon;
            // let it negotiate with the name directly rather than through a
            // wrapper of ours.
            bare: true,
            content: (
              <MilestoneSourceBadge
                milestone={milestone}
                projectId={projectId}
                integrationProjects={integrationProjects}
              />
            ),
          },
        ]}
        identityChips={[
          (startDate || endDate) && {
            key: "dates",
            // A clipped date range is unreadable, so it collapses whole once
            // the row is too narrow to seat it. Bounded above as well: from
            // @2xl the calendar blocks on the card edges carry the same dates,
            // and the two must never render together.
            tier: "md",
            maxTier: "2xl",
            pinned: true,
            content: (
              <span className="truncate text-sm whitespace-nowrap">
                <DateTextDisplay
                  responsive
                  dateOnly={hasCalendarDates(milestone)}
                  startDate={startDate}
                  endDate={endDate}
                  isCompleted={milestone.isCompleted}
                />
              </span>
            ),
          },
        ]}
        state={
          <Badge
            data-status-surface
            style={{
              ...statusSurfaceVars(badge),
              backgroundColor: badge,
              color: contrastingTextColor(badge),
            }}
            className="border-2 border-secondary-foreground text-sm whitespace-nowrap"
          >
            {t(`statusLabels.${status}` as any)}
          </Badge>
        }
        actions={
          canManage && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="secondary"
                  size="icon"
                  className="m-0 h-7 w-7 p-0"
                  aria-label={tCommon("actions.actionsLabel")}
                >
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuGroup>
                  {canAddEdit &&
                    !isSynced &&
                    !milestone.isStarted &&
                    !milestone.isCompleted && (
                      <DropdownMenuItem
                        onSelect={() => onStartMilestone(milestone)}
                      >
                        <SquarePlay className="me-2 h-5 w-5" />
                        {tGlobal("common.actions.start")}
                      </DropdownMenuItem>
                    )}
                  {canAddEdit &&
                    !isSynced &&
                    milestone.isStarted &&
                    !milestone.isCompleted && (
                      <DropdownMenuItem
                        onSelect={() => onStopMilestone(milestone)}
                      >
                        <StopCircle className="me-2 h-5 w-5" />
                        {t("status.stop")}
                      </DropdownMenuItem>
                    )}
                  {/* Reopening clears the completed flag, which takes Complete,
                      and is a change to the milestone, which takes Add/Edit. */}
                  {canClose &&
                    canAddEdit &&
                    !isSynced &&
                    milestone.isCompleted && (
                      <DropdownMenuItem
                        onSelect={() => onReopenMilestone(milestone)}
                        disabled={isParentCompleted(milestone.parentId)}
                      >
                        <RotateCcw className="me-2 h-5 w-5" />
                        {t("status.reopen")}
                      </DropdownMenuItem>
                    )}
                  {canAddEdit && (
                    <DropdownMenuItem
                      onSelect={() => onOpenEditModal(milestone)}
                    >
                      <div className="flex items-center">
                        <SquarePen className="me-2 h-5 w-5" />
                        {tCommon("actions.edit")}
                      </div>
                    </DropdownMenuItem>
                  )}
                  {canClose &&
                    !isSynced &&
                    milestone.isStarted &&
                    !milestone.isCompleted && (
                      <DropdownMenuItem
                        onSelect={() => onOpenCompleteDialog(milestone)}
                      >
                        <CheckCircle className="me-2 h-5 w-5" />
                        {tGlobal("common.actions.complete")}
                      </DropdownMenuItem>
                    )}
                  <RecordKeyMenuItem
                    type="MILESTONE"
                    id={milestone.id}
                    projectId={projectId}
                  />
                  {canDelete && (
                    <DropdownMenuItem
                      onSelect={() => onOpenDeleteModal(milestone)}
                      className="text-destructive focus:text-destructive-text"
                    >
                      <div className="flex items-center">
                        <Trash className="me-2 h-5 w-5" />
                        {tCommon("actions.delete")}
                      </div>
                    </DropdownMenuItem>
                  )}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )
        }
        progress={
          <MilestoneSummary
            milestoneId={milestone.id}
            projectId={projectId}
            // The remaining-effort forecast rides the counts line under the
            // bar rather than a leading chip, which would push the bar's
            // start to the right of the row.
            meta={<MilestoneForecastChips milestoneId={milestone.id} />}
          />
        }
        noteBelowName
        noteTier="base"
        note={
          milestone.note ? (
            <span className="pl-6">
              <TextFromJson
                jsonString={milestone.note as string}
                format="text"
                room={`milestone-note-${milestone.id}`}
              />
            </span>
          ) : null
        }
      />
    </div>
  );
};

export default MilestoneItemCard;
