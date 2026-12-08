import { ApplicationArea } from "~/zenstack/models";
import { RESTRICTED_FIELDS_AREAS } from "~/lib/utils/restrictedFieldsAreas";
import { REVIEW_RELEVANT_AREAS } from "~/lib/utils/reviewAreas";

/** The permission bits a role carries on each application area. */
export const ROLE_PERMISSION_FIELDS = [
  "canAddEdit",
  "canDelete",
  "canClose",
  "canApprove",
  "canReadSensitive",
] as const;

export type RolePermissionField = (typeof ROLE_PERMISSION_FIELDS)[number];

export type RolePermissionGroupKey =
  "testCases" | "testRuns" | "sessions" | "planning" | "administration";

/**
 * The application areas in the order and under the headings the role editor
 * lists them. Every area belongs to exactly one group; the unit test beside
 * this file fails when a new area is left out.
 */
export const ROLE_PERMISSION_GROUPS: readonly {
  key: RolePermissionGroupKey;
  areas: readonly ApplicationArea[];
}[] = [
  {
    key: "testCases",
    areas: [
      ApplicationArea.TestCaseRepository,
      ApplicationArea.TestCaseRestrictedFields,
      ApplicationArea.SharedSteps,
      ApplicationArea.Datasets,
    ],
  },
  {
    key: "testRuns",
    areas: [
      ApplicationArea.TestRuns,
      ApplicationArea.ClosedTestRuns,
      ApplicationArea.TestRunResults,
      ApplicationArea.TestRunResultRestrictedFields,
      ApplicationArea.AutomatedExecution,
      ApplicationArea.FailurePatterns,
    ],
  },
  {
    key: "sessions",
    areas: [
      ApplicationArea.Sessions,
      ApplicationArea.ClosedSessions,
      ApplicationArea.SessionResults,
      ApplicationArea.SessionsRestrictedFields,
    ],
  },
  {
    key: "planning",
    areas: [
      ApplicationArea.Milestones,
      ApplicationArea.Documentation,
      ApplicationArea.Issues,
      // Tags are shared by test cases, runs and sessions, so they sit with
      // the other project-wide areas, not under Test Cases.
      ApplicationArea.Tags,
      ApplicationArea.Reporting,
      ApplicationArea.Alerts,
    ],
  },
  {
    key: "administration",
    areas: [ApplicationArea.Settings, ApplicationArea.ProjectAccessControl],
  },
];

const NO_ADD_EDIT: readonly ApplicationArea[] = [
  ApplicationArea.ClosedTestRuns,
  ApplicationArea.ClosedSessions,
];

const NO_DELETE: readonly ApplicationArea[] = [
  ApplicationArea.Documentation,
  ApplicationArea.AutomatedExecution,
  ApplicationArea.FailurePatterns,
  ApplicationArea.Alerts,
  ApplicationArea.ProjectAccessControl,
  ApplicationArea.TestCaseRestrictedFields,
  ApplicationArea.TestRunResultRestrictedFields,
  ApplicationArea.SessionsRestrictedFields,
  ApplicationArea.Tags,
  // Nothing checks Delete on Issues, so the switch is not offered.
  ApplicationArea.Issues,
];

const CLOSE: readonly ApplicationArea[] = [
  ApplicationArea.TestRuns,
  ApplicationArea.Sessions,
  ApplicationArea.Milestones,
];

/**
 * Whether Complete on an area takes Add/Edit on it as well. Completing a run,
 * a session or a milestone is a change to it, which the server allows only
 * with Add/Edit,
 * so the role editor keeps the two switches together.
 */
export function completeNeedsAddEdit(area: ApplicationArea): boolean {
  return CLOSE.includes(area) && !NO_ADD_EDIT.includes(area);
}

/** Whether a permission bit means anything on an area; the rest are hidden. */
export function permissionAppliesToArea(
  field: RolePermissionField,
  area: ApplicationArea
): boolean {
  switch (field) {
    case "canAddEdit":
      return !NO_ADD_EDIT.includes(area);
    case "canDelete":
      return !NO_DELETE.includes(area);
    case "canClose":
      return CLOSE.includes(area);
    case "canApprove":
      return (REVIEW_RELEVANT_AREAS as readonly ApplicationArea[]).includes(
        area
      );
    case "canReadSensitive":
      return (RESTRICTED_FIELDS_AREAS as readonly ApplicationArea[]).includes(
        area
      );
  }
}
