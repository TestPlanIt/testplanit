"use client";

import { AiModelNameDisplay } from "@/components/AiModelNameDisplay";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTranslations } from "next-intl";
import type { ComponentPropsWithoutRef } from "react";

export interface AiModelOption {
  id: number;
  name: string;
  provider?: string | null;
  isSystemDefault?: boolean;
}

type TriggerProps = Omit<
  ComponentPropsWithoutRef<typeof SelectTrigger>,
  "children" | "value" | "disabled"
>;

export interface AiModelSelectProps extends TriggerProps {
  /** A model's id as a string, one of `extraOptions`, or "" for no choice. */
  value: string;
  onValueChange: (value: string) => void;
  models: AiModelOption[];
  /** Choices listed before the models, such as "Use System Default". */
  extraOptions?: { value: string; label: string }[];
  placeholder?: string;
  disabled?: boolean;
  "data-testid"?: string;
}

/**
 * The one dropdown for picking an AI model. Everything not named above goes
 * to the trigger, so it works inside a `FormControl`.
 */
export function AiModelSelect({
  value,
  onValueChange,
  models,
  extraOptions = [],
  placeholder,
  disabled,
  "data-testid": testId,
  ...triggerProps
}: AiModelSelectProps) {
  const t = useTranslations("projects.settings.aiModels");

  return (
    <Select value={value} onValueChange={onValueChange} disabled={disabled}>
      <SelectTrigger data-testid={testId} {...triggerProps}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {extraOptions.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            data-testid={testId ? `${testId}-${option.value}` : undefined}
          >
            {option.label}
          </SelectItem>
        ))}
        {models.map((model) => (
          <SelectItem
            key={model.id}
            value={`${model.id}`}
            textValue={model.name}
            data-testid={testId ? `${testId}-${model.id}` : undefined}
          >
            <span className="flex min-w-0 items-center gap-2">
              <AiModelNameDisplay name={model.name} provider={model.provider} />
              {model.isSystemDefault && (
                <Badge variant="outline" className="shrink-0">
                  {t("systemDefault")}
                </Badge>
              )}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const SYSTEM_DEFAULT = "system-default";

interface DefaultAiModelSelectProps extends Omit<
  AiModelSelectProps,
  "value" | "onValueChange" | "onChange" | "extraOptions" | "placeholder"
> {
  /**
   * A model's id, null for the system default, or undefined for a project
   * that never chose either.
   */
  value: number | null | undefined;
  onChange: (value: number | null) => void;
}

/** A project's default model: the system default, or one specific model. */
export function DefaultAiModelSelect({
  value,
  onChange,
  ...props
}: DefaultAiModelSelectProps) {
  const t = useTranslations("projects.settings.aiModels");
  const tCommon = useTranslations("common");

  return (
    <AiModelSelect
      {...props}
      value={
        value === undefined ? "" : value === null ? SYSTEM_DEFAULT : `${value}`
      }
      onValueChange={(next) =>
        onChange(next === SYSTEM_DEFAULT ? null : Number(next))
      }
      extraOptions={[{ value: SYSTEM_DEFAULT, label: t("useSystemDefault") }]}
      placeholder={tCommon("placeholders.selectAModel")}
    />
  );
}
