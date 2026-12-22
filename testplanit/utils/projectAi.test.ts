import { describe, expect, it } from "vitest";

import { projectAiModelId } from "./projectAi";

describe("projectAiModelId", () => {
  it("is null when AI is off, whatever model is configured", () => {
    expect(
      projectAiModelId({
        aiEnabled: false,
        aiUseSystemDefault: true,
        ownModelId: 4,
        systemDefaultModelId: 9,
      })
    ).toBeNull();
  });

  it("prefers the project's own model", () => {
    expect(
      projectAiModelId({
        aiEnabled: true,
        aiUseSystemDefault: true,
        ownModelId: 4,
        systemDefaultModelId: 9,
      })
    ).toBe(4);
  });

  it("uses the system default only when the project uses it", () => {
    expect(
      projectAiModelId({
        aiEnabled: true,
        aiUseSystemDefault: true,
        ownModelId: null,
        systemDefaultModelId: 9,
      })
    ).toBe(9);
    expect(
      projectAiModelId({
        aiEnabled: true,
        aiUseSystemDefault: false,
        ownModelId: null,
        systemDefaultModelId: 9,
      })
    ).toBeNull();
  });

  it("is null when the project uses a system default that is not set", () => {
    expect(
      projectAiModelId({
        aiEnabled: true,
        aiUseSystemDefault: true,
        ownModelId: undefined,
        systemDefaultModelId: undefined,
      })
    ).toBeNull();
  });
});
