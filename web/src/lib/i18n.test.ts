import { describe, expect, it } from "vitest";
import en from "@/locales/en/common.json";
import { directionOf, pseudo } from "./i18n";

describe("pseudo-locale", () => {
  it("accents text, expands length and keeps placeholders", () => {
    const out = pseudo("Card {{card}} moved");
    expect(out.startsWith("⟦") && out.endsWith("⟧")).toBe(true);
    expect(out).toContain("{{card}}");
    expect(out).toContain("Çáŕđ");
    expect(out.length).toBeGreaterThan("Card {{card}} moved".length * 1.3);
  });

  it("is right-to-left", () => {
    expect(directionOf("pseudo")).toBe("rtl");
    expect(directionOf("en")).toBe("ltr");
  });

  it("has every error code the API returns", () => {
    const codes = [
      "invalid_credentials", "registration_closed", "email_taken", "invalid_email", "password_too_short",
      "password_too_long", "password_too_common", "required", "too_long", "invalid_characters", "rate_limited",
      "csrf_rejected", "unauthenticated", "not_found", "forbidden",
    ];
    for (const c of codes) expect(en.errors).toHaveProperty(c);
  });
});
