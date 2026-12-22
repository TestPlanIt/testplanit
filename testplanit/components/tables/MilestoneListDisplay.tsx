import type { FieldIcon, Milestones, MilestoneTypes } from "~/zenstack/models";

type MilestoneTypesWithIcon = MilestoneTypes & {
  icon: FieldIcon | null;
};

export type MilestonesWithTypes = Milestones & {
  milestoneType: MilestoneTypesWithIcon;
};
