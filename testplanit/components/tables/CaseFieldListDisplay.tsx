import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { Badge } from "@/components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { CaseFields } from "~/zenstack/models";
import { LayoutList } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";

const HOVER_OPEN_DELAY_MS = 200;
const HOVER_CLOSE_DELAY_MS = 100;

interface CaseFieldListProps {
  caseFields: { caseFieldId: number }[];
  usePopover?: boolean;
  /** Open the list when the pointer rests on the badge, not only on click. */
  openOnHover?: boolean;
  /** Badge text for the count; the bare number when omitted. */
  label?: (count: number) => string;
  "data-testid"?: string;
}

export const CaseFieldListDisplay: React.FC<CaseFieldListProps> = ({
  caseFields,
  usePopover = true,
  openOnHover = false,
  label,
  "data-testid": testId,
}) => {
  const [open, setOpen] = useState(false);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearHoverTimeout = () => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
  };

  const setOpenAfter = (next: boolean, delay: number) => {
    clearHoverTimeout();
    hoverTimeoutRef.current = setTimeout(() => setOpen(next), delay);
  };

  useEffect(() => clearHoverTimeout, []);

  const { data: allCaseFields } = useClientQueries(
    schema
  ).caseFields.useFindMany({
    orderBy: { displayName: "asc" },
    where: {
      AND: [
        {
          id: {
            in: (caseFields || []).map((caseField) => caseField.caseFieldId),
          },
        },
        { isDeleted: false },
      ],
    },
  });

  if (!allCaseFields || allCaseFields.length === 0) {
    return null;
  }

  const renderContent = () => (
    <>
      <div className="flex max-h-[calc(100vh-400px)] flex-wrap items-center overflow-auto">
        {allCaseFields.map((caseField: CaseFields) => (
          <Badge
            key={caseField.id}
            className=" m-1 items-center rounded-xl border bg-primary p-1 text-primary-foreground"
          >
            <div className="flex items-center gap-2">
              <div>{caseField?.displayName}</div>
            </div>
          </Badge>
        ))}
      </div>
    </>
  );

  if (usePopover) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          data-testid={testId}
          {...(openOnHover && {
            onMouseEnter: () => setOpenAfter(true, HOVER_OPEN_DELAY_MS),
            onMouseLeave: () => setOpenAfter(false, HOVER_CLOSE_DELAY_MS),
            onClick: (event: React.MouseEvent) => {
              event.preventDefault();
              clearHoverTimeout();
              setOpen(true);
            },
          })}
        >
          <Badge>
            <LayoutList className="me-1 h-4 w-4" />
            {label ? label(allCaseFields.length) : allCaseFields.length}
          </Badge>
        </PopoverTrigger>
        <PopoverContent
          data-testid={testId ? `${testId}-list` : undefined}
          onWheel={(event) => event.stopPropagation()}
          {...(openOnHover && {
            onOpenAutoFocus: (event: Event) => event.preventDefault(),
            onMouseEnter: clearHoverTimeout,
            onMouseLeave: () => setOpenAfter(false, HOVER_CLOSE_DELAY_MS),
          })}
        >
          {renderContent()}
        </PopoverContent>
      </Popover>
    );
  } else {
    return <div>{renderContent()}</div>;
  }
};
