"use client";

import DynamicIcon from "@/components/DynamicIcon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTranslations } from "next-intl";
import { cn } from "~/utils";
import { IconName } from "~/types/globals";

export interface FieldOptionItem {
  id: number;
  name: string;
  icon?: { name: string } | null;
  iconColor?: { value: string } | null;
}

export function FieldOptionLabel({
  option,
}: {
  option: Pick<FieldOptionItem, "name" | "icon" | "iconColor">;
}) {
  return (
    <div className="flex items-center">
      <DynamicIcon
        className="me-1 h-4 w-4 shrink-0"
        name={option.icon?.name as IconName}
        color={option.iconColor?.value}
      />
      <span className="truncate">{option.name}</span>
    </div>
  );
}

interface FieldOptionSelectProps<K extends "id" | "name"> {
  options: FieldOptionItem[];
  /** What a selection is stored as: a case field stores the option's id, a result field its name. */
  storeAs: K;
  value: FieldOptionItem[K] | null | undefined;
  onValueChange: (value: FieldOptionItem[K]) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean | "true" | "false";
  "data-testid"?: string;
}

export function FieldOptionSelect<K extends "id" | "name">({
  options,
  storeAs,
  value,
  onValueChange,
  placeholder,
  disabled,
  className,
  id,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "data-testid": testId,
}: FieldOptionSelectProps<K>) {
  const tCommon = useTranslations("common");

  return (
    <Select
      value={value == null ? "" : String(value)}
      onValueChange={(selected) => {
        const option = options.find(
          (candidate) => String(candidate[storeAs]) === selected
        );
        if (option) onValueChange(option[storeAs]);
      }}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        className={cn("w-full", className)}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        data-testid={testId}
      >
        <SelectValue
          placeholder={placeholder ?? tCommon("placeholders.selectOption")}
        />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.id} value={String(option[storeAs])}>
            <FieldOptionLabel option={option} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
