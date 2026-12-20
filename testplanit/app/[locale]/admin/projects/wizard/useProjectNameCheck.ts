"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";

import { apiFetch } from "~/lib/basePath";

/**
 * Asks the server whether a project name is free. The answer belongs to the
 * name it was asked about: typing a different name clears it.
 */
export function useProjectNameCheck({
  name,
  getName,
  excludeProjectId,
}: {
  /** The name as the form holds it now. */
  name: string;
  /** Reads the name after an await, when `name` may be stale. */
  getName: () => string;
  /** The project being edited, whose own name is not a conflict. */
  excludeProjectId?: number;
}) {
  const tWizard = useTranslations("admin.projects.wizard");
  const tCommon = useTranslations("common");
  const [nameError, setNameError] = useState<string | null>(null);
  const checkedNameRef = useRef<string | null>(null);

  useEffect(() => {
    if (checkedNameRef.current !== null && name !== checkedNameRef.current) {
      checkedNameRef.current = null;
      setNameError(null);
    }
  }, [name]);

  const ask = useCallback(
    async (candidate: string): Promise<string | null> => {
      try {
        const response = await apiFetch("/api/admin/validate-project-name", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: candidate,
            ...(excludeProjectId !== undefined && {
              excludeId: excludeProjectId,
            }),
          }),
        });
        const data = await response.json();
        if (!response.ok) return tWizard("errors.validationFailed");
        return data.isUnique
          ? null
          : (data.message ?? tCommon("errors.projectNameExists"));
      } catch (error) {
        console.error("Failed to validate project name:", error);
        return tWizard("errors.validationFailed");
      }
    },
    [excludeProjectId, tWizard, tCommon]
  );

  /** Stores an answer for `candidate`, whoever gave it. */
  const record = useCallback((candidate: string, message: string | null) => {
    checkedNameRef.current = candidate;
    setNameError(message);
  }, []);

  /** Checks `candidate` and returns the message that refuses it, if any. */
  const checkNow = useCallback(
    async (candidate: string): Promise<string | null> => {
      const message = candidate.trim() === "" ? null : await ask(candidate);
      record(candidate, message);
      return message;
    },
    [ask, record]
  );

  const checkOnBlur = useCallback(async () => {
    const candidate = getName();
    if (candidate.trim() === "") return;
    const message = await ask(candidate);
    if (getName() !== candidate) return;
    record(candidate, message);
  }, [ask, getName, record]);

  const reset = useCallback(() => {
    checkedNameRef.current = null;
    setNameError(null);
  }, []);

  return { nameError, checkNow, checkOnBlur, record, reset };
}
