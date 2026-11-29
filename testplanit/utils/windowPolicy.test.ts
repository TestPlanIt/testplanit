import { describe, expect, it } from "vitest";
import {
  storedValueToWindowPolicy,
  systemDefaultLabelValues,
  windowPolicyToStoredValue,
} from "./windowPolicy";

describe("storedValueToWindowPolicy", () => {
  it.each(["seconds", "minutes"] as const)(
    "reads null and undefined as inherit (%s)",
    (unit) => {
      expect(storedValueToWindowPolicy(null, unit)).toEqual({
        mode: "inherit",
        minutes: "",
      });
      expect(storedValueToWindowPolicy(undefined, unit)).toEqual({
        mode: "inherit",
        minutes: "",
      });
    }
  );

  it.each(["seconds", "minutes"] as const)(
    "reads 0 as disable (%s)",
    (unit) => {
      expect(storedValueToWindowPolicy(0, unit)).toEqual({
        mode: "disable",
        minutes: "",
      });
    }
  );

  it("converts stored seconds to whole minutes", () => {
    expect(storedValueToWindowPolicy(600, "seconds")).toEqual({
      mode: "custom",
      minutes: "10",
    });
    expect(storedValueToWindowPolicy(90, "seconds").minutes).toBe("2");
    expect(storedValueToWindowPolicy(89, "seconds").minutes).toBe("1");
  });

  it("never shows less than one minute for a stored number of seconds", () => {
    expect(storedValueToWindowPolicy(20, "seconds")).toEqual({
      mode: "custom",
      minutes: "1",
    });
  });

  it("shows stored minutes as they are", () => {
    expect(storedValueToWindowPolicy(720, "minutes")).toEqual({
      mode: "custom",
      minutes: "720",
    });
    expect(storedValueToWindowPolicy(1, "minutes").minutes).toBe("1");
  });
});

describe("windowPolicyToStoredValue", () => {
  it.each(["seconds", "minutes"] as const)(
    "stores inherit as null and disable as 0, whatever the minutes text (%s)",
    (unit) => {
      expect(
        windowPolicyToStoredValue({ mode: "inherit", minutes: "abc", unit })
      ).toBeNull();
      expect(
        windowPolicyToStoredValue({ mode: "disable", minutes: "", unit })
      ).toBe(0);
    }
  );

  it("converts custom minutes to seconds", () => {
    expect(
      windowPolicyToStoredValue({
        mode: "custom",
        minutes: "10",
        unit: "seconds",
      })
    ).toBe(600);
    expect(
      windowPolicyToStoredValue({
        mode: "custom",
        minutes: "1.5",
        unit: "seconds",
      })
    ).toBe(90);
  });

  it("rounds custom minutes when the stored unit is minutes", () => {
    expect(
      windowPolicyToStoredValue({
        mode: "custom",
        minutes: "720",
        unit: "minutes",
      })
    ).toBe(720);
    expect(
      windowPolicyToStoredValue({
        mode: "custom",
        minutes: "20.6",
        unit: "minutes",
      })
    ).toBe(21);
  });

  it.each(["", " ", "abc", "0", "-5", "Infinity", "1e999"])(
    "rejects %j as custom minutes when no minimum is given",
    (minutes) => {
      expect(
        windowPolicyToStoredValue({ mode: "custom", minutes, unit: "seconds" })
      ).toEqual({ invalid: true });
    }
  );

  it("rejects custom minutes below the minimum and accepts the minimum itself", () => {
    const base = {
      mode: "custom",
      unit: "minutes",
      minMinutes: 15,
    } as const;

    expect(windowPolicyToStoredValue({ ...base, minutes: "5" })).toEqual({
      invalid: true,
    });
    expect(windowPolicyToStoredValue({ ...base, minutes: "14.9" })).toEqual({
      invalid: true,
    });
    expect(windowPolicyToStoredValue({ ...base, minutes: "" })).toEqual({
      invalid: true,
    });
    expect(windowPolicyToStoredValue({ ...base, minutes: "15" })).toBe(15);
  });

  it("caps custom minutes at the maximum", () => {
    expect(
      windowPolicyToStoredValue({
        mode: "custom",
        minutes: "90",
        unit: "seconds",
        maxMinutes: 30,
      })
    ).toBe(1800);
    expect(
      windowPolicyToStoredValue({
        mode: "custom",
        minutes: "20",
        unit: "seconds",
        maxMinutes: 30,
      })
    ).toBe(1200);
  });

  it("does not cap when the maximum is null", () => {
    expect(
      windowPolicyToStoredValue({
        mode: "custom",
        minutes: "90",
        unit: "seconds",
        maxMinutes: null,
      })
    ).toBe(5400);
  });

  it("round-trips a stored value through the control", () => {
    for (const stored of [null, 0, 60, 600, 86400]) {
      const policy = storedValueToWindowPolicy(stored, "seconds");
      expect(windowPolicyToStoredValue({ ...policy, unit: "seconds" })).toBe(
        stored
      );
    }
    for (const stored of [null, 0, 15, 720]) {
      const policy = storedValueToWindowPolicy(stored, "minutes");
      expect(
        windowPolicyToStoredValue({
          ...policy,
          unit: "minutes",
          minMinutes: 15,
        })
      ).toBe(stored);
    }
  });
});

describe("systemDefaultLabelValues", () => {
  it("words a whole day, an hour and a short window in their largest units", () => {
    expect(systemDefaultLabelValues(1440, "en-US")).toEqual({
      minutes: 1440,
      duration: "1 day",
    });
    expect(systemDefaultLabelValues(60, "en-US").duration).toBe("1 hour");
    expect(systemDefaultLabelValues(30, "en-US").duration).toBe("30 minutes");
  });

  it("keeps the remainder of a window that is not a whole unit", () => {
    expect(systemDefaultLabelValues(90, "en-US").duration).toBe(
      "1 hour, 30 minutes"
    );
    expect(systemDefaultLabelValues(10080, "en-US").duration).toBe("7 days");
  });

  it("words the window in the reader's language", () => {
    expect(systemDefaultLabelValues(1440, "de-DE").duration).toBe("1 Tag");
  });
});
