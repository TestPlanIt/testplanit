import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSelectedCaseFolders } from "./useSelectedCaseFolders";

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    {children}
  </QueryClientProvider>
);

const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const asked: number[] = JSON.parse(String(init.body)).where.id.in;
    return {
      ok: true,
      json: async () => ({
        cases: asked.map((id) => ({ id, folderId: id % 2 ? 7 : 8 })),
      }),
    } as any;
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useSelectedCaseFolders", () => {
  it("asks nothing while disabled or for an empty selection", () => {
    const disabled = renderHook(
      () => useSelectedCaseFolders(42, ids(5), false),
      { wrapper }
    );
    const empty = renderHook(() => useSelectedCaseFolders(42, [], true), {
      wrapper,
    });

    expect(disabled.result.current).toEqual([]);
    expect(empty.result.current).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts the ids in groups and merges the answers", async () => {
    const caseIds = ids(2300);

    const { result } = renderHook(
      () => useSelectedCaseFolders(42, caseIds, true),
      { wrapper }
    );

    await waitFor(() => expect(result.current).toHaveLength(2300));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe("/api/projects/42/cases/query");
      expect(init.method).toBe("POST");
      const body = JSON.parse(init.body);
      expect(body.where.id.in.length).toBeLessThanOrEqual(1000);
      expect(body.select).toEqual({ id: true, folderId: true });
    }
    expect(result.current[0]).toEqual({ id: 1, folderId: 7 });
  });

  it("asks again when the selection changes", async () => {
    const { result, rerender } = renderHook(
      ({ caseIds }) => useSelectedCaseFolders(42, caseIds, true),
      { wrapper, initialProps: { caseIds: [1, 2] } }
    );
    await waitFor(() => expect(result.current).toHaveLength(2));

    rerender({ caseIds: [1, 3, 5] });

    await waitFor(() =>
      expect(result.current.map((row) => row.id)).toEqual([1, 3, 5])
    );
  });
});
