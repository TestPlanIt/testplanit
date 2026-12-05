import {
  getAllowedPrivateHosts,
  isCloudMetadataHostname,
} from "~/lib/utils/ssrf";

/** The official base URL of each provider that has one. */
const OFFICIAL_BASE_URLS: Record<string, string[]> = {
  OPENAI: ["https://api.openai.com"],
  ANTHROPIC: ["https://api.anthropic.com"],
  GEMINI: ["https://generativelanguage.googleapis.com"],
  DEEPSEEK: ["https://api.deepseek.com"],
  AZURE_OPENAI: [],
  OLLAMA: [],
  CUSTOM_LLM: [],
};

/** A configured AI model endpoint that requests may not be sent to. */
export class LlmBaseUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmBaseUrlError";
  }
}

function isPrivateOrInternalHost(hostname: string): boolean {
  const lowerHost = hostname.toLowerCase();

  if (
    lowerHost === "localhost" ||
    lowerHost === "127.0.0.1" ||
    lowerHost === "0.0.0.0" ||
    lowerHost === "::1" ||
    lowerHost === "[::1]"
  ) {
    return true;
  }

  if (isCloudMetadataHostname(lowerHost) || lowerHost.endsWith(".internal")) {
    return true;
  }

  const privateIpPatterns = [
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
    /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/,
    /^192\.168\.\d{1,3}\.\d{1,3}$/,
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
    /^169\.254\.\d{1,3}\.\d{1,3}$/,
  ];

  return privateIpPatterns.some((pattern) => pattern.test(lowerHost));
}

/**
 * Checks the endpoint configured on an AI model integration.
 *
 * Returns the URL to use, or `undefined` when none is configured (the adapter
 * then uses the provider's official URL). A configured URL that may not be
 * used throws: a request must never go to a different address than the one
 * the administrator entered, so there is no fallback to the official URL.
 *
 * Self-hosted endpoints naturally sit on private addresses, but allowing them
 * unconditionally would let a tenant administrator of a hosted installation
 * point an integration at internal services. `ALLOWED_PRIVATE_HOSTS` names the
 * private hosts the operator trusts.
 */
export function validateLlmBaseUrl(
  provider: string,
  configuredUrl: string | undefined | null
): string | undefined {
  const url = configuredUrl?.trim();
  if (!url) return undefined;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new LlmBaseUrlError(
      `The endpoint "${url}" configured for provider ${provider} is not a valid URL.`
    );
  }

  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    throw new LlmBaseUrlError(
      `The endpoint "${url}" configured for provider ${provider} must use http or https.`
    );
  }

  const normalizedUrl = url.toLowerCase().replace(/\/$/, "");
  for (const official of OFFICIAL_BASE_URLS[provider] ?? []) {
    if (
      normalizedUrl === official ||
      normalizedUrl.startsWith(official + "/")
    ) {
      return url;
    }
  }

  if (
    isPrivateOrInternalHost(parsedUrl.hostname) &&
    !getAllowedPrivateHosts().has(parsedUrl.hostname.toLowerCase())
  ) {
    throw new LlmBaseUrlError(
      `Blocked private/internal URL "${url}" for provider ${provider}. ` +
        `To allow this, add "${parsedUrl.hostname}" to the ALLOWED_PRIVATE_HOSTS environment variable.`
    );
  }

  return url;
}
