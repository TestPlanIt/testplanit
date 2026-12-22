import { useTranslations } from "next-intl";
import { useCallback } from "react";
import {
  allowedValuesOf,
  type DatasetCellProblem,
  type ParameterShape,
} from "~/lib/schemas/datasetRowSchema";

/** What to tell the user about a value that a parameter does not accept. */
export function useCellProblemMessage() {
  const t = useTranslations("parameters");
  return useCallback(
    (parameter: ParameterShape, problem: DatasetCellProblem) => {
      switch (problem) {
        case "required":
          return t("cellErrorString");
        case "integer":
          return t("cellErrorInteger");
        case "select":
          return t("cellErrorSelect", {
            allowed: allowedValuesOf(parameter).join(", "),
          });
        default:
          return t("cellErrorSelect", { allowed: "true, false" });
      }
    },
    [t]
  );
}
