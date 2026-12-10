import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindMany = vi.fn();
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    promptConfig: {
      useFindMany: (...args: unknown[]) => mockFindMany(...args),
    },
  }),
}));
vi.mock("~/zenstack/schema", () => ({ schema: {} }));
vi.mock("next-intl", () => ({
  useTranslations: (ns?: string) => (key: string) =>
    `${ns ? `${ns}.` : ""}${key}`,
}));
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, disabled, children }: any) => (
    <select
      data-testid="select"
      value={value}
      disabled={disabled}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectItem: ({ value, children }: any) => (
    <option value={value}>{children}</option>
  ),
}));

import { PromptConfigSelect } from "./PromptConfigSelect";

const configs = [
  { id: "cfg-1", name: "Strict wording" },
  { id: "cfg-2", name: "Verbose steps" },
];

describe("PromptConfigSelect", () => {
  beforeEach(() => {
    mockFindMany.mockReset();
    mockFindMany.mockReturnValue({ data: configs });
  });

  const renderSelect = (value: string | null, onChange = vi.fn()) => {
    render(
      <PromptConfigSelect
        value={value}
        onChange={onChange}
        noneLabel="None"
        ariaLabel="Prompt Configuration"
      />
    );
    return { select: screen.getByTestId("select"), onChange };
  };

  it("offers none first, then the configurations that can be used", () => {
    const { select } = renderSelect(null);

    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent)
    ).toEqual(["None", "Strict wording", "Verbose steps"]);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: { isDeleted: false, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, isDefault: true },
    });
  });

  it("reports the chosen configuration's id, and null for none", () => {
    const { select, onChange } = renderSelect("cfg-1");

    fireEvent.change(select, { target: { value: "cfg-2" } });
    expect(onChange).toHaveBeenLastCalledWith("cfg-2");

    fireEvent.change(select, {
      target: { value: within(select).getByText("None").getAttribute("value") },
    });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("keeps showing a stored configuration that can no longer be used", () => {
    const { select } = renderSelect("cfg-gone");

    expect(
      within(select).getByText("common.fields.promptConfigUnavailable")
    ).toHaveAttribute("value", "cfg-gone");
    expect((select as HTMLSelectElement).value).toBe("cfg-gone");
  });

  it("does not call a configuration unavailable while the list is loading", () => {
    mockFindMany.mockReturnValue({ data: undefined });
    const { select } = renderSelect("cfg-1");

    expect(
      within(select).queryByText("common.fields.promptConfigUnavailable")
    ).toBeNull();
  });
});
