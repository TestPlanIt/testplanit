"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AlertTriangle, Asterisk } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef } from "react";
import {
  CSV_LABEL_TARGET,
  CSV_SKIP_TARGET,
} from "~/lib/schemas/datasetRowSchema";
import { autoMapCsvHeaders } from "../csvRows";

export interface MapColumnsStepParameter {
  name: string;
  required: boolean;
}

export interface MapColumnsStepProps {
  csvHeaders: string[];
  parameters: MapColumnsStepParameter[];
  /** csvHeader -> paramName | "__skip__" */
  mapping: Record<string, string>;
  onMappingChange: (mapping: Record<string, string>) => void;
  onValidityChange: (valid: boolean) => void;
  /** Rendered under the heading, e.g. the saved-mappings menu. */
  toolbar?: React.ReactNode;
}

export const SKIP_VALUE = CSV_SKIP_TARGET;

/**
 * Surface E.3 — Step 2 (Map columns).
 *
 * Auto-maps CSV headers to declared parameter names case-insensitively
 * on first render when no mapping has been provided yet. Renders a
 * warning ribbon for any required parameter that has no mapped CSV
 * column and propagates the validity flag to the wizard shell so the
 * Next button can be disabled.
 */
export function MapColumnsStep({
  csvHeaders,
  parameters,
  mapping,
  onMappingChange,
  onValidityChange,
  toolbar,
}: MapColumnsStepProps) {
  const t = useTranslations("parameters");
  const tCommon = useTranslations("common");
  const autoMappedRef = useRef(false);

  // Auto-map once on mount if mapping is empty.
  useEffect(() => {
    if (autoMappedRef.current) return;
    if (Object.keys(mapping).length > 0) {
      autoMappedRef.current = true;
      return;
    }
    if (csvHeaders.length === 0) return;
    autoMappedRef.current = true;
    onMappingChange(autoMapCsvHeaders(csvHeaders, parameters));
  }, [csvHeaders, parameters, mapping, onMappingChange]);

  const unmappedRequired = useMemo(() => {
    const mappedParams = new Set(Object.values(mapping));
    return parameters.filter((p) => p.required && !mappedParams.has(p.name));
  }, [mapping, parameters]);

  useEffect(() => {
    onValidityChange(unmappedRequired.length === 0);
  }, [unmappedRequired, onValidityChange]);

  return (
    <div className="space-y-4 p-6" data-testid="dataset-import-wizard-step-map">
      <h3 className="text-base font-semibold">{t("importStep2Heading")}</h3>

      {toolbar}

      {unmappedRequired.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs"
          data-testid="dataset-import-wizard-map-warning"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <div className="space-y-1">
            {unmappedRequired.map((p) => (
              <div key={p.name}>
                {t("importStep2RequiredUnmapped", { name: p.name })}
              </div>
            ))}
          </div>
        </div>
      )}

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("importStep2HeaderCsv")}</TableHead>
            <TableHead>{t("importStep2HeaderParameter")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {csvHeaders.map((h) => (
            <TableRow
              key={h}
              data-testid={`dataset-import-wizard-map-row-${h}`}
            >
              <TableCell className="font-mono">{h}</TableCell>
              <TableCell>
                <Select
                  value={mapping[h] ?? SKIP_VALUE}
                  onValueChange={(v) =>
                    onMappingChange({
                      ...Object.fromEntries(
                        Object.entries(mapping).map(([header, target]) => [
                          header,
                          target === v ? SKIP_VALUE : target,
                        ])
                      ),
                      [h]: v,
                    })
                  }
                >
                  <SelectTrigger
                    data-testid={`dataset-import-wizard-map-select-${h}`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={SKIP_VALUE}>
                      {t("importStep2SkipColumn")}
                    </SelectItem>
                    <SelectItem value={CSV_LABEL_TARGET}>
                      {tCommon("fields.options.label")}
                    </SelectItem>
                    {parameters.map((p) => (
                      <SelectItem key={p.name} value={p.name}>
                        <span className="flex items-center">
                          {p.name}
                          {p.required && (
                            <sup>
                              <Asterisk className="h-3 w-3 text-destructive" />
                            </sup>
                          )}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
