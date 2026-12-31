// @vitest-environment node
import type { LookupAddress } from "node:dns";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  TrackerAddressRefusedError,
  trackerAddressRefusal,
  trackerFetch,
} from "./trackerFetch";

const { fakeAnswers, unresolvable } = vi.hoisted(() => ({
  fakeAnswers: new Map<string, LookupAddress[]>(),
  unresolvable: new Set<string>(),
}));

// Hostnames listed in fakeAnswers resolve to those addresses, hostnames in
// unresolvable fail as unknown, and every other hostname goes to the real
// resolver.
vi.mock("node:dns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns")>();
  const lookup = (
    hostname: string,
    options: object,
    callback: (...args: unknown[]) => void
  ) => {
    const fake = fakeAnswers.get(hostname);
    if (fake) {
      process.nextTick(() => callback(null, fake));
      return;
    }
    if (unresolvable.has(hostname)) {
      const err = Object.assign(
        new Error(`getaddrinfo ENOTFOUND ${hostname}`),
        {
          code: "ENOTFOUND",
        }
      );
      process.nextTick(() => callback(err, []));
      return;
    }
    (actual.lookup as (...args: unknown[]) => void)(
      hostname,
      options,
      callback
    );
  };
  return { ...actual, lookup, default: { ...actual, lookup } };
});

afterEach(() => {
  vi.unstubAllEnvs();
  fakeAnswers.clear();
  unresolvable.clear();
});

describe("trackerAddressRefusal", () => {
  it("allows private addresses on a single-tenant instance", () => {
    for (const address of ["192.168.1.20", "10.0.0.5", "127.0.0.1"]) {
      expect(trackerAddressRefusal("tracker.lan", address)).toBeNull();
    }
  });

  it("refuses cloud metadata addresses on a single-tenant instance", () => {
    for (const address of [
      "169.254.169.254",
      "169.254.170.2",
      "::ffff:169.254.169.254",
      "[fd00:ec2::254]",
      "100.100.100.200",
    ]) {
      expect(trackerAddressRefusal(address, address)).toMatch(
        /is a cloud metadata address$/
      );
    }
    expect(
      trackerAddressRefusal("metadata.google.internal", "8.8.8.8")
    ).not.toBeNull();
  });

  it("names the host when its DNS answer is the refused address", () => {
    expect(trackerAddressRefusal("jira.example.com", "169.254.169.254")).toBe(
      'Request blocked: "jira.example.com" resolves to a cloud metadata address'
    );
  });

  describe("in multi-tenant mode", () => {
    it("refuses private and internal addresses and says how to allow one", () => {
      vi.stubEnv("MULTI_TENANT_MODE", "true");

      expect(trackerAddressRefusal("jira.corp", "10.0.0.5")).toBe(
        'Request blocked: "jira.corp" resolves to a private or internal address. ' +
          'To allow it, add "jira.corp" to the ALLOWED_PRIVATE_HOSTS environment variable.'
      );
      for (const address of ["127.0.0.1", "192.168.1.20", "::1", "::"]) {
        expect(trackerAddressRefusal(address, address)).not.toBeNull();
      }
    });

    it("allows a private host listed in ALLOWED_PRIVATE_HOSTS", () => {
      vi.stubEnv("MULTI_TENANT_MODE", "true");
      vi.stubEnv("ALLOWED_PRIVATE_HOSTS", "jira.corp, 10.0.0.9");

      expect(trackerAddressRefusal("jira.corp", "10.0.0.5")).toBeNull();
      expect(trackerAddressRefusal("10.0.0.9", "10.0.0.9")).toBeNull();
    });

    it("refuses a cloud metadata address even when it is listed", () => {
      vi.stubEnv("MULTI_TENANT_MODE", "true");
      vi.stubEnv("ALLOWED_PRIVATE_HOSTS", "169.254.169.254");

      expect(
        trackerAddressRefusal("169.254.169.254", "169.254.169.254")
      ).not.toBeNull();
    });

    it("allows public addresses", () => {
      vi.stubEnv("MULTI_TENANT_MODE", "true");

      expect(trackerAddressRefusal("example.com", "93.184.215.14")).toBeNull();
    });
  });

  describe("on a web instance that only names its tenant", () => {
    it("refuses private and internal addresses, as the shared worker does", () => {
      vi.stubEnv("MULTI_TENANT_MODE", "");
      vi.stubEnv("INSTANCE_TENANT_ID", "tenant-a");

      expect(trackerAddressRefusal("jira.corp", "10.0.0.5")).toBe(
        'Request blocked: "jira.corp" resolves to a private or internal address. ' +
          'To allow it, add "jira.corp" to the ALLOWED_PRIVATE_HOSTS environment variable.'
      );
      expect(trackerAddressRefusal("example.com", "93.184.215.14")).toBeNull();
    });

    it("allows a private host listed in ALLOWED_PRIVATE_HOSTS", () => {
      vi.stubEnv("MULTI_TENANT_MODE", "");
      vi.stubEnv("INSTANCE_TENANT_ID", "tenant-a");
      vi.stubEnv("ALLOWED_PRIVATE_HOSTS", "jira.corp");

      expect(trackerAddressRefusal("jira.corp", "10.0.0.5")).toBeNull();
    });
  });

  it("leaves private addresses to an install that names no tenant and runs its own worker", () => {
    vi.stubEnv("MULTI_TENANT_MODE", "");
    vi.stubEnv("INSTANCE_TENANT_ID", "");

    expect(trackerAddressRefusal("jira.corp", "10.0.0.5")).toBeNull();
    expect(trackerAddressRefusal("127.0.0.1", "127.0.0.1")).toBeNull();
  });
});

/**
 * Real connections through Node's fetch: the check lives in the socket's
 * lookup and connect, which a mocked fetch never reaches.
 */
describe("trackerFetch", () => {
  let server: http.Server;
  let port: number;
  const pathsServed: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      pathsServed.push(req.url ?? "");
      // No pooled socket may carry one test's address check into the next.
      res.setHeader("connection", "close");
      if (req.url === "/to-metadata") {
        res.writeHead(302, {
          location: "http://169.254.169.254/latest/meta-data/",
        });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("tracker");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    port = (server.address() as AddressInfo).port;
  });

  afterEach(() => {
    pathsServed.length = 0;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  async function refusal(url: string): Promise<unknown> {
    return trackerFetch(url).then(
      () => undefined,
      (err: unknown) => err
    );
  }

  it("reaches a tracker on a private address on a single-tenant instance", async () => {
    const response = await trackerFetch(`http://127.0.0.1:${port}/rest/api`);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("tracker");
  });

  it("refuses a private address in multi-tenant mode without connecting", async () => {
    vi.stubEnv("MULTI_TENANT_MODE", "true");

    const err = await refusal(`http://127.0.0.1:${port}/rest/api`);

    expect(err).toBeInstanceOf(TrackerAddressRefusedError);
    expect((err as Error).message).toMatch(
      /"127\.0\.0\.1" is a private or internal address/
    );
    expect(pathsServed).toEqual([]);
  });

  it("refuses a hostname that resolves to a private address in multi-tenant mode", async () => {
    vi.stubEnv("MULTI_TENANT_MODE", "true");
    fakeAnswers.set("tracker.lan", [{ address: "127.0.0.1", family: 4 }]);

    const err = await refusal(`http://tracker.lan:${port}/rest/api`);

    expect((err as Error).message).toMatch(
      /"tracker\.lan" resolves to a private or internal address/
    );
    expect(pathsServed).toEqual([]);
  });

  it("refuses when any of a hostname's addresses is refused", async () => {
    vi.stubEnv("MULTI_TENANT_MODE", "true");
    fakeAnswers.set("split.test", [
      { address: "93.184.215.14", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ]);

    const err = await refusal(`http://split.test:${port}/`);

    expect(err).toBeInstanceOf(TrackerAddressRefusedError);
  });

  it("reaches a listed private host in multi-tenant mode", async () => {
    vi.stubEnv("MULTI_TENANT_MODE", "true");
    vi.stubEnv("ALLOWED_PRIVATE_HOSTS", "tracker.lan");
    fakeAnswers.set("tracker.lan", [{ address: "127.0.0.1", family: 4 }]);

    const response = await trackerFetch(`http://tracker.lan:${port}/rest/api`);

    expect(response.status).toBe(200);
  });

  it("refuses a hostname that resolves to a cloud metadata address", async () => {
    fakeAnswers.set("imds.example.test", [
      { address: "169.254.169.254", family: 4 },
    ]);

    const err = await refusal(`http://imds.example.test:${port}/`);

    expect((err as Error).message).toBe(
      'Request blocked: "imds.example.test" resolves to a cloud metadata address'
    );
  });

  it("refuses a redirect to a cloud metadata address", async () => {
    const err = await refusal(`http://127.0.0.1:${port}/to-metadata`);

    expect(err).toBeInstanceOf(TrackerAddressRefusedError);
    expect((err as Error).message).toMatch(
      /"169\.254\.169\.254" is a cloud metadata address/
    );
    expect(pathsServed).toEqual(["/to-metadata"]);
  });

  it("refuses URLs that are not http or https", async () => {
    const err = await refusal("file:///etc/passwd");

    expect(err).toBeInstanceOf(TrackerAddressRefusedError);
  });

  describe("when Node uses the proxy from HTTP_PROXY", () => {
    let proxy: http.Server;
    let proxyUrl: string;
    const tunnels: string[] = [];

    beforeAll(async () => {
      // Tunnels every CONNECT to the test server, as if the proxy had
      // resolved the name.
      proxy = http.createServer((_req, res) => {
        res.writeHead(405);
        res.end();
      });
      proxy.on(
        "connect",
        (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
          tunnels.push(req.url ?? "");
          const upstream = net.connect(port, "127.0.0.1", () => {
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            upstream.write(head);
            upstream.pipe(client);
            client.pipe(upstream);
          });
          upstream.on("error", () => client.destroy());
          client.on("error", () => upstream.destroy());
        }
      );
      await new Promise<void>((resolve) =>
        proxy.listen(0, "127.0.0.1", resolve)
      );
      proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    });

    beforeEach(() => {
      vi.stubEnv("NODE_USE_ENV_PROXY", "1");
      // Lower case wins over upper case, so a developer's own proxy
      // settings cannot leak in.
      vi.stubEnv("http_proxy", proxyUrl);
      vi.stubEnv("https_proxy", proxyUrl);
      vi.stubEnv("no_proxy", "");
    });

    afterEach(() => {
      tunnels.length = 0;
    });

    afterAll(async () => {
      proxy.closeAllConnections();
      await new Promise((resolve) => proxy.close(resolve));
    });

    it("sends tracker requests through the proxy", async () => {
      unresolvable.add("jira.proxied.test");

      const response = await trackerFetch(
        `http://jira.proxied.test:${port}/rest/api`
      );

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("tracker");
      expect(tunnels).toEqual([`jira.proxied.test:${port}`]);
    });

    it("connects directly to a host listed in NO_PROXY", async () => {
      vi.stubEnv("no_proxy", "127.0.0.1");

      const response = await trackerFetch(`http://127.0.0.1:${port}/rest/api`);

      expect(response.status).toBe(200);
      expect(tunnels).toEqual([]);
    });

    it("refuses cloud metadata addresses without asking the proxy", async () => {
      fakeAnswers.set("imds.example.test", [
        { address: "169.254.169.254", family: 4 },
      ]);

      for (const url of [
        "http://169.254.169.254/latest/meta-data/",
        "http://metadata.google.internal/computeMetadata/v1/",
        `http://imds.example.test:${port}/`,
      ]) {
        expect(await refusal(url)).toBeInstanceOf(TrackerAddressRefusedError);
      }
      expect(tunnels).toEqual([]);
    });

    it("refuses a hostname that resolves to a private address in multi-tenant mode", async () => {
      vi.stubEnv("MULTI_TENANT_MODE", "true");
      fakeAnswers.set("tracker.lan", [{ address: "10.0.0.5", family: 4 }]);

      const err = await refusal(`http://tracker.lan:${port}/rest/api`);

      expect((err as Error).message).toMatch(
        /"tracker\.lan" resolves to a private or internal address/
      );
      expect(tunnels).toEqual([]);
    });

    it("refuses a redirect to a cloud metadata address", async () => {
      unresolvable.add("jira.proxied.test");

      const err = await refusal(`http://jira.proxied.test:${port}/to-metadata`);

      expect(err).toBeInstanceOf(TrackerAddressRefusedError);
      expect(tunnels).toEqual([`jira.proxied.test:${port}`]);
      expect(pathsServed).toEqual(["/to-metadata"]);
    });
  });
});
