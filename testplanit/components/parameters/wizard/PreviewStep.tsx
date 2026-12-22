"use client";

import { Alert } from "@/components/ui/alert";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AlertCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo } from "react";
import {
  CSV_LABEL_TARGET,
  CSV_SKIP_TARGET as SKIP_VALUE,
  type ParameterShape,
} from "~/lib/schemas/datasetRowSchema";
import { cn } from "~/utils";
import { CsvProblemList } from "../CsvProblemList";
import { csvProblems, type CsvProblem } from "../csvRows";
import { useCellProblemMessage } from "../useCellProblemMessage";

const PREVIEW_LIMIT = 50;

export interface PreviewStepProps {
  rows: Record<string, unknown>[];
  /** csvHeader -> paramName | "__skip__" */
  mapping: Record<string, string>;
  parameters: ParameterShape[];
  /** Reports the validation error count (rows with at least one issue). */
  onValidityChange: (errorCount: number) => void;
}

interface ValidationOutput {
  problems: CsvProblem[];
  cellErrors: Map<string, string>;
  errorRowCount: number;
}

/**
 * Surface E.4 — Step 3 (Preview + validate).
 *
 * Validates every row and names each cell that is refused. Only the first
 * 50 rows are shown in the table.
 */
export function PreviewStep({
  rows,
  mapping,
  parameters,
  onValidityChange,
}: PreviewStepProps) {
  const t = useTranslations("parameters");
  const tCommon = useTranslations("common");

  const problemMessage = useCellProblemMessage();
  const validation = useMemo<ValidationOutput>(() => {
    const problems = csvProblems(rows, mapping, parameters);
    const cellErrors = new Map<string, string>();
    for (const { row, field, problem } of problems) {
      const parameter = parameters.find((p) => `@${p.name}` === field);
      if (parameter && problem)
        cellErrors.set(
          `${row - 1}.${parameter.name}`,
          problemMessage(parameter, problem)
        );
    }
    return {
      problems,
      cellErrors,
      errorRowCount: new Set(problems.map((p) => p.row)).size,
    };
  }, [rows, mapping, parameters, problemMessage]);

  useEffect(() => {
    onValidityChange(validation.errorRowCount);
  }, [validation.errorRowCount, onValidityChange]);

  const totalRows = rows.length;
  const previewRows = rows.slice(0, PREVIEW_LIMIT);
  const mappedHeaders = useMemo(
    () =>
      Object.entries(mapping)
        .filter(([, p]) => p !== SKIP_VALUE)
        .map(([csvHeader, paramName]) => ({ csvHeader, paramName })),
    [mapping]
  );

  return (
    <div
      className="space-y-4 p-6"
      data-testid="dataset-import-wizard-step-preview"
    >
      <Alert
        variant={validation.errorRowCount === 0 ? "default" : "destructive"}
        data-testid="dataset-import-wizard-preview-summary"
      >
        {validation.errorRowCount === 0
          ? t("importStep3SummaryOk", { totalRows })
          : t("importStep3SummaryErrors", {
              totalRows,
              errorCount: validation.errorRowCount,
            })}
      </Alert>

      <CsvProblemList problems={validation.problems} parameters={parameters} />

      <p className="text-xs text-muted-foreground">
        {t("importStep3PreviewLimit", { limit: String(PREVIEW_LIMIT) })}
      </p>

      <ScrollArea className="max-h-96 rounded-md border">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-muted/30">
            <tr>
              {mappedHeaders.map(({ paramName }) => (
                <th key={paramName} className="px-2 py-1 text-start font-mono">
                  {paramName === CSV_LABEL_TARGET
                    ? tCommon("fields.options.label")
                    : `@${paramName}`}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {previewRows.map((row, rowIdx) => (
              <tr key={rowIdx}>
                {mappedHeaders.map(({ csvHeader, paramName }) => {
                  const errorKey = `${rowIdx}.${paramName}`;
                  const error = validation.cellErrors.get(errorKey);
                  return (
                    <td
                      key={paramName}
                      className={cn(
                        "relative px-2 py-1 align-top",
                        error && "border border-destructive"
                      )}
                      data-testid={
                        error
                          ? `dataset-import-wizard-preview-cell-error-${rowIdx}-${paramName}`
                          : undefined
                      }
                    >
                      {String(row[csvHeader] ?? "")}
                      {error ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="absolute inset-e-0 top-0 p-0.5">
                              <AlertCircle className="h-3 w-3 text-destructive" />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>{error}</TooltipContent>
                        </Tooltip>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
    </div>
  );
}
