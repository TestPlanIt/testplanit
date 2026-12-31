import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import {
  Agent,
  buildConnector,
  type Dispatcher,
  EnvHttpProxyAgent,
} from "undici";
import { isTenantDeployment } from "~/lib/tenantDeployment";
import {
  getAllowedPrivateHosts,
  isCloudMetadataAddress,
  isCloudMetadataHostname,
  isPrivateOrInternalIp,
} from "~/lib/utils/ssrf";

/**
 * Requests to issue trackers and outbound webhooks, whose addresses an
 * administrator types in.
 *
 * Every connection checks the address it is about to connect to:
 * - Cloud metadata addresses are refused everywhere, allowlisted or not.
 * - In a multi-tenant deployment (the shared worker, and a web instance that
 *   names its tenant), private and internal addresses are refused unless the
 *   hostname is listed in ALLOWED_PRIVATE_HOSTS.
 *
 * The check runs inside the connection itself, so it also covers redirects
 * and hostnames whose DNS answer is an internal address, and the socket
 * connects to the address that was checked.
 *
 * When Node sends plain `fetch` through the HTTP_PROXY / HTTPS_PROXY proxy
 * (NODE_USE_ENV_PROXY=1 or --use-env-proxy), tracker requests go through it
 * too, and NO_PROXY hosts connect directly with the check above. The proxy
 * resolves the names it is given, so each request's host is checked before
 * it is handed over: IP addresses and the names this server can resolve are
 * checked as above, and a name only the proxy can resolve is left to it.
 */

export class TrackerAddressRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrackerAddressRefusedError";
  }
}

function bare(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

/**
 * Why a connection to `address`, resolved from `hostname`, is refused, or
 * null when it is allowed.
 */
export function trackerAddressRefusal(
  hostname: string,
  address: string
): string | null {
  const host = bare(hostname);
  const target =
    host === bare(address) ? `"${host}" is` : `"${host}" resolves to`;

  if (isCloudMetadataHostname(host) || isCloudMetadataAddress(address)) {
    return `Request blocked: ${target} a cloud metadata address`;
  }

  if (
    isTenantDeployment() &&
    isPrivateOrInternalIp(address) &&
    !getAllowedPrivateHosts().has(host)
  ) {
    return (
      `Request blocked: ${target} a private or internal address. ` +
      `To allow it, add "${host}" to the ALLOWED_PRIVATE_HOSTS environment variable.`
    );
  }

  return null;
}

/**
 * A `dns.lookup` replacement for the socket: resolves every address for the
 * hostname and refuses the connection if any of them is refused.
 */
const trackerLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(
    hostname,
    { ...options, all: true },
    (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => {
      if (err) {
        callback(err, []);
        return;
      }
      for (const { address } of addresses) {
        const refusal = trackerAddressRefusal(hostname, address);
        if (refusal) {
          callback(new TrackerAddressRefusedError(refusal), []);
          return;
        }
      }
      if (options?.all) {
        callback(null, addresses);
        return;
      }
      callback(null, addresses[0].address, addresses[0].family);
    }
  );
};

/**
 * Opens a socket to a checked address. An IP-literal host never reaches the
 * lookup, so it is checked here.
 */
function guardedConnector(): buildConnector.connector {
  const connect = buildConnector({ lookup: trackerLookup });
  return (options, callback) => {
    const host = bare(options.hostname);
    if (isIP(host) !== 0) {
      const refusal = trackerAddressRefusal(host, host);
      if (refusal) {
        callback(new TrackerAddressRefusedError(refusal), null);
        return;
      }
    }
    connect(options, callback);
  };
}

function checkBeforeProxy(
  hostname: string,
  callback: (err: TrackerAddressRefusedError | null) => void
): void {
  const host = bare(hostname);
  if (isIP(host) !== 0 || isCloudMetadataHostname(host)) {
    const refusal = trackerAddressRefusal(host, host);
    callback(refusal ? new TrackerAddressRefusedError(refusal) : null);
    return;
  }
  trackerLookup(host, { all: true }, (err) => {
    callback(err instanceof TrackerAddressRefusedError ? err : null);
  });
}

const checkedBeforeProxy: Dispatcher.DispatcherComposeInterceptor =
  (dispatch) => (options, handler) => {
    checkBeforeProxy(new URL(String(options.origin)).hostname, (err) => {
      if (err) {
        handler.onResponseError?.(null as never, err);
        return;
      }
      dispatch(options, handler);
    });
    return true;
  };

function nodeUsesEnvProxy(): boolean {
  return (
    process.env.NODE_USE_ENV_PROXY === "1" ||
    process.execArgv.includes("--use-env-proxy") ||
    (process.env.NODE_OPTIONS ?? "").split(/\s+/).includes("--use-env-proxy")
  );
}

let direct: Dispatcher | undefined;
let proxied: Dispatcher | undefined;

/** The shared connection pool for tracker requests. */
function trackerDispatcher(): Dispatcher {
  if (nodeUsesEnvProxy()) {
    proxied ??= new EnvHttpProxyAgent({ connect: guardedConnector() }).compose(
      checkedBeforeProxy
    );
    return proxied;
  }
  direct ??= new Agent({ connect: guardedConnector() });
  return direct;
}

/**
 * `fetch` for issue tracker and outbound webhook requests. A refused address
 * rejects with
 * {@link TrackerAddressRefusedError} rather than fetch's generic
 * "fetch failed".
 */
export async function trackerFetch(
  input: string | URL,
  init: RequestInit = {}
): Promise<Response> {
  const { protocol } = new URL(input);
  if (protocol !== "http:" && protocol !== "https:") {
    throw new TrackerAddressRefusedError(
      `Request blocked: only http and https URLs are allowed, not ${protocol}`
    );
  }

  const guarded: RequestInit & { dispatcher?: unknown } = {
    ...init,
    dispatcher: trackerDispatcher(),
  };
  try {
    return await fetch(input, guarded);
  } catch (err) {
    const cause = err instanceof Error ? err.cause : undefined;
    if (cause instanceof TrackerAddressRefusedError) throw cause;
    throw err;
  }
}
