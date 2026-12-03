import jsonwebtoken from "jsonwebtoken";
import { NextResponse } from "next/server";
import { getServerAuthSession } from "~/server/auth";

const JWT_SECRET = process.env?.TIPTAP_COLLAB_SECRET as string;

/**
 * Mints a Tiptap collaboration token. The token names no document, so it is
 * good for every document under the secret: signed-in users only.
 */
export async function POST() {
  const session = await getServerAuthSession();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!JWT_SECRET) {
    return NextResponse.json(
      { error: "Collaboration is not configured" },
      { status: 404 }
    );
  }

  try {
    const jwt = await jsonwebtoken.sign(
      {/* object to be encoded in the JWT */},
      JWT_SECRET
    );
    return NextResponse.json({ token: jwt });
  } catch (error) {
    console.error("JWT generation error:", error);
    return NextResponse.error();
  }
}
