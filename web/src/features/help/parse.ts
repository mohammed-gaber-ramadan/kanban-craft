// The Markdown of the Help Center's articles (src/help/en/**/*.md), to a small
// syntax tree. What it knows, and what the marks mean, is in src/help/README.md.
// Everything becomes React text (HelpArticle.tsx), so nothing in it can run.

export type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "kbd"; v: string }
  /** Words on the screen of Kanban Craft; a test looks each one up in the app. */
  | { t: "ui"; v: string }
  /** Words of another program, titles, examples. */
  | { t: "em"; v: string }
  | { t: "link"; to: string; v: string };

export type Callout = "tip" | "note" | "warning";

export type Block =
  | { t: "p"; c: Inline[] }
  | { t: "h"; level: 2 | 3; id: string; text: string }
  | { t: "ul" | "ol"; items: Block[][] }
  | { t: "code"; lang: string; v: string }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] }
  | { t: "callout"; kind: Callout; c: Block[] }
  | { t: "img"; src: string; alt: string };

export interface Article {
  slug: string;
  category: string;
  title: string;
  summary: string;
  keywords: string;
  blocks: Block[];
}

const INLINE = /`([^`]+)`|<kbd>([^<]+)<\/kbd>|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push({ t: "text", v: text.slice(at, m.index) });
    if (m[1] !== undefined) out.push({ t: "code", v: m[1] });
    else if (m[2] !== undefined) out.push({ t: "kbd", v: m[2] });
    else if (m[3] !== undefined) out.push({ t: "ui", v: m[3] });
    else if (m[4] !== undefined) out.push({ t: "em", v: m[4] });
    else out.push({ t: "link", v: m[5]!, to: m[6]! });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ t: "text", v: text.slice(at) });
  return out;
}

export const headingId = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’'“”"]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");

const ITEM = /^([-*]|\d+\.)\s+/;
const STARTS = /^(#{2,3}\s|```|>|\||!\[)/;

export function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  const take = (while_: (line: string) => boolean) => {
    const from = i;
    while (i < lines.length && while_(lines[i]!)) i++;
    return lines.slice(from, i);
  };
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
    } else if (line.startsWith("```")) {
      i++;
      const v = take((l) => !l.startsWith("```")).join("\n");
      i++;
      blocks.push({ t: "code", lang: line.slice(3).trim(), v });
    } else if (/^#{2,3}\s/.test(line)) {
      const text = line.replace(/^#+\s+/, "").trim();
      blocks.push({ t: "h", level: line.startsWith("###") ? 3 : 2, id: headingId(text), text });
      i++;
    } else if (line.startsWith("![")) {
      const m = /^!\[([^\]]+)\]\(([\w-]+\.webp)\)$/.exec(line.trim());
      if (!m) throw new Error(`Not a picture: ${line}`);
      blocks.push({ t: "img", alt: m[1]!, src: m[2]! });
      i++;
    } else if (line.startsWith(">")) {
      const inside = take((l) => l.startsWith(">")).map((l) => l.replace(/^>\s?/, ""));
      const kind = /^\[!(TIP|NOTE|WARNING)\]$/.exec(inside[0]!.trim())?.[1];
      if (!kind) throw new Error(`Start a box with [!TIP], [!NOTE] or [!WARNING]: ${inside[0]}`);
      blocks.push({ t: "callout", kind: kind.toLowerCase() as Callout, c: parseBlocks(inside.slice(1)) });
    } else if (line.startsWith("|")) {
      const rows = take((l) => l.startsWith("|")).map((l) =>
        l
          .trim()
          .slice(1, -1)
          .split("|")
          .map((cell) => parseInline(cell.trim())),
      );
      // The second row is the |---| line.
      blocks.push({ t: "table", head: rows[0]!, rows: rows.slice(2) });
    } else if (ITEM.test(line)) {
      const items: Block[][] = [];
      const ordered = /^\d/.test(line);
      while (i < lines.length && ITEM.test(lines[i]!) && /^\d/.test(lines[i]!) === ordered) {
        const mark = ITEM.exec(lines[i]!)![0].length;
        const own = [lines[i++]!.slice(mark)];
        // What is indented belongs to the item: more text, code, a picture.
        own.push(...take((l) => l.startsWith("  ") || (!l.trim() && !!lines[i + 1]?.startsWith("  "))).map((l) => l.replace(/^ {2,3}/, "")));
        while (!lines[i]?.trim() && ITEM.test(lines[i + 1] ?? "") && /^\d/.test(lines[i + 1]!) === ordered) i++;
        items.push(parseBlocks(own));
      }
      blocks.push({ t: ordered ? "ol" : "ul", items });
    } else {
      const text = [lines[i++]!, ...take((l) => !!l.trim() && !STARTS.test(l) && !ITEM.test(l))];
      blocks.push({ t: "p", c: parseInline(text.map((l) => l.trim()).join(" ")) });
    }
  }
  return blocks;
}

/** `path` is like `…/en/2-people/3-private-boards.md`: numbers give the order. */
export function parseArticle(path: string, source: string): Article {
  const [category, file] = path.split("/").slice(-2) as [string, string];
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const end = lines.indexOf("---", 1);
  if (lines[0] !== "---" || end < 0) throw new Error(`${path} must start with title, summary and keywords`);
  const head = Object.fromEntries(lines.slice(1, end).map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));
  for (const k of ["title", "summary", "keywords"]) if (!head[k]) throw new Error(`${path} has no ${k}`);
  return {
    slug: file.replace(/^\d+-|\.md$/g, ""),
    category: category.replace(/^\d+-/, ""),
    title: head.title!,
    summary: head.summary!,
    keywords: head.keywords!,
    blocks: parseBlocks(lines.slice(end + 1)),
  };
}

export const plain = (c: Inline[]) => c.map((n) => n.v).join("");

/** The text of blocks, as it is searched and shown in results. */
export function textOf(blocks: Block[]): string {
  return blocks
    .map((b) => {
      switch (b.t) {
        case "p":
          return plain(b.c);
        case "h":
          return b.text;
        case "ul":
        case "ol":
          return b.items.map(textOf).join(" ");
        case "code":
          return b.v;
        case "table":
          return [b.head, ...b.rows].map((r) => r.map(plain).join(" · ")).join(" ");
        case "callout":
          return textOf(b.c);
        case "img":
          return "";
      }
    })
    .filter(Boolean)
    .join(" ");
}
