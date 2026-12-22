import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The dashboard used to load every open run on the instance and send all of
// their ids in the next request. With about 10,000 open runs that URL was too
// long to send, and "Your Assignments" never finished loading.
describe("the dashboard's assignment queries", () => {
  const source = readFileSync(
    join(process.cwd(), "components/UserDashboard.tsx"),
    "utf8"
  );

  it("do not send a list of run ids", () => {
    expect(source).not.toMatch(/testRunId:\s*\{\s*in:/);
  });

  it("ask for the user's own cases in open runs", () => {
    expect(source).toMatch(
      /testCases:\s*\{\s*some:\s*\{\s*assignedToId:\s*userId,\s*isDeleted:\s*false\s*\}\s*\}/
    );
    expect(source).toMatch(
      /assignedToId:\s*userId,[^}]*isDeleted:\s*false,\s*testRun:\s*\{\s*isDeleted:\s*false,\s*isCompleted:\s*false,/
    );
  });
});
