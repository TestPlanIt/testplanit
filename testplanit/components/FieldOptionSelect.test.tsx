import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FieldOptionSelect } from "./FieldOptionSelect";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/components/DynamicIcon", () => ({
  default: ({ name, color }: { name?: string; color?: string }) => (
    <span data-testid="option-icon" data-name={name} data-color={color} />
  ),
}));

const options = [
  {
    id: 31,
    name: "Critical",
    icon: { name: "flame" },
    iconColor: { value: "#ED360C" },
  },
  { id: 32, name: "Minor", icon: null, iconColor: null },
];

function open() {
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
}

describe("FieldOptionSelect", () => {
  it("lists each option with its icon and colour", () => {
    render(
      <FieldOptionSelect
        options={options}
        storeAs="name"
        value={null}
        onValueChange={vi.fn()}
      />
    );

    expect(screen.getByRole("combobox")).toHaveTextContent(
      "placeholders.selectOption"
    );
    open();

    const critical = screen.getByRole("option", { name: "Critical" });
    const icon = critical.querySelector('[data-testid="option-icon"]');
    expect(icon).toHaveAttribute("data-name", "flame");
    expect(icon).toHaveAttribute("data-color", "#ED360C");
    expect(screen.getByRole("option", { name: "Minor" })).toBeInTheDocument();
  });

  it("reports the option's name for a result field", () => {
    const onValueChange = vi.fn();
    render(
      <FieldOptionSelect
        options={options}
        storeAs="name"
        value="Critical"
        onValueChange={onValueChange}
      />
    );

    expect(screen.getByRole("combobox")).toHaveTextContent("Critical");
    open();
    fireEvent.keyDown(screen.getByRole("option", { name: "Minor" }), {
      key: "Enter",
    });

    expect(onValueChange).toHaveBeenCalledWith("Minor");
  });

  it("reports the option's id for a case field", () => {
    const onValueChange = vi.fn();
    render(
      <FieldOptionSelect
        options={options}
        storeAs="id"
        value={31}
        onValueChange={onValueChange}
      />
    );

    expect(screen.getByRole("combobox")).toHaveTextContent("Critical");
    open();
    fireEvent.keyDown(screen.getByRole("option", { name: "Minor" }), {
      key: "Enter",
    });

    expect(onValueChange).toHaveBeenCalledWith(32);
  });
});
