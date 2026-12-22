"use client";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  CSV_SKIP_TARGET,
  type ParameterShape,
} from "~/lib/schemas/datasetRowSchema";
import { apiFetch } from "~/lib/basePath";
import { CsvProblemList } from "./CsvProblemList";
import {
  autoMapCsvHeaders,
  csvProblems,
  csvProblemsFromResponse,
  importedRows,
  parseCsvText,
  type CsvProblem,
  type CsvRow,
  type ImportedRow,
} from "./csvRows";

interface ParameterRecord {
  id: number;
  name: string;
  type: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
  sensitive: boolean;
  required: boolean;
  allowedValuesJson?: unknown;
  lookupAllowedValues?: string[];
}

export interface PasteCsvDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  caseId: number;
  parameters: ParameterRecord[];
  /** Called once the rows are stored, so that the grid can show them. */
  onImported?: () => void;
  /** Takes the rows instead of the case's own dataset. */
  onRows?: (rows: ImportedRow[], mode: "replace" | "append") => void;
}

interface ParsedState {
  rows: CsvRow[];
  mapping: Record<string, string>;
  problems: CsvProblem[];
}

const NOTHING_PARSED: ParsedState = { rows: [], mapping: {}, problems: [] };

/**
 * Adds rows pasted as CSV or tab-separated text to the dataset, through the
 * same endpoint as the import wizard. Columns go to the parameters of the same
 * name.
 */
export function PasteCsvDialog({
  open,
  onOpenChange,
  caseId,
  parameters,
  onImported,
  onRows,
}: PasteCsvDialogProps) {
  const tCommon = useTranslations("common");
  const t = useTranslations("parameters");
  const tActions = useTranslations("common.actions");
  const tMappings = useTranslations("importMappings");
  const queryClient = useQueryClient();
  const [csvText, setCsvText] = useState("");
  const [mode, setMode] = useState<"replace" | "append">("replace");
  const [parsed, setParsed] = useState<ParsedState>(NOTHING_PARSED);
  const [submitting, setSubmitting] = useState(false);

  const shapes = useMemo<ParameterShape[]>(
    () =>
      parameters.map((p) => ({
        name: p.name,
        type: p.type,
        required: p.required,
        allowedValuesJson: p.allowedValuesJson,
        lookupAllowedValues: p.lookupAllowedValues,
      })),
    [parameters]
  );

  const handleParse = () => {
    const { headers, rows } = parseCsvText(csvText);
    const mapping = autoMapCsvHeaders(headers, parameters);
    setParsed({ rows, mapping, problems: csvProblems(rows, mapping, shapes) });
  };

  const reset = () => {
    setCsvText("");
    setParsed(NOTHING_PARSED);
    setMode("replace");
  };

  const handleSubmit = async () => {
    if (parsed.rows.length === 0) return;
    if (onRows) {
      onRows(importedRows(parsed.rows, parsed.mapping, shapes), mode);
      reset();
      onOpenChange(false);
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch(
        `/api/repository/cases/${caseId}/dataset/import-csv`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode,
            mapping: parsed.mapping,
            rows: parsed.rows,
          }),
        }
      );
      if (!res.ok) {
        const refusal = await res.json().catch(() => null);
        setParsed((prev) => ({
          ...prev,
          problems: csvProblemsFromResponse(refusal),
        }));
        toast.error(t("datasetSaveError"), { description: refusal?.error });
        return;
      }
      const json = (await res.json().catch(() => ({}))) as {
        created?: number;
      };
      toast.success(
        t("importSuccess", {
          count: json?.created ?? parsed.rows.length,
        })
      );
      void queryClient.invalidateQueries({
        queryKey: ["zenstack", "DataSetRow"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["zenstack", "DataSet"],
      });
      onImported?.();
      reset();
      onOpenChange(false);
    } catch {
      toast.error(t("datasetSaveError"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const errorCount = new Set(parsed.problems.map((p) => p.row)).size;
  const summaryText =
    errorCount === 0
      ? t("importStep3SummaryOk", { totalRows: parsed.rows.length })
      : t("importStep3SummaryErrors", {
          totalRows: parsed.rows.length,
          errorCount,
        });
  const targets = new Set(Object.values(parsed.mapping));
  const unmatched = Object.keys(parsed.mapping).filter(
    (header) => parsed.mapping[header] === CSV_SKIP_TARGET
  );
  const missing = parameters.filter((p) => p.required && !targets.has(p.name));
  const blocked =
    errorCount > 0 ||
    missing.length > 0 ||
    !parameters.some((p) => targets.has(p.name));

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-2xl" data-testid="paste-csv-dialog">
        <DialogHeader>
          <DialogTitle>{t("datasetPasteCsv")}</DialogTitle>
          <DialogDescription>{t("pasteCsvPlaceholder")}</DialogDescription>
        </DialogHeader>

        <Textarea
          value={csvText}
          onChange={(e) => {
            setCsvText(e.target.value);
            setParsed(NOTHING_PARSED);
          }}
          placeholder={t("pasteCsvPlaceholder")}
          rows={6}
          data-testid="paste-csv-textarea"
        />

        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleParse}
            disabled={csvText.trim().length === 0}
            data-testid="paste-csv-parse-button"
          >
            {t("pasteCsvParseButton")}
          </Button>
        </div>

        {parsed.rows.length > 0 ? (
          <>
            <Alert
              variant={blocked ? "destructive" : "default"}
              className="space-y-2"
              data-testid="paste-csv-summary"
            >
              <p>{summaryText}</p>
              {unmatched.length > 0 && (
                <p className="text-xs" data-testid="paste-csv-unmatched">
                  {tMappings("unavailableFields", {
                    columns: unmatched.join(", "),
                  })}
                </p>
              )}
              {missing.map((p) => (
                <p key={p.name} className="text-xs">
                  {t("importStep2RequiredUnmapped", { name: p.name })}
                </p>
              ))}
              <CsvProblemList
                problems={
                  // A missing column is named once, not for every row.
                  parsed.problems.filter(
                    ({ field }) => !missing.some((p) => field === `@${p.name}`)
                  )
                }
                parameters={shapes}
              />
            </Alert>

            <RadioGroup
              value={mode}
              onValueChange={(v) => setMode(v as "replace" | "append")}
            >
              <div className="flex items-center gap-2">
                <RadioGroupItem
                  value="replace"
                  id="paste-csv-mode-replace"
                  data-testid="paste-csv-mode-replace"
                />
                <label htmlFor="paste-csv-mode-replace" className="text-sm">
                  {t("importStep4Replace")}
                </label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem
                  value="append"
                  id="paste-csv-mode-append"
                  data-testid="paste-csv-mode-append"
                />
                <label htmlFor="paste-csv-mode-append" className="text-sm">
                  {t("importStep4Append")}
                </label>
              </div>
            </RadioGroup>
          </>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => handleOpenChange(false)}
            disabled={submitting}
          >
            {tCommon("cancel")}
          </Button>
          <Button
            type="button"
            variant="default"
            onClick={handleSubmit}
            disabled={submitting || parsed.rows.length === 0 || blocked}
            data-testid="paste-csv-submit"
          >
            {tActions("junit.import.import")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
