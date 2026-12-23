import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, NetworkError } from "./api";

function mockFetch(status: number, body: unknown, contentType = "application/json") {
  const fn = vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": contentType } }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("api client", () => {
  it("sends the CSRF header and same-origin credentials, never a token", async () => {
    const fn = mockFetch(200, { user: { id: "u", email: "a@b.co", display_name: "A", is_instance_admin: true, locale: "en" } });
    await api.signIn({ email: "a@b.co", password: "secret secret" });
    const [, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["X-TC-Request"]).toBe("1");
    expect(init.credentials).toBe("same-origin");
    expect(JSON.stringify(headers).toLowerCase()).not.toContain("authorization");
  });

  it("maps error bodies to ApiError with code and field", async () => {
    mockFetch(422, { error: { code: "invalid_email", field: "email" } });
    const err = await api.register({ email: "x", display_name: "A", password: "p" }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, code: "invalid_email", field: "email" });
  });

  it("reports a missing server (static host answering with HTML) as a network error", async () => {
    mockFetch(404, "<!doctype html>", "text/html");
    await expect(api.instance()).rejects.toBeInstanceOf(NetworkError);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(api.instance()).rejects.toBeInstanceOf(NetworkError);
  });

  it("treats 204 as success", async () => {
    mockFetch(204, undefined, "");
    await expect(api.signOut()).resolves.toBeUndefined();
  });
});
