import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockUpdateCaseField,
  mockCreateFieldOption,
  mockUpdateFieldOption,
  mockUpdateManyFieldOptions,
  mockDeleteManyAssignments,
} = vi.hoisted(() => ({
  mockUpdateCaseField: vi.fn(),
  mockCreateFieldOption: vi.fn(),
  mockUpdateFieldOption: vi.fn(),
  mockUpdateManyFieldOptions: vi.fn(),
  mockDeleteManyAssignments: vi.fn(),
}));

const NUMBER_TYPE = {
  id: 3,
  type: "Number",
  options: {
    specificOptions: [
      { key: "minValue", displayName: "Min" },
      { key: "maxValue", displayName: "Max" },
    ],
  },
};

const DROPDOWN_TYPE = {
  id: 4,
  type: "Dropdown",
  options: {
    specificOptions: [{ key: "dropdownOptions", displayName: "Options" }],
  },
};

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    caseFields: {
      useUpdate: () => ({ mutateAsync: mockUpdateCaseField }),
      useFindMany: () => ({ data: [] }),
    },
    resultFields: { useFindMany: () => ({ data: [] }) },
    fieldOptions: {
      useCreate: () => ({ mutateAsync: mockCreateFieldOption }),
      useUpdate: () => ({ mutateAsync: mockUpdateFieldOption }),
      useUpdateMany: () => ({ mutateAsync: mockUpdateManyFieldOptions }),
    },
    caseFieldAssignment: {
      useDeleteMany: () => ({ mutateAsync: mockDeleteManyAssignments }),
    },
    caseFieldTypes: {
      useFindMany: () => ({ data: [NUMBER_TYPE, DROPDOWN_TYPE] }),
    },
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/components/ui/help-popover", () => ({ HelpPopover: () => null }));
vi.mock("@/components/tiptap/TipTapEditor", () => ({ default: () => null }));
vi.mock("@/components/DraggableFieldOptions", () => ({
  DraggableList: ({ items, onRemove }: any) => (
    <ul>
      {items.map((item: any) => (
        <li key={item.id}>
          {item.name}
          <button type="button" onClick={() => onRemove(item.id)}>
            remove {item.name}
          </button>
        </li>
      ))}
    </ul>
  ),
}));
vi.mock("@/components/ui/select", () => ({
  Select: ({ children }: any) => <div>{children}</div>,
  SelectTrigger: ({ children }: any) => <div>{children}</div>,
  SelectValue: () => null,
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children, open }: any) =>
    open ? <div data-testid="dialog">{children}</div> : null,
  DialogContent: ({ children }: any) => <div>{children}</div>,
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => <h2>{children}</h2>,
  DialogDescription: ({ children }: any) => <p>{children}</p>,
  DialogFooter: ({ children }: any) => <div>{children}</div>,
}));

import { EditCaseField } from "./EditCaseField";

function numberField(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    displayName: "Score",
    systemName: "score",
    hint: "",
    isEnabled: true,
    isRequired: false,
    isRestricted: false,
    isChecked: false,
    defaultValue: null,
    minValue: 0,
    maxValue: 100,
    initialHeight: null,
    typeId: NUMBER_TYPE.id,
    type: { id: NUMBER_TYPE.id, type: NUMBER_TYPE.type },
    fieldOptions: [],
    templates: [],
    ...overrides,
  } as any;
}

const submit = () =>
  fireEvent.click(screen.getByTestId("case-field-submit-button"));

describe("EditCaseField — numeric range round-trips zero", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateCaseField.mockResolvedValue({ id: 11 });
  });

  it("keeps an existing minimum of 0 when the field is saved", async () => {
    render(
      <EditCaseField casefield={numberField()} open={true} onClose={() => {}} />
    );

    expect((screen.getByLabelText("Min") as HTMLInputElement).value).toBe("0");
    submit();

    await waitFor(() => expect(mockUpdateCaseField).toHaveBeenCalledTimes(1));
    const data = mockUpdateCaseField.mock.calls[0][0].data;
    expect(data.minValue).toBe(0);
    expect(data.maxValue).toBe(100);
  });

  it("saves a minimum typed as 0", async () => {
    render(
      <EditCaseField
        casefield={numberField({ minValue: 5 })}
        open={true}
        onClose={() => {}}
      />
    );

    fireEvent.change(screen.getByLabelText("Min"), { target: { value: "0" } });
    submit();

    await waitFor(() => expect(mockUpdateCaseField).toHaveBeenCalledTimes(1));
    expect(mockUpdateCaseField.mock.calls[0][0].data.minValue).toBe(0);
  });

  it("still clears the range when both inputs are emptied", async () => {
    render(
      <EditCaseField casefield={numberField()} open={true} onClose={() => {}} />
    );

    fireEvent.change(screen.getByLabelText("Min"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Max"), { target: { value: "" } });
    submit();

    await waitFor(() => expect(mockUpdateCaseField).toHaveBeenCalledTimes(1));
    const data = mockUpdateCaseField.mock.calls[0][0].data;
    expect(data.minValue).toBeNull();
    expect(data.maxValue).toBeNull();
  });
});

describe("EditCaseField — AI generation guidance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateCaseField.mockResolvedValue({ id: 11 });
  });

  const guidanceInput = () =>
    screen.getByTestId("case-field-generation-guidance") as HTMLTextAreaElement;

  it("shows the saved guidance and saves an edit to it", async () => {
    render(
      <EditCaseField
        casefield={numberField({ generationGuidance: "Higher is riskier." })}
        open={true}
        onClose={() => {}}
      />
    );

    expect(guidanceInput().value).toBe("Higher is riskier.");
    fireEvent.change(guidanceInput(), {
      target: { value: "  100 is the highest risk.  " },
    });
    submit();

    await waitFor(() => expect(mockUpdateCaseField).toHaveBeenCalledTimes(1));
    expect(mockUpdateCaseField.mock.calls[0][0].data.generationGuidance).toBe(
      "100 is the highest risk."
    );
  });

  it("saves cleared guidance as null, not an empty string", async () => {
    render(
      <EditCaseField
        casefield={numberField({ generationGuidance: "Higher is riskier." })}
        open={true}
        onClose={() => {}}
      />
    );

    fireEvent.change(guidanceInput(), { target: { value: "   " } });
    submit();

    await waitFor(() => expect(mockUpdateCaseField).toHaveBeenCalledTimes(1));
    expect(
      mockUpdateCaseField.mock.calls[0][0].data.generationGuidance
    ).toBeNull();
  });

  it("limits guidance to the column's length", () => {
    render(
      <EditCaseField casefield={numberField()} open={true} onClose={() => {}} />
    );
    expect(guidanceInput().maxLength).toBe(500);
  });
});

function dropdownField() {
  const option = (
    id: number,
    name: string,
    order: number,
    isDefault = false
  ) => ({
    fieldOption: {
      id,
      name,
      order,
      isDefault,
      isEnabled: true,
      iconId: null,
      iconColorId: null,
      icon: null,
      iconColor: null,
    },
  });
  return numberField({
    id: 21,
    displayName: "Priority",
    systemName: "priority",
    minValue: null,
    maxValue: null,
    typeId: DROPDOWN_TYPE.id,
    type: { id: DROPDOWN_TYPE.id, type: DROPDOWN_TYPE.type },
    fieldOptions: [
      option(7, "Critical", 1),
      option(8, "Medium", 2, true),
      option(9, "Low", 3),
    ],
  });
}

function addOption(name: string) {
  const input = screen.getByTestId("dropdown-option-input");
  fireEvent.change(input, { target: { value: name } });
  fireEvent.keyDown(input, { key: "Enter" });
}

describe("EditCaseField — removing options", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateCaseField.mockResolvedValue({ id: 21 });
    mockCreateFieldOption.mockResolvedValue({});
    mockUpdateFieldOption.mockResolvedValue({});
    mockUpdateManyFieldOptions.mockResolvedValue({ count: 0 });
    mockDeleteManyAssignments.mockResolvedValue({ count: 0 });
  });

  it("unlinks a removed option from the field and retires it", async () => {
    render(
      <EditCaseField
        casefield={dropdownField()}
        open={true}
        onClose={() => {}}
      />
    );

    fireEvent.click(await screen.findByText("remove Critical"));
    submit();

    await waitFor(() =>
      expect(mockDeleteManyAssignments).toHaveBeenCalledTimes(1)
    );
    expect(mockDeleteManyAssignments).toHaveBeenCalledWith({
      where: { caseFieldId: 21, fieldOptionId: { in: [7] } },
    });
    await waitFor(() =>
      expect(mockUpdateManyFieldOptions).toHaveBeenCalledTimes(1)
    );
    expect(mockUpdateManyFieldOptions).toHaveBeenCalledWith({
      data: { isDeleted: true },
      where: {
        id: { in: [7] },
        caseFields: { none: {} },
        resultFields: { none: {} },
      },
    });
    expect(
      mockUpdateFieldOption.mock.calls.map((call) => call[0].where.id)
    ).toEqual([8, 9]);
  });

  it("retires no options when none were removed", async () => {
    render(
      <EditCaseField
        casefield={dropdownField()}
        open={true}
        onClose={() => {}}
      />
    );

    await screen.findByText("remove Critical");
    submit();

    await waitFor(() => expect(mockUpdateFieldOption).toHaveBeenCalledTimes(3));
    expect(mockDeleteManyAssignments).not.toHaveBeenCalled();
    expect(mockUpdateManyFieldOptions).not.toHaveBeenCalled();
  });

  it("creates an option added after removing the newest one instead of renaming it", async () => {
    render(
      <EditCaseField
        casefield={dropdownField()}
        open={true}
        onClose={() => {}}
      />
    );

    fireEvent.click(await screen.findByText("remove Low"));
    await waitFor(() =>
      expect(screen.queryByText("remove Low")).not.toBeInTheDocument()
    );
    addOption("P3");
    await screen.findByText("remove P3");
    submit();

    await waitFor(() => expect(mockCreateFieldOption).toHaveBeenCalledTimes(1));
    expect(mockCreateFieldOption.mock.calls[0][0].data.name).toBe("P3");
    expect(
      mockUpdateFieldOption.mock.calls.map((call) => call[0].where.id)
    ).toEqual([7, 8]);
    await waitFor(() =>
      expect(mockDeleteManyAssignments).toHaveBeenCalledWith({
        where: { caseFieldId: 21, fieldOptionId: { in: [9] } },
      })
    );
  });
});
