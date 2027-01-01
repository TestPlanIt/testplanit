import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}.${key}` : key,
  useLocale: () => "en-US",
}));
const sessionState = vi.hoisted(() => ({
  data: { user: { id: "me", preferences: {} } } as unknown,
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: sessionState.data }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("~/zenstack/schema", () => ({ schema: {} }));
vi.mock("@/actions/share-links", () => ({
  revokeShareLink: vi.fn(),
  unavailableShareLinkIds: vi.fn(),
}));

// The list's question to the server about which links are unavailable.
const statusQueries: any[] = [];
const linkStatus: {
  answer: { asked: string[]; unavailable: string[] } | undefined;
} = { answer: undefined };
vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: "keepPreviousData",
  useQuery: (options: unknown) => {
    statusQueries.push(options);
    return { data: linkStatus.answer };
  },
}));
vi.mock("@/components/share/EditShareLinkDialog", () => ({
  EditShareLinkDialog: () => null,
}));
vi.mock("@/components/DateFormatter", () => ({
  DateFormatter: ({ date }: { date: string }) => <span>{String(date)}</span>,
}));
vi.mock("@/components/tables/UserNameCell", () => ({
  UserNameCell: ({ userId }: { userId: string }) => (
    <span data-testid="user-name-cell">user:{userId}</span>
  ),
}));
vi.mock("~/lib/navigation", () => ({
  Link: ({ href, children, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/shares",
}));

const findManyArgs: any[] = [];
const findManyOptions: any[] = [];
const updateShareLink = vi.fn();
const rows = [
  {
    id: "s1",
    shareKey: "k1",
    title: "Weekly report",
    description: null,
    entityType: "REPORT",
    mode: "PUBLIC",
    viewCount: 3,
    notifyOnView: false,
    isRevoked: false,
    expiresAt: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    createdById: "u-1",
    project: { name: "Alpha" },
  },
];
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    shareLink: {
      useFindMany: (args: unknown, options: unknown) => {
        findManyArgs.push(args);
        findManyOptions.push(options);
        return { data: rows, isLoading: false, refetch: vi.fn() };
      },
      useUpdate: () => ({ mutateAsync: updateShareLink, isPending: false }),
    },
  }),
}));

import {
  revokeShareLink,
  unavailableShareLinkIds,
} from "@/actions/share-links";
import { ShareLinkList } from "./ShareLinkList";

describe("ShareLinkList creator column", () => {
  beforeEach(() => {
    findManyArgs.length = 0;
  });

  it("shows who created each link, in both project and admin views", () => {
    const { unmount } = render(<ShareLinkList projectId={7} />);
    expect(screen.getByText("common.fields.createdBy")).toBeInTheDocument();
    expect(screen.getByTestId("user-name-cell")).toHaveTextContent("user:u-1");
    unmount();

    render(<ShareLinkList showProjectColumn />);
    expect(screen.getByText("common.fields.createdBy")).toBeInTheDocument();
    expect(screen.getByTestId("user-name-cell")).toHaveTextContent("user:u-1");
  });

  it("hides the creator column where every link has the same creator", () => {
    render(<ShareLinkList projectId={7} showCreatorColumn={false} />);

    expect(screen.queryByText("common.fields.createdBy")).toBeNull();
    expect(screen.queryByTestId("user-name-cell")).toBeNull();
    expect(screen.getByText("Weekly report")).toBeInTheDocument();
  });

  it("orders by the creator's name when that header is clicked", () => {
    render(<ShareLinkList projectId={7} />);
    expect(findManyArgs.at(-1).orderBy).toEqual({ createdAt: "desc" });

    // The list enables the header column menu, so sorting goes through it.
    const headerCell = screen
      .getByText("common.fields.createdBy")
      .closest("th")!;
    fireEvent.pointerDown(
      within(headerCell).getByRole("button", { name: /columnOptions$/ })
    );
    fireEvent.click(screen.getByText(/sortAsc$/));

    expect(findManyArgs.at(-1).orderBy).toEqual({
      createdBy: { name: "asc" },
    });
  });
});

describe("ShareLinkList data and mode columns", () => {
  const original = rows.map((row) => ({ ...row }));

  function setRows(next: Array<Record<string, unknown>>) {
    rows.length = 0;
    rows.push(...(next as typeof rows));
  }

  function row(overrides: Record<string, unknown>) {
    return { ...original[0], ...overrides };
  }

  afterEach(() => {
    setRows(original);
  });

  it("marks a report link that has a snapshot as frozen", () => {
    setRows([row({ snapshot: { capturedAt: "2026-09-20T10:00:00.000Z" } })]);
    render(<ShareLinkList projectId={7} />);

    expect(screen.getByTestId("share-data-frozen")).toHaveTextContent(
      "reports.frozen.frozen.title"
    );
    expect(screen.queryByTestId("share-data-live")).toBeNull();
  });

  it("marks report and saved-report links without a snapshot as live", () => {
    setRows([
      row({ id: "s1", shareKey: "k1", entityType: "REPORT", snapshot: null }),
      row({
        id: "s2",
        shareKey: "k2",
        title: "Saved one",
        entityType: "SAVED_REPORT",
        snapshot: null,
      }),
    ]);
    render(<ShareLinkList projectId={7} />);

    const live = screen.getAllByTestId("share-data-live");
    expect(live).toHaveLength(2);
    live.forEach((badge) =>
      expect(badge).toHaveTextContent("reports.frozen.live.title")
    );
    expect(screen.queryByTestId("share-data-frozen")).toBeNull();
  });

  it("shows a dash in the data column for other entity types", () => {
    setRows([row({ entityType: "SEARCH", snapshot: null })]);
    render(<ShareLinkList projectId={7} />);

    expect(screen.queryByTestId("share-data-live")).toBeNull();
    expect(screen.queryByTestId("share-data-frozen")).toBeNull();
    const dataHeader = screen.getByText("common.fields.data").closest("th")!;
    const headerCells = Array.from(
      dataHeader.closest("tr")!.querySelectorAll("th")
    );
    const dataIndex = headerCells.indexOf(dataHeader);
    const bodyRow = screen.getByText("Weekly report").closest("tr")!;
    expect(bodyRow.querySelectorAll("td")[dataIndex]).toHaveTextContent(/^-$/);
  });

  it("puts the full mode text in the badge's title", () => {
    setRows([row({ mode: "PASSWORD_PROTECTED" })]);
    render(<ShareLinkList projectId={7} />);

    const badge = screen.getByTitle("PASSWORD PROTECTED");
    expect(badge).toHaveTextContent("PASSWORD PROTECTED");
  });
});

describe("ShareLinkList status, own links and revoking", () => {
  const original = rows.map((row) => ({ ...row }));
  const STATUS = "reports.shareDialog.shareList.status";

  function setRows(next: Array<Record<string, unknown>>) {
    rows.length = 0;
    rows.push(...(next as typeof rows));
  }

  function row(overrides: Record<string, unknown>) {
    return { ...original[0], snapshot: null, ...overrides };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    findManyArgs.length = 0;
    findManyOptions.length = 0;
    statusQueries.length = 0;
    linkStatus.answer = undefined;
    sessionState.data = { user: { id: "me", preferences: {} } };
  });

  afterEach(() => {
    setRows(original);
  });

  it("marks a live link the server names as unavailable, and only that one", () => {
    setRows([
      row({ id: "works", title: "Works" }),
      row({ id: "dead", title: "Dead" }),
    ]);
    linkStatus.answer = { asked: ["dead", "works"], unavailable: ["dead"] };
    render(<ShareLinkList projectId={7} />);

    const statusOf = (title: string) =>
      within(screen.getByText(title).closest("tr")!);
    expect(statusOf("Dead").getByText(`${STATUS}.unavailable`)).toBeVisible();
    expect(statusOf("Dead").queryByText("common.fields.isActive")).toBeNull();
    expect(statusOf("Works").getByText("common.fields.isActive")).toBeVisible();
    expect(statusOf("Works").queryByText(`${STATUS}.unavailable`)).toBeNull();
  });

  it("says revoked or expired first", () => {
    setRows([
      row({ id: "revoked", title: "Revoked one", isRevoked: true }),
      row({
        id: "expired",
        title: "Expired one",
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
    ]);
    linkStatus.answer = { asked: [], unavailable: ["revoked", "expired"] };
    render(<ShareLinkList projectId={7} />);

    expect(screen.getByText(`${STATUS}.revoked`)).toBeVisible();
    expect(screen.getByText(`${STATUS}.expired`)).toBeVisible();
    expect(screen.queryByText(`${STATUS}.unavailable`)).toBeNull();
  });

  it("asks the server only about live report links that are neither revoked nor expired", async () => {
    setRows([
      row({ id: "live" }),
      row({ id: "ends-later", expiresAt: "2999-01-01T00:00:00.000Z" }),
      row({ id: "frozen", snapshot: { capturedAt: "2026-09-20T10:00:00Z" } }),
      row({ id: "revoked", isRevoked: true }),
      row({ id: "expired", expiresAt: "2020-01-01T00:00:00.000Z" }),
      row({ id: "saved", entityType: "SAVED_REPORT" }),
    ]);
    vi.mocked(unavailableShareLinkIds).mockResolvedValue(["live"]);
    render(<ShareLinkList projectId={7} />);

    // Sorted, so that a new order of the rows is not a new question.
    expect(statusQueries.at(-1).queryKey).toEqual([
      "shareLinksUnavailable",
      ["ends-later", "live"],
    ]);
    expect(statusQueries.at(-1).enabled).toBe(true);
    expect(statusQueries.at(-1).placeholderData).toBe("keepPreviousData");
    expect(await statusQueries.at(-1).queryFn()).toEqual({
      asked: ["ends-later", "live"],
      unavailable: ["live"],
    });
    // The ids and nothing else: an array's map would hand over its index too.
    expect(vi.mocked(unavailableShareLinkIds).mock.calls).toEqual([
      [["ends-later", "live"]],
    ]);
  });

  it("asks about a long list in parts and joins the answers", async () => {
    setRows(
      Array.from({ length: 1100 }, (_, i) =>
        row({ id: `l${String(i).padStart(4, "0")}`, title: `Link ${i}` })
      )
    );
    vi.mocked(unavailableShareLinkIds).mockImplementation(async (ids) =>
      ids.slice(0, 1)
    );
    render(<ShareLinkList projectId={7} />);

    const answer = await statusQueries.at(-1).queryFn();

    const calls = vi.mocked(unavailableShareLinkIds).mock.calls;
    expect(calls.map((call) => call.length)).toEqual([1, 1, 1]);
    expect(calls.map((call) => call[0].length)).toEqual([500, 500, 100]);
    expect(answer.asked).toHaveLength(1100);
    expect(answer.unavailable).toEqual(["l0000", "l0500", "l1000"]);
  });

  it("shows no status for a live link until the server has answered", () => {
    setRows([
      row({ id: "live", title: "Live one" }),
      row({ id: "revoked", title: "Revoked one", isRevoked: true }),
    ]);
    linkStatus.answer = undefined;
    render(<ShareLinkList projectId={7} />);

    const statusOf = (title: string) =>
      within(screen.getByText(title).closest("tr")!);
    expect(
      statusOf("Live one").queryByText("common.fields.isActive")
    ).toBeNull();
    expect(
      statusOf("Live one").queryByText(`${STATUS}.unavailable`)
    ).toBeNull();
    expect(statusOf("Live one").getByText("-")).toBeVisible();
    expect(
      statusOf("Revoked one").getByText(`${STATUS}.revoked`)
    ).toBeVisible();
  });

  it("shows a live link as active once the server has not named it", () => {
    setRows([row({ id: "live", title: "Live one" })]);
    linkStatus.answer = { asked: ["live"], unavailable: [] };
    render(<ShareLinkList projectId={7} />);

    expect(screen.getByText("common.fields.isActive")).toBeVisible();
  });

  it("does not call a link active on the answer to an earlier question", () => {
    setRows([
      row({ id: "asked", title: "Asked about" }),
      row({ id: "new", title: "New one" }),
    ]);
    // What the list shows while the question that includes the new link is out.
    linkStatus.answer = { asked: ["asked"], unavailable: [] };
    render(<ShareLinkList projectId={7} />);

    const statusOf = (title: string) =>
      within(screen.getByText(title).closest("tr")!);
    expect(
      statusOf("Asked about").getByText("common.fields.isActive")
    ).toBeVisible();
    expect(
      statusOf("New one").queryByText("common.fields.isActive")
    ).toBeNull();
    expect(statusOf("New one").getByText("-")).toBeVisible();
  });

  it("waits for the session before it lists a user's own links", () => {
    sessionState.data = null;
    render(<ShareLinkList projectId={7} onlyMine />);

    expect(findManyOptions.at(-1)).toEqual({ enabled: false });
    expect(screen.queryByText("Weekly report")).toBeNull();

    // Everyone's links do not wait: they name no creator.
    render(<ShareLinkList projectId={7} />);
    expect(findManyOptions.at(-1)).toEqual({ enabled: true });
    expect(screen.getByText("Weekly report")).toBeInTheDocument();
  });

  it("asks the server nothing when no link could be unavailable", () => {
    setRows([row({ id: "revoked", isRevoked: true })]);
    render(<ShareLinkList projectId={7} />);

    expect(statusQueries.at(-1).enabled).toBe(false);
  });

  it("lists everyone's links unless asked for the signed-in user's own", () => {
    const { unmount } = render(<ShareLinkList projectId={7} />);
    expect(findManyArgs.at(-1).where).toEqual({
      projectId: 7,
      isDeleted: false,
    });
    unmount();

    render(<ShareLinkList projectId={7} onlyMine />);
    expect(findManyArgs.at(-1).where).toEqual({
      projectId: 7,
      createdById: "me",
      isDeleted: false,
    });
    expect(findManyOptions.at(-1)).toEqual({ enabled: true });
  });

  it("revokes through the server action alone", async () => {
    render(<ShareLinkList projectId={7} />);

    fireEvent.pointerDown(screen.getByTestId("share-actions-s1"), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByTestId("share-revoke-s1"));
    fireEvent.click(
      await screen.findByText(
        "reports.shareDialog.shareList.revokeDialog.confirm"
      )
    );

    await waitFor(() => expect(revokeShareLink).toHaveBeenCalledWith("s1"));
    expect(updateShareLink).not.toHaveBeenCalled();
  });

  it("keeps the revoke dialog open, showing its progress, until the answer is in", async () => {
    let finish: (value: { success: boolean }) => void = () => {};
    vi.mocked(revokeShareLink).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    render(<ShareLinkList projectId={7} />);

    fireEvent.pointerDown(screen.getByTestId("share-actions-s1"), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByTestId("share-revoke-s1"));
    fireEvent.click(
      await screen.findByText(
        "reports.shareDialog.shareList.revokeDialog.confirm"
      )
    );

    const pending = await screen.findByText(
      "reports.shareDialog.shareList.revokeDialog.revoking"
    );
    expect(pending.closest("button")).toBeDisabled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    finish({ success: true });

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });
});
