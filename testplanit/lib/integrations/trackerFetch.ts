import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import { Agent, buildConnector } from "undici";
import {
  getAllowedPrivateHosts,
  isCloudMetadataAddress,
  isCloudMetadataHostname,
  isPrivateOrInternalIp,
} from "~/lib/utils/ssrf";

/**
 * Requests to issue trackers, whose addresses an administrator types in.
 *
 * Every connection checks the address it is about to connect to:
 * - Cloud metadata addresses are refused everywhere, allowlisted or not.
 * - In multi-tenant mode, private and internal addresses are refused unless
 *   the hostname is listed in ALLOWED_PRIVATE_HOSTS.
 *
 * The check runs inside the connection itself, so it also covers redirects
 * and hostnames whose DNS answer is an internal address, and the socket
 * connects to the address that was checked.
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
    process.env.MULTI_TENANT_MODE === "true" &&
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
export const trackerLookup: LookupFunction = (hostname, options, callback) => {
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

let dispatcher: Agent | undefined;

/**
 * The shared connection pool for tracker requests. An IP-literal host never
 * reaches the lookup, so it is checked here before connecting.
 */
export function trackerDispatcher(): Agent {
  if (!dispatcher) {
    const connect = buildConnector({ lookup: trackerLookup });
    dispatcher = new Agent({
      connect: (options, callback) => {
        const host = bare(options.hostname);
        if (isIP(host) !== 0) {
          const refusal = trackerAddressRefusal(host, host);
          if (refusal) {
            callback(new TrackerAddressRefusedError(refusal), null);
            return;
          }
        }
        connect(options, callback);
      },
    });
  }
  return dispatcher;
}

/**
 * `fetch` for issue tracker requests. A refused address rejects with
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
