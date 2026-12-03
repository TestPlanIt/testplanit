import { NextRequest, NextResponse } from "next/server";
import { authenticateForgeIntegration } from "~/lib/services/forge-jira-auth";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Forge-Api-Key",
};

export async function GET(request: NextRequest) {
  try {
    const forgeApiKey = request.headers.get("X-Forge-Api-Key");

    if (!forgeApiKey) {
      return NextResponse.json(
        { error: "Missing API key" },
        { status: 401, headers }
      );
    }

    const authenticatedIntegration =
      await authenticateForgeIntegration(forgeApiKey);

    if (!authenticatedIntegration) {
      return NextResponse.json(
        { error: "Invalid API key" },
        { status: 401, headers }
      );
    }

    return NextResponse.json({ success: true }, { headers });
  } catch (error) {
    console.error("Error in test-connection:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500, headers }
    );
  }
}

export async function OPTIONS() {
  return new Response(null, {
    status: 200,
    headers,
  });
}
