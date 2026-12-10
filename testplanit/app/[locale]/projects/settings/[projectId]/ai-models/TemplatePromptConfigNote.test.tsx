import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindMany = vi.fn();
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    templates: { useFindMany: (...args: unknown[]) => mockFindMany(...args) },
  }),
}));
vi.mock("~/zenstack/schema", () => ({ schema: {} }));
vi.mock("next-intl", () => ({
  useTranslations:
    (ns?: string) => (key: string, values?: Record<string, unknown>) =>
      `${ns}.${key}${values ? ` ${JSON.stringify(values)}` : ""}`,
}));

import { TemplatePromptConfigNote } from "./TemplatePromptConfigNote";

describe("TemplatePromptConfigNote", () => {
  beforeEach(() => {
    mockFindMany.mockReset();
  });

  it("asks for the project's templates whose own configuration can be used", () => {
    mockFindMany.mockReturnValue({ data: [] });

    render(<TemplatePromptConfigNote projectId={7} />);

    expect(mockFindMany).toHaveBeenCalledWith({
      where: {
        isDeleted: false,
        projects: { some: { projectId: 7 } },
        promptConfig: { is: { isActive: true, isDeleted: false } },
      },
      select: { id: true, templateName: true },
      orderBy: { templateName: "asc" },
    });
  });

  it("names the templates that have their own configuration", () => {
    mockFindMany.mockReturnValue({
      data: [
        { id: 1, templateName: "API" },
        { id: 2, templateName: "Exploratory" },
      ],
    });

    render(<TemplatePromptConfigNote projectId={7} />);

    expect(screen.getByTestId("template-prompt-config-note")).toHaveTextContent(
      'projects.settings.aiModels.templateConfigNote {"count":2,"names":"API, Exploratory"}'
    );
  });

  it.each([[[]], [undefined]])("shows nothing when none has (%j)", (data) => {
    mockFindMany.mockReturnValue({ data });

    render(<TemplatePromptConfigNote projectId={7} />);

    expect(screen.queryByTestId("template-prompt-config-note")).toBeNull();
  });
});
