"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AlertCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { allowedValuesOf } from "~/lib/schemas/datasetRowSchema";
import { cn } from "~/utils";

/** Radix takes no empty item value; this one stands for "no value". */
const NO_VALUE = "__no_value__";

export type DatasetCellParameterType =
  "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";

export interface DatasetCellParameter {
  name: string;
  type: DatasetCellParameterType;
  sensitive: boolean;
  required: boolean;
  allowedValuesJson?: unknown;
  lookupAllowedValues?: string[];
}

export interface DatasetCellProps {
  rowId: string | number;
  columnId: string;
  value: unknown;
  parameter?: DatasetCellParameter;
  /** When true, the cell is the per-row label cell (free-text, no parameter type). */
  isLabel?: boolean;
  isEditing: boolean;
  draftValue: unknown;
  error?: string;
  viewerCanReadSensitive: boolean;
  /**
   * The grid cannot be edited. A sensitive value the viewer may read is then
   * shown in place on click, since there is no edit mode to show it in.
   */
  readOnly?: boolean;
  onEdit: () => void;
  onChange: (v: unknown) => void;
  onCommit: () => void;
  /**
   * Commits a value directly, bypassing the parent's draftValue state.
   * For controls that choose and commit in one event, a checkbox or a
   * SELECT option: setDraftValue(v) is queued but not flushed at that point,
   * so safeCommit()'s read of draftValue is the value from before.
   */
  onCommitValue: (value: unknown) => void;
  onCancel: () => void;
  onTab: (direction: "left" | "right") => void;
  onMoveDown: () => void;
}

/**
 * Type-aware inline cell editor for the dataset grid (Surface D.3).
 * Implements the keyboard contract from UI-SPEC D.2 and the sensitive
 * cell masking model from UI-SPEC D.4.
 *
 * State model (RESEARCH HOW Q4):
 *   - Edit-cell + draftValue + cellErrors are owned by the parent grid;
 *     this component receives them via props and emits change/commit/cancel.
 *   - Pitfall 7 (double-commit): committedRef short-circuits the blur
 *     handler when commit already fired (e.g., from Tab/Enter).
 *   - Pitfall 8 (Sheet close on Esc): Esc handler calls stopPropagation
 *     so a first Esc cancels the cell only; a second Esc closes the Sheet.
 */
export function DatasetCell({
  value,
  parameter,
  isLabel,
  isEditing,
  draftValue,
  error,
  viewerCanReadSensitive,
  readOnly = false,
  onEdit,
  onChange,
  onCommit,
  onCommitValue,
  onCancel,
  onTab,
  onMoveDown,
}: DatasetCellProps) {
  const t = useTranslations("parameters");
  const tFields = useTranslations("repository.fields");
  const committedRef = useRef(false);
  const [isRevealed, setIsRevealed] = useState(false);

  useEffect(() => {
    if (isEditing) committedRef.current = false;
  }, [isEditing]);

  const safeCommit = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommit();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      committedRef.current = true;
      onCancel();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      safeCommit();
      onTab(e.shiftKey ? "left" : "right");
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      safeCommit();
      onMoveDown();
      return;
    }
  };

  // ---------- Read mode ----------
  if (!isEditing) {
    // Sensitive masking gate (UI-SPEC D.4)
    if (parameter?.sensitive) {
      const deniedSentinel = value === "[REDACTED]" || !viewerCanReadSensitive;
      if (deniedSentinel) {
        return (
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A new value can be entered without seeing the stored one. */}
              <span
                className={cn(
                  "font-mono text-muted-foreground",
                  readOnly ? "cursor-not-allowed" : "cursor-pointer"
                )}
                onClick={readOnly ? undefined : onEdit}
                data-testid="dataset-cell-sensitive-masked"
              >
                {"••••••"}
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {t("datasetSensitiveDeniedTooltip")}
            </TooltipContent>
          </Tooltip>
        );
      }
      if (readOnly) {
        return (
          <button
            type="button"
            className="cursor-pointer font-mono text-muted-foreground"
            onClick={() => setIsRevealed((shown) => !shown)}
            aria-pressed={isRevealed}
            title={isRevealed ? undefined : t("chipClickToReveal")}
            data-testid="dataset-cell-sensitive-reveal"
          >
            {isRevealed
              ? value === null || value === undefined
                ? ""
                : String(value)
              : "••••••"}
          </button>
        );
      }
      // Permitted user — show mask until clicked; click triggers edit
      // mode which reveals plaintext (handled by the parent state seeding
      // draftValue from the row's actual value).
      return (
        <span
          className="cursor-pointer font-mono text-muted-foreground"
          onClick={onEdit}
          data-testid="dataset-cell-sensitive-clickable"
        >
          {"••••••"}
        </span>
      );
    }

    // BOOLEAN — direct toggle, no edit-mode boundary (UI-SPEC D.3)
    if (parameter?.type === "BOOLEAN" && !isLabel) {
      return (
        <Checkbox
          checked={Boolean(value)}
          disabled={readOnly}
          onCheckedChange={(v) => onCommitValue(Boolean(v))}
          aria-label={parameter.name}
        />
      );
    }

    // STRING / INTEGER / SELECT / label — read-mode display.
    // Render a readonly <Input> so the box model is byte-identical to
    // edit mode: same shadcn Input component, same h-9 border-box, same
    // border thickness. Only the colors change (transparent border in
    // view mode, hover-revealed). Clicking switches to edit mode.
    const display = value === null || value === undefined ? "" : String(value);
    const isEmpty = display === "";
    return (
      <div className="relative">
        <Tooltip>
          <TooltipTrigger asChild>
            <Input
              readOnly
              value={isEmpty ? t("datasetCellEmptyPlaceholder") : display}
              onClick={onEdit}
              onFocus={onEdit}
              tabIndex={0}
              aria-invalid={error ? true : undefined}
              className={cn(
                "cursor-text truncate border-transparent shadow-none hover:border-input focus-visible:ring-0",
                error && "border-destructive",
                isEmpty && "text-muted-foreground/50 italic",
                parameter?.type === "INTEGER" &&
                  "text-end font-mono tabular-nums"
              )}
              data-testid="dataset-cell-display"
            />
          </TooltipTrigger>
          {display.length > 30 && <TooltipContent>{display}</TooltipContent>}
        </Tooltip>
        {error ? <CellError message={error} /> : null}
      </div>
    );
  }

  // ---------- Edit mode ----------
  const cellWrapperClass = "relative";

  // Label cell defaults to STRING editor when no parameter is provided
  const effectiveType: DatasetCellParameterType = isLabel
    ? "STRING"
    : (parameter?.type ?? "STRING");

  switch (effectiveType) {
    case "STRING":
      return (
        <div className={cellWrapperClass}>
          <Input
            autoFocus
            value={String(draftValue ?? "")}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={safeCommit}
            data-testid="dataset-cell-input-string"
          />
          {error ? <CellError message={error} /> : null}
        </div>
      );
    case "INTEGER":
      return (
        <div className={cellWrapperClass}>
          <Input
            type="number"
            inputMode="numeric"
            autoFocus
            value={String(draftValue ?? "")}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={safeCommit}
            data-testid="dataset-cell-input-integer"
          />
          {error ? <CellError message={error} /> : null}
        </div>
      );
    case "BOOLEAN":
      return (
        // Keyed apart from the read-mode checkbox, so it mounts and takes focus.
        <Checkbox
          key="edit"
          autoFocus
          checked={Boolean(draftValue)}
          onCheckedChange={(v) => onChange(Boolean(v))}
          onKeyDown={handleKeyDown}
          onBlur={safeCommit}
          aria-label={parameter?.name}
          data-testid="dataset-cell-input-boolean"
        />
      );
    case "SELECT": {
      const options = parameter ? allowedValuesOf(parameter) : [];
      const current = String(draftValue ?? "");
      return (
        <div className={cellWrapperClass}>
          <Select
            defaultOpen
            value={current}
            onValueChange={(v) => {
              committedRef.current = true;
              onCommitValue(v === NO_VALUE ? null : v);
            }}
            onOpenChange={(open) => {
              // Closed without a choice. Deferred, as a choice closes the
              // list too and is reported after this.
              if (open) return;
              setTimeout(() => {
                if (!committedRef.current) onCancel();
              });
            }}
          >
            <SelectTrigger
              data-testid="dataset-cell-input-select"
              aria-label={parameter?.name}
            >
              <SelectValue placeholder={current} />
            </SelectTrigger>
            <SelectContent>
              {!parameter?.required && (
                <SelectItem value={NO_VALUE}>
                  <span className="text-muted-foreground italic">
                    {tFields("noValue")}
                  </span>
                </SelectItem>
              )}
              {options.map((o) => (
                <SelectItem key={o} value={o}>
                  {o}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {error ? <CellError message={error} /> : null}
        </div>
      );
    }
    default:
      return null;
  }
}

function CellError({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="mt-1 flex items-center gap-1 text-xs text-destructive"
      data-testid="dataset-cell-error"
    >
      <AlertCircle className="h-3 w-3 shrink-0" />
      {message}
    </p>
  );
}
