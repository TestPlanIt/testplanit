/**
 * Whether an error from a model API call carries the given code.
 *
 * The route answers a refused write with a 403 carrying
 * `{ error: { code } }`. The ZenStack query hooks surface that body in
 * different shapes depending on how the failure propagates, so match on the
 * code wherever it lands rather than on any one wrapper.
 */
export function hasModelApiErrorCode(error: unknown, code: string): boolean {
  if (!error || typeof error !== "object") return false;

  const candidate = error as {
    code?: unknown;
    error?: { code?: unknown };
    info?: { error?: { code?: unknown }; code?: unknown };
    message?: unknown;
  };

  if (candidate.code === code) return true;
  if (candidate.error?.code === code) return true;
  if (candidate.info?.code === code) return true;
  if (candidate.info?.error?.code === code) return true;

  return (
    typeof candidate.message === "string" && candidate.message.includes(code)
  );
}
