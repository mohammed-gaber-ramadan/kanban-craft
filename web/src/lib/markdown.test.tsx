import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown, safeHref } from "./markdown";

function html(source: string) {
  const { container } = render(<Markdown source={source} />);
  return container;
}

describe("Markdown rendering", () => {
  it("renders the supported syntax", () => {
    const c = html("# Title\n\nSome **bold**, *italic*, `code` and [a link](https://example.com).\n\n- one\n- two\n\n1. first\n\n> quote");
    expect(c.querySelector("h3")?.textContent).toBe("Title");
    expect(c.querySelector("strong")?.textContent).toBe("bold");
    expect(c.querySelector("em")?.textContent).toBe("italic");
    expect(c.querySelector("code")?.textContent).toBe("code");
    const a = c.querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://example.com/");
    expect(a.getAttribute("rel")).toContain("noopener");
    expect(c.querySelectorAll("ul li")).toHaveLength(2);
    expect(c.querySelectorAll("ol li")).toHaveLength(1);
    expect(c.querySelector("blockquote")?.textContent).toBe("quote");
  });

  it("never executes or injects HTML", () => {
    const attacks = [
      "<script>window.__xss = 1</script>",
      '<img src=x onerror="window.__xss=1">',
      '<a href="javascript:alert(1)">x</a>',
      "[click](javascript:alert(1))",
      "[click](JaVaScRiPt:alert(1))",
      "[data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
      "[vb](vbscript:msgbox(1))",
      '<svg onload="alert(1)"></svg>',
      "<iframe src=https://example.com></iframe>",
    ];
    for (const a of attacks) {
      const c = html(a);
      expect(c.querySelector("script, img, iframe, svg")).toBeNull();
      expect(c.querySelectorAll("[onerror], [onload]")).toHaveLength(0);
      for (const link of c.querySelectorAll("a")) {
        expect(link.getAttribute("href")).toMatch(/^(https?:|mailto:)/);
      }
      // The raw text is shown instead.
      expect(c.textContent).toContain(a.replace(/^\[([^\]]+)\]\(.*\)$/, "$1"));
    }
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });

  it("accepts only http(s) and mailto links", () => {
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHref("mailto:team@example.com")).toBe("mailto:team@example.com");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref(" javascript:alert(1)")).toBeNull();
    expect(safeHref("//evil.example")).toBeNull();
    expect(safeHref("data:text/html,x")).toBeNull();
  });
});
