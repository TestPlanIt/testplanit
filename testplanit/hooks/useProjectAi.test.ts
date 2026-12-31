import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useProjectAi } from "./useProjectAi";

const projectFindFirst = vi.hoisted(() => vi.fn());
const systemDefaultFindFirst = vi.hoisted(() => vi.fn());
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    projects: { useFindFirst: projectFindFirst },
    llmProviderConfig: { useFindFirst: systemDefaultFindFirst },
  }),
}));
vi.mock("~/zenstack/schema", () => ({ schema: {} }));

const OWN = { id: 4, name: "Project Claude", provider: "ANTHROPIC" };
const SYSTEM = { id: 9, name: "Org Default", provider: "OPENAI" };

const project = (overrides: Record<string, unknown> = {}) => ({
  data: {
    aiEnabled: true,
    aiUseSystemDefault: false,
    projectLlmIntegrations: [],
    ...overrides,
  },
  isLoading: false,
});

const systemDefaultQueryOptions = () =>
  systemDefaultFindFirst.mock.calls.at(-1)?.[1];

describe("useProjectAi", () => {
  beforeEach(() => {
    projectFindFirst.mockReset();
    systemDefaultFindFirst.mockReset();
    systemDefaultFindFirst.mockReturnValue({
      data: { llmIntegration: SYSTEM },
      isLoading: false,
    });
  });

  it("offers the project's own model", () => {
    projectFindFirst.mockReturnValue(
      project({ projectLlmIntegrations: [{ llmIntegration: OWN }] })
    );

    const { result } = renderHook(() => useProjectAi(12));

    expect(result.current).toEqual({
      isLoading: false,
      enabled: true,
      model: OWN,
    });
    expect(systemDefaultQueryOptions()).toEqual({ enabled: false });
  });

  it("asks only for an own model whose connection is active and not deleted", () => {
    projectFindFirst.mockReturnValue(
      project({ projectLlmIntegrations: [{ llmIntegration: OWN }] })
    );

    renderHook(() => useProjectAi(12));

    expect(
      projectFindFirst.mock.calls[0][0].select.projectLlmIntegrations.where
    ).toEqual({
      isActive: true,
      llmIntegration: { isDeleted: false, status: "ACTIVE" },
    });
  });

  it("offers nothing when the project's AI switch is off", () => {
    projectFindFirst.mockReturnValue(
      project({
        aiEnabled: false,
        aiUseSystemDefault: true,
        projectLlmIntegrations: [{ llmIntegration: OWN }],
      })
    );

    const { result } = renderHook(() => useProjectAi(12));

    expect(result.current).toEqual({
      isLoading: false,
      enabled: false,
      model: null,
    });
    expect(systemDefaultQueryOptions()).toEqual({ enabled: false });
  });

  it("does not offer the system default to a project that never chose it", () => {
    projectFindFirst.mockReturnValue(project());

    const { result } = renderHook(() => useProjectAi(12));

    expect(result.current.model).toBeNull();
    expect(result.current.enabled).toBe(true);
    expect(systemDefaultQueryOptions()).toEqual({ enabled: false });
  });

  it("offers the system default to a project that uses it", () => {
    projectFindFirst.mockReturnValue(project({ aiUseSystemDefault: true }));

    const { result } = renderHook(() => useProjectAi(12));

    expect(result.current.model).toEqual(SYSTEM);
    expect(systemDefaultQueryOptions()).toEqual({ enabled: true });
  });

  it("offers nothing when the project uses a system default that is not set", () => {
    projectFindFirst.mockReturnValue(project({ aiUseSystemDefault: true }));
    systemDefaultFindFirst.mockReturnValue({ data: null, isLoading: false });

    const { result } = renderHook(() => useProjectAi(12));

    expect(result.current.model).toBeNull();
  });

  it("stays loading until the system default is known", () => {
    projectFindFirst.mockReturnValue(project({ aiUseSystemDefault: true }));
    systemDefaultFindFirst.mockReturnValue({
      data: undefined,
      isLoading: true,
    });

    const { result } = renderHook(() => useProjectAi(12));

    expect(result.current.isLoading).toBe(true);
    expect(result.current.model).toBeNull();
  });

  it("runs no query without a project", () => {
    projectFindFirst.mockReturnValue({ data: undefined, isLoading: false });

    const { result } = renderHook(() => useProjectAi(undefined));

    expect(result.current).toEqual({
      isLoading: false,
      enabled: true,
      model: null,
    });
    expect(projectFindFirst.mock.calls.at(-1)?.[1]).toEqual({
      enabled: false,
    });
  });
});
