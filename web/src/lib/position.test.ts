import { describe, expect, it } from "vitest";
import { keyBetween } from "./position";

// Same vectors as the Rust tc-core tests: both implementations must agree.
describe("keyBetween", () => {
  it("matches the server algorithm on known vectors", () => {
    expect(keyBetween(null, null)).toBe("V");
    expect(keyBetween("a", "a1")).toBe("a0V");
    expect(keyBetween(null, "01")).toBe("00V");
    expect(keyBetween("Vzzzz", "W")).toBe("VzzzzV");
    expect(keyBetween("V", null)).toBe("k");
    expect(keyBetween(null, "V")).toBe("F");
  });

  it("keeps a total order under random insertions", () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % Math.max(1, n);
    };
    const keys: string[] = [];
    for (let i = 0; i < 2000; i++) {
      const idx = rand(keys.length + 1);
      const k = keyBetween(idx === 0 ? null : keys[idx - 1]!, keys[idx] ?? null);
      keys.splice(idx, 0, k);
    }
    for (let i = 1; i < keys.length; i++) expect(keys[i - 1]! < keys[i]!).toBe(true);
    expect(keys.every((k) => /^[0-9A-Za-z]*[1-9A-Za-z]$/.test(k))).toBe(true);
  });

  it("rejects keys that are not ascending", () => {
    expect(() => keyBetween("b", "a")).toThrow();
  });
});
