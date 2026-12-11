import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { githubAdapter } from "./github";

const SECRET = "test-secret-do-not-use-in-prod";

/** Helper: produce the `sha256=<hex>` header value for a body+secret pair. */
function signBody(body: Buffer | string, secret: string): string {
  const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  const hex = createHmac("sha256", secret).update(buf).digest("hex");
  return `sha256=${hex}`;
}

/** Build a buffer from a JSON-serializable object. */
function bodyOf(obj: unknown): Buffer {
  return Buffer.from(JSON.stringify(obj), "utf8");
}

function headersOf(init: Record<string, string>): Headers {
  return new Headers(init);
}

const CANONICAL_PAYLOAD = {
  action: "closed",
  issue: {
    number: 42,
    state: "closed",
    state_reason: "completed",
    title: "Fix bug",
  },
  repository: { full_name: "octocat/Hello-World" },
};

describe("githubAdapter", () => {
  it("Test 10 (adapterType): exposes adapterType === 'GITHUB'", () => {
    expect(githubAdapter.adapterType).toBe("GITHUB");
  });

  it("Test 1 (missing-signature): no x-hub-signature-256 header → { valid: false, reason: 'missing-signature' }", () => {
    const body = bodyOf(CANONICAL_PAYLOAD);
    const result = githubAdapter.verify(
      body,
      headersOf({ "x-github-event": "issues" }),
      SECRET
    );
    expect(result).toEqual({ valid: false, reason: "missing-signature" });
  });

  it("Test 2 (malformed-signature): missing 'sha256=' prefix → { valid: false, reason: 'malformed-signature' }", () => {
    const body = bodyOf(CANONICAL_PAYLOAD);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature-256": "deadbeef".padEnd(64, "0"),
        "x-github-event": "issues",
      }),
      SECRET
    );
    expect(result).toEqual({ valid: false, reason: "malformed-signature" });
  });

  it("Test 2b (malformed-signature): sha256= followed by non-hex → { valid: false, reason: 'malformed-signature' }", () => {
    const body = bodyOf(CANONICAL_PAYLOAD);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature-256": "sha256=zzzzzzzz",
        "x-github-event": "issues",
      }),
      SECRET
    );
    expect(result).toEqual({ valid: false, reason: "malformed-signature" });
  });

  it("Test 3 (signature-mismatch): correct shape but wrong digest → { valid: false, reason: 'signature-mismatch' }", () => {
    const body = bodyOf(CANONICAL_PAYLOAD);
    const wrongSig = signBody(body, "different-secret");
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature-256": wrongSig,
        "x-github-event": "issues",
      }),
      SECRET
    );
    expect(result).toEqual({ valid: false, reason: "signature-mismatch" });
  });

  it("Test 4 (unparseable-body): valid HMAC but body is not JSON → { valid: false, reason: 'unparseable-body' }", () => {
    const body = Buffer.from("not-json{[", "utf8");
    const sig = signBody(body, SECRET);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature-256": sig,
        "x-github-event": "issues",
      }),
      SECRET
    );
    expect(result).toEqual({ valid: false, reason: "unparseable-body" });
  });

  it("Test 5 (missing-required-field): missing X-GitHub-Event header → { valid: false, reason: 'missing-required-field' }", () => {
    const body = bodyOf(CANONICAL_PAYLOAD);
    const sig = signBody(body, SECRET);
    const result = githubAdapter.verify(
      body,
      headersOf({ "x-hub-signature-256": sig }),
      SECRET
    );
    expect(result).toEqual({
      valid: false,
      reason: "missing-required-field",
    });
  });

  it("Test 6 (happy path — issues event): valid signed canonical payload returns ParsedWebhookPayload", () => {
    const body = bodyOf(CANONICAL_PAYLOAD);
    const sig = signBody(body, SECRET);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature-256": sig,
        "x-github-event": "issues",
      }),
      SECRET
    );
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.payload.eventType).toBe("issues");
      expect(result.payload.issueKey).toBe("octocat/Hello-World#42");
      expect(result.payload.externalStatus).toBe("closed");
      expect(result.payload.synthetic).toBe(false);
    }
  });

  it("Test 7a (sentinel): synthetic flag bound to '__synthetic__/__synthetic__' AND issue.number === 0 → synthetic=true", () => {
    const synth = {
      action: "opened",
      issue: { number: 0, state: "open", title: "Synthetic test" },
      repository: { full_name: "__synthetic__/__synthetic__" },
    };
    const body = bodyOf(synth);
    const sig = signBody(body, SECRET);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature-256": sig,
        "x-github-event": "issues",
      }),
      SECRET
    );
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.payload.synthetic).toBe(true);
      expect(result.payload.issueKey).toBe("__synthetic__/__synthetic__#0");
    }
  });

  it("Test 7b (sentinel): real repo + issue.number=0 → synthetic=false (sentinel requires BOTH)", () => {
    const notQuiteSynth = {
      action: "opened",
      issue: { number: 0, state: "open" },
      repository: { full_name: "octocat/Hello-World" },
    };
    const body = bodyOf(notQuiteSynth);
    const sig = signBody(body, SECRET);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature-256": sig,
        "x-github-event": "issues",
      }),
      SECRET
    );
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.payload.synthetic).toBe(false);
    }
  });

  it("Test 7c (sentinel): synthetic-named repo + non-zero issue.number → synthetic=false (sentinel requires BOTH)", () => {
    const notQuiteSynth = {
      action: "opened",
      issue: { number: 5, state: "open" },
      repository: { full_name: "__synthetic__/__synthetic__" },
    };
    const body = bodyOf(notQuiteSynth);
    const sig = signBody(body, SECRET);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature-256": sig,
        "x-github-event": "issues",
      }),
      SECRET
    );
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.payload.synthetic).toBe(false);
    }
  });

  it.each(["not_planned", "duplicate"])(
    "verify() reports '%s' as the external status of an issue closed for that reason",
    (reason) => {
      const body = bodyOf({
        ...CANONICAL_PAYLOAD,
        issue: { ...CANONICAL_PAYLOAD.issue, state_reason: reason },
      });
      const sig = signBody(body, SECRET);
      const result = githubAdapter.verify(
        body,
        headersOf({
          "x-hub-signature-256": sig,
          "x-github-event": "issues",
        }),
        SECRET
      );
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.payload.externalStatus).toBe(reason);
      }
    }
  );

  it("Test 8 (case-insensitive header reads): mixed-case headers accepted by Headers normalization", () => {
    const body = bodyOf(CANONICAL_PAYLOAD);
    const sig = signBody(body, SECRET);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "X-Hub-Signature-256": sig,
        "X-GitHub-Event": "issues",
      }),
      SECRET
    );
    expect(result.valid).toBe(true);
  });

  it("Test 9 (timing-safe equality): runtime smoke that equal signatures verify (source uses crypto.timingSafeEqual — verified by static analysis)", () => {
    const body = bodyOf(CANONICAL_PAYLOAD);
    const sig = signBody(body, SECRET);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature-256": sig,
        "x-github-event": "issues",
      }),
      SECRET
    );
    expect(result.valid).toBe(true);
  });

  it("Test 9b (no SHA-1 fallback): legacy x-hub-signature header is NOT accepted (GitHub deprecated SHA-1 in 2020)", () => {
    const body = bodyOf(CANONICAL_PAYLOAD);
    const sig = signBody(body, SECRET);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature": sig,
        "x-github-event": "issues",
      }),
      SECRET
    );
    expect(result).toEqual({ valid: false, reason: "missing-signature" });
  });
});

describe("githubAdapter — extractLinkedIssueRef", () => {
  it("returns { externalKey: '<owner>/<repo>#<number>', externalSystem: 'GITHUB' } for canonical payload", () => {
    const ref = githubAdapter.extractLinkedIssueRef(CANONICAL_PAYLOAD);
    expect(ref).toEqual({
      externalKey: "octocat/Hello-World#42",
      externalSystem: "GITHUB",
      externalId: "octocat/hello-world#42",
    });
  });

  it("returns null when repository.full_name is missing", () => {
    const ref = githubAdapter.extractLinkedIssueRef({
      issue: { number: 42 },
    });
    expect(ref).toBeNull();
  });

  it("returns null when repository.full_name is not a string", () => {
    const ref = githubAdapter.extractLinkedIssueRef({
      issue: { number: 42 },
      repository: { full_name: 12345 },
    });
    expect(ref).toBeNull();
  });

  it("returns null when issue.number is missing", () => {
    const ref = githubAdapter.extractLinkedIssueRef({
      repository: { full_name: "octocat/Hello-World" },
    });
    expect(ref).toBeNull();
  });

  it("returns null when issue.number is not a number (string '42')", () => {
    const ref = githubAdapter.extractLinkedIssueRef({
      issue: { number: "42" },
      repository: { full_name: "octocat/Hello-World" },
    });
    expect(ref).toBeNull();
  });
});

describe("githubAdapter — extractExternalStatus", () => {
  it("returns 'closed' for canonical issues payload + eventType 'issues'", () => {
    expect(
      githubAdapter.extractExternalStatus(CANONICAL_PAYLOAD, "issues")
    ).toBe("closed");
  });

  it("returns 'open' for an open issue payload + eventType 'issues'", () => {
    const openPayload = {
      issue: { number: 1, state: "open" },
      repository: { full_name: "octocat/Hello-World" },
    };
    expect(githubAdapter.extractExternalStatus(openPayload, "issues")).toBe(
      "open"
    );
  });

  it("returns null for eventType 'push' (only `issues` is handled in)", () => {
    expect(
      githubAdapter.extractExternalStatus(CANONICAL_PAYLOAD, "push")
    ).toBeNull();
  });

  it("returns null for eventType 'release' (only `issues` is handled in)", () => {
    expect(
      githubAdapter.extractExternalStatus(CANONICAL_PAYLOAD, "release")
    ).toBeNull();
  });

  it("returns null for eventType 'pull_request' (PR events deferred)", () => {
    expect(
      githubAdapter.extractExternalStatus(CANONICAL_PAYLOAD, "pull_request")
    ).toBeNull();
  });

  it("returns the issue's status for an issue_comment event so the linked issue is refreshed", () => {
    const commentPayload = {
      action: "created",
      issue: { number: 42, state: "open", state_reason: null },
      comment: { id: 7, body: "Looks fixed" },
      repository: { full_name: "octocat/Hello-World" },
    };
    expect(
      githubAdapter.extractExternalStatus(commentPayload, "issue_comment")
    ).toBe("open");
    expect(githubAdapter.extractLinkedIssueRef(commentPayload)).toEqual({
      externalKey: "octocat/Hello-World#42",
      externalSystem: "GITHUB",
      externalId: "octocat/hello-world#42",
    });
  });

  it("returns null for an issue_comment event on a pull request", () => {
    const prCommentPayload = {
      action: "created",
      issue: {
        number: 43,
        state: "open",
        pull_request: { url: "https://api.github.com/repos/o/r/pulls/43" },
      },
      comment: { id: 8, body: "LGTM" },
      repository: { full_name: "octocat/Hello-World" },
    };
    expect(
      githubAdapter.extractExternalStatus(prCommentPayload, "issue_comment")
    ).toBeNull();
  });

  it.each(["not_planned", "duplicate"])(
    "returns '%s' for an issue closed for that reason",
    (reason) => {
      const closed = {
        action: "closed",
        issue: { number: 44, state: "closed", state_reason: reason },
        repository: { full_name: "octocat/Hello-World" },
      };
      expect(githubAdapter.extractExternalStatus(closed, "issues")).toBe(
        reason
      );
      expect(githubAdapter.extractExternalStatus(closed, "issue_comment")).toBe(
        reason
      );
    }
  );

  it("keeps 'closed' for an issue closed as completed", () => {
    expect(
      githubAdapter.extractExternalStatus(CANONICAL_PAYLOAD, "issues")
    ).toBe("closed");
  });

  it("returns null when issue.state is missing on an issues event", () => {
    const noState = {
      issue: { number: 42 },
      repository: { full_name: "octocat/Hello-World" },
    };
    expect(githubAdapter.extractExternalStatus(noState, "issues")).toBeNull();
  });

  it("returns null when issue is missing on an issues event", () => {
    const noIssue = { repository: { full_name: "octocat/Hello-World" } };
    expect(githubAdapter.extractExternalStatus(noIssue, "issues")).toBeNull();
  });

  it("returns null when issue.state is not a string on an issues event", () => {
    const badState = {
      issue: { number: 42, state: 123 },
      repository: { full_name: "octocat/Hello-World" },
    };
    expect(githubAdapter.extractExternalStatus(badState, "issues")).toBeNull();
  });

  // Regression: verify() returns a denormalized ParsedWebhookPayload; extractors
  // must read raw fields via `payload.data`. End-to-end seam test (no mocks).
  it("INTEGRATION: real verify() output flows through real extractors with non-null linkedRef + externalStatus", () => {
    const body = bodyOf(CANONICAL_PAYLOAD);
    const sig = signBody(body, SECRET);
    const headers = headersOf({
      "x-hub-signature-256": sig,
      "x-github-event": "issues",
    });

    const result = githubAdapter.verify(body, headers, SECRET);
    expect(result.valid).toBe(true);
    if (!result.valid) return;

    const linkedRef = githubAdapter.extractLinkedIssueRef(result.payload);
    expect(linkedRef).toEqual({
      externalKey: "octocat/Hello-World#42",
      externalSystem: "GITHUB",
      externalId: "octocat/hello-world#42",
    });

    const status = githubAdapter.extractExternalStatus(
      result.payload,
      result.payload.eventType
    );
    expect(status).toBe("closed");
  });
});

describe("githubAdapter — milestone events", () => {
  const REPO = { full_name: "acme/app" };

  function verified(event: string, payload: unknown) {
    const body = bodyOf(payload);
    const result = githubAdapter.verify(
      body,
      headersOf({
        "x-hub-signature-256": signBody(body, SECRET),
        "x-github-event": event,
      }),
      SECRET
    );
    if (!result.valid) throw new Error(`unexpected ${result.reason}`);
    return result.payload;
  }

  it("turns a milestone event into milestone_<action> and extracts its ref", () => {
    const payload = verified("milestone", {
      action: "closed",
      milestone: { number: 4, title: "v1.2" },
      repository: REPO,
    });

    expect(payload.eventType).toBe("milestone_closed");
    expect(payload.synthetic).toBe(false);
    expect(
      githubAdapter.extractMilestoneEventRef!(payload, "milestone_closed")
    ).toEqual({
      kind: "RELEASE",
      externalId: "acme/app#4",
      externalProjectId: "acme/app",
      merge: false,
    });
  });

  it("routes issues milestoned/demilestoned to milestone sync with the milestone that changed", () => {
    const payload = verified("issues", {
      action: "demilestoned",
      issue: { number: 7, state: "open", milestone: null },
      milestone: { number: 4 },
      repository: REPO,
    });

    expect(payload.eventType).toBe("milestone_demilestoned");
    expect(
      githubAdapter.extractMilestoneEventRef!(payload, "milestone_demilestoned")
    ).toMatchObject({ externalId: "acme/app#4" });
  });

  it("leaves other issues actions on the issue path", () => {
    const payload = verified("issues", {
      action: "edited",
      issue: { number: 7, state: "open" },
      repository: REPO,
    });
    expect(payload.eventType).toBe("issues");
    expect(
      githubAdapter.extractMilestoneEventRef!(payload, "issues")
    ).toBeNull();
  });

  it.each(["field_added", "field_removed"])(
    "refreshes the linked issue when an issue field changes (%s)",
    (action) => {
      const payload = verified("issues", {
        action,
        issue: { number: 7, state: "open" },
        repository: REPO,
      });
      expect(payload.eventType).toBe("issues");
      expect(payload.issueKey).toBe(`${REPO.full_name}#7`);
      expect(githubAdapter.extractExternalStatus(payload, "issues")).toBe(
        "open"
      );
    }
  );

  it("returns no ref for a milestone payload without a number", () => {
    const payload = verified("milestone", {
      action: "edited",
      milestone: { title: "nameless" },
      repository: REPO,
    });
    expect(
      githubAdapter.extractMilestoneEventRef!(payload, "milestone_edited")
    ).toBeNull();
  });
});
