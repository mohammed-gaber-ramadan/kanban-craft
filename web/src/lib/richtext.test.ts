import { describe, expect, it } from "vitest";
import { markdownToHtml, mentionIds, parseInline, safeImageSrc } from "./markdown";
import { htmlToMarkdown } from "./richtext";

const ID = "0190a6b2-1c2d-7e3f-8a4b-5c6d7e8f9a0b";
const IMG = `api/workspaces/${ID}/boards/${ID}/cards/${ID}/attachments/${ID}/file`;

function roundTrip(md: string): string {
  const div = document.createElement("div");
  div.innerHTML = markdownToHtml(md);
  return htmlToMarkdown(div);
}

function fromHtml(html: string): string {
  const div = document.createElement("div");
  div.innerHTML = html;
  return htmlToMarkdown(div);
}

describe("rich text <-> Markdown", () => {
  it("keeps existing Markdown descriptions unchanged through the editor", () => {
    for (const md of [
      "# Requirement\n\nAs an **engineer**, I want *reports*.",
      "## Criteria\n\n- One\n- Two with `code`\n\n1. First\n2. Second",
      "Some ++underlined++ and ~~struck~~ text with a [link](https://example.com/a).",
      "```\nlet x = 1;\n```",
      "> quoted text",
      `Hi @[Ada Lovelace](user:${ID}), see ![shot.png](${new URL(IMG, document.baseURI).href})`,
    ]) {
      expect(roundTrip(md)).toBe(md);
    }
  });

  it("turns editor formatting into Markdown", () => {
    expect(fromHtml("<h2>Title</h2><p><b>bold</b> <i>it</i> <u>u</u> <s>s</s></p>")).toBe("## Title\n\n**bold** *it* ++u++ ~~s~~");
    expect(fromHtml("<ul><li>a</li><li>b</li></ul><ol><li>x</li></ol>")).toBe("- a\n- b\n\n1. x");
    expect(fromHtml("<div>line one</div><div>line two</div>")).toBe("line one\n\nline two");
    expect(fromHtml("<p>first<br>second</p>")).toBe("first\nsecond");
    expect(fromHtml('<p><span style="font-weight: bold">styled</span></p>')).toBe("**styled**");
  });

  it("never stores unsafe content", () => {
    // Scripts and unknown markup only contribute their text.
    expect(fromHtml("<p>a<script>alert(1)</script>b</p>")).toBe("aalert(1)b");
    expect(fromHtml('<p><a href="javascript:alert(1)">click</a></p>')).toBe("click");
    expect(fromHtml('<p><img src="https://evil.example/x.png" onerror="alert(1)"></p>')).toBe("");
    expect(fromHtml('<p><img src="data:image/png;base64,AAAA"></p>')).toBe("");
    // HTML typed as text stays text.
    expect(markdownToHtml("<b>not bold</b>")).toBe("<p>&lt;b&gt;not bold&lt;/b&gt;</p>");
    expect(markdownToHtml('[x](javascript:alert(1))')).not.toContain("href");
  });

  it("only allows this app's own attachment images", () => {
    expect(safeImageSrc(IMG)).not.toBeNull();
    expect(safeImageSrc("https://evil.example/" + IMG)).toBeNull();
    expect(safeImageSrc(`${IMG}?x=1`)).toBeNull();
    expect(safeImageSrc("/etc/passwd")).toBeNull();
    expect(parseInline("![a](https://example.com/a.png)")[0]).toEqual({ t: "text", v: "![a](https://example.com/a.png)" });
  });

  it("finds mentions", () => {
    expect(mentionIds(`@[A](user:${ID}) and @[A](user:${ID.toUpperCase()}) [x](user:nope)`)).toEqual([ID]);
  });
});
