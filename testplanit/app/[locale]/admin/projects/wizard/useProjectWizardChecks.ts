"use client";

import type { UseFormReturn } from "react-hook-form";

import { useProjectKeyAvailability } from "~/hooks/useProjectKeyAvailability";
import { isValidProjectKey, normalizeProjectKey } from "~/lib/recordKey";

import {
  validateProjectEdit,
  validateProjectWizard,
  type ProjectWizardValues,
  type WizardSystemPolicy,
} from "./projectWizardModel";
import { useProjectNameCheck } from "./useProjectNameCheck";

/**
 * The dialog's live values and what still stops them from being saved: the
 * name and project code checks against other projects, and the form's own
 * rules.
 */
export function useProjectWizardChecks({
  form,
  isOpen,
  policy,
  excludeProjectId,
  currentKey,
  initialValues,
}: {
  form: UseFormReturn<ProjectWizardValues>;
  isOpen: boolean;
  policy: WizardSystemPolicy;
  /** The project being edited; left out for a new project. */
  excludeProjectId?: number;
  /** The edited project's saved code, which is never reported as taken. */
  currentKey?: string | null;
  /**
   * What an edited project opened with. Given, only problems this edit made
   * are reported.
   */
  initialValues?: ProjectWizardValues | null;
}) {
  const { watch, getValues } = form;
  const values = watch();

  const {
    nameError,
    checkNow: checkProjectName,
    checkOnBlur: handleNameBlur,
    record: recordNameCheck,
    reset: resetNameCheck,
  } = useProjectNameCheck({
    name: values.name,
    getName: () => getValues("name"),
    excludeProjectId,
  });

  const normalizedKey = normalizeProjectKey(values.key);
  const keyCheckable =
    policy.recordKeysEnabled &&
    normalizedKey !== null &&
    isValidProjectKey(normalizedKey);
  const keyStatus = useProjectKeyAvailability({
    key: keyCheckable ? normalizedKey : null,
    enabled: isOpen && keyCheckable,
    excludeProjectId,
    currentKey,
  });

  const validate = (
    candidate: ProjectWizardValues,
    candidateNameError: string | null
  ) => {
    const live = { nameError: candidateNameError, keyTaken: keyStatus.taken };
    return initialValues
      ? validateProjectEdit(initialValues, candidate, policy, live)
      : validateProjectWizard(candidate, policy, live);
  };

  return {
    values,
    nameError,
    checkProjectName,
    handleNameBlur,
    recordNameCheck,
    resetNameCheck,
    keyStatus,
    issues: validate(values, nameError),
    validate,
  };
}
