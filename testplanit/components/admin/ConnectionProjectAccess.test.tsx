import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations:
    (namespace?: string) => (key: string, values?: { count?: number }) =>
      `${namespace ? `${namespace}.` : ""}${key}${
        values?.count === undefined ? "" : `:${values.count}`
      }`,
}));

const {
  mockIntegration,
  mockRepository,
  mockProjects,
  mockApiFetch,
  mockInvalidate,
} = vi.hoisted(() => ({
  mockIntegration: vi.fn(),
  mockRepository: vi.fn(),
  mockProjects: vi.fn(),
  mockApiFetch: vi.fn(),
  mockInvalidate: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/zenstack/schema", () => ({ schema: {} }));
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    integration: {
      useFindUnique: (...args: unknown[]) => mockIntegration(...args),
    },
    codeRepository: {
      useFindUnique: (...args: unknown[]) => mockRepository(...args),
    },
    projects: { useFindMany: (...args: unknown[]) => mockProjects(...args) },
  }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
vi.mock("~/lib/basePath", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));
vi.mock("@/components/ProjectIcon", () => ({ ProjectIcon: () => null }));
vi.mock("@/components/ui/multi-async-combobox", () => ({
  MultiAsyncCombobox: ({ value, onValueChange }: any) => (
    <div data-testid="projects-field">
      <span data-testid="selected-projects">
        {value.map((project: { name: string }) => project.name).join(",")}
      </span>
      <button
        type="button"
        data-testid="pick-mobile-and-web"
        onClick={() =>
          onValueChange([
            { id: 3, name: "Mobile QA", iconUrl: null },
            { id: 4, name: "Web", iconUrl: null },
          ])
        }
      />
    </div>
  ),
}));

import {
  ConnectionProjectAccessField,
  splitExternalProjects,
  useConnectionProjectAccess,
  type ConnectionAccessValue,
} from "./ConnectionProjectAccess";

const PROJECTS = [
  { id: 3, name: "Mobile QA", iconUrl: null },
  { id: 4, name: "Web", iconUrl: null },
  { id: 5, name: "Backend", iconUrl: null },
];

const limited = (
  grants: ConnectionAccessValue["grants"]
): ConnectionAccessValue => ({ limitToProjects: true, grants });

beforeEach(() => {
  vi.clearAllMocks();
  mockInvalidate.mockResolvedValue(undefined);
  mockProjects.mockReturnValue({ data: PROJECTS });
  mockIntegration.mockReturnValue({ data: undefined, isLoading: false });
  mockRepository.mockReturnValue({ data: undefined, isLoading: false });
  mockApiFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ switchedOff: {} }),
  });
});

describe("splitExternalProjects", () => {
  it("reads names and patterns separated by commas", () => {
    expect(splitExternalProjects(" mobile/* , backend/server ,, ")).toEqual([
      "mobile/*",
      "backend/server",
    ]);
    expect(splitExternalProjects("")).toEqual([]);
  });
});

describe("ConnectionProjectAccessField", () => {
  const renderField = (
    props: Partial<Parameters<typeof ConnectionProjectAccessField>[0]> = {}
  ) => {
    const onChange = vi.fn();
    render(
      <ConnectionProjectAccessField
        kind="integration"
        value={{ limitToProjects: false, grants: [] }}
        onChange={onChange}
        impact={null}
        {...props}
      />
    );
    return { onChange };
  };

  it("shows only the switch while the connection is open to every project", () => {
    const { onChange } = renderField();

    expect(screen.queryByTestId("connection-projects")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("connection-limit-to-projects"));
    expect(onChange).toHaveBeenCalledWith({
      limitToProjects: true,
      grants: [],
    });
  });

  it("says that no project can use a limited connection with nobody selected", () => {
    renderField({ value: limited([]) });

    expect(screen.getByTestId("connection-no-projects")).toHaveTextContent(
      "admin.connectionAccess.noProjects"
    );
    expect(
      screen.queryByTestId("connection-external-projects")
    ).not.toBeInTheDocument();
  });

  it("keeps a project's external projects when the selection changes", () => {
    const { onChange } = renderField({
      value: limited([{ projectId: 3, externalProjects: "mobile/*" }]),
    });

    expect(screen.getByTestId("selected-projects")).toHaveTextContent(
      "Mobile QA"
    );
    fireEvent.click(screen.getByTestId("pick-mobile-and-web"));

    expect(onChange).toHaveBeenCalledWith(
      limited([
        { projectId: 3, externalProjects: "mobile/*" },
        { projectId: 4, externalProjects: "" },
      ])
    );
  });

  it("takes the external projects of one project without touching the others", () => {
    const { onChange } = renderField({
      value: limited([
        { projectId: 3, externalProjects: "" },
        { projectId: 4, externalProjects: "web/*" },
      ]),
    });

    fireEvent.change(screen.getByTestId("connection-external-projects-3"), {
      target: { value: "mobile/*, mobile-sdk" },
    });

    expect(onChange).toHaveBeenCalledWith(
      limited([
        { projectId: 3, externalProjects: "mobile/*, mobile-sdk" },
        { projectId: 4, externalProjects: "web/*" },
      ])
    );
  });

  it("asks only for the projects of an integration that has no external projects", () => {
    renderField({
      externalProjects: false,
      value: limited([{ projectId: 3, externalProjects: "" }]),
    });

    expect(screen.getByTestId("projects-field")).toBeInTheDocument();
    expect(
      screen.queryByTestId("connection-external-projects")
    ).not.toBeInTheDocument();
  });

  it("asks a code repository only for its projects", () => {
    renderField({
      kind: "codeRepository",
      value: limited([{ projectId: 3, externalProjects: "" }]),
    });

    expect(screen.getByTestId("projects-field")).toBeInTheDocument();
    expect(
      screen.queryByTestId("connection-external-projects")
    ).not.toBeInTheDocument();
  });

  it("names the projects that would lose an integration and the external projects switched off", () => {
    renderField({
      value: limited([]),
      impact: {
        projectLinks: [
          { projectId: 5, projectName: "Backend" },
          { projectId: 4, projectName: "Web" },
        ],
        externalProjectLinks: [
          {
            projectId: 3,
            projectName: "Mobile QA",
            externalProjectName: "backend/server",
          },
        ],
        executionTargets: [],
      },
    });

    const projects = screen.getByTestId(
      "connection-access-impact-projectLinks"
    );
    expect(projects).toHaveTextContent(
      "admin.connectionAccess.impact.projectLinks:2"
    );
    expect(projects).toHaveTextContent("Backend");
    expect(projects).toHaveTextContent("Web");
    const external = screen.getByTestId(
      "connection-access-impact-externalProjectLinks"
    );
    expect(external).toHaveTextContent(
      "admin.connectionAccess.impact.externalProjectLinks:1"
    );
    expect(external).toHaveTextContent("backend/server");
    expect(external).toHaveTextContent("Mobile QA");
    // A kind with nothing in it is left out.
    expect(
      screen.queryByTestId("connection-access-impact-executionTargets")
    ).not.toBeInTheDocument();
  });

  it("names a repository's configurations and execution targets that would stop", () => {
    renderField({
      kind: "codeRepository",
      value: limited([]),
      impact: {
        projectConfigs: [
          { projectId: 3, projectName: "Mobile QA", purpose: "IMPACT" },
          { projectId: 3, projectName: "Mobile QA", purpose: "QUICKSCRIPT" },
        ],
        executionTargets: [
          { projectId: 4, projectName: "Web", name: "Nightly pipeline" },
        ],
      },
    });

    const configs = screen.getByTestId(
      "connection-access-impact-projectConfigs"
    );
    expect(configs).toHaveTextContent(
      "admin.connectionAccess.impact.projectConfigs:2"
    );
    expect(configs).toHaveTextContent("common.pageTitles.impact");
    expect(configs).toHaveTextContent("common.pageTitles.quickscript");
    const targets = screen.getByTestId(
      "connection-access-impact-executionTargets"
    );
    expect(targets).toHaveTextContent("Nightly pipeline");
    expect(targets).toHaveTextContent("Web");
  });

  it("shows no notice without anything to switch off", () => {
    renderField({ value: limited([]), impact: { projectLinks: [] } });

    expect(
      screen.queryByTestId("connection-access-impact")
    ).not.toBeInTheDocument();
  });
});

describe("useConnectionProjectAccess", () => {
  const stored = {
    data: {
      limitToProjects: true,
      grants: [{ projectId: 3, externalProjects: ["mobile/*", "sdk"] }],
    },
    isLoading: false,
  };

  it("starts from the stored list of an existing integration", async () => {
    mockIntegration.mockReturnValue(stored);

    const { result } = renderHook(() =>
      useConnectionProjectAccess("integration", 9, true)
    );

    await waitFor(() =>
      expect(result.current.value).toEqual(
        limited([{ projectId: 3, externalProjects: "mobile/*, sdk" }])
      )
    );
    // Only the integration is read, not a repository of the same id.
    expect(mockIntegration.mock.calls[0][1]).toEqual({ enabled: true });
    expect(mockRepository.mock.calls[0][1]).toEqual({ enabled: false });
  });

  it("sends nothing when the list was not changed", async () => {
    mockIntegration.mockReturnValue(stored);
    const { result } = renderHook(() =>
      useConnectionProjectAccess("integration", 9, true)
    );
    await waitFor(() =>
      expect(result.current.value.limitToProjects).toBe(true)
    );

    await expect(result.current.save(9)).resolves.toBe(true);

    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it("previews a changed list, then saves it and refreshes what it can change", async () => {
    mockIntegration.mockReturnValue(stored);
    mockApiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        switchedOff: {
          projectLinks: [{ projectId: 3, projectName: "Mobile QA" }],
        },
      }),
    });
    const { result } = renderHook(() =>
      useConnectionProjectAccess("integration", 9, true)
    );
    await waitFor(() =>
      expect(result.current.value.limitToProjects).toBe(true)
    );

    act(() => result.current.setValue(limited([])));

    await waitFor(() =>
      expect(result.current.impact).toEqual({
        projectLinks: [{ projectId: 3, projectName: "Mobile QA" }],
      })
    );
    expect(mockApiFetch.mock.calls[0][0]).toBe(
      "/api/admin/integrations/9/grants?preview=1"
    );
    expect(JSON.parse(mockApiFetch.mock.calls[0][1].body)).toEqual({
      limitToProjects: true,
      grants: [],
    });

    await expect(result.current.save(9)).resolves.toBe(true);

    const [url, init] = mockApiFetch.mock.calls.at(-1)!;
    expect(url).toBe("/api/admin/integrations/9/grants");
    expect(init.method).toBe("PUT");
    const { predicate } = mockInvalidate.mock.calls[0][0];
    expect(predicate({ queryKey: ["zenstack", "ProjectIntegration"] })).toBe(
      true
    );
    expect(predicate({ queryKey: ["zenstack", "Tags"] })).toBe(false);
  });

  it("saves a new code repository's list under the id it was given, as project ids", async () => {
    const { result } = renderHook(() =>
      useConnectionProjectAccess("codeRepository", undefined, true)
    );
    act(() =>
      result.current.setValue(
        limited([
          { projectId: 3, externalProjects: "" },
          { projectId: 4, externalProjects: "" },
        ])
      )
    );

    await expect(result.current.save(21)).resolves.toBe(true);

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockApiFetch.mock.calls[0];
    expect(url).toBe("/api/admin/code-repositories/21/grants");
    expect(JSON.parse(init.body)).toEqual({
      limitToProjects: true,
      projectIds: [3, 4],
    });
  });

  it("sends nothing for a new connection left open to every project", async () => {
    const { result } = renderHook(() =>
      useConnectionProjectAccess("integration", null, true)
    );

    await expect(result.current.save(21)).resolves.toBe(true);

    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it("reports a save the server refused", async () => {
    const { result } = renderHook(() =>
      useConnectionProjectAccess("codeRepository", null, true)
    );
    act(() => result.current.setValue(limited([])));
    mockApiFetch.mockResolvedValue({ ok: false, json: async () => ({}) });

    await expect(result.current.save(21)).resolves.toBe(false);
  });
});
