import { describe, expect, it } from "vitest";
import {
  STARTER_RADARS,
  STORAGE_KEYS,
  addRadar,
  clearHiddenIds,
  countActiveFilters,
  emptyRadarFilters,
  formatRadarSummary,
  getBrowserStorage,
  getRadars,
  loadCustomRadars,
  loadHiddenIds,
  loadSavedIds,
  loadTheme,
  radarFiltersToSearchParams,
  removeRadar,
  resolveTheme,
  sameFilters,
  saveTheme,
  searchParamsToRadarFilters,
  toggleHiddenId,
  toggleSavedId,
  type RadarFilters,
  type StorageLike,
} from "../lib/radars";

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }
}

const sampleFilters: RadarFilters = {
  q: "react",
  mode: "remote",
  role: "backend",
  region: "india",
  exp: "junior_mid",
  tags: ["typescript", "rust"],
  days: 7,
  salaryOnly: true,
};

describe("starter radars", () => {
  it("ships exactly three built-in presets with unique ids", () => {
    expect(STARTER_RADARS).toHaveLength(3);
    expect(new Set(STARTER_RADARS.map((radar) => radar.id)).size).toBe(3);
    expect(STARTER_RADARS.every((radar) => radar.builtin)).toBe(true);
  });

  it("is SSR-safe when no storage is available", () => {
    expect(getBrowserStorage()).toBeNull();
    expect(() => getRadars(null)).not.toThrow();
    expect(getRadars(null)).toHaveLength(3);
    expect(loadCustomRadars(null)).toEqual([]);
    expect(loadSavedIds(null).size).toBe(0);
    expect(loadHiddenIds(null).size).toBe(0);
  });
});

describe("radar persistence", () => {
  it("merges custom radars after the starters", () => {
    const storage = new MemoryStorage();
    const radar = addRadar(sampleFilters, "My radar", storage);

    const radars = getRadars(storage);
    expect(radars).toHaveLength(4);
    expect(radars[3]?.id).toBe(radar.id);
    expect(radars[3]?.builtin).toBe(false);
    expect(radars[3]?.filters).toEqual(sampleFilters);
  });

  it("removes only custom radars", () => {
    const storage = new MemoryStorage();
    const radar = addRadar(sampleFilters, "Temporary", storage);

    const afterBuiltinDelete = removeRadar(
      STARTER_RADARS[0]?.id ?? "",
      storage,
    );
    expect(afterBuiltinDelete).toHaveLength(4);

    const afterCustomDelete = removeRadar(radar.id, storage);
    expect(afterCustomDelete).toHaveLength(3);
  });

  it("ignores malformed persisted data", () => {
    const storage = new MemoryStorage();
    storage.setItem(STORAGE_KEYS.radars, "{not-json");
    expect(loadCustomRadars(storage)).toEqual([]);

    storage.setItem(STORAGE_KEYS.radars, JSON.stringify([{ nope: true }]));
    expect(loadCustomRadars(storage)).toEqual([]);
  });

  it("normalizes unsafe filters before saving", () => {
    const storage = new MemoryStorage();
    const radar = addRadar(
      {
        q: "  react  ",
        mode: "teleport" as RadarFilters["mode"],
        role: "",
        region: "",
        exp: "guru" as RadarFilters["exp"],
        tags: ["TypeScript", "typescript", "__bad tag__"],
        days: 9 as RadarFilters["days"],
        salaryOnly: true,
      },
      "  Named  radar  ",
      storage,
    );

    expect(radar.name).toBe("Named radar");
    expect(radar.filters.q).toBe("react");
    expect(radar.filters.mode).toBe("");
    expect(radar.filters.exp).toBe("");
    expect(radar.filters.tags).toEqual(["typescript"]);
    expect(radar.filters.days).toBeNull();
  });
});

describe("saved and hidden ids", () => {
  it("toggles and persists saved bookmarks", () => {
    const storage = new MemoryStorage();

    expect(toggleSavedId("job-1", storage).has("job-1")).toBe(true);
    expect(toggleSavedId("job-2", storage)).toEqual(
      new Set(["job-1", "job-2"]),
    );
    expect(loadSavedIds(storage)).toEqual(new Set(["job-1", "job-2"]));
    expect(toggleSavedId("job-1", storage)).toEqual(new Set(["job-2"]));
  });

  it("toggles and clears hidden ids", () => {
    const storage = new MemoryStorage();

    toggleHiddenId("job-3", storage);
    toggleHiddenId("job-4", storage);
    expect(loadHiddenIds(storage)).toEqual(new Set(["job-3", "job-4"]));

    const cleared = clearHiddenIds(storage);
    expect(cleared.size).toBe(0);
    expect(loadHiddenIds(storage).size).toBe(0);
  });

  it("rejects malformed ids", () => {
    const storage = new MemoryStorage();
    expect(toggleSavedId("<script>", storage).size).toBe(0);
    expect(toggleHiddenId("", storage).size).toBe(0);
  });
});

describe("theme preference", () => {
  it("defaults to dark and persists explicit choices", () => {
    const storage = new MemoryStorage();

    expect(loadTheme(storage)).toBeNull();
    expect(resolveTheme(storage)).toBe("dark");

    saveTheme("light", storage);
    expect(loadTheme(storage)).toBe("light");
    expect(resolveTheme(storage)).toBe("light");

    storage.setItem(STORAGE_KEYS.theme, "sepia");
    expect(loadTheme(storage)).toBeNull();
    expect(resolveTheme(storage)).toBe("dark");
  });
});

describe("filter helpers", () => {
  it("round-trips filters through URL search params", () => {
    const params = radarFiltersToSearchParams(sampleFilters);
    const restored = searchParamsToRadarFilters(params);

    expect(restored).toEqual(sampleFilters);
  });

  it("compares normalized filters", () => {
    expect(
      sameFilters(sampleFilters, {
        ...sampleFilters,
        q: "  react ",
        tags: ["typescript", "rust"],
      }),
    ).toBe(true);

    expect(
      sameFilters(sampleFilters, {
        ...sampleFilters,
        days: 14,
      }),
    ).toBe(false);

    expect(
      sameFilters(sampleFilters, {
        ...sampleFilters,
        exp: "senior",
      }),
    ).toBe(false);
  });

  it("counts active filter dimensions", () => {
    expect(countActiveFilters(emptyRadarFilters())).toBe(0);
    expect(countActiveFilters(sampleFilters)).toBe(8);
  });

  it("summarizes empty filters as all jobs", () => {
    expect(formatRadarSummary(emptyRadarFilters())).toBe("All jobs");
  });

  it("summarizes populated filters compactly", () => {
    expect(
      formatRadarSummary({
        ...emptyRadarFilters(),
        mode: "remote",
        tags: ["typescript"],
        days: 14,
      }),
    ).toBe("remote · typescript · 14d");

    expect(formatRadarSummary(sampleFilters)).toBe(
      '"react" · remote · backend · india · junior_mid · typescript · rust · 7d · salary',
    );
  });
});
