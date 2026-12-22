import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { repositoryCasesQueryKey } from "~/hooks/useRepositoryCasesQuery";
import { AssignTestCaseModal } from "./AssignTestCase";

const { updateMany, update, toastSuccess, toastError } = vi.hoisted(() => ({
  updateMany: vi.fn(),
  update: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));
vi.mock("~/app/actions/searchProjectMembers", () => ({
  searchProjectMembers: vi.fn(),
}));
vi.mock("@/components/tables/UserNameCell", () => ({
  UserNameCell: () => null,
}));
vi.mock("@/components/ui/async-combobox", () => ({
  AsyncCombobox: ({ onValueChange }: any) => (
    <button
      onClick={() =>
        onValueChange({ id: "user-1", name: "A", email: null, image: null })
      }
    >
      pick
    </button>
  ),
}));
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    testRunCases: {
      useUpdate: () => ({ mutateAsync: update }),
      useUpdateMany: () => ({ mutateAsync: updateMany }),
    },
  }),
}));
vi.mock("~/zenstack/schema", () => ({ schema: {} }));

/** A promise settled by hand. */
const held = <T,>() => {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (release = resolve));
  return { promise, release };
};

const onClose = vi.fn();
const listRead = vi.fn();

/** The dialog over a page whose case list is already loaded. */
const openDialog = async (
  props: Partial<React.ComponentProps<typeof AssignTestCaseModal>>
) => {
  const queryClient = new QueryClient();
  const { QueryObserver } = await import("@tanstack/react-query");
  listRead.mockResolvedValueOnce({ cases: [], totalCount: 0 });
  const list = new QueryObserver(queryClient, {
    queryKey: repositoryCasesQueryKey({ projectId: 1, testRunIds: [31] }),
    queryFn: listRead,
  });
  list.subscribe(() => {});
  await waitFor(() => expect(list.getCurrentResult().isSuccess).toBe(true));
  render(
    <QueryClientProvider client={queryClient}>
      <AssignTestCaseModal
        isOpen
        onClose={onClose}
        testRunId={31}
        caseId={1}
        caseName="Case"
        projectId={1}
        {...props}
      />
    </QueryClientProvider>
  );
};

const runCases = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    testRunCaseId: index + 1001,
  })) as any;

const expectSaving = () => {
  expect(screen.getByText("common.actions.saving")).toBeDisabled();
  expect(onClose).not.toHaveBeenCalled();
  expect(toastSuccess).not.toHaveBeenCalled();
};

const settle = () => act(async () => void (await Promise.resolve()));

beforeEach(() => {
  vi.resetAllMocks();
});

describe("AssignTestCaseModal while saving", () => {
  it("says it is saving until every request is answered and the list is re-read", async () => {
    const first = held<{ count: number }>();
    const second = held<{ count: number }>();
    const reread = held<unknown>();
    updateMany
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await openDialog({ isBulkAssign: true, selectedCases: runCases(2500) });
    listRead.mockReturnValue(reread.promise);

    fireEvent.click(screen.getByText("pick"));
    fireEvent.click(screen.getByText("common.actions.save"));
    await settle();
    expectSaving();

    first.release({ count: 2000 });
    await waitFor(() => expect(updateMany).toHaveBeenCalledTimes(2));
    expectSaving();

    second.release({ count: 500 });
    await waitFor(() => expect(listRead).toHaveBeenCalledTimes(2));
    await settle();
    expectSaving();

    reread.release({ cases: [], totalCount: 0 });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(toastSuccess).toHaveBeenCalledTimes(1);
  });

  it("waits for the list after assigning one case", async () => {
    const reread = held<unknown>();
    update.mockResolvedValue({});
    await openDialog({ testRunCaseId: 1001 });
    listRead.mockReturnValue(reread.promise);

    fireEvent.click(screen.getByText("pick"));
    fireEvent.click(screen.getByText("common.actions.save"));
    await waitFor(() => expect(listRead).toHaveBeenCalledTimes(2));
    await settle();
    expectSaving();

    reread.release({ cases: [], totalCount: 0 });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("cannot be dismissed until the save is over", async () => {
    const saved = held<{ count: number }>();
    updateMany.mockReturnValue(saved.promise);
    await openDialog({ isBulkAssign: true, selectedCases: runCases(2) });
    listRead.mockResolvedValue({ cases: [], totalCount: 0 });

    fireEvent.click(screen.getByText("common.actions.save"));
    await settle();
    fireEvent.keyDown(document, { key: "Escape" });
    expectSaving();

    saved.release({ count: 2 });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("still closes on Escape when nothing is being saved", async () => {
    await openDialog({ isBulkAssign: true, selectedCases: runCases(2) });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("can be used again after a failed save", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    updateMany.mockRejectedValue(new Error("no"));
    await openDialog({ isBulkAssign: true, selectedCases: runCases(2) });

    fireEvent.click(screen.getByText("common.actions.save"));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(screen.getByText("common.actions.save")).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
