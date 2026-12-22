import { resolveAreaAddEditProjectIds } from "~/lib/authContext";
import { baseDb } from "~/lib/db";
import { ApplicationArea } from "~/zenstack/models";

/**
 * The names a request has to carry to write a result's, a session's or a test
 * case's field values through the model API: the three models, and the
 * relation fields that lead to them from other models. Compared without case,
 * so the model name in a `$transaction` operation matches too.
 */
const FIELD_VALUE_NAMES = [
  "resultfieldvalues",
  "sessionfieldvalues",
  "casefieldvalues",
];

/**
 * Whether a model API write can reach a result or session field value. Read
 * from the request as text, so that no shape is missed; a request this says
 * no to and that reaches one all the same is refused by writeGatePlugin,
 * which takes an unanswered question as no.
 */
export function writeMayReachFieldValues(
  path: readonly string[],
  body: unknown
): boolean {
  let text = path.join("/");
  try {
    text += JSON.stringify(body ?? null);
  } catch {
    return true;
  }
  text = text.toLowerCase();
  return FIELD_VALUE_NAMES.some((name) => text.includes(name));
}

/**
 * The projects where the user may fill in restricted result fields, by area
 * name, for writeGatePlugin: it decides on the rows a write changes, while
 * the write holds its connection, and cannot ask the permission ladder then.
 */
export async function resolveRestrictedFieldProjects(
  userId: string
): Promise<Map<string, ReadonlySet<number>>> {
  const user = await baseDb.user.findUnique({
    where: { id: userId },
    select: { id: true, access: true, roleId: true },
  });
  if (!user) return new Map();
  return resolveAreaAddEditProjectIds(user, [
    ApplicationArea.SessionsRestrictedFields,
    ApplicationArea.TestRunResultRestrictedFields,
    ApplicationArea.TestCaseRestrictedFields,
  ]);
}
