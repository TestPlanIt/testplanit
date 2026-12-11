import { baseDb } from "@/lib/db";
import type { TemplateData } from "./shared";

type GuidanceReader = {
  caseFields: {
    findMany(args: {
      where: {
        id: { in: number[] };
        isDeleted: false;
        generationGuidance: { not: null };
      };
      select: { id: true; generationGuidance: true };
    }): Promise<Array<{ id: number; generationGuidance: string | null }>>;
  };
  caseFieldAssignment: {
    findMany(args: {
      where: {
        caseFieldId: { in: number[] };
        fieldOption: { isDefault: true; isEnabled: true; isDeleted: false };
      };
      select: {
        caseFieldId: true;
        fieldOption: { select: { name: true } };
      };
    }): Promise<Array<{ caseFieldId: number; fieldOption: { name: string } }>>;
  };
};

/**
 * The template with each field's generation guidance and default option read
 * from the database.
 *
 * Templates reach the generation routes from the browser. Guidance is printed
 * into the prompt and the default option replaces a value the model got
 * wrong, so neither is taken from the request: whatever a caller put in
 * `guidance` or `defaultOption` is dropped and replaced with what an
 * administrator saved on the field. The default is set only when it is one of
 * the options the template carries for the field.
 */
export async function withFieldGuidance(
  template: TemplateData,
  db: GuidanceReader = baseDb as unknown as GuidanceReader
): Promise<TemplateData> {
  if (!Array.isArray(template?.fields)) return template;
  const fields = template.fields.map(
    ({ guidance: _sent, defaultOption: _sentDefault, ...field }) => field
  );
  const ids = Array.from(
    new Set(fields.map((f) => f.id).filter((id) => Number.isInteger(id)))
  );
  if (ids.length === 0) return { ...template, fields };

  const rows = await db.caseFields.findMany({
    where: {
      id: { in: ids },
      isDeleted: false,
      generationGuidance: { not: null },
    },
    select: { id: true, generationGuidance: true },
  });
  const byId = new Map(
    rows
      .map((row) => [row.id, row.generationGuidance?.trim() ?? ""] as const)
      .filter(([, text]) => text.length > 0)
  );

  const optionFieldIds = fields
    .filter((f) => Number.isInteger(f.id) && (f.options?.length ?? 0) > 0)
    .map((f) => f.id);
  const defaults =
    optionFieldIds.length > 0
      ? await db.caseFieldAssignment.findMany({
          where: {
            caseFieldId: { in: Array.from(new Set(optionFieldIds)) },
            fieldOption: { isDefault: true, isEnabled: true, isDeleted: false },
          },
          select: {
            caseFieldId: true,
            fieldOption: { select: { name: true } },
          },
        })
      : [];
  const defaultById = new Map<number, string>();
  for (const row of defaults) {
    if (!defaultById.has(row.caseFieldId)) {
      defaultById.set(row.caseFieldId, row.fieldOption.name);
    }
  }

  return {
    ...template,
    fields: fields.map((field) => {
      const guidance = byId.get(field.id);
      const defaultOption = defaultById.get(field.id);
      return {
        ...field,
        ...(guidance ? { guidance } : {}),
        ...(defaultOption && field.options?.includes(defaultOption)
          ? { defaultOption }
          : {}),
      };
    }),
  };
}
