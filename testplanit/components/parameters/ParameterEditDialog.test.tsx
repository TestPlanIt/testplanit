import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "~/test/test-utils";

const mocks = vi.hoisted(() => ({
  access: "USER" as string,
  canReadSensitive: false as boolean | undefined,
  areas: [] as unknown[],
}));

// The real en-US strings, so the test reads as the dialog does.
vi.mock("next-intl", async () => {
  const messages = (await import("~/messages/en-US.json")).default as Record<
    string,
    unknown
  >;
  const at = (path: string) =>
    path
      .split(".")
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        messages
      );
  return {
    useTranslations: (namespace?: string) => (key: string) =>
      String(at(namespace ? `${namespace}.${key}` : key) ?? key),
  };
});
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: "u1", access: mocks.access } } }),
}));
vi.mock("~/hooks/useProjectPermissions", () => ({
  useProjectPermissions: (_projectId: number, area: unknown) => {
    mocks.areas.push(area);
    return { permissions: { canReadSensitive: mocks.canReadSensitive } };
  },
}));
vi.mock("~/lib/basePath", () => ({ apiFetch: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("./LookupDatasetSelect", () => ({ LookupDatasetSelect: () => null }));

import { ParameterEditDialog } from "./ParameterEditDialog";

const parameter = (sensitive: boolean) =>
  ({
    id: 4,
    testCaseId: 9,
    name: "password",
    description: null,
    type: "STRING",
    defaultValue: null,
    order: 0,
    required: false,
    sensitive,
    allowedValuesJson: null,
    lookupDataSetId: null,
    isDeleted: false,
  }) as never;

const open = (sensitive: boolean) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ParameterEditDialog
        open
        onOpenChange={() => {}}
        caseId={9}
        projectId={7}
        parameter={parameter(sensitive)}
      />
    </QueryClientProvider>
  );

const sensitiveBox = () => screen.getByTestId("parameter-edit-sensitive");

describe("ParameterEditDialog: the Sensitive setting", () => {
  beforeEach(() => {
    mocks.access = "USER";
    mocks.canReadSensitive = false;
    mocks.areas.length = 0;
  });

  it("cannot be turned off by an editor who is not shown sensitive values", () => {
    open(true);

    expect(sensitiveBox()).toBeDisabled();
    expect(sensitiveBox()).toHaveAttribute(
      "title",
      "You don't have permission to reveal sensitive values."
    );
    expect(mocks.areas).toContain("TestCaseRestrictedFields");
  });

  it("can be turned off by an editor whose role reads sensitive values", () => {
    mocks.canReadSensitive = true;
    open(true);

    expect(sensitiveBox()).toBeEnabled();
    expect(sensitiveBox()).not.toHaveAttribute("title");
  });

  it("can be turned off by a system administrator", () => {
    mocks.access = "ADMIN";
    mocks.canReadSensitive = undefined;
    open(true);

    expect(sensitiveBox()).toBeEnabled();
  });

  it("can be turned on by any editor", () => {
    open(false);

    expect(sensitiveBox()).toBeEnabled();
  });
});
