import { describe, expect, it } from "vitest";
import { matchPath } from "./router";

describe("matchPath", () => {
  it("extracts parameters", () => {
    expect(matchPath("/w/:workspaceId/b/:boardId", "/w/abc/b/def")).toEqual({ workspaceId: "abc", boardId: "def" });
    expect(matchPath("/w/:workspaceId", "/w/abc")).toEqual({ workspaceId: "abc" });
  });
  it("rejects other shapes", () => {
    expect(matchPath("/w/:workspaceId", "/w/abc/b/def")).toBeNull();
    expect(matchPath("/w/:workspaceId/b/:boardId", "/x/abc/b/def")).toBeNull();
  });
});
