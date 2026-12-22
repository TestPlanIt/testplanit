import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectKeyAvailability } from "./useProjectKeyAvailability";

const useFindFirst = vi.hoisted(() => vi.fn());
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({ projects: { useFindFirst } }),
}));
vi.mock("~/zenstack/schema", () => ({ schema: {} }));

type Args = Parameters<typeof useProjectKeyAvailability>[0];

const lastQuery = () => useFindFirst.mock.calls.at(-1) ?? [];

describe("useProjectKeyAvailability", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useFindFirst.mockReset();
    useFindFirst.mockReturnValue({ data: null, isFetching: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports a free key as neither taken nor pending", () => {
    const { result } = renderHook(() =>
      useProjectKeyAvailability({ key: "WEB", enabled: true })
    );

    expect(result.current).toEqual({ taken: false, pending: false });
    expect(lastQuery()).toEqual([
      { where: { key: "WEB" }, select: { id: true } },
      { enabled: true },
    ]);
  });

  it("reports a key another project uses as taken", () => {
    useFindFirst.mockReturnValue({ data: { id: 7 }, isFetching: false });

    const { result } = renderHook(() =>
      useProjectKeyAvailability({ key: "WEB", enabled: true })
    );

    expect(result.current).toEqual({ taken: true, pending: false });
  });

  it("is pending, not taken, while the lookup is fetching", () => {
    useFindFirst.mockReturnValue({ data: { id: 7 }, isFetching: true });

    const { result } = renderHook(() =>
      useProjectKeyAvailability({ key: "WEB", enabled: true })
    );

    expect(result.current).toEqual({ taken: false, pending: true });
  });

  it("is pending until the typed key has been still for 300 ms", () => {
    useFindFirst.mockReturnValue({ data: { id: 7 }, isFetching: false });
    const { result, rerender } = renderHook(
      (args: Args) => useProjectKeyAvailability(args),
      { initialProps: { key: "WEB", enabled: true } }
    );
    expect(result.current).toEqual({ taken: true, pending: false });

    rerender({ key: "WEBX", enabled: true });

    expect(result.current).toEqual({ taken: false, pending: true });
    expect(lastQuery()[0]).toMatchObject({ where: { key: "WEB" } });

    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(result.current).toEqual({ taken: false, pending: true });

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toEqual({ taken: true, pending: false });
    expect(lastQuery()[0]).toMatchObject({ where: { key: "WEBX" } });
  });

  it("leaves the edited project out of the lookup", () => {
    renderHook(() =>
      useProjectKeyAvailability({
        key: "WEB",
        enabled: true,
        excludeProjectId: 42,
        currentKey: "OLD",
      })
    );

    expect(lastQuery()).toEqual([
      { where: { key: "WEB", id: { not: 42 } }, select: { id: true } },
      { enabled: true },
    ]);
  });

  it.each<[string, Args]>([
    ["the check is off", { key: "WEB", enabled: false }],
    ["the key is blank", { key: null, enabled: true }],
    [
      "the key is the project's saved key",
      { key: "WEB", enabled: true, excludeProjectId: 42, currentKey: "WEB" },
    ],
  ])("does not check when %s", (_label, args) => {
    useFindFirst.mockReturnValue({ data: { id: 7 }, isFetching: true });

    const { result } = renderHook(() => useProjectKeyAvailability(args));

    expect(result.current).toEqual({ taken: false, pending: false });
    expect(lastQuery()[1]).toEqual({ enabled: false });
  });
});
