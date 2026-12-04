import { render, renderHook, screen } from "@testing-library/react";
import React from "react";
import { describe, expect, it } from "vitest";

import { useExecutionLogColumns } from "./useExecutionLogColumns";

function statusCell(row: Record<string, unknown>) {
  const { result } = renderHook(() => useExecutionLogColumns(1, false));
  const column = result.current.find((col) => col.id === "statusName");
  const cell = column?.cell as (info: unknown) => React.ReactNode;
  return cell({ row: { original: row } });
}

describe("useExecutionLogColumns status cell", () => {
  it("names a step with no result from the translation, not from the payload", () => {
    render(
      <>
        {statusCell({
          isStep: true,
          id: "slot-1-10:0",
          status: { name: "PAYLOAD NAME", color: "#B1B2B3", unrecorded: true },
        })}
      </>
    );
    expect(screen.getByText("Untested")).toBeInTheDocument();
    expect(screen.queryByText("PAYLOAD NAME")).toBeNull();
  });

  it("keeps a recorded step's own status name", () => {
    render(
      <>
        {statusCell({
          isStep: true,
          id: "step-5",
          status: { name: "Not Tested", color: "#B1B2B3" },
        })}
      </>
    );
    expect(screen.getByText("Not Tested")).toBeInTheDocument();
  });
});
