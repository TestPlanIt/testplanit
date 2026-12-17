"use client";

import { useTranslations } from "next-intl";
import type { ParameterShape } from "~/lib/schemas/datasetRowSchema";
import type { CsvProblem } from "./csvRows";
import { useCellProblemMessage } from "./useCellProblemMessage";

const LIMIT = 100;

/** Names the row, the parameter and the reason of each cell refused. */
export function CsvProblemList({
  problems,
  parameters,
}: {
  problems: CsvProblem[];
  parameters: ParameterShape[];
}) {
  const t = useTranslations("repository.cases.importWizard.errors");
  const problemMessage = useCellProblemMessage();
  if (problems.length === 0) return null;
  return (
    <ul
      className="max-h-40 space-y-1 overflow-y-auto text-xs"
      data-testid="csv-problem-list"
    >
      {problems.slice(0, LIMIT).map((p, index) => {
        const parameter = parameters.find((q) => `@${q.name}` === p.field);
        return (
          <li key={index}>
            {t("validationEntry", {
              row: p.row,
              field: p.field,
              message:
                p.problem && parameter
                  ? problemMessage(parameter, p.problem)
                  : (p.message ?? ""),
            })}
          </li>
        );
      })}
    </ul>
  );
}
