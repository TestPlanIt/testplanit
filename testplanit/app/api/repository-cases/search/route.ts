import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { getCurrentTenantId } from "~/lib/multiTenantDb";
import {
  getSearchSuggestions,
  searchRepositoryCases,
  type SearchOptions,
} from "~/services/repositoryCaseSearch";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { resolveSearchScope, searchableProjectIds } from "./searchAccess";

// Search request schema
const searchSchema = z.object({
  query: z.string().optional(),
  filters: z
    .object({
      projectIds: z.array(z.number()).optional(),
      repositoryIds: z.array(z.number()).optional(),
      folderIds: z.array(z.number()).optional(),
      templateIds: z.array(z.number()).optional(),
      stateIds: z.array(z.number()).optional(),
      tagIds: z.array(z.number()).optional(),
      creatorIds: z.array(z.string()).optional(),
      automated: z.boolean().optional(),
      isArchived: z.boolean().optional(),
      dateRange: z
        .object({
          field: z.literal("createdAt"),
          from: z
            .string()
            .transform((str) => new Date(str))
            .optional(),
          to: z
            .string()
            .transform((str) => new Date(str))
            .optional(),
        })
        .optional(),
      customFields: z
        .array(
          z.strictObject({
            fieldId: z.number(),
            value: z.any().optional(),
          })
        )
        .optional(),
    })
    .optional(),
  sort: z
    .array(
      z.object({
        field: z.string(),
        order: z.enum(["asc", "desc"]),
      })
    )
    .optional(),
  pagination: z
    .object({
      page: z.number().min(1).prefault(1),
      size: z.number().min(1).max(100).default(20),
    })
    .optional(),
  highlight: z.boolean().optional(),
  facets: z.array(z.string()).optional(),
});

async function handlePOST(request: NextRequest) {
  try {
    // Session first, then API token; the search covers the caller's projects.
    const access = await resolveSearchScope(request);
    if (!access.ok) return access.response;

    // Parse and validate request body
    const body = await request.json();
    const validatedData = searchSchema.parse(body);

    // Perform search (tenant-aware for multi-tenant deployments)
    const tenantId = getCurrentTenantId();
    const searchResult = await searchRepositoryCases(
      {
        ...(validatedData as SearchOptions),
        filters: {
          ...validatedData.filters,
          projectIds: searchableProjectIds(
            validatedData.filters?.projectIds,
            access.projectIds
          ),
        },
      } as SearchOptions,
      tenantId
    );

    if (!searchResult) {
      return NextResponse.json(
        { error: "Search service unavailable" },
        { status: 503 }
      );
    }

    return NextResponse.json(searchResult);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Invalid request", details: error.issues },
        { status: 400 }
      );
    }

    console.error("Search error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);

// GET endpoint for search suggestions
async function handleGET(request: NextRequest) {
  try {
    // Session first, then API token; the search covers the caller's projects.
    const access = await resolveSearchScope(request);
    if (!access.ok) return access.response;

    // Get query parameters
    const searchParams = request.nextUrl.searchParams;
    const prefix = searchParams.get("prefix") || "";
    const field = searchParams.get("field") as "name" | "tags" | undefined;
    const size = parseInt(searchParams.get("size") || "10");

    if (!prefix) {
      return NextResponse.json({ suggestions: [] });
    }

    // Get suggestions (tenant-aware for multi-tenant deployments)
    const tenantId = getCurrentTenantId();
    const suggestions = await getSearchSuggestions(
      prefix,
      field || "name",
      size,
      tenantId,
      searchableProjectIds(undefined, access.projectIds)
    );

    return NextResponse.json({ suggestions });
  } catch (error) {
    console.error("Suggestions error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
