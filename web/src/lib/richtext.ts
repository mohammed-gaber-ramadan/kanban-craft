// Turns the rich-text editor's content (a contentEditable element) back into the
// stored Markdown subset (lib/markdown.tsx). Only known elements become
// formatting; anything else contributes its text. Unsafe links and images are
// dropped, so the stored text can never carry markup the renderer wouldn't
// accept anyway.
import { safeHref, safeImageSrc } from "./markdown";

type Mark = "strong" | "em" | "u" | "del" | "code";

const WRAP: Record<Mark, string> = { strong: "**", em: "*", u: "++", del: "~~", code: "`" };

function markOf(el: Element): Mark | null {
  switch (el.tagName) {
    case "B":
    case "STRONG":
      return "strong";
    case "I":
    case "EM":
      return "em";
    case "U":
      return "u";
    case "S":
    case "DEL":
    case "STRIKE":
      return "del";
    case "CODE":
      return "code";
  }
  // Browsers sometimes express formatting as inline styles.
  const style = (el as HTMLElement).style;
  if (style) {
    if (style.fontWeight === "bold" || Number(style.fontWeight) >= 600) return "strong";
    if (style.fontStyle === "italic") return "em";
    if (style.textDecoration.includes("underline")) return "u";
    if (style.textDecoration.includes("line-through")) return "del";
  }
  return null;
}

/** Inline content of a node as Markdown. */
function inlineOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\u00a0/g, " ");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as Element;
  if (el.tagName === "BR") return "\n";
  if (el.tagName === "IMG") {
    const src = safeImageSrc(el.getAttribute("src") ?? "");
    return src ? `![${(el.getAttribute("alt") ?? "").replace(/[[\]]/g, "")}](${src})` : "";
  }
  const mention = el.getAttribute("data-mention");
  if (mention && /^[0-9a-f-]{36}$/i.test(mention)) {
    const name = (el.textContent ?? "").replace(/^@/, "").replace(/[[\]]/g, "").trim() || "member";
    return `@[${name}](user:${mention.toLowerCase()})`;
  }
  const children = Array.from(el.childNodes).map(inlineOf).join("");
  if (el.tagName === "A") {
    const href = safeHref(el.getAttribute("href") ?? "");
    const text = children.trim();
    if (!href) return children;
    return `[${text || href}](${href})`;
  }
  const mark = markOf(el);
  if (mark) {
    const trimmed = children.trim();
    if (!trimmed) return children;
    // Keep surrounding spaces outside the markers (`** bold**` isn't bold).
    const lead = children.match(/^\s*/)![0];
    const trail = children.match(/\s*$/)![0];
    const w = WRAP[mark];
    return `${lead}${w}${trimmed}${w}${trail}`;
  }
  return children;
}

const BLOCKS = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "PRE", "BLOCKQUOTE", "HR"]);

function clean(text: string): string {
  return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Block content of a container: one Markdown block per child block. */
function blocksOf(container: Element): string[] {
  const out: string[] = [];
  let inlineBuf = "";
  const flush = () => {
    const t = clean(inlineBuf);
    if (t) out.push(t);
    inlineBuf = "";
  };
  for (const node of Array.from(container.childNodes)) {
    if (node.nodeType === Node.ELEMENT_NODE && BLOCKS.has((node as Element).tagName)) {
      flush();
      const el = node as Element;
      switch (el.tagName) {
        case "H1":
        case "H2":
        case "H3":
        case "H4":
        case "H5":
        case "H6": {
          const level = Math.min(3, Number(el.tagName[1]));
          const text = clean(inlineOf(el)).replace(/\n/g, " ");
          if (text) out.push(`${"#".repeat(level)} ${text}`);
          break;
        }
        case "UL":
        case "OL": {
          const items = Array.from(el.children).filter((c) => c.tagName === "LI");
          const lines = items
            .map((li, i) => {
              const text = clean(inlineOf(li)).replace(/\n/g, " ");
              return text ? `${el.tagName === "OL" ? `${i + 1}.` : "-"} ${text}` : "";
            })
            .filter(Boolean);
          if (lines.length) out.push(lines.join("\n"));
          break;
        }
        case "PRE": {
          const code = (el.textContent ?? "").replace(/\u00a0/g, " ").replace(/\n+$/, "");
          if (code.trim()) out.push("```\n" + code.replace(/```/g, "ˋˋˋ") + "\n```");
          break;
        }
        case "BLOCKQUOTE": {
          const text = clean(inlineOf(el));
          if (text) out.push(text.split("\n").map((l) => `> ${l}`).join("\n"));
          break;
        }
        case "HR":
          out.push("---");
          break;
        default: {
          // P / DIV / LI: nested blocks are flattened.
          const hasBlocks = Array.from(el.children).some((c) => BLOCKS.has(c.tagName));
          if (hasBlocks) out.push(...blocksOf(el));
          else {
            const text = clean(inlineOf(el));
            if (text) out.push(text);
          }
        }
      }
    } else {
      inlineBuf += inlineOf(node);
    }
  }
  flush();
  return out;
}

/** The editor's content as stored Markdown. */
export function htmlToMarkdown(root: Element): string {
  return blocksOf(root).join("\n\n");
}
