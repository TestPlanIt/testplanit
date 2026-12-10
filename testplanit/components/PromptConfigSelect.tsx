"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useTranslations } from "next-intl";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { schema } from "~/zenstack/schema";
import { PromptConfigNameDisplay } from "./PromptConfigNameDisplay";

const NONE = "__none__";

interface PromptConfigSelectProps {
  /** The chosen configuration's id, or null for none. */
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  /** What choosing no configuration means where this select is used. */
  noneLabel: string;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}

/**
 * Chooses one of the prompt configurations that can be used (active and not
 * deleted), or none. A stored configuration that can no longer be used is
 * still shown, marked as unavailable, so the choice is not silently blank.
 */
export function PromptConfigSelect({
  value,
  onChange,
  noneLabel,
  ariaLabel,
  disabled,
  className,
  "data-testid": testId = "prompt-config-select",
}: PromptConfigSelectProps) {
  const tCommon = useTranslations("common");
  const { data: promptConfigs } = useClientQueries(
    schema
  ).promptConfig.useFindMany({
    where: { isDeleted: false, isActive: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, isDefault: true },
  });

  const unavailable =
    !!value && !!promptConfigs && !promptConfigs.some((c) => c.id === value);

  return (
    <Select
      value={value || NONE}
      onValueChange={(next) => onChange(next === NONE ? null : next)}
      disabled={disabled}
    >
      <SelectTrigger
        className={className}
        aria-label={ariaLabel}
        data-testid={testId}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{noneLabel}</SelectItem>
        {promptConfigs?.map((config) => (
          <SelectItem key={config.id} value={config.id}>
            <PromptConfigNameDisplay
              name={config.name}
              isDefault={config.isDefault}
            />
          </SelectItem>
        ))}
        {unavailable && value ? (
          <SelectItem value={value}>
            {tCommon("fields.promptConfigUnavailable")}
          </SelectItem>
        ) : null}
      </SelectContent>
    </Select>
  );
}
