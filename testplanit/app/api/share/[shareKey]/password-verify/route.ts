import bcrypt from "bcrypt";
import { NextRequest, NextResponse } from "next/server";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import {
  checkSharePasswordAttempts,
  clearSharePasswordFailures,
  recordSharePasswordFailure,
} from "~/lib/rate-limit";
import { auditAuthEvent } from "~/lib/services/auditLog";
import {
  createShareAccessToken,
  SHARE_ACCESS_TOKEN_TTL_SECONDS,
} from "~/lib/shareAccessToken";
import {
  liveShareIsUnavailable,
  SHARE_CREATOR_STANDING_SELECT,
  SHARE_UNAVAILABLE_ERROR,
} from "~/lib/shareCreatorAccess";
import { withRequestRouting } from "~/lib/db/requestRouting";

export const dynamic = "force-dynamic";

/**
 * POST /api/share/[shareKey]/password-verify
 * Verify password for password-protected share link
 * Rate limited to prevent brute force attacks
 */
const handlePOST = withAuditContext(
  async (
    req: NextRequest,
    { params }: { params: Promise<{ shareKey: string }> }
  ) => {
    try {
      const { shareKey } = await params;
      const body = await req.json();
      const { password } = body;

      if (!password) {
        return NextResponse.json(
          { error: "Password is required" },
          { status: 400 }
        );
      }

      // Get IP address for rate limiting
      const ipAddress =
        req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
        req.headers.get("x-real-ip") ||
        "unknown";

      // Limited per share link and address, and per share link alone (the
      // address comes from a header the client can set).
      const rateLimit = await checkSharePasswordAttempts(shareKey, ipAddress);
      if (!rateLimit.allowed) {
        return NextResponse.json(
          {
            error: "Too many failed attempts. Please try again later.",
            rateLimited: true,
            resetAt: rateLimit.resetAt,
          },
          { status: 429 }
        );
      }

      // Fetch share link
      const shareLink = await baseDb.shareLink.findUnique({
        where: { shareKey },
        select: {
          id: true,
          passwordHash: true,
          mode: true,
          isRevoked: true,
          isDeleted: true,
          expiresAt: true,
          entityType: true,
          entityConfig: true,
          projectId: true,
          createdById: true,
          createdBy: { select: SHARE_CREATOR_STANDING_SELECT },
          snapshot: { select: { id: true } },
        },
      });

      if (
        !shareLink ||
        shareLink.isDeleted ||
        // A saved report is private to its owner and never asks for a password.
        shareLink.entityType === "SAVED_REPORT"
      ) {
        return NextResponse.json(
          { error: "Share link not found" },
          { status: 404 }
        );
      }

      // Check if revoked
      if (shareLink.isRevoked) {
        return NextResponse.json(
          { error: "This share link has been revoked" },
          { status: 403 }
        );
      }

      // Check if expired
      if (shareLink.expiresAt && new Date(shareLink.expiresAt) < new Date()) {
        return NextResponse.json(
          { error: "This share link has expired" },
          { status: 403 }
        );
      }

      if (await liveShareIsUnavailable(shareLink)) {
        return NextResponse.json(
          { error: SHARE_UNAVAILABLE_ERROR },
          { status: 403 }
        );
      }

      // Verify mode is PASSWORD_PROTECTED
      if (shareLink.mode !== "PASSWORD_PROTECTED") {
        return NextResponse.json(
          { error: "This share link does not require a password" },
          { status: 400 }
        );
      }

      if (!shareLink.passwordHash) {
        return NextResponse.json(
          { error: "Password protection not configured for this link" },
          { status: 500 }
        );
      }

      // Verify password
      const isValid = await bcrypt.compare(password, shareLink.passwordHash);

      if (!isValid) {
        // Record failed attempt. Awaited before the re-read below so the
        // updated count reflects this attempt.
        await recordSharePasswordFailure(shareKey, ipAddress);

        // Get updated rate limit info
        const updatedRateLimit = await checkSharePasswordAttempts(
          shareKey,
          ipAddress
        );

        // Audit failed share-link password attempt (brute-force signal per
        // D-05). The attempted password value is NOT logged — only the
        // mismatch signal.
        await auditAuthEvent("SHARE_LINK_PASSWORD_VERIFY", null, "", {
          shareKey,
          success: false,
          reason: "password-mismatch",
        });

        return NextResponse.json(
          {
            error: "Invalid password",
            remainingAttempts: updatedRateLimit.remainingAttempts,
          },
          { status: 401 }
        );
      }

      // Password is valid, clear rate limit
      await clearSharePasswordFailures(shareKey, ipAddress);

      // Audit successful share-link password verification.
      await auditAuthEvent("SHARE_LINK_PASSWORD_VERIFY", null, "", {
        shareKey,
        success: true,
      });

      // Return success (client will store this in sessionStorage)
      return NextResponse.json({
        success: true,
        token: createShareAccessToken(shareKey, shareLink.passwordHash),
        expiresIn: SHARE_ACCESS_TOKEN_TTL_SECONDS,
      });
    } catch (error) {
      console.error("Error verifying password:", error);
      return NextResponse.json(
        { error: "Failed to verify password" },
        { status: 500 }
      );
    }
  }
);

export const POST = withRequestRouting(handlePOST);
