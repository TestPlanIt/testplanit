"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { WorkflowStateDisplay } from "@/components/WorkflowStateDisplay";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { format } from "date-fns";
import { CalendarIcon, CircleCheckBig, TriangleAlert } from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { isCompleteNotPermittedError } from "~/utils/completionError";
import { useRouter } from "~/lib/navigation";
import { IconName } from "~/types/globals";
import { cn } from "~/utils";

export interface CompletableSession {
  id: number;
  name: string;
  projectId: number;
  templateId: number;
  stateId: number;
  configId: number | null;
  milestoneId: number | null;
  assignedToId: string | null;
  estimate: number | null;
  forecastManual: number | null;
  forecastAutomated: number | null;
  elapsed: number | null;
  note: any;
  mission: any;
  currentVersion: number;
  project: { name: string };
  template: {
    id: number;
    templateName: string;
    isDeleted: boolean;
    isDefault: boolean;
    isEnabled: boolean;
  };
  configuration: { name: string } | null;
  milestone?: { name: string } | null;
  state: { name: string };
  assignedTo: { name: string } | null;
  tags?: string;
  attachments?: string;
  issues?: { id: number; name: string; externalId?: string | null }[];
}

interface CompleteSessionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: CompletableSession;
  projectId: number;
}

export function CompleteSessionDialog({
  open,
  onOpenChange,
  session,
  projectId,
}: CompleteSessionDialogProps) {
  const router = useRouter();
  const { data: userSession } = useSession();
  const t = useTranslations();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const { mutateAsync: updateSessions } =
    useClientQueries(schema).sessions.useUpdate();
  const { mutateAsync: createSessionVersions } =
    useClientQueries(schema).sessionVersions.useCreate();
  const { data: workflows } = useClientQueries(schema).workflows.useFindMany({
    where: {
      isDeleted: false,
      isEnabled: true,
      scope: "SESSIONS",
      workflowType: "DONE",
      projects: {
        some: {
          projectId: projectId,
        },
      },
    },
    orderBy: { order: "asc" },
    include: { icon: true, color: true },
  });

  const [selectedStateId, setSelectedStateId] = useState<number>(
    session?.stateId || 0
  );

  useEffect(() => {
    if (workflows && workflows.length > 0) {
      // workflows are already sorted by order ascending, so first item is the lowest order
      setSelectedStateId(workflows[0].id ?? session?.stateId);
    } else {
      // If no workflows available, keep the current state
      setSelectedStateId(session?.stateId || 0);
    }
  }, [workflows, session?.stateId]);

  if (!open || !session) {
    return null;
  }

  // If no workflows configured, show a message instead of preventing render
  if (!workflows || workflows.length === 0) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("sessions.actions.complete")}</DialogTitle>
            <DialogDescription className="sr-only">
              {t("sessions.actions.complete")}
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <p className="text-muted-foreground">
              {t("sessions.completeDialog.noWorkflowsConfigured")}
            </p>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  const handleComplete = async () => {
    try {
      setIsSubmitting(true);
      const nextVersion = session.currentVersion + 1;

      // Complete the session BEFORE snapshotting the version. The completion
      // write is the one the server gates on canClose, and SessionVersions is
      // unique on (sessionId, version) — snapshotting first would leave an
      // orphan row behind a rejected update, and the retry would then collide
      // on that unique index and never succeed.
      await updateSessions({
        where: { id: session.id },
        data: {
          isCompleted: true,
          completedAt: selectedDate,
          stateId: selectedStateId,
          currentVersion: nextVersion,
        },
      });

      await createSessionVersions({
        data: {
          sessionId: session.id,
          version: nextVersion,
          name: session.name,
          staticProjectId: projectId,
          staticProjectName: session.project?.name ?? "",
          projectId: projectId,
          templateId: session.templateId,
          templateName: session.template.templateName,
          configId: session.configId,
          configurationName: session.configuration?.name || null,
          milestoneId: session.milestoneId,
          milestoneName: session.milestone?.name || null,
          stateId: selectedStateId,
          stateName:
            workflows?.find((w) => w.id === selectedStateId)?.name ||
            session.state.name,
          assignedToId: session.assignedToId,
          assignedToName: session.assignedTo?.name || null,
          createdById: userSession?.user?.id || "",
          createdByName: userSession?.user?.name || "",
          estimate: session.estimate,
          forecastManual: session.forecastManual,
          forecastAutomated: session.forecastAutomated,
          elapsed: session.elapsed,
          note: JSON.stringify(session.note),
          mission: JSON.stringify(session.mission),
          isCompleted: true,
          completedAt: selectedDate,
          tags: session.tags || "[]",
          attachments: session.attachments || "[]",
        },
      });

      router.refresh();
      onOpenChange(false);
    } catch (error) {
      console.error("Error completing session:", error);
      toast.error(
        isCompleteNotPermittedError(error)
          ? t("common.errors.completeNotPermitted")
          : t("common.errors.somethingWentWrong"),
        { id: "complete-session-permission-error" }
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <div className="flex items-center gap-2">
              <div>
                <CircleCheckBig className="h-6 w-6 shrink-0" />
              </div>
              <div>{t("sessions.actions.complete")}</div>
            </div>
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("sessions.actions.complete")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            {t("sessions.complete.confirmMessage", { name: session.name })}
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">
              {t("common.fields.state")}
            </label>
            <Select
              value={selectedStateId.toString()}
              onValueChange={(value) => setSelectedStateId(Number(value))}
            >
              <SelectTrigger aria-label={t("common.fields.state")}>
                <SelectValue
                  placeholder={t("common.placeholders.selectState")}
                />
              </SelectTrigger>
              <SelectContent>
                {workflows?.map((workflow) => (
                  <SelectItem key={workflow.id} value={workflow.id.toString()}>
                    <WorkflowStateDisplay
                      state={{
                        name: workflow.name,
                        icon: { name: workflow.icon?.name as IconName },
                        color: { value: workflow.color?.value ?? "" },
                        requiresReview: workflow.requiresReview,
                      }}
                      size="sm"
                    />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">
              {t("sessions.complete.fields.completionDate")}
            </label>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className={cn(
                    "w-full justify-start text-start font-normal",
                    !selectedDate && "text-muted-foreground"
                  )}
                >
                  <CalendarIcon className="h-4 w-4" />
                  {selectedDate ? (
                    <span>{format(selectedDate, "PPP")}</span>
                  ) : (
                    <span>{t("sessions.complete.placeholders.pickDate")}</span>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0">
                <Calendar
                  mode="single"
                  selected={selectedDate}
                  onSelect={(date) => date && setSelectedDate(date)}
                  autoFocus
                />
              </PopoverContent>
            </Popover>
          </div>

          <div className="flex items-start space-x-2 bg-destructive p-2 text-destructive-foreground">
            <TriangleAlert className="h-12 w-12 shrink-0" />
            <p>{t("sessions.complete.warning")}</p>
          </div>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            {t("common.cancel")}
          </Button>
          <Button
            variant="destructive"
            onClick={handleComplete}
            disabled={isSubmitting}
          >
            {t("sessions.actions.complete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
