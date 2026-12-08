import { fireEvent, render, screen } from "@testing-library/react";
import { FormProvider, useForm } from "react-hook-form";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE_PERMISSION_GROUPS } from "~/lib/utils/rolePermissionAreas";

import { RolePermissionsGrid } from "./RolePermissionsGrid";

/**
 * Complete needs Add/Edit on the same area, so the grid keeps the two
 * switches together and says so when it moves one for the user.
 */

const mocks = vi.hoisted(() => ({ toastInfo: vi.fn() }));

vi.mock("sonner", () => ({ toast: { info: mocks.toastInfo } }));
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    if (namespace === "enums.ApplicationArea") return (key: string) => key;
    return (key: string, values?: Record<string, string>) =>
      values ? `${key}:${JSON.stringify(values)}` : key;
  },
}));
vi.mock("@/components/ui/help-popover", () => ({ HelpPopover: () => null }));

type Bits = { canAddEdit?: boolean; canClose?: boolean };

/** The form's permissions, as the harness prints them. */
const readValues = () =>
  JSON.parse(screen.getByTestId("form-values").textContent ?? "{}");

function Harness({ initial }: { initial: Record<string, Bits> }) {
  const permissions: Record<string, Record<string, boolean>> = {};
  for (const area of ROLE_PERMISSION_GROUPS.flatMap((g) => g.areas)) {
    permissions[area] = {
      canAddEdit: false,
      canDelete: false,
      canClose: false,
      canApprove: false,
      canReadSensitive: false,
      ...initial[area],
    };
  }
  const form = useForm({ defaultValues: { permissions } });
  const values = form.watch("permissions");
  return (
    <FormProvider {...form}>
      <RolePermissionsGrid />
      <output data-testid="form-values">{JSON.stringify(values)}</output>
    </FormProvider>
  );
}

const renderGrid = (initial: Record<string, Bits> = {}) =>
  render(<Harness initial={initial} />);

const toggle = (label: string) =>
  fireEvent.click(screen.getByRole("switch", { name: label }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("RolePermissionsGrid: Complete needs Add/Edit", () => {
  it("turns Add/Edit on with Complete and says so", () => {
    renderGrid();
    toggle("TestRuns common.actions.complete");

    expect(readValues().TestRuns).toMatchObject({
      canClose: true,
      canAddEdit: true,
    });
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1);
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      'admin.roles.permissionNotices.addEditTurnedOn:{"area":"TestRuns"}'
    );
    // The other area with a Complete switch is left alone.
    expect(readValues().Sessions).toMatchObject({
      canClose: false,
      canAddEdit: false,
    });
  });

  it("says nothing when Add/Edit is already on", () => {
    renderGrid({ Sessions: { canAddEdit: true } });
    toggle("Sessions common.actions.complete");

    expect(readValues().Sessions).toMatchObject({
      canClose: true,
      canAddEdit: true,
    });
    expect(mocks.toastInfo).not.toHaveBeenCalled();
  });

  it("turns Complete off with Add/Edit and says so", () => {
    renderGrid({ TestRuns: { canAddEdit: true, canClose: true } });
    toggle("TestRuns common.permissions.addEdit");

    expect(readValues().TestRuns).toMatchObject({
      canAddEdit: false,
      canClose: false,
    });
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      'admin.roles.permissionNotices.completeTurnedOff:{"area":"TestRuns"}'
    );
  });

  it("leaves Add/Edit on when Complete is turned off, and the other switches alone", () => {
    renderGrid({ TestRuns: { canAddEdit: true, canClose: true } });
    toggle("TestRuns common.actions.complete");
    toggle("TestRuns common.actions.delete");
    toggle("Milestones common.permissions.addEdit");

    expect(readValues().TestRuns).toMatchObject({
      canAddEdit: true,
      canClose: false,
      canDelete: true,
    });
    expect(readValues().Milestones.canAddEdit).toBe(true);
    expect(mocks.toastInfo).not.toHaveBeenCalled();
  });

  it("keeps them together when a whole column is switched", () => {
    renderGrid({ Sessions: { canAddEdit: true } });

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "common.aria.selectDeselectAllClose",
      })
    );
    expect(readValues().TestRuns).toMatchObject({
      canClose: true,
      canAddEdit: true,
    });
    expect(readValues().Sessions).toMatchObject({
      canClose: true,
      canAddEdit: true,
    });
    expect(readValues().Milestones).toMatchObject({
      canClose: true,
      canAddEdit: true,
    });
    // Test Runs and Milestones had Add/Edit off; Sessions already had it.
    expect(mocks.toastInfo).toHaveBeenCalledTimes(2);

    mocks.toastInfo.mockClear();
    const addEditColumn = screen.getByRole("checkbox", {
      name: "common.aria.selectDeselectAllAddEdit",
    });
    fireEvent.click(addEditColumn); // every Add/Edit on
    fireEvent.click(addEditColumn); // every Add/Edit off
    expect(readValues().TestRuns).toMatchObject({
      canAddEdit: false,
      canClose: false,
    });
    expect(readValues().Sessions).toMatchObject({
      canAddEdit: false,
      canClose: false,
    });
    expect(readValues().Milestones).toMatchObject({
      canAddEdit: false,
      canClose: false,
    });
    // One notice for each of the three areas with a Complete switch.
    expect(mocks.toastInfo).toHaveBeenCalledTimes(3);
  });
});
