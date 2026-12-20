/** The unique index on the project code. Any other unique failure is the name. */
export const PROJECT_KEY_CONSTRAINT = /Projects_key_key/;

/** Everything a failed write says about itself, for matching and for showing. */
export function errorText(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const { message, info } = error as {
    message?: unknown;
    info?: { message?: unknown };
  };
  return `${typeof message === "string" ? message : ""} ${
    typeof info?.message === "string" ? info.message : ""
  }`;
}
