"use client";

import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTranslations } from "next-intl";
import { REDACTION_SENTINEL } from "~/lib/services/parameterRedaction";
import {
  allowedValuesFromText,
  type ParameterDefinitionValues,
} from "./parameterDefinition";

/** Radix takes no empty item value; this one stands for "no default". */
const NO_VALUE = "__no_value__";

interface ParameterDefaultInputProps {
  id: string;
  type: ParameterDefinitionValues["type"];
  selectSource: ParameterDefinitionValues["selectSource"];
  allowedValuesText: string;
  value: string;
  onChange: (value: string) => void;
}

/**
 * Default value of a parameter: a choice where the type has a fixed set of
 * values, a text box otherwise. The values of a lookup dataset are not known
 * here, so its default is typed.
 */
export function ParameterDefaultInput({
  id,
  type,
  selectSource,
  allowedValuesText,
  value,
  onChange,
}: ParameterDefaultInputProps) {
  const t = useTranslations("repository.fields");
  const choices =
    value === REDACTION_SENTINEL
      ? null
      : type === "BOOLEAN"
        ? ["true", "false"]
        : type === "SELECT" && selectSource === "inline"
          ? allowedValuesFromText(allowedValuesText)
          : null;

  if (!choices) {
    return (
      <Input
        id={id}
        data-testid={id}
        type={
          type === "INTEGER" && value !== REDACTION_SENTINEL ? "number" : "text"
        }
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }
  return (
    <Select
      value={choices.includes(value) ? value : NO_VALUE}
      onValueChange={(next) => onChange(next === NO_VALUE ? "" : next)}
    >
      <SelectTrigger id={id} data-testid={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_VALUE}>{t("noValue")}</SelectItem>
        {choices.map((choice) => (
          <SelectItem key={choice} value={choice}>
            {choice}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
