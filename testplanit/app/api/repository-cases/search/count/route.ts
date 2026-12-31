import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { getCurrentTenantId } from "~/lib/multiTenantDb";
import {
  countRepositoryCases,
  type SearchOptions,
} from "~/services/repositoryCaseSearch";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { resolveSearchScope, searchableProjectIds } from "../searchAccess";

// Count request schema
const countSchema = z.object({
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
});

async function handlePOST(request: NextRequest) {
  try {
    // Session first, then API token; the search covers the caller's projects.
    const access = await resolveSearchScope(request);
    if (!access.ok) return access.response;

    // Parse and validate request body
    const body = await request.json();
    const validatedData = countSchema.parse(body);

    // Get count
    const count = await countRepositoryCases(
      {
        ...validatedData,
        filters: {
          ...validatedData.filters,
          projectIds: searchableProjectIds(
            validatedData.filters?.projectIds,
            access.projectIds
          ),
        },
      } as Omit<SearchOptions, "pagination" | "sort" | "highlight" | "facets">,
      getCurrentTenantId()
    );

    return NextResponse.json({ count });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Invalid request", details: error.issues },
        { status: 400 }
      );
    }

    console.error("Count error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
