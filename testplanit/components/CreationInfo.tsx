"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { DateFormatter } from "@/components/DateFormatter";
import { UserDisplay } from "@/components/search/UserDisplay";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  CalendarClock,
  History,
  NotebookPen,
  User,
  UserPen,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import React, { useCallback, useRef, useState } from "react";
import { cn, type ClassValue } from "~/utils";

export interface CreationInfoProps {
  userId?: string | null;
  createdAt?: Date | string | null;
  /** When the record was staged before it was created, if it was. */
  stagedAt?: Date | string | null;
  /** "updated": the user and date of the last update, not of the creation. */
  variant?: "created" | "updated";
  className?: ClassValue;
}

export const CreationInfo: React.FC<CreationInfoProps> = ({
  userId,
  createdAt,
  stagedAt,
  variant = "created",
  className,
}) => {
  const t = useTranslations();
  const { data: session } = useSession();
  const { data: user } = useClientQueries(schema).user.useFindFirst(
    {
      where: { id: userId ?? "" },
      select: { name: true, image: true },
    },
    { enabled: !!userId }
  );

  // When the component is very narrow (e.g. the details side-panel in a slim
  // browser), collapse the "Created by/at" text labels into icons so the actual
  // value (name/date) keeps the room. Measured synchronously on attach so a
  // remount doesn't flash the wide layout.
  const [narrow, setNarrow] = useState(false);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const setRootRef = useCallback((node: HTMLDivElement | null) => {
    resizeObserverRef.current?.disconnect();
    if (node && typeof ResizeObserver !== "undefined") {
      setNarrow(node.offsetWidth > 0 && node.offsetWidth < 220);
      const ro = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? 0;
        setNarrow(width > 0 && width < 220);
      });
      ro.observe(node);
      resizeObserverRef.current = ro;
    }
  }, []);

  if (!userId && !createdAt) {
    return null;
  }

  const updated = variant === "updated";
  const createdByLabel = t(
    updated ? "common.fields.lastUpdatedBy" : "common.fields.createdBy"
  );
  const createdAtLabel = t(
    updated ? "common.fields.lastUpdatedAt" : "common.fields.createdAt"
  );
  const UserIcon = updated ? UserPen : User;
  const DateIcon = updated ? History : CalendarClock;
  const stagedAtLabel = t("common.fields.stagedAt");
  const dateFormat =
    (session?.user.preferences?.dateFormat || "MM-dd-yyyy") +
    " " +
    (session?.user.preferences?.timeFormat || "HH:mm");

  return (
    <div
      ref={setRootRef}
      className={cn("w-full space-y-2", className)}
      data-testid={updated ? "update-info" : "creation-info"}
    >
      {userId && user?.name && (
        <div className="flex w-full min-w-0 items-center gap-2 text-sm">
          {narrow && (
            <Tooltip>
              <TooltipTrigger asChild>
                <UserIcon
                  className="h-4 w-4 shrink-0 text-muted-foreground"
                  aria-label={createdByLabel}
                />
              </TooltipTrigger>
              <TooltipContent>{createdByLabel}</TooltipContent>
            </Tooltip>
          )}
          <UserDisplay
            userId={userId}
            userName={user.name ?? undefined}
            userImage={user.image}
            prefix={narrow ? undefined : createdByLabel}
            size="small"
          />
        </div>
      )}
      {createdAt && (
        <div className="flex w-full min-w-0 items-center gap-2 text-sm text-muted-foreground">
          {narrow ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <DateIcon
                  className="h-4 w-4 shrink-0"
                  aria-label={createdAtLabel}
                />
              </TooltipTrigger>
              <TooltipContent>{createdAtLabel}</TooltipContent>
            </Tooltip>
          ) : (
            <span className="shrink-0">{createdAtLabel}:</span>
          )}
          <span className="truncate">
            <DateFormatter
              date={createdAt}
              formatString={dateFormat}
              timezone={session?.user.preferences?.timezone}
            />
          </span>
        </div>
      )}
      {stagedAt && (
        <div
          className="flex w-full min-w-0 items-center gap-2 text-sm text-muted-foreground"
          data-testid="creation-info-staged-at"
        >
          {narrow ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <NotebookPen
                  className="h-4 w-4 shrink-0"
                  aria-label={stagedAtLabel}
                />
              </TooltipTrigger>
              <TooltipContent>{stagedAtLabel}</TooltipContent>
            </Tooltip>
          ) : (
            <span className="shrink-0">{stagedAtLabel}:</span>
          )}
          <span className="truncate">
            <DateFormatter
              date={stagedAt}
              formatString={dateFormat}
              timezone={session?.user.preferences?.timezone}
            />
          </span>
        </div>
      )}
    </div>
  );
};
