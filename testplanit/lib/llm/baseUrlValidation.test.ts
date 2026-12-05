import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LlmBaseUrlError, validateLlmBaseUrl } from "./baseUrlValidation";

describe("validateLlmBaseUrl", () => {
  const original = process.env.ALLOWED_PRIVATE_HOSTS;

  beforeEach(() => {
    delete process.env.ALLOWED_PRIVATE_HOSTS;
  });
  afterEach(() => {
    if (original === undefined) delete process.env.ALLOWED_PRIVATE_HOSTS;
    else process.env.ALLOWED_PRIVATE_HOSTS = original;
  });

  it("returns undefined when no endpoint is configured", () => {
    expect(validateLlmBaseUrl("OPENAI", undefined)).toBeUndefined();
    expect(validateLlmBaseUrl("OPENAI", null)).toBeUndefined();
    expect(validateLlmBaseUrl("OPENAI", "  ")).toBeUndefined();
  });

  it("accepts a provider's official URL and a public gateway", () => {
    expect(validateLlmBaseUrl("OPENAI", "https://api.openai.com/v1")).toBe(
      "https://api.openai.com/v1"
    );
    expect(
      validateLlmBaseUrl("ANTHROPIC", "https://llm-gw.bank.example/v1")
    ).toBe("https://llm-gw.bank.example/v1");
  });

  // A refused endpoint used to become `undefined`, which the adapters of these
  // four providers read as "use the official URL": the request, with the
  // stored key and the project's data, went to the public API.
  it.each([
    "OPENAI",
    "ANTHROPIC",
    "GEMINI",
    "DEEPSEEK",
    "OLLAMA",
    "CUSTOM_LLM",
  ])(
    "refuses a private endpoint for %s instead of falling back",
    (provider) => {
      for (const url of [
        "http://10.1.2.3:4000/v1",
        "http://192.168.1.10/v1",
        "http://localhost:4000",
        "https://gateway.corp.internal/v1",
      ]) {
        expect(() => validateLlmBaseUrl(provider, url)).toThrow(
          LlmBaseUrlError
        );
        expect(() => validateLlmBaseUrl(provider, url)).toThrow(
          "Blocked private/internal URL"
        );
      }
    }
  );

  it("allows a private endpoint whose host the operator listed", () => {
    process.env.ALLOWED_PRIVATE_HOSTS = "10.1.2.3,gateway.corp.internal";
    expect(validateLlmBaseUrl("OPENAI", "http://10.1.2.3:4000/v1")).toBe(
      "http://10.1.2.3:4000/v1"
    );
    expect(
      validateLlmBaseUrl("ANTHROPIC", "https://gateway.corp.internal/v1")
    ).toBe("https://gateway.corp.internal/v1");
    expect(() =>
      validateLlmBaseUrl("OPENAI", "http://10.9.9.9:4000/v1")
    ).toThrow(LlmBaseUrlError);
  });

  it("refuses an endpoint that is not an http(s) URL", () => {
    expect(() => validateLlmBaseUrl("OPENAI", "not a url")).toThrow(
      LlmBaseUrlError
    );
    expect(() => validateLlmBaseUrl("GEMINI", "ftp://example.com/v1")).toThrow(
      "must use http or https"
    );
  });

  it("does not treat a look-alike host as the official one", () => {
    process.env.ALLOWED_PRIVATE_HOSTS = "";
    expect(() =>
      validateLlmBaseUrl("OPENAI", "https://api.openai.com.internal/v1")
    ).toThrow(LlmBaseUrlError);
  });
});
