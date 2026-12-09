import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { getIssuePriorityVariant, useIssueColors } from "./useIssueColors";

// --- Mocks ---

// Stable color data reference (vi.hoisted for use in vi.mock factory)
const { mockColorsData } = vi.hoisted(() => ({
  mockColorsData: {
    data: null as any[] | null,
    isLoading: false,
  },
}));

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    color: {
      useFindMany: vi.fn(() => ({
        data: mockColorsData.data,
        isLoading: mockColorsData.isLoading,
      })),
    },
  }),
}));

// Helper to build color families.
//
// SIX shades per family, orders 0-5, exactly as db/seed.ts seeds them. This
// fixture used to run to order 6, which is why an out-of-range `getColor(…, 6)`
// looked fine here while painting the grey fallback in production: Urgent lost
// its red and Closed rendered grey-on-grey at 2.44:1.
function buildColorData() {
  const families = [
    "Red",
    "Orange",
    "Green",
    "Blue",
    "Black",
    "Indigo",
    "Yellow",
  ];
  const colors: any[] = [];
  let id = 1;
  let familyId = 1;

  families.forEach((familyName) => {
    for (let order = 0; order <= 5; order++) {
      colors.push({
        id: id++,
        value: `#${familyName.toLowerCase()}-${order}`,
        order,
        colorFamily: { id: familyId, name: familyName, order: familyId },
      });
    }
    familyId++;
  });

  return colors;
}

describe("useIssueColors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockColorsData.data = null;
    mockColorsData.isLoading = false;
  });

  it("should return isLoading state correctly", () => {
    mockColorsData.isLoading = true;

    const { result } = renderHook(() => useIssueColors());

    expect(result.current.isLoading).toBe(true);
  });

  it("should return null colors when data is not loaded", () => {
    mockColorsData.data = null;

    const { result } = renderHook(() => useIssueColors());

    expect(result.current.colors).toBeNull();
  });

  it("should organize colors into family map when data is loaded", () => {
    mockColorsData.data = buildColorData();

    const { result } = renderHook(() => useIssueColors());

    expect(result.current.colors).not.toBeNull();
    expect(result.current.colors?.["Red"]).toBeDefined();
    expect(result.current.colors?.["Green"]).toBeDefined();
    expect(result.current.colors?.["Blue"]).toBeDefined();
    expect(result.current.colors?.["Black"]).toBeDefined();
    expect(result.current.colors?.["Indigo"]).toBeDefined();
    expect(result.current.colors?.["Yellow"]).toBeDefined();
  });

  it("should sort colors within family by order", () => {
    mockColorsData.data = buildColorData();

    const { result } = renderHook(() => useIssueColors());

    const redFamily = result.current.colors?.["Red"];
    expect(redFamily?.colors).toBeDefined();
    for (let i = 1; i < (redFamily?.colors.length ?? 0); i++) {
      expect(redFamily!.colors[i].order).toBeGreaterThanOrEqual(
        redFamily!.colors[i - 1].order
      );
    }
  });

  it("should return default gray fallback when colors not loaded", () => {
    mockColorsData.data = null;

    const { result } = renderHook(() => useIssueColors());

    const style = result.current.getPriorityStyle("urgent");
    expect(style.backgroundColor).toBe("#C8C9CA");
    // Was #6C6D6E, which is 3.13:1 on this fill — the placeholder failed AA
    // for as long as the colours took to load.
    expect(style.color).toBe("#333435");
    expect(style.borderColor).toBe("#B1B2B3");
  });

  it("should return default gray fallback from getColor when colors not loaded", () => {
    mockColorsData.data = null;

    const { result } = renderHook(() => useIssueColors());

    expect(result.current.getColor("Red", 0)).toBe("#B1B2B3");
  });

  describe("getPriorityStyle", () => {
    beforeEach(() => {
      mockColorsData.data = buildColorData();
    });

    it("should return Red-based colors for urgent priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getPriorityStyle("urgent");
      expect(style.backgroundColor).toContain("red");
    });

    it("should return Red-based colors for 'highest' priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getPriorityStyle("highest");
      expect(style.backgroundColor).toContain("red");
    });

    it("should return Red-based colors for 'critical' priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getPriorityStyle("critical");
      expect(style.backgroundColor).toContain("red");
    });

    it("should return Orange-based colors for 'high' priority", () => {
      // High is orange, not a second red tint. Its own comments always said
      // "Lightest orange" while the code read the Red family, which is what
      // left Urgent reaching for a seventh red that does not exist.
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getPriorityStyle("high");
      expect(style.backgroundColor).toContain("orange");
    });

    it("should return Green-based colors for 'medium' priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getPriorityStyle("medium");
      expect(style.backgroundColor).toContain("green");
    });

    it("should return Blue-based colors for 'low' priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getPriorityStyle("low");
      expect(style.backgroundColor).toContain("blue");
    });

    it("should return Blue-based colors for 'lowest' priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getPriorityStyle("lowest");
      expect(style.backgroundColor).toContain("blue");
    });

    it("should handle null priority and return Black-based neutral colors", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getPriorityStyle(null);
      expect(style.backgroundColor).toContain("black");
    });

    it("should handle undefined priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getPriorityStyle(undefined);
      expect(style).toBeDefined();
      expect(style.backgroundColor).toBeDefined();
    });

    it("should be case-insensitive for priority values", () => {
      const { result } = renderHook(() => useIssueColors());

      const lower = result.current.getPriorityStyle("URGENT");
      const upper = result.current.getPriorityStyle("urgent");
      expect(lower).toEqual(upper);
    });

    it("should return neutral Black-based colors for unknown priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getPriorityStyle("unknown-priority");
      expect(style.backgroundColor).toContain("black");
    });
  });

  describe("getStatusStyle", () => {
    beforeEach(() => {
      mockColorsData.data = buildColorData();
    });

    it("should return Indigo-based colors for 'open' status", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getStatusStyle("open");
      expect(style.backgroundColor).toContain("indigo");
    });

    it("colours GitLab's 'opened' like 'open', and not like 'closed'", () => {
      const { result } = renderHook(() => useIssueColors());

      const opened = result.current.getStatusStyle("opened");
      expect(opened).toEqual(result.current.getStatusStyle("open"));
      expect(opened.backgroundColor).not.toEqual(
        result.current.getStatusStyle("closed").backgroundColor
      );
      expect(result.current.getStatusStyle("reopened")).toEqual(opened);
    });

    it("should return Indigo-based colors for 'todo' status", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getStatusStyle("todo");
      expect(style.backgroundColor).toContain("indigo");
    });

    it("should return Green-based colors for 'in progress' status", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getStatusStyle("in progress");
      expect(style.backgroundColor).toContain("green");
    });

    it("should return Green-based colors for 'active' status", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getStatusStyle("active");
      expect(style.backgroundColor).toContain("green");
    });

    it("should return Black-based colors for 'done' status", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getStatusStyle("done");
      expect(style.backgroundColor).toContain("black");
    });

    it("should return Black-based colors for 'closed' status", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getStatusStyle("closed");
      expect(style.backgroundColor).toContain("black");
    });

    it.each(["not_planned", "Not planned", "duplicate"])(
      "should style '%s' like a closed issue",
      (status) => {
        const { result } = renderHook(() => useIssueColors());

        expect(result.current.getStatusStyle(status)).toEqual(
          result.current.getStatusStyle("closed")
        );
        expect(result.current.getStatusDotColor(status)).toEqual(
          result.current.getStatusDotColor("closed")
        );
      }
    );

    it("should return Red-based colors for 'blocked' status", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getStatusStyle("blocked");
      expect(style.backgroundColor).toContain("red");
    });

    it("should return Yellow-based colors for 'review' status", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getStatusStyle("review");
      expect(style.backgroundColor).toContain("yellow");
    });

    it("should normalize status with underscores/multiple spaces", () => {
      const { result } = renderHook(() => useIssueColors());

      const withUnderscore = result.current.getStatusStyle("in_progress");
      const normal = result.current.getStatusStyle("in progress");
      expect(withUnderscore).toEqual(normal);
    });

    it("should handle null status", () => {
      const { result } = renderHook(() => useIssueColors());

      const style = result.current.getStatusStyle(null);
      expect(style).toBeDefined();
      expect(style.backgroundColor).toContain("black");
    });
  });

  describe("getPriorityDotColor", () => {
    beforeEach(() => {
      mockColorsData.data = buildColorData();
    });

    it("should return fallback gray when colors not loaded", () => {
      mockColorsData.data = null;

      const { result } = renderHook(() => useIssueColors());

      expect(result.current.getPriorityDotColor("urgent")).toBe("#B1B2B3");
    });

    it("should return Red shade for urgent priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const color = result.current.getPriorityDotColor("urgent");
      expect(color).toContain("red");
    });

    it("should return Green shade for medium priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const color = result.current.getPriorityDotColor("medium");
      expect(color).toContain("green");
    });

    it("should return Blue shade for low priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const color = result.current.getPriorityDotColor("low");
      expect(color).toContain("blue");
    });

    it("should return Black shade for null priority", () => {
      const { result } = renderHook(() => useIssueColors());

      const color = result.current.getPriorityDotColor(null);
      expect(color).toContain("black");
    });
  });

  describe("getStatusDotColor", () => {
    beforeEach(() => {
      mockColorsData.data = buildColorData();
    });

    it("should return Indigo shade for open status", () => {
      const { result } = renderHook(() => useIssueColors());

      const color = result.current.getStatusDotColor("open");
      expect(color).toContain("indigo");
    });

    it("should return Indigo shade for GitLab's opened status", () => {
      const { result } = renderHook(() => useIssueColors());

      expect(result.current.getStatusDotColor("opened")).toEqual(
        result.current.getStatusDotColor("open")
      );
    });

    it("should return Green shade for in progress status", () => {
      const { result } = renderHook(() => useIssueColors());

      const color = result.current.getStatusDotColor("in progress");
      expect(color).toContain("green");
    });

    it("should return Red shade for blocked status", () => {
      const { result } = renderHook(() => useIssueColors());

      const color = result.current.getStatusDotColor("blocked");
      expect(color).toContain("red");
    });

    it("should return Yellow shade for review status", () => {
      const { result } = renderHook(() => useIssueColors());

      const color = result.current.getStatusDotColor("review");
      expect(color).toContain("yellow");
    });

    it("should return fallback for null status", () => {
      const { result } = renderHook(() => useIssueColors());

      const color = result.current.getStatusDotColor(null);
      expect(color).toContain("black");
    });
  });
});

describe("getIssuePriorityVariant (legacy)", () => {
  it("should return 'destructive' for urgent priority", () => {
    expect(getIssuePriorityVariant("urgent")).toBe("destructive");
  });

  it("should return 'destructive' for critical priority", () => {
    expect(getIssuePriorityVariant("critical")).toBe("destructive");
  });

  it("should return 'destructive' for highest priority", () => {
    expect(getIssuePriorityVariant("highest")).toBe("destructive");
  });

  it("should return 'destructive' for high priority", () => {
    expect(getIssuePriorityVariant("high")).toBe("destructive");
  });

  it("should return 'default' for medium priority", () => {
    expect(getIssuePriorityVariant("medium")).toBe("default");
  });

  it("should return 'secondary' for low priority", () => {
    expect(getIssuePriorityVariant("low")).toBe("secondary");
  });

  it("should return 'secondary' for lowest priority", () => {
    expect(getIssuePriorityVariant("lowest")).toBe("secondary");
  });

  it("should return 'secondary' for null priority", () => {
    expect(getIssuePriorityVariant(null)).toBe("secondary");
  });

  it("should return 'secondary' for undefined priority", () => {
    expect(getIssuePriorityVariant(undefined)).toBe("secondary");
  });

  it("should return 'default' for unknown priority", () => {
    expect(getIssuePriorityVariant("unknown")).toBe("default");
  });
});

/**
 * The assertion that makes the original bug class impossible to reintroduce.
 *
 * Seven of the twelve branches failed WCAG AA before this suite measured them:
 * Urgent painted the grey fallback from an out-of-range `getColor(…, 6)`
 * (4.22:1), High was a second red tint (3.92:1), Medium inked Green[1]
 * (3.97:1), the neutral and loading chips inked Black[1] (3.13:1) and
 * Closed/Done was grey on grey (2.44:1). Asserting the measured ratio against
 * the REAL seeded palette — rather than which family a branch happens to
 * reach for — is what would have caught every one of them.
 */
describe("badge contrast against the seeded palette", () => {
  const SEEDED_SHADES: Record<string, string[]> = {
    Black: ["#333435", "#6C6D6E", "#838485", "#9A9B9C", "#B1B2B3", "#C8C9CA"],
    Red: ["#8D2007", "#BD2B0A", "#ED360C", "#F44B25", "#F66F51", "#F88F77"],
    Orange: ["#783702", "#A54C03", "#D76304", "#FA7C14", "#FB9846", "#FCB478"],
    Yellow: ["#664400", "#996600", "#CC8800", "#FFAA00", "#FFBB33", "#FFCC66"],
    Green: ["#164621", "#206530", "#2A843F", "#36AB51", "#51C86C", "#7BD590"],
    Blue: ["#0A4C57", "#0E6B7C", "#128BA1", "#16ABC5", "#27CAE7", "#55D5EC"],
    Indigo: ["#134664", "#195D84", "#1F74A4", "#258AC4", "#58A5D1", "#8CC1DF"],
    Violet: ["#372C77", "#493A9C", "#5D4CBD", "#786AC8", "#8C80D0", "#A79EDB"],
    Pink: ["#632243", "#7A2A53", "#983468", "#BE4182", "#CB679B", "#D88DB4"],
  };

  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) =>
        c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
      );
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  beforeEach(() => {
    // Same shape as buildColorData, but carrying the production hexes so the
    // ratios below are the ones users actually see.
    const colors: any[] = [];
    let id = 1;
    let familyId = 1;
    for (const [name, shades] of Object.entries(SEEDED_SHADES)) {
      shades.forEach((value, order) => {
        colors.push({
          id: id++,
          value,
          order,
          colorFamily: { id: familyId, name, order: familyId },
        });
      });
      familyId++;
    }
    mockColorsData.data = colors;
    mockColorsData.isLoading = false;
  });

  const PRIORITIES = [
    "urgent",
    "highest",
    "critical",
    "sanity",
    "high",
    "medium",
    "low",
    "lowest",
    "something-unrecognised",
    null,
  ];
  const STATUSES = [
    "open",
    "new",
    "todo",
    "backlog",
    "in progress",
    "active",
    "done",
    "closed",
    "resolved",
    "blocked",
    "on hold",
    "review",
    "qa",
    "something-unrecognised",
    null,
  ];

  it("inks every priority badge at 4.5:1 or better", () => {
    const { result } = renderHook(() => useIssueColors());
    const failures = PRIORITIES.map((p) => {
      const s = result.current.getPriorityStyle(p);
      return {
        p,
        ratio: ratio(s.color as string, s.backgroundColor as string),
      };
    }).filter((r) => r.ratio < 4.5);

    expect(failures).toEqual([]);
  });

  it("inks every status badge at 4.5:1 or better", () => {
    const { result } = renderHook(() => useIssueColors());
    const failures = STATUSES.map((st) => {
      const s = result.current.getStatusStyle(st);
      return {
        st,
        ratio: ratio(s.color as string, s.backgroundColor as string),
      };
    }).filter((r) => r.ratio < 4.5);

    expect(failures).toEqual([]);
  });

  it("falls back to the black/white pick only where the family ink cannot reach AA", () => {
    const { result } = renderHook(() => useIssueColors());
    // The seeded Red is the one family whose darkest shade is still only
    // 3.92:1 on its own lightest tint, so Urgent and Blocked take the pick.
    expect(result.current.getPriorityStyle("urgent").color).toBe("#000000");
    expect(result.current.getStatusStyle("blocked").color).toBe("#000000");
    // Everywhere else the family's own ink is readable and is kept.
    expect(result.current.getPriorityStyle("high").color).toBe("#783702");
    expect(result.current.getStatusStyle("in progress").color).toBe("#164621");
  });

  it("publishes --status-surface-fg so the accessible themes can override", () => {
    const { result } = renderHook(() => useIssueColors());
    // CSSProperties has no index signature, so the custom property needs the
    // double assertion to be read by name.
    const style = result.current.getPriorityStyle(
      "medium"
    ) as unknown as Record<string, string>;
    expect(style["--status-surface-fg"]).toBeTruthy();
  });
});
