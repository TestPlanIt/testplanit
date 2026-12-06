import { NextResponse } from "next/server";
import { isMagicLinkRegistrationEnabled } from "~/lib/passwordless";
import { db } from "~/server/db";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * GET /api/auth/passwordless/config
 *
 * Whether the sign-in page offers Magic Link self-registration. Read at run
 * time because prebuilt images cannot bake in NEXT_PUBLIC_* values.
 */
async function handleGET() {
  return NextResponse.json(
    { selfRegistration: await isMagicLinkRegistrationEnabled(db) },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export const GET = withRequestRouting(handleGET);
