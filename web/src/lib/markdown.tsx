// A small, safe Markdown engine for card descriptions and comments.
//
// Descriptions and comments are *stored* as this Markdown subset (existing
// descriptions keep working unchanged). The rich-text editor shows them as
// formatted text and turns them back into Markdown on save (lib/richtext.ts).
//
// Safe by construction:
// * one parser produces a small syntax tree; React output escapes all text, and
//   the HTML output (used only to seed the editor) escapes every text and
//   attribute itself — raw HTML in the source is always shown as text;
// * links only for http(s) and mailto URLs; images only from this app's own
//   attachment downloads (the CSP allows no other images anyway);
// * mentions are `@[Name](user:<uuid>)` tokens, shown as a name chip.
//
// Supported: # headings (1–3), paragraphs, - / * / 1. lists, > quotes,
// ``` code blocks, --- rules, **bold**, *italic* / _italic_, ++underline++,
// ~~strike~~, `code`, [text](https://link), ![alt](attachment image), mentions.
import { Fragment, type ReactNode } from "react";

const SAFE_URL = /^(https?:\/\/|mailto:)[^\s<>"']+$/i;
const MENTION_ID = /^user:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
/** Attachment downloads of this app: `…api/workspaces/<id>/boards/<id>/cards/<id>/attachments/<id>/file`. */
const ATTACHMENT_IMG = /^(?:[a-z]+:\/\/[^/\s]+)?\/?(?:[\w./-]*\/)?api\/workspaces\/[0-9a-f-]{36}\/boards\/[0-9a-f-]{36}\/cards\/[0-9a-f-]{36}\/attachments\/[0-9a-f-]{36}\/file$/i;

export function safeHref(raw: string): string | null {
  const url = raw.trim();
  if (!SAFE_URL.test(url)) return null;
  try {
    const parsed = new URL(url);
    return ["http:", "https:", "mailto:"].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

/** An image source the app may show: only its own attachment downloads, same origin. */
export function safeImageSrc(raw: string): string | null {
  const src = raw.trim();
  if (!ATTACHMENT_IMG.test(src)) return null;
  try {
    const base = typeof document !== "undefined" ? document.baseURI : "http://localhost/";
    const parsed = new URL(src, base);
    if (parsed.origin !== new URL(base).origin || parsed.search || parsed.hash) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------- syntax

export type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "strong" | "em" | "del" | "u"; c: Inline[] }
  | { t: "link"; href: string; c: Inline[] }
  | { t: "img"; src: string; alt: string }
  | { t: "mention"; id: string; name: string };

export type Block =
  | { t: "p"; c: Inline[] }
  | { t: "h"; level: 1 | 2 | 3; c: Inline[] }
  | { t: "ul" | "ol"; items: Inline[][] }
  | { t: "quote"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "hr" };

type Rule = { re: RegExp; make: (m: RegExpExecArray) => Inline };

const RULES: Rule[] = [
  { re: /`([^`]+)`/, make: (m) => ({ t: "code", v: m[1]! }) },
  {
    re: /!\[([^\]]*)\]\(([^)\s]+)\)/,
    make: (m) => {
      const src = safeImageSrc(m[2]!);
      return src ? { t: "img", src, alt: m[1]! } : { t: "text", v: m[0] };
    },
  },
  {
    re: /@\[([^\]]+)\]\(([^)\s]+)\)/,
    make: (m) => {
      const id = MENTION_ID.exec(m[2]!)?.[1];
      return id ? { t: "mention", id: id.toLowerCase(), name: m[1]! } : { t: "text", v: m[0] };
    },
  },
  {
    re: /\[([^\]]+)\]\(([^)\s]+)\)/,
    make: (m) => {
      const href = safeHref(m[2]!);
      return href ? { t: "link", href, c: parseInline(m[1]!) } : { t: "text", v: m[0] };
    },
  },
  { re: /\*\*([^*]+)\*\*/, make: (m) => ({ t: "strong", c: parseInline(m[1]!) }) },
  { re: /\+\+([^+]+)\+\+/, make: (m) => ({ t: "u", c: parseInline(m[1]!) }) },
  { re: /~~([^~]+)~~/, make: (m) => ({ t: "del", c: parseInline(m[1]!) }) },
  { re: /(?<![\w*])\*([^*\s][^*]*)\*(?![\w*])/, make: (m) => ({ t: "em", c: parseInline(m[1]!) }) },
  { re: /(?<![\w_])_([^_\s][^_]*)_(?![\w_])/, make: (m) => ({ t: "em", c: parseInline(m[1]!) }) },
];

/** Inline Markdown to nodes, earliest match first. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let rest = text;
  while (rest.length > 0) {
    let best: { idx: number; m: RegExpExecArray; rule: Rule } | null = null;
    for (const rule of RULES) {
      const m = rule.re.exec(rest);
      if (m && (best === null || m.index < best.idx)) best = { idx: m.index, m, rule };
    }
    if (!best) {
      out.push({ t: "text", v: rest });
      break;
    }
    if (best.idx > 0) out.push({ t: "text", v: rest.slice(0, best.idx) });
    out.push(best.rule.make(best.m));
    rest = rest.slice(best.idx + best.m[0].length);
  }
  return out;
}

const isList = (l: string) => /^\s*([-*]|\d+\.)\s+/.test(l);

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) buf.push(lines[i++]!);
      i++;
      blocks.push({ t: "code", v: buf.join("\n") });
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push({ t: "h", level: h[1]!.length as 1 | 2 | 3, c: parseInline(h[2]!) });
      i++;
      continue;
    }
    if (/^\s*([-*_])\1\1+\s*$/.test(line)) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }
    if (line.startsWith(">")) {
      const buf: string[] = [];
      while (i < lines.length && lines[i]!.startsWith(">")) buf.push(lines[i++]!.replace(/^>\s?/, ""));
      blocks.push({ t: "quote", c: parseInline(buf.join(" ")) });
      continue;
    }
    if (isList(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: Inline[][] = [];
      while (i < lines.length && isList(lines[i]!)) items.push(parseInline(lines[i++]!.replace(/^\s*([-*]|\d+\.)\s+/, "")));
      blocks.push({ t: ordered ? "ol" : "ul", items });
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== "" && !/^(#{1,3}\s|```|>)/.test(lines[i]!) && !isList(lines[i]!)) {
      buf.push(lines[i++]!);
    }
    blocks.push({ t: "p", c: parseInline(buf.join("\n")) });
  }
  return blocks;
}

// -------------------------------------------------------------- React output

function renderInline(nodes: Inline[], key: string): ReactNode[] {
  return nodes.map((n, i) => {
    const k = `${key}-${i}`;
    switch (n.t) {
      case "text":
        return <Fragment key={k}>{n.v}</Fragment>;
      case "code":
        return (
          <code key={k} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
            {n.v}
          </code>
        );
      case "strong":
        return <strong key={k}>{renderInline(n.c, k)}</strong>;
      case "em":
        return <em key={k}>{renderInline(n.c, k)}</em>;
      case "del":
        return <del key={k}>{renderInline(n.c, k)}</del>;
      case "u":
        return <u key={k}>{renderInline(n.c, k)}</u>;
      case "link":
        return (
          <a key={k} href={n.href} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline underline-offset-2">
            {renderInline(n.c, k)}
          </a>
        );
      case "img":
        return <img key={k} src={n.src} alt={n.alt} loading="lazy" className="my-1 max-h-80 max-w-full rounded-md border" />;
      case "mention":
        return (
          <span key={k} className="rounded bg-primary/12 px-1 font-medium text-primary" data-mention={n.id}>
            @{n.name}
          </span>
        );
    }
  });
}

/** Inline Markdown to React nodes (titles and short texts). */
export function inline(text: string, keyPrefix = "i"): ReactNode[] {
  return renderInline(parseInline(text), keyPrefix);
}

export function Markdown({ source, className }: { source: string; className?: string }) {
  const blocks = parseBlocks(source);
  return (
    <div className={className ?? "space-y-2 text-sm leading-relaxed break-words"} dir="auto">
      {blocks.map((b, i) => {
        const k = `b${i}`;
        switch (b.t) {
          case "code":
            return (
              <pre key={k} className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs" dir="ltr">
                <code>{b.v}</code>
              </pre>
            );
          case "h": {
            const cls = b.level === 1 ? "text-lg font-semibold" : b.level === 2 ? "text-base font-semibold" : "text-sm font-semibold";
            const Tag = (b.level === 1 ? "h3" : b.level === 2 ? "h4" : "h5") as "h3" | "h4" | "h5";
            return (
              <Tag key={k} className={cls}>
                {renderInline(b.c, k)}
              </Tag>
            );
          }
          case "hr":
            return <hr key={k} className="border-border" />;
          case "quote":
            return (
              <blockquote key={k} className="border-s-4 border-border ps-3 text-muted-foreground">
                {renderInline(b.c, k)}
              </blockquote>
            );
          case "ul":
          case "ol": {
            const items = b.items.map((it, j) => <li key={`${k}-${j}`}>{renderInline(it, `${k}-${j}`)}</li>);
            return b.t === "ol" ? (
              <ol key={k} className="list-decimal space-y-1 ps-5">
                {items}
              </ol>
            ) : (
              <ul key={k} className="list-disc space-y-1 ps-5">
                {items}
              </ul>
            );
          }
          case "p":
            return (
              <p key={k} className="whitespace-pre-wrap">
                {renderInline(b.c, k)}
              </p>
            );
        }
      })}
    </div>
  );
}

// ------------------------------------------------------------ HTML (editor)

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function inlineHtml(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.t) {
        case "text":
          return escapeHtml(n.v).replace(/\n/g, "<br>");
        case "code":
          return `<code>${escapeHtml(n.v)}</code>`;
        case "strong":
          return `<strong>${inlineHtml(n.c)}</strong>`;
        case "em":
          return `<em>${inlineHtml(n.c)}</em>`;
        case "del":
          return `<s>${inlineHtml(n.c)}</s>`;
        case "u":
          return `<u>${inlineHtml(n.c)}</u>`;
        case "link":
          return `<a href="${escapeHtml(n.href)}">${inlineHtml(n.c)}</a>`;
        case "img":
          return `<img src="${escapeHtml(n.src)}" alt="${escapeHtml(n.alt)}">`;
        case "mention":
          return `<span data-mention="${escapeHtml(n.id)}" contenteditable="false">@${escapeHtml(n.name)}</span>`;
      }
    })
    .join("");
}

/** Markdown to escaped HTML for the rich-text editor's initial content. */
export function markdownToHtml(source: string): string {
  return parseBlocks(source)
    .map((b) => {
      switch (b.t) {
        case "p":
          return `<p>${inlineHtml(b.c)}</p>`;
        case "h":
          return `<h${b.level}>${inlineHtml(b.c)}</h${b.level}>`;
        case "ul":
        case "ol":
          return `<${b.t}>${b.items.map((it) => `<li>${inlineHtml(it)}</li>`).join("")}</${b.t}>`;
        case "quote":
          return `<blockquote>${inlineHtml(b.c)}</blockquote>`;
        case "code":
          return `<pre>${escapeHtml(b.v)}</pre>`;
        case "hr":
          return "<hr>";
      }
    })
    .join("");
}

/** User ids mentioned in a Markdown body. */
export function mentionIds(source: string): string[] {
  const ids = new Set<string>();
  for (const m of source.matchAll(/@\[[^\]]+\]\(user:([0-9a-f-]{36})\)/gi)) ids.add(m[1]!.toLowerCase());
  return [...ids];
}
