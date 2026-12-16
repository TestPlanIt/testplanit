import { describe, expect, it } from "vitest";
import {
  formatIssueDisplayText,
  formatIssueStatus,
  formatRequirementCellText,
  hasDistinctIssueTitle,
  resolveRequirementDisplayPriority,
  resolveRequirementDisplayStatus,
  shortIssueDisplayText,
} from "./issueDisplayText";

describe("formatIssueDisplayText", () => {
  it("renders 'KEY: Title' for a synced issue with a differing title", () => {
    expect(
      formatIssueDisplayText({
        name: "ADM-3176",
        title: "Designer-Driven Deployment Pipeline",
        externalUrl: "https://tracker.example.com/ADM-3176",
      })
    ).toBe("ADM-3176: Designer-Driven Deployment Pipeline");
  });

  it("renders just the name when there is no externalUrl", () => {
    expect(
      formatIssueDisplayText({
        name: "New Requirement",
        title: "New Requirement",
        externalUrl: null,
      })
    ).toBe("New Requirement");
  });

  it("renders just the name when title equals name", () => {
    expect(
      formatIssueDisplayText({
        name: "ADM-1",
        title: "ADM-1",
        externalUrl: "https://tracker.example.com/ADM-1",
      })
    ).toBe("ADM-1");
  });
});

describe("shortIssueDisplayText", () => {
  const externalUrl = "https://tracker.example.com/1";

  it.each([
    ["acme/shop#12", "#12: Add a wishlist"],
    ["group/sub/shop#7", "#7: Add a wishlist"],
    ["Contoso Web#31", "#31: Add a wishlist"],
    ["#15", "#15: Add a wishlist"],
    ["ADM-3176", "ADM-3176: Add a wishlist"],
  ])("shortens the key %s", (name, expected) => {
    expect(
      shortIssueDisplayText({ name, title: "Add a wishlist", externalUrl })
    ).toBe(expected);
  });

  it("leaves the name of an issue without a tracker alone", () => {
    expect(
      shortIssueDisplayText({ name: "See acme/shop#12", title: "Other" })
    ).toBe("See acme/shop#12");
  });
});

describe("hasDistinctIssueTitle", () => {
  it("is true for a distinct title with an externalUrl", () => {
    expect(
      hasDistinctIssueTitle({
        name: "ADM-3176",
        title: "Designer-Driven Deployment Pipeline",
        externalUrl: "https://tracker.example.com/ADM-3176",
      })
    ).toBe(true);
  });

  it("is false when title equals name", () => {
    expect(
      hasDistinctIssueTitle({
        name: "ADM-1",
        title: "ADM-1",
        externalUrl: "https://tracker.example.com/ADM-1",
      })
    ).toBe(false);
  });

  it("is false when there is no title", () => {
    expect(
      hasDistinctIssueTitle({
        name: "ADM-1",
        title: null,
        externalUrl: "https://tracker.example.com/ADM-1",
      })
    ).toBe(false);
  });

  it("is false when the title is distinct but there is no externalUrl", () => {
    expect(
      hasDistinctIssueTitle({
        name: "New Requirement",
        title: "Something else entirely",
        externalUrl: null,
      })
    ).toBe(false);
  });
});

describe("formatRequirementCellText", () => {
  // The exact shape a NATIVE requirement produces: CreateRequirementDialog
  // and RequirementsListView's rename handler both write the identical
  // trimmed string to name (requirementKey) and title (requirementTitle).
  it("renders the name ONCE for a native requirement (title === key)", () => {
    expect(
      formatRequirementCellText({
        requirementKey: "New Requirement",
        requirementTitle: "New Requirement",
      })
    ).toBe("New Requirement");
  });

  it("renders 'KEY: Title' for a synced requirement whose title differs from its key", () => {
    expect(
      formatRequirementCellText({
        requirementKey: "REQ-1",
        requirementTitle: "Enrol domestic students",
      })
    ).toBe("REQ-1: Enrol domestic students");
  });

  it("renders just the key when there is no title", () => {
    expect(
      formatRequirementCellText({
        requirementKey: "REQ-2",
        requirementTitle: null,
      })
    ).toBe("REQ-2");
  });

  it("falls back to an empty string when the key is missing", () => {
    expect(formatRequirementCellText({ requirementTitle: null })).toBe("");
  });
});

describe("resolveRequirementDisplayStatus", () => {
  const lockedRow = {
    isRequirement: true,
    integrationId: 9,
    requirementDetachedAt: null,
  };
  const detachedRow = {
    isRequirement: true,
    integrationId: 9,
    requirementDetachedAt: new Date().toISOString(),
  };
  const nativeRow = {
    isRequirement: true,
    integrationId: null,
    requirementDetachedAt: null,
  };

  it("prefers externalStatus on a locked row", () => {
    expect(
      resolveRequirementDisplayStatus({
        ...lockedRow,
        status: "Done",
        externalStatus: "In Review",
      })
    ).toBe("In Review");
  });

  it("falls back to status on a locked row with a null externalStatus", () => {
    expect(
      resolveRequirementDisplayStatus({
        ...lockedRow,
        status: "Done",
        externalStatus: null,
      })
    ).toBe("Done");
  });

  it("prefers status on a detached row", () => {
    expect(
      resolveRequirementDisplayStatus({
        ...detachedRow,
        status: "Done",
        externalStatus: "In Review",
      })
    ).toBe("Done");
  });

  it("falls back to externalStatus on a detached row with a null status", () => {
    expect(
      resolveRequirementDisplayStatus({
        ...detachedRow,
        status: null,
        externalStatus: "In Review",
      })
    ).toBe("In Review");
  });

  it("returns status for a native row", () => {
    expect(
      resolveRequirementDisplayStatus({
        ...nativeRow,
        status: "Done",
        externalStatus: "In Review",
      })
    ).toBe("Done");
  });

  it("returns null when both columns are null", () => {
    expect(
      resolveRequirementDisplayStatus({
        ...lockedRow,
        status: null,
        externalStatus: null,
      })
    ).toBe(null);
  });
});

// The priority twin resolves over the same lock predicate; the cases mirror
// the status suite above so the two resolvers cannot drift apart silently.
describe("resolveRequirementDisplayPriority", () => {
  const lockedRow = {
    isRequirement: true,
    integrationId: 9,
    requirementDetachedAt: null,
  };
  const detachedRow = {
    isRequirement: true,
    integrationId: 9,
    requirementDetachedAt: new Date().toISOString(),
  };
  const nativeRow = {
    isRequirement: true,
    integrationId: null,
    requirementDetachedAt: null,
  };

  it("prefers externalPriority on a locked row", () => {
    expect(
      resolveRequirementDisplayPriority({
        ...lockedRow,
        priority: "low",
        externalPriority: "Highest",
      })
    ).toBe("Highest");
  });

  it("falls back to priority on a locked row with a null externalPriority", () => {
    expect(
      resolveRequirementDisplayPriority({
        ...lockedRow,
        priority: "low",
        externalPriority: null,
      })
    ).toBe("low");
  });

  it("prefers the local priority on a detached row", () => {
    expect(
      resolveRequirementDisplayPriority({
        ...detachedRow,
        priority: "low",
        externalPriority: "Highest",
      })
    ).toBe("low");
  });

  it("falls back to externalPriority on a detached row with a null priority", () => {
    expect(
      resolveRequirementDisplayPriority({
        ...detachedRow,
        priority: null,
        externalPriority: "Highest",
      })
    ).toBe("Highest");
  });

  it("returns the local priority for a native row", () => {
    expect(
      resolveRequirementDisplayPriority({
        ...nativeRow,
        priority: "high",
        externalPriority: "Highest",
      })
    ).toBe("high");
  });

  it("returns null when both columns are null — no fabricated fallback", () => {
    expect(
      resolveRequirementDisplayPriority({
        ...lockedRow,
        priority: null,
        externalPriority: null,
      })
    ).toBe(null);
  });
});

describe("formatIssueStatus", () => {
  it("writes a tracker's lower-case tokens as words starting with a capital", () => {
    expect(formatIssueStatus("open")).toBe("Open");
    expect(formatIssueStatus("not_planned")).toBe("Not planned");
    expect(formatIssueStatus("duplicate")).toBe("Duplicate");
    expect(formatIssueStatus("opened")).toBe("Opened");
    expect(formatIssueStatus("in progress")).toBe("In progress");
  });

  it("leaves a status somebody named as they wrote it", () => {
    expect(formatIssueStatus("In Progress")).toBe("In Progress");
    expect(formatIssueStatus("QA_Review")).toBe("QA_Review");
    expect(formatIssueStatus("To Do")).toBe("To Do");
  });

  it("leaves text without letter case, and nothing, unchanged", () => {
    expect(formatIssueStatus("対応中")).toBe("対応中");
    expect(formatIssueStatus("")).toBe("");
    expect(formatIssueStatus("_")).toBe("_");
  });
});
