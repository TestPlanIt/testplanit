import { apiFetch } from "~/lib/basePath";

export interface SessionFieldValueToCopy {
  fieldId: number;
  value: unknown;
}

/**
 * Copies custom field values onto a session, one request per value, and
 * returns the ids of the fields the server refused because the field is
 * restricted and the user's role may not set it. Any other failure is left
 * out: the session exists and the copy is best effort.
 */
export async function copySessionFieldValues(
  sessionId: number,
  values: SessionFieldValueToCopy[]
): Promise<number[]> {
  const refusedFieldIds: number[] = [];
  for (const { fieldId, value } of values) {
    try {
      const response = await apiFetch(`/api/model/sessionFieldValues/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          data: {
            session: { connect: { id: sessionId } },
            field: { connect: { id: fieldId } },
            value,
          },
        }),
      });
      if (response.status !== 403) continue;
      const body = await response.json().catch(() => null);
      if (body?.error?.code === "RESTRICTED_FIELD") {
        refusedFieldIds.push(fieldId);
      }
    } catch {
      // A value that did not copy does not undo the session.
    }
  }
  return refusedFieldIds;
}
