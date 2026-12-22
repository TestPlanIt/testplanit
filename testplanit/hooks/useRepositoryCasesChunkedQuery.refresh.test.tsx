import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  invalidateRepositoryCasesQueries,
  useRepositoryCasesChunkedQuery,
} from "./useRepositoryCasesQuery";

/**
 * The run page refreshes its case list on every live result, on window focus
 * and after any save. These cover a reader reaching the end of the loaded rows
 * while such a refresh is running, with each answer held until released.
 */

interface Pending {
  skip: number;
  release: () => void;
}

const TOTAL = 25;
let pending: Pending[];
let asked: number[];

beforeEach(() => {
  pending = [];
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      asked.push(body.skip);
      return new Promise((resolve) => {
        pending.push({
          skip: body.skip,
          release: () =>
            resolve({
              ok: true,
              json: async () => ({
                cases: Array.from({ length: TOTAL }, (_, index) => ({
                  id: index + 1,
                })).slice(body.skip, body.skip + body.take),
                totalCount: TOTAL,
              }),
            }),
        });
      });
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const releaseNext = async (skip: number) => {
  await waitFor(() =>
    expect(pending.some((request) => request.skip === skip)).toBe(true)
  );
  const index = pending.findIndex((request) => request.skip === skip);
  const [request] = pending.splice(index, 1);
  await act(async () => request.release());
};

const setup = async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = renderHook(
    () =>
      useRepositoryCasesChunkedQuery({
        projectId: 42,
        testRunIds: [7],
        where: { isDeleted: false },
        select: { id: true },
        selectKey: "runList",
        chunkSize: 10,
      }),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    }
  );
  await releaseNext(0);
  await waitFor(() => expect(view.result.current.data).toHaveLength(10));
  return { client, ...view };
};

describe("useRepositoryCasesChunkedQuery while the list refreshes", () => {
  it("loads the next batch when it is asked for during a refresh", async () => {
    const { client, result } = await setup();

    act(() => void invalidateRepositoryCasesQueries(client));
    await waitFor(() => expect(result.current.isFetching).toBe(true));
    act(() => result.current.loadMore());

    await releaseNext(10);
    await waitFor(() => expect(result.current.data).toHaveLength(20));
  });

  it("still finishes the refresh that the next batch went ahead of", async () => {
    const { client, result } = await setup();

    act(() => void invalidateRepositoryCasesQueries(client));
    await waitFor(() => expect(asked).toEqual([0, 0]));
    act(() => result.current.loadMore());
    await releaseNext(10);

    // Both loaded batches are read again once the new one is in.
    await waitFor(() => expect(asked).toEqual([0, 0, 10, 0]));
  });

  it("keeps a batch that is on its way when a refresh arrives", async () => {
    const { client, result } = await setup();

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.isLoadingMore).toBe(true));
    act(() => {
      void invalidateRepositoryCasesQueries(client);
      void invalidateRepositoryCasesQueries(client);
    });

    await releaseNext(10);
    await waitFor(() => expect(result.current.data).toHaveLength(20));
    // The refreshes that waited become one re-read.
    await waitFor(() => expect(asked).toEqual([0, 10, 0]));
  });
});
