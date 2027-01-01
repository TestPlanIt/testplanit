import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: vi.fn(() => (key: string) => key),
}));

vi.mock("next-auth/react", () => ({
  useSession: vi.fn(() => ({
    data: { user: { id: "user-1", preferences: {} } },
    status: "authenticated",
  })),
}));

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    user: {
      useFindFirst: () => ({ data: { name: "Ann Author", image: null } }),
    },
  }),
}));

vi.mock("@/components/search/UserDisplay", () => ({
  UserDisplay: ({
    userName,
    prefix,
  }: {
    userName?: string;
    prefix?: string;
  }) => <span>{`${prefix ?? ""} ${userName ?? ""}`}</span>,
}));

vi.mock("@/components/DateFormatter", () => ({
  DateFormatter: ({ date }: { date: string }) => <span>{date}</span>,
}));

import { CreationInfo } from "./CreationInfo";

describe("CreationInfo", () => {
  it("labels the user and date as the creation by default", () => {
    render(<CreationInfo userId="user-a" createdAt="2026-01-01" />);

    const info = screen.getByTestId("creation-info");
    expect(info).toHaveTextContent("common.fields.createdBy Ann Author");
    expect(info).toHaveTextContent("common.fields.createdAt:");
    expect(screen.queryByTestId("update-info")).toBeNull();
  });

  it("labels the user and date as the last update in the updated variant", () => {
    render(
      <CreationInfo variant="updated" userId="user-a" createdAt="2026-02-01" />
    );

    const info = screen.getByTestId("update-info");
    expect(info).toHaveTextContent("common.fields.lastUpdatedBy Ann Author");
    expect(info).toHaveTextContent("common.fields.lastUpdatedAt:");
    expect(info).toHaveTextContent("2026-02-01");
    expect(screen.queryByTestId("creation-info")).toBeNull();
  });
});
