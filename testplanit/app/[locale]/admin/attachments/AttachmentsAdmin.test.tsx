import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { useSession } from "next-auth/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const search = vi.hoisted(() => ({ params: new URLSearchParams() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => search.params,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/attachments",
  redirect: vi.fn(),
  permanentRedirect: vi.fn(),
  notFound: vi.fn(),
}));
vi.mock("~/lib/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/attachments",
}));
vi.mock("~/lib/basePath", () => ({
  apiFetch: vi.fn(async () => ({
    ok: true,
    json: async () => ({ items: [], totalCount: 0 }),
  })),
}));
vi.mock("./StorageObjects", () => ({
  StorageObjects: () => <div data-testid="storage-view" />,
}));

import { AttachmentsAdmin } from "./AttachmentsAdmin";

const renderPage = (storageAvailable: boolean) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AttachmentsAdmin storageAvailable={storageAvailable} />
    </QueryClientProvider>
  );

describe("AttachmentsAdmin", () => {
  beforeEach(() => {
    search.params = new URLSearchParams();
    vi.mocked(useSession).mockReturnValue({
      data: { user: { id: "admin", access: "ADMIN", preferences: {} } },
      status: "authenticated",
      update: vi.fn(),
    } as any);
  });

  it("offers the Attachments and Storage tabs where the instance has its own storage", () => {
    renderPage(true);

    expect(screen.getByTestId("attachments-tab")).toBeInTheDocument();
    expect(screen.getByTestId("storage-tab")).toBeInTheDocument();
    expect(screen.getByTestId("attachments-filters")).toBeInTheDocument();
  });

  it("opens the Storage view from its address", () => {
    search.params = new URLSearchParams("tab=storage");

    renderPage(true);

    expect(screen.getByTestId("storage-view")).toBeInTheDocument();
  });

  it("shows the attachments list alone, also for the Storage address, where storage is shared", () => {
    search.params = new URLSearchParams("tab=storage");

    renderPage(false);

    expect(screen.getByTestId("attachments-filters")).toBeInTheDocument();
    expect(screen.queryByTestId("storage-view")).not.toBeInTheDocument();
    expect(screen.queryByTestId("storage-tab")).not.toBeInTheDocument();
    expect(screen.queryByTestId("attachments-tab")).not.toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
  });
});
