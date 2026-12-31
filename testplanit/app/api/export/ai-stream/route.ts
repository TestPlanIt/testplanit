import { getServerSession } from "next-auth/next";
import { NextRequest, NextResponse } from "next/server";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import type { QuickScriptCaseData } from "~/lib/services/quickscript-generation";
import {
  streamQuickScript,
  type QuickScriptGenerationInput,
} from "~/lib/services/quickscript-generation";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { ApplicationArea } from "~/zenstack/models";

interface SingleExportBody {
  mode: "single";
  caseId: number;
  projectId: number;
  templateId: number;
  caseData: QuickScriptCaseData;
}

interface BatchExportBody {
  mode: "batch";
  caseIds: number[];
  projectId: number;
  templateId: number;
  cases: QuickScriptCaseData[];
}

type ExportStreamBody = SingleExportBody | BatchExportBody;

async function handlePOST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json()) as ExportStreamBody;

  // The export reads the project's connected repository into the prompt, so
  // it needs what the QuickScript button in the repository needs: QuickScript
  // switched on and Add/Edit on the Test Case Repository, in a project that
  // is not deleted.
  const projectId = body?.projectId;
  if (!Number.isInteger(projectId) || projectId <= 0) {
    return NextResponse.json(
      { error: "projectId is required" },
      { status: 400 }
    );
  }
  const project = await baseDb.projects.findFirst({
    where: { id: projectId, isDeleted: false },
    select: { id: true, quickScriptEnabled: true },
  });
  if (
    !project?.quickScriptEnabled ||
    !(await userHasAreaPermission(
      session.user.id,
      project.id,
      ApplicationArea.TestCaseRepository,
      "canAddEdit"
    ))
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const input: QuickScriptGenerationInput =
    body.mode === "single"
      ? {
          projectId: body.projectId,
          templateId: body.templateId,
          cases: [body.caseData],
          userId: session.user.id,
          mode: "single",
        }
      : {
          projectId: body.projectId,
          templateId: body.templateId,
          cases: body.cases,
          userId: session.user.id,
          mode: "batch",
        };

  const encoder = new TextEncoder();
  let controllerClosed = false;

  function send(
    controller: ReadableStreamDefaultController,
    data: object
  ): void {
    if (controllerClosed) return;
    try {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
    } catch {
      controllerClosed = true;
    }
  }

  /** Send an SSE comment to keep the connection alive through reverse proxies. */
  function keepAlive(controller: ReadableStreamDefaultController): void {
    if (controllerClosed) return;
    try {
      controller.enqueue(encoder.encode(": keepalive\n\n"));
    } catch {
      controllerClosed = true;
    }
  }

  const stream = new ReadableStream({
    async start(controller) {
      // Periodic keepalive comments so reverse proxies don't 504 us while we
      // resolve prompts, fetch code context, and wait for the first LLM token.
      const heartbeat = setInterval(() => keepAlive(controller), 15_000);
      try {
        // Immediate keepalive so the proxy sees bytes right away.
        keepAlive(controller);
        for await (const event of streamQuickScript(input)) {
          send(controller, event);
        }
      } catch (err) {
        console.error("[export/ai-stream] Setup failed:", err);
        send(controller, {
          type: "error",
          message: err instanceof Error ? err.message : "Internal server error",
        });
      } finally {
        clearInterval(heartbeat);
        if (!controllerClosed) {
          controllerClosed = true;
          controller.close();
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}

export const POST = withRequestRouting(handlePOST);
