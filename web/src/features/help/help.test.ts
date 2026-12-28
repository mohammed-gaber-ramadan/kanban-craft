// The articles against the application: links, pictures, headings, and that
// every **word on the screen** they name really is on a screen.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import common from "@/locales/en/common.json";
import extra from "@/locales/en/extra.json";
import { ARTICLES, CATEGORIES, PICTURES, articleBySlug } from "./articles";
import { headingId, parseArticle, parseBlocks, parseInline, type Block, type Inline } from "./parse";
import { finder, search, sections, terms } from "./search";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

function* blocksOf(blocks: Block[]): Generator<Block> {
  for (const b of blocks) {
    yield b;
    if (b.t === "ul" || b.t === "ol") for (const item of b.items) yield* blocksOf(item);
    if (b.t === "callout") yield* blocksOf(b.c);
  }
}

function* wordsOf(blocks: Block[]): Generator<Inline> {
  for (const b of blocksOf(blocks)) {
    if (b.t === "p") yield* b.c;
    if (b.t === "table") for (const row of [b.head, ...b.rows]) for (const cell of row) yield* cell;
  }
}

const headings = (blocks: Block[]) => blocks.flatMap((b) => (b.t === "h" ? [b] : []));

describe("articles", () => {
  it("every category has articles, and every article a known category and its own address", () => {
    const known = CATEGORIES.map((c) => c.id);
    for (const a of ARTICLES) expect(known, a.slug).toContain(a.category);
    for (const c of known) expect(ARTICLES.some((a) => a.category === c), c).toBe(true);
    expect(new Set(ARTICLES.map((a) => a.slug)).size).toBe(ARTICLES.length);
    // Reading order is the order of the categories.
    expect([...new Set(ARTICLES.map((a) => a.category))]).toEqual(known);
  });

  it("headings have their own ids", () => {
    for (const a of ARTICLES) {
      const ids = headings(a.blocks).map((h) => h.id);
      expect(new Set(ids).size, a.slug).toBe(ids.length);
      expect(ids.every(Boolean), a.slug).toBe(true);
    }
  });

  it("links lead somewhere", () => {
    const wrong: string[] = [];
    for (const a of ARTICLES)
      for (const w of wordsOf(a.blocks)) {
        if (w.t !== "link") continue;
        if (w.to.startsWith("help:")) {
          const [slug = "", at] = w.to.slice(5).split("#");
          const target = articleBySlug(slug);
          if (!target || (at && !headings(target.blocks).some((h) => h.id === at))) wrong.push(`${a.slug}: ${w.to}`);
        } else if (!/^(https:\/\/|app:\/(my-work|integrations)?$)/.test(w.to)) wrong.push(`${a.slug}: ${w.to}`);
      }
    expect(wrong).toEqual([]);
  });

  it("links on the app’s screens lead to an article and a heading that exist", () => {
    const src = path.join(ROOT, "web/src");
    const files = fs.readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx$/.test(f) && !f.includes("test"));
    const links = files.flatMap((f) => [...fs.readFileSync(path.join(src, f), "utf8").matchAll(/<HelpLink\b[^>]*?\sto="([^"]+)"/g)].map((m) => m[1]!));
    expect(links.length).toBeGreaterThan(5);
    for (const l of links) {
      const [slug = "", at] = l.split("?at=");
      const target = articleBySlug(slug);
      expect(target, l).toBeDefined();
      if (at) expect(headings(target!.blocks).map((h) => h.id), l).toContain(at);
    }
  });

  it("pictures exist, with their size, and none is left over", () => {
    const used = new Set(ARTICLES.flatMap((a) => [...blocksOf(a.blocks)].flatMap((b) => (b.t === "img" ? [b.src] : []))));
    expect([...used].sort()).toEqual(Object.keys(PICTURES).sort());
    for (const p of used) {
      const file = path.join(ROOT, "web/public/help", p);
      expect(fs.existsSync(file), p).toBe(true);
      expect(fs.statSync(file).size, `${p} is large`).toBeLessThan(200 * 1024);
    }
  });

  it("names on the screen are the app’s own words", () => {
    const strings: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === "string") strings.push(v);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(common);
    walk(extra);
    const rust = fs.readFileSync(path.join(ROOT, "crates/tc-store/src/extensions.rs"), "utf8");
    strings.push(...[...rust.matchAll(/name: "([^"]+)"/g)].map((m) => m[1]!));
    const same = (s: string) => s.replace(/[’‘]/g, "'").replace(/ ?\(\{\{\w+\}\}\)$/, "").replace(/\s*[:…]$/, "").trim();
    const known = new Set(strings.map(same));
    // Names that aren't strings of their own.
    for (const s of ["Kanban Craft", "Extension", "Claude Desktop", "ChatGPT"]) known.add(s);
    const wrong: string[] = [];
    for (const a of ARTICLES) for (const w of wordsOf(a.blocks)) if (w.t === "ui" && !known.has(same(w.v))) wrong.push(`${a.slug}: ${w.v}`);
    expect(wrong).toEqual([]);
  });

  it("covers what the guide must explain", () => {
    const needed: Record<string, string[]> = {
      install: ["What you need", "Install"],
      "claude-desktop": ["What you need", "Install", "Start using it", "Test it", "When something doesn’t work", "When the token expires", "Disconnect"],
      "claude-code": ["What you need", "Connect", "Test it", "Examples", "When something doesn’t work", "Disconnect"],
      codex: ["What you need", "Connect", "Test it", "Examples", "When something doesn’t work", "When the token expires", "Disconnect"],
      chatgpt: ["What you need", "Set it up", "Test it", "Permissions and expiry", "When something doesn’t work", "Disconnect"],
      "automation-reference": ["Conditions", "Actions", "Limits", "When something doesn’t work"],
      "access-tokens": ["Permissions"],
      "ai-assistants": ["On this computer or on a server"],
    };
    for (const [slug, titles] of Object.entries(needed)) {
      const found = headings(articleBySlug(slug)!.blocks).map((h) => h.text);
      for (const t of titles) expect(found, slug).toContain(t);
    }
  });
});

describe("parser", () => {
  it("reads marks inside a line", () => {
    expect(parseInline("Choose **Save**, *or* `x` <kbd>Esc</kbd>, see [this](help:a#b).")).toEqual([
      { t: "text", v: "Choose " },
      { t: "ui", v: "Save" },
      { t: "text", v: ", " },
      { t: "em", v: "or" },
      { t: "text", v: " " },
      { t: "code", v: "x" },
      { t: "text", v: " " },
      { t: "kbd", v: "Esc" },
      { t: "text", v: ", see " },
      { t: "link", v: "this", to: "help:a#b" },
      { t: "text", v: "." },
    ]);
  });

  it("keeps code and lists inside a step", () => {
    const [list, after] = parseBlocks(["1. First", "", "   ```powershell", "   run  it", "   ```", "", "2. Second", "   - inner", "", "After"]);
    expect(list).toMatchObject({ t: "ol", items: [[{ t: "p" }, { t: "code", lang: "powershell", v: "run  it" }], [{ t: "p" }, { t: "ul" }]] });
    expect(after).toMatchObject({ t: "p" });
  });

  it("reads boxes and tables, and refuses a box without a kind", () => {
    expect(parseBlocks(["> [!TIP]", "> Text", "", "| A | B |", "|---|---|", "| 1 | 2 |"])).toMatchObject([
      { t: "callout", kind: "tip", c: [{ t: "p" }] },
      { t: "table", rows: [[[{ v: "1" }], [{ v: "2" }]]] },
    ]);
    expect(() => parseBlocks(["> Text"])).toThrow();
  });

  it("makes ids from headings, and needs a title", () => {
    expect(headingId("When something doesn’t work")).toBe("when-something-doesnt-work");
    expect(() => parseArticle("en/1-a/1-b.md", "Text")).toThrow();
  });
});

describe("search", () => {
  const all = sections(ARTICLES);
  const first = (q: string) => search(all, q)[0]?.section.article.slug;

  it("finds the right article for everyday questions", () => {
    expect(first("invite")).toBe("members-and-roles");
    expect(first("how do I export a workspace?")).toBe("export");
    expect(first("claude desktop")).toBe("claude-desktop");
    expect(first("chatgpt")).toBe("chatgpt");
    expect(first("dark mode")).toBe("themes");
    expect(first("backup")).toBe("backups");
    expect(first("wip limit")).toBe("planning-extensions");
    expect(first("time zone")).toBe("dates");
    expect(first("forgot password")).toBe("forgot-password");
    expect(first("change password")).toBe("change-password");
    expect(first("restore a backup")).toBe("restore-backup");
    expect(first("delete my account")).toBe("delete-account");
    expect(first("sign out another device")).toBe("sessions");
    expect(first("smtp")).toBe("mail-server");
    expect(first("custom fields")).toBe("people-labels-fields");
  });

  it("finds text in the middle of an article, and shows it", () => {
    const [hit] = search(all, "codex exec");
    expect(hit!.section.article.slug).toBe("codex");
    expect(hit!.excerpt.toLowerCase()).toContain("codex");
  });

  it("ignores small words, endings and case, and is safe with any input", () => {
    expect(terms("How do I copy the Labels?")).toEqual(["copy", "label"]);
    expect("Copying cards".match(finder(terms("copy")))).toEqual(["Copy"]);
    for (const q of ["", "   ", "???", "(", "[a", "\\", "<b>", "the"]) expect(() => search(all, q)).not.toThrow();
    expect(search(all, "zzzqqq")).toEqual([]);
  });
});
