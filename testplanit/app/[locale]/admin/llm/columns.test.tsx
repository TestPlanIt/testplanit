import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("./TestLlmIntegration", () => ({ TestLlmIntegration: () => null }));

import { LlmSpendContext, useColumns } from "./columns";

const t = ((key: string) => key) as never;

const noop = () => {};
const row = {
  original: { id: 4, llmProviderConfig: { monthlyBudget: 1.5 } },
};

function BudgetCell({ spend }: { spend: Map<number, number> }) {
  const columns = useColumns(undefined, noop, t, t, 1, noop, noop);
  const column = columns.find((c) => c.id === "monthlyBudget")!;
  const cell = column.cell as (context: unknown) => ReactNode;
  return (
    <LlmSpendContext.Provider value={spend}>
      {cell({ row })}
    </LlmSpendContext.Provider>
  );
}

describe("AI Models: Budget Usage column", () => {
  // Spend is loaded after the integrations are, and again every few seconds.
  // The table does not render its rows again for that, so the cell reads the
  // figure itself.
  it("shows spend that arrives after the row was first rendered", () => {
    const { rerender } = render(<BudgetCell spend={new Map()} />);
    expect(screen.getByTestId("llm-budget-usage").textContent).toBe(
      "$0.0000 / $1.50"
    );

    rerender(<BudgetCell spend={new Map([[4, 0.0006]])} />);
    expect(screen.getByTestId("llm-budget-usage").textContent).toBe(
      "$0.0006 / $1.50"
    );
  });
});
