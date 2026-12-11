import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { baseDb } from "~/lib/db";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { sortIssueLabels } from "~/lib/issues/issueLabels";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";

/**
 * The distinct tracker labels carried by the issues of a project's Issues
 * list (defects visible in the project), for its Labels filter, and the
 * colour each label had on the issue synced most recently.
 *
 * Labels live as a JSON array in `Issue.data`, so the distinct list needs an
 * unnest the model API cannot express.
 */
async function handleGET(
  _request: NextRequest,
  { params }: { params: Promise<{ projectId: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { projectId: projectIdParam } = await params;
  const projectId = Number(projectIdParam);
  if (!Number.isInteger(projectId) || projectId <= 0) {
    return NextResponse.json({ error: "Invalid project ID" }, { status: 400 });
  }

  if (!(await userHasProjectAccess({ id: session.user.id }, projectId))) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const labelRows = baseDb.$queryRaw<Array<{ label: string }>>`
    SELECT DISTINCT l.label
    FROM "IssueProjectVisibility" v
    JOIN "Issue" i ON i.id = v."issueId"
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE
        WHEN jsonb_typeof(i.data -> 'labels') = 'array' THEN i.data -> 'labels'
        ELSE '[]'::jsonb
      END
    ) AS l(label)
    WHERE v."projectId" = ${projectId}
      AND i."isDeleted" = false
      AND i."isRequirement" = false
      AND btrim(l.label) <> ''
  `;
  const colorRows = baseDb.$queryRaw<Array<{ label: string; color: string }>>`
    SELECT DISTINCT ON (c.label) c.label, c.color
    FROM "IssueProjectVisibility" v
    JOIN "Issue" i ON i.id = v."issueId"
    CROSS JOIN LATERAL jsonb_each_text(
      CASE
        WHEN jsonb_typeof(i.data -> 'labelColors') = 'object'
          THEN i.data -> 'labelColors'
        ELSE '{}'::jsonb
      END
    ) AS c(label, color)
    WHERE v."projectId" = ${projectId}
      AND i."isDeleted" = false
      AND i."isRequirement" = false
    ORDER BY c.label, i."lastSyncedAt" DESC NULLS LAST, i.id DESC
  `;
  const [labels, colors] = await Promise.all([labelRows, colorRows]);

  return NextResponse.json({
    labels: sortIssueLabels(labels.map((row) => row.label)),
    colors: Object.fromEntries(colors.map((row) => [row.label, row.color])),
  });
}

export const GET = withRequestRouting(handleGET);
