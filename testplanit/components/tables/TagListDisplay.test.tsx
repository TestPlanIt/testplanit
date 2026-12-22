import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { TagsListDisplay } from "./TagListDisplay";

// Mock the navigation Link and router
const pushMock = vi.fn();
vi.mock("~/lib/navigation", () => ({
  Link: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("next-intl", () => ({
  useLocale: () => "en-US",
  useTranslations: (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

// The list popover, opened: its trigger, then one row per tag.
vi.mock("@/components/ui/async-combobox", () => ({
  AsyncCombobox: ({
    fetchOptions,
    renderOption,
    renderTrigger,
    getOptionValue,
    onValueChange,
    placeholder,
  }: any) => {
    const [options, setOptions] = React.useState<any[]>([]);
    React.useEffect(() => {
      void fetchOptions("", 0, 50).then((page: any) =>
        setOptions(page.results)
      );
    }, [fetchOptions]);
    return (
      <div data-testid="popover">
        <div data-testid="popover-trigger">{renderTrigger({})}</div>
        <div data-testid="popover-content" data-placeholder={placeholder}>
          {options.map((option) => (
            <div
              key={getOptionValue(option)}
              data-testid={`tag-row-${getOptionValue(option)}`}
              onClick={() => onValueChange(option)}
            >
              {renderOption(option, "")}
            </div>
          ))}
        </div>
      </div>
    );
  },
}));

// Mock lucide-react icons
vi.mock("lucide-react", () => ({
  Tag: ({ className }: { className?: string }) => (
    <span data-testid="tag-icon" className={className}>
      {"Tag"}
    </span>
  ),
  TagIcon: ({ className }: { className?: string }) => (
    <span data-testid="tag-list-icon" className={className}>
      {"TagIcon"}
    </span>
  ),
}));

describe("TagsListDisplay", () => {
  const mockTags = [
    { id: 1, name: "Bug" },
    { id: 2, name: "Feature" },
    { id: 3, name: "Enhancement" },
  ];
  const projectId = 123;

  it("renders null when tags is null", () => {
    const { container } = render(
      <TagsListDisplay tags={null} projectId={projectId} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders null when tags array is empty", () => {
    const { container } = render(
      <TagsListDisplay tags={[]} projectId={projectId} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("shows the tag count and the tag icon on the trigger", () => {
    render(<TagsListDisplay tags={mockTags} projectId={projectId} />);

    const trigger = screen.getByTestId("popover-trigger");
    expect(trigger).toHaveTextContent("3");
    expect(screen.getByTestId("tag-list-icon")).toBeInTheDocument();
    expect(screen.getByRole("button")).toHaveAttribute(
      "aria-label",
      "tags.manageTags.searchPlaceholder"
    );
  });

  it("lists every tag as a row with its icon", async () => {
    render(<TagsListDisplay tags={mockTags} projectId={projectId} />);

    expect(await screen.findByText("Bug")).toBeInTheDocument();
    expect(screen.getByText("Feature")).toBeInTheDocument();
    expect(screen.getByText("Enhancement")).toBeInTheDocument();
    expect(screen.getAllByTestId("tag-icon")).toHaveLength(3);
  });

  it("links each row to the tag's page in the project", async () => {
    render(<TagsListDisplay tags={mockTags} projectId={999} />);

    const links = await screen.findAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/projects/tags/999/1",
      "/projects/tags/999/2",
      "/projects/tags/999/3",
    ]);
  });

  it("opens the tag's page when a row is chosen", async () => {
    render(<TagsListDisplay tags={mockTags} projectId={projectId} />);

    fireEvent.click(await screen.findByTestId("tag-row-2"));
    expect(pushMock).toHaveBeenCalledWith("/projects/tags/123/2");
  });

  it("handles a single tag with a long name", async () => {
    const name = "This is a very long tag name that might need truncation";
    render(<TagsListDisplay tags={[{ id: 1, name }]} projectId={projectId} />);

    expect(screen.getByTestId("popover-trigger")).toHaveTextContent("1");
    expect(await screen.findByText(name)).toBeInTheDocument();
  });
});
