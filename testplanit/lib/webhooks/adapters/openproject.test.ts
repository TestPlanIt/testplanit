import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openProjectAdapter } from "./openproject";
import type { ParsedWebhookPayload } from "./types";

// Shapes captured from OpenProject 17.5.2's webhooks, cut down to the fields
// TestPlanIt reads. A work package event carries the whole API representation
// of the work package, with its links embedded, and the user who acted.
const WORK_PACKAGE = {
  _type: "WorkPackage",
  id: 72,
  displayId: "72",
  lockVersion: 1,
  subject: "Checkout fails for saved cards",
  createdAt: "2026-11-30T03:27:57.618Z",
  updatedAt: "2026-11-30T03:27:58.295Z",
  _embedded: {
    status: { _type: "Status", id: 12, name: "Closed", isClosed: true },
  },
  _links: {
    self: { href: "/api/v3/work_packages/72", title: "Checkout fails" },
    status: { href: "/api/v3/statuses/12", title: "Closed" },
    version: { href: "/api/v3/versions/4", title: "Sprint 2" },
    project: { href: "/api/v3/projects/2", title: "Scrum project" },
  },
};

const ACTOR = { _type: "User", id: 4, name: "OpenProject Admin" };

const CREATED = {
  action: "work_package:created",
  work_package: {
    ...WORK_PACKAGE,
    lockVersion: 0,
    _embedded: {
      status: { _type: "Status", id: 1, name: "New", isClosed: false },
    },
    _links: {
      ...WORK_PACKAGE._links,
      status: { href: "/api/v3/statuses/1", title: "New" },
    },
  },
  actor: ACTOR,
};

const UPDATED = {
  action: "work_package:updated",
  work_package: WORK_PACKAGE,
  actor: ACTOR,
};

const COMMENT = {
  action: "work_package_comment:comment",
  activity: {
    _type: "Activity::Comment",
    id: 87,
    comment: { format: "markdown", raw: "Reproduced on staging" },
    _links: {
      workPackage: {
        href: "/api/v3/work_packages/72",
        title: "Checkout fails",
      },
    },
  },
};

const PROJECT_UPDATED = {
  action: "project:updated",
  project: { _type: "Project", id: 2, identifier: "your-scrum-project" },
};

const SECRET = "testplanit-fixture-secret";

const buf = (body: unknown) => Buffer.from(JSON.stringify(body), "utf8");
const unsignedHeaders = new Headers();
const UNSIGNED_OK = { allowUnsigned: true };

function signed(body: Buffer, secret = SECRET) {
  return new Headers({
    "x-op-signature":
      "sha1=" + createHmac("sha1", secret).update(body).digest("hex"),
  });
}

function parsed(body: unknown): ParsedWebhookPayload {
  const raw = buf(body);
  const r = openProjectAdapter.verify(raw, signed(raw), SECRET);
  if (!r.valid) throw new Error(`fixture did not verify: ${r.reason}`);
  return r.payload;
}

describe("openProjectAdapter (inbound webhook)", () => {
  it("declares the OPENPROJECT adapter type", () => {
    expect(openProjectAdapter.adapterType).toBe("OPENPROJECT");
  });

  describe("verify: signature", () => {
    it("accepts a delivery signed with the config secret", () => {
      const body = buf(UPDATED);
      const r = openProjectAdapter.verify(body, signed(body), SECRET);
      expect(r.valid).toBe(true);
    });

    it("matches an HMAC-SHA1 computed outside this code", () => {
      // The header value is `openssl dgst -sha1 -hmac <secret>` over the
      // body. OpenProject 17.5.2 signs its deliveries the same way.
      const body = Buffer.from(
        '{"action":"work_package:updated","work_package":{"id":72,"displayId":"72","subject":"Checkout fails","_links":{"status":{"href":"/api/v3/statuses/12","title":"Closed"}}}}',
        "utf8"
      );
      const headers = new Headers({
        "x-op-signature": "sha1=2ff779f738bd0852a78cbeb08535e982d63e7e70",
      });

      const r = openProjectAdapter.verify(body, headers, SECRET);

      expect(r.valid).toBe(true);
      if (!r.valid) return;
      expect(r.payload.issueKey).toBe("#72");
      expect(r.payload.externalStatus).toBe("Closed");
    });

    it("accepts the signature whatever the case of its hex digits", () => {
      const body = buf(UPDATED);
      const header = signed(body).get("x-op-signature")!;
      const r = openProjectAdapter.verify(
        body,
        new Headers({
          "x-op-signature": "sha1=" + header.slice(5).toUpperCase(),
        }),
        SECRET
      );
      expect(r.valid).toBe(true);
    });

    it("rejects a signature made with another secret", () => {
      const body = buf(UPDATED);
      const r = openProjectAdapter.verify(body, signed(body, "other"), SECRET);
      expect(r).toEqual({ valid: false, reason: "signature-mismatch" });
    });

    it("rejects a signature over a different body", () => {
      const r = openProjectAdapter.verify(
        buf(UPDATED),
        signed(buf(CREATED)),
        SECRET
      );
      expect(r).toEqual({ valid: false, reason: "signature-mismatch" });
    });

    it("rejects a mismatched signature even when unsigned deliveries are allowed", () => {
      const body = buf(UPDATED);
      const r = openProjectAdapter.verify(
        body,
        signed(body, "other"),
        SECRET,
        UNSIGNED_OK
      );
      expect(r).toEqual({ valid: false, reason: "signature-mismatch" });
    });

    it("rejects a malformed signature header", () => {
      const body = buf(UPDATED);
      for (const value of ["abc", "sha1=xyz", "sha256=" + "a".repeat(40)]) {
        const r = openProjectAdapter.verify(
          body,
          new Headers({ "x-op-signature": value }),
          SECRET
        );
        expect(r).toEqual({ valid: false, reason: "malformed-signature" });
      }
    });

    it("rejects an unsigned delivery unless the config allows them", () => {
      const body = buf(UPDATED);

      expect(openProjectAdapter.verify(body, unsignedHeaders, SECRET)).toEqual({
        valid: false,
        reason: "missing-signature",
      });
      expect(
        openProjectAdapter.verify(body, unsignedHeaders, SECRET, UNSIGNED_OK)
          .valid
      ).toBe(true);
    });
  });

  describe("verify: body", () => {
    it("rejects a body that is not JSON", () => {
      const body = Buffer.from("not json {{", "utf8");
      const r = openProjectAdapter.verify(body, signed(body), SECRET);
      expect(r).toEqual({ valid: false, reason: "unparseable-body" });
    });

    it.each([
      ["no action", { work_package: WORK_PACKAGE }],
      ["an action without a verb", { action: "work_package" }],
      ["no work package", { action: "work_package:updated" }],
      [
        "a work package without an id",
        { action: "work_package:updated", work_package: { subject: "x" } },
      ],
      ["a JSON null", null],
    ])("rejects a delivery with %s", (_label, payload) => {
      const body = buf(payload);
      const r = openProjectAdapter.verify(body, signed(body), SECRET);
      expect(r).toEqual({ valid: false, reason: "missing-required-field" });
    });
  });

  describe("verify: events", () => {
    it("reads a created work package", () => {
      expect(parsed(CREATED)).toMatchObject({
        eventType: "openproject:work_package_created",
        issueKey: "#72",
        externalStatus: "New",
        synthetic: false,
      });
    });

    it("reads an updated work package", () => {
      expect(parsed(UPDATED)).toMatchObject({
        eventType: "openproject:work_package_updated",
        issueKey: "#72",
        externalStatus: "Closed",
        synthetic: false,
      });
    });

    it("uses a project-based id as the key where the instance shows one", () => {
      const payload = parsed({
        ...UPDATED,
        work_package: { ...WORK_PACKAGE, displayId: "SHOP-12" },
      });
      expect(payload.issueKey).toBe("SHOP-12");
    });

    it("falls back to the status link's title when the status is not embedded", () => {
      const payload = parsed({
        ...UPDATED,
        work_package: { ...WORK_PACKAGE, _embedded: {} },
      });
      expect(payload.externalStatus).toBe("Closed");
    });

    it("marks the self-test delivery as synthetic", () => {
      const payload = parsed({
        action: "work_package:updated",
        work_package: { id: 0, _links: { status: { title: "New" } } },
      });
      expect(payload.synthetic).toBe(true);
    });

    it("accepts a comment or project event without naming a work package", () => {
      for (const [body, eventType] of [
        [COMMENT, "openproject:work_package_comment_comment"],
        [PROJECT_UPDATED, "openproject:project_updated"],
      ] as const) {
        expect(parsed(body)).toMatchObject({
          eventType,
          issueKey: "",
          externalStatus: "",
          synthetic: false,
        });
      }
    });
  });

  describe("extractLinkedIssueRef", () => {
    it("names the work package by its key and its number", () => {
      expect(openProjectAdapter.extractLinkedIssueRef(parsed(UPDATED))).toEqual(
        {
          externalKey: "#72",
          externalSystem: "OPENPROJECT",
          externalId: "72",
        }
      );
    });

    it("keeps the number when the key is a project-based id", () => {
      const payload = parsed({
        ...UPDATED,
        work_package: { ...WORK_PACKAGE, displayId: "SHOP-12" },
      });
      expect(openProjectAdapter.extractLinkedIssueRef(payload)).toEqual({
        externalKey: "SHOP-12",
        externalSystem: "OPENPROJECT",
        externalId: "72",
      });
    });

    it("reads the raw delivery body as well as a parsed payload", () => {
      expect(openProjectAdapter.extractLinkedIssueRef(UPDATED)).toMatchObject({
        externalKey: "#72",
      });
    });

    it("returns null for an event that names no work package", () => {
      expect(
        openProjectAdapter.extractLinkedIssueRef(parsed(COMMENT))
      ).toBeNull();
      expect(openProjectAdapter.extractLinkedIssueRef(null)).toBeNull();
    });
  });

  describe("extractExternalStatus", () => {
    it("returns the status of a created or updated work package", () => {
      expect(
        openProjectAdapter.extractExternalStatus(
          parsed(CREATED),
          "openproject:work_package_created"
        )
      ).toBe("New");
      expect(
        openProjectAdapter.extractExternalStatus(
          parsed(UPDATED),
          "openproject:work_package_updated"
        )
      ).toBe("Closed");
    });

    it("returns null for events it has no handler for", () => {
      expect(
        openProjectAdapter.extractExternalStatus(
          parsed(COMMENT),
          "openproject:work_package_comment_comment"
        )
      ).toBeNull();
      expect(
        openProjectAdapter.extractExternalStatus(
          parsed(PROJECT_UPDATED),
          "openproject:project_updated"
        )
      ).toBeNull();
    });
  });
});
