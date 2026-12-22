import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  invalidateRepositoryCasesQueries,
  useRepositoryCasesChunkedQuery,
} from "./useRepositoryCasesQuery";

const createWrapper = (client?: QueryClient) => {
  const queryClient =
    client ??
    new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
};

/** A repository of `total` cases, ids 1..total, answered like the route. */
const routeOver = (total: number) =>
  vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const idFilter: number[] | undefined = body.where?.AND?.[1]?.id?.in;
    const all = Array.from({ length: total }, (_, index) => ({
      id: index + 1,
    }));
    const cases = idFilter
      ? all.filter((row) => idFilter.includes(row.id))
      : all.slice(body.skip ?? 0, (body.skip ?? 0) + (body.take ?? total));
    return {
      ok: true,
      json: async () => ({
        cases,
        totalCount: idFilter ? cases.length : total,
      }),
    } as any;
  });

let fetchMock: ReturnType<typeof routeOver>;

const bodies = () =>
  fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)));

beforeEach(() => {
  fetchMock = routeOver(25);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useRepositoryCasesChunkedQuery", () => {
  it("loads the first batch and reports the whole result's size", async () => {
    const { result } = renderHook(
      () =>
        useRepositoryCasesChunkedQuery({
          projectId: 42,
          where: { projectId: 42 },
          select: { id: true },
          selectKey: "list",
          chunkSize: 10,
        }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => expect(result.current.data).toHaveLength(10));
    expect(result.current.totalCount).toBe(25);
    expect(result.current.hasMore).toBe(true);
    expect(bodies()[0]).toMatchObject({ skip: 0, take: 10 });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/projects/42/cases/query");
  });

  it("appends the next batch on loadMore until the list is complete", async () => {
    const { result } = renderHook(
      () =>
        useRepositoryCasesChunkedQuery({
          projectId: 42,
          where: { projectId: 42 },
          select: { id: true },
          selectKey: "list",
          chunkSize: 10,
        }),
      { wrapper: createWrapper() }
    );
    await waitFor(() => expect(result.current.data).toHaveLength(10));

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.data).toHaveLength(20));
    expect(result.current.hasMore).toBe(true);

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.data).toHaveLength(25));
    expect(result.current.hasMore).toBe(false);
    expect(result.current.data!.map((row: { id: number }) => row.id)).toEqual(
      Array.from({ length: 25 }, (_, index) => index + 1)
    );
    expect(bodies().map((body) => [body.skip, body.take])).toEqual([
      [0, 10],
      [10, 10],
      [20, 10],
    ]);

    // Nothing left: another call asks for nothing.
    act(() => result.current.loadMore());
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("has no more to load when the first batch holds everything", async () => {
    const { result } = renderHook(
      () =>
        useRepositoryCasesChunkedQuery({
          projectId: 42,
          where: { projectId: 42 },
          select: { id: true },
          selectKey: "list",
          chunkSize: 200,
        }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => expect(result.current.data).toHaveLength(25));
    expect(result.current.hasMore).toBe(false);
  });

  it("asks for each batch's slice of an order resolved elsewhere, and keeps that order", async () => {
    const orderedIds = [9, 3, 7, 1, 5];
    const { result } = renderHook(
      () =>
        useRepositoryCasesChunkedQuery({
          projectId: 42,
          where: { projectId: 42 },
          select: { id: true },
          selectKey: "list",
          orderedIds,
          chunkSize: 2,
        }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => expect(result.current.data).toHaveLength(2));
    expect(result.current.totalCount).toBe(5);
    expect(bodies()[0].where).toEqual({
      AND: [{ projectId: 42 }, { id: { in: [9, 3] } }],
    });
    expect(bodies()[0].skip).toBeUndefined();
    expect(bodies()[0].take).toBeUndefined();

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.data).toHaveLength(4));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.data).toHaveLength(5));

    expect(result.current.data!.map((row: { id: number }) => row.id)).toEqual(
      orderedIds
    );
    expect(result.current.hasMore).toBe(false);
  });

  it("reads run rows through the same route with the run scope", async () => {
    const { result } = renderHook(
      () =>
        useRepositoryCasesChunkedQuery({
          projectId: 42,
          testRunIds: [7],
          where: { isDeleted: false },
          repositoryCaseWhere: { projectId: 42 },
          select: { id: true },
          selectKey: "runList",
          chunkSize: 10,
        }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => expect(result.current.data).toHaveLength(10));
    expect(bodies()[0]).toMatchObject({
      testRunIds: [7],
      repositoryCaseWhere: { projectId: 42 },
      skip: 0,
      take: 10,
    });
  });

  it("asks for nothing while disabled", async () => {
    const { result } = renderHook(
      () =>
        useRepositoryCasesChunkedQuery({
          projectId: 42,
          where: { projectId: 42 },
          select: { id: true },
          selectKey: "list",
          enabled: false,
        }),
      { wrapper: createWrapper() }
    );

    expect(result.current.data).toBeUndefined();
    expect(result.current.hasMore).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("re-reads every loaded batch when the case list is invalidated", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { result } = renderHook(
      () =>
        useRepositoryCasesChunkedQuery({
          projectId: 42,
          where: { projectId: 42 },
          select: { id: true },
          selectKey: "list",
          chunkSize: 10,
        }),
      { wrapper: createWrapper(queryClient) }
    );
    await waitFor(() => expect(result.current.data).toHaveLength(10));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.data).toHaveLength(20));
    fetchMock.mockClear();

    await act(async () => {
      await invalidateRepositoryCasesQueries(queryClient);
    });

    expect(bodies().map((body) => body.skip)).toEqual([0, 10]);
    expect(result.current.data).toHaveLength(20);
  });

  it("stops asking for more on its own after a batch fails", async () => {
    const { result } = renderHook(
      () =>
        useRepositoryCasesChunkedQuery({
          projectId: 42,
          where: { projectId: 42 },
          select: { id: true },
          selectKey: "list",
          chunkSize: 10,
        }),
      { wrapper: createWrapper() }
    );
    await waitFor(() => expect(result.current.data).toHaveLength(10));
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 } as any);

    act(() => result.current.loadMore());

    await waitFor(() => expect(result.current.error).toBeTruthy());
    // The loaded rows stay, and nothing more is asked for until a refresh.
    expect(result.current.data).toHaveLength(10);
    expect(result.current.hasMore).toBe(false);
    const requests = fetchMock.mock.calls.length;
    act(() => result.current.loadMore());
    expect(fetchMock).toHaveBeenCalledTimes(requests);
  });

  it("surfaces a failed request", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 } as any);
    const { result } = renderHook(
      () =>
        useRepositoryCasesChunkedQuery({
          projectId: 42,
          where: { projectId: 42 },
          select: { id: true },
          selectKey: "list",
        }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.data).toBeUndefined();
  });
});
