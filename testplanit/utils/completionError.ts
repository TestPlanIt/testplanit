import { hasModelApiErrorCode } from "~/utils/modelApiErrorCode";

/**
 * Recognises the completion gate's typed rejection on the client: a blocked
 * complete is answered with a 403 carrying
 * `{ error: { code: "COMPLETE_NOT_PERMITTED", ... } }`.
 */
export function isCompleteNotPermittedError(error: unknown): boolean {
  return hasModelApiErrorCode(error, "COMPLETE_NOT_PERMITTED");
}
