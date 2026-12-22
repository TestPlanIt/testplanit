"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Asterisk } from "lucide-react";
import type { ReactNode } from "react";
import type { WindowPolicyMode } from "~/utils/windowPolicy";

export type { WindowPolicyMode } from "~/utils/windowPolicy";

export interface WindowPolicyFieldProps {
  /** `${idPrefix}-mode-select` is the trigger's id and data-testid; `${idPrefix}-minutes` is the input id; `${idPrefix}-minutes-input` is the input's data-testid. */
  idPrefix: string;
  mode: WindowPolicyMode;
  onModeChange: (mode: WindowPolicyMode) => void;
  minutes: string;
  onMinutesChange: (minutes: string) => void;
  labels: {
    inherit: string;
    disable: string;
    custom: string;
    minutesBefore: string;
    /** Already resolved for the current minutes value. */
    minutesUnit: string;
    minutesAria: string;
  };
  min?: number;
  max?: number;
  placeholder?: string;
  disabled?: boolean;
  /** Rendered in the same flex row after the minutes input. */
  children?: ReactNode;
  /** Rendered under the row. */
  hint?: ReactNode;
}

export function WindowPolicyField({
  idPrefix,
  mode,
  onModeChange,
  minutes,
  onMinutesChange,
  labels,
  min,
  max,
  placeholder,
  disabled,
  children,
  hint,
}: WindowPolicyFieldProps) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Select
          value={mode}
          onValueChange={(value) => onModeChange(value as WindowPolicyMode)}
          disabled={disabled}
        >
          <SelectTrigger
            id={`${idPrefix}-mode-select`}
            className="w-80 max-w-full"
            data-testid={`${idPrefix}-mode-select`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="inherit">{labels.inherit}</SelectItem>
            <SelectItem value="disable">{labels.disable}</SelectItem>
            <SelectItem value="custom">{labels.custom}</SelectItem>
          </SelectContent>
        </Select>
        {mode === "custom" && (
          <div className="flex items-center gap-2 text-sm">
            <Label
              htmlFor={`${idPrefix}-minutes`}
              className="flex items-center font-normal"
            >
              {labels.minutesBefore}
              <sup>
                <Asterisk className="h-3 w-3 text-destructive" />
              </sup>
            </Label>
            <Input
              id={`${idPrefix}-minutes`}
              data-testid={`${idPrefix}-minutes-input`}
              type="number"
              min={min}
              max={max}
              placeholder={placeholder}
              value={minutes}
              onChange={(event) => onMinutesChange(event.target.value)}
              className="w-24"
              aria-label={labels.minutesAria}
            />
            <span>{labels.minutesUnit}</span>
          </div>
        )}
        {children}
      </div>
      {hint}
    </>
  );
}
