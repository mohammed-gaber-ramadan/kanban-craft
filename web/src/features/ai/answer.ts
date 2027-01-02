// An answer of Crafty is untrusted text. A few marks in it (bold, headings,
// lists, tables) become structure; everything else stays the text it is, and
// the only things that become links are those the server said it was about:
// cards (C), checklist items (I), boards (B) and workspaces (W).
import type { Source } from "@/lib/api-ai";

export type Piece = { text: string; bold?: true } | { source: Source };
export type Line = Piece[];
export type Block = { kind: "text" | "bullets" | "heading"; lines: Line[] } | { kind: "numbers"; from: number; lines: Line[] } | { kind: "table"; head: Line[]; rows: Line[][] };

function refs(text: string, sources: ReadonlyMap<string, Source>, bold: boolean): Piece[] {
  const out: Piece[] = [];
  // Also "[C1, C2]", as models like to write it.
  for (const part of text.split(/(\[[CIBW]\d+(?:\s*[,;]\s*[CIBW]\d+)*\])/)) {
    const known = /^\[[CIBW]\d/.test(part) ? (part.match(/[CIBW]\d+/g) ?? []).flatMap((r) => sources.get(r) ?? []) : [];
    const last = out.at(-1);
    if (known.length) out.push(...known.map((source) => ({ source })));
    else if (last && "text" in last) last.text += part;
    else if (part) out.push(bold ? { text: part, bold } : { text: part });
  }
  return out;
}

export function pieces(text: string, sources: ReadonlyMap<string, Source>): Piece[] {
  return text.split(/(\*\*(?=\S)(?:(?!\*\*).)+?\*\*)/).flatMap((part) => (/^\*\*.+\*\*$/.test(part) ? refs(part.slice(2, -2), sources, true) : refs(part, sources, false)));
}

const cells = (row: string) =>
  row
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
const RULE = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;

export function blocks(text: string, sources: ReadonlyMap<string, Source>): Block[] {
  const out: Block[] = [];
  const lines = text.split("\n").map((l) => l.trim());
  let open = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line || /^([-*_])\1{2,}$/.test(line)) {
      open = false;
      continue;
    }
    if (line.startsWith("|") && lines[i + 1]?.includes("|") && RULE.test(lines[i + 1]!)) {
      const head = cells(line);
      const rows: Line[][] = [];
      for (i += 2; lines[i]?.startsWith("|"); i++) {
        const row = cells(lines[i]!);
        rows.push(head.map((_, c) => pieces(row[c] ?? "", sources)));
      }
      i--;
      out.push({ kind: "table", head: head.map((c) => pieces(c, sources)), rows });
      open = false;
      continue;
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      out.push({ kind: "heading", lines: [pieces(heading[1]!.replaceAll("**", ""), sources)] });
      open = false;
      continue;
    }
    const bullet = /^[-•*]\s+(.*)$/.exec(line);
    const number = /^(\d{1,2})[.)]\s+(.*)$/.exec(line);
    const kind = bullet ? "bullets" : number ? "numbers" : "text";
    const content = pieces(bullet?.[1] ?? number?.[2] ?? line, sources);
    const last = out.at(-1);
    if (last && open && last.kind === kind) last.lines.push(content);
    else out.push(kind === "numbers" ? { kind, from: Number(number![1]), lines: [content] } : { kind, lines: [content] });
    open = true;
  }
  return out;
}

/** What an answer names, each once, in the order it names them. */
export function named(text: string, sources: ReadonlyMap<string, Source>): Source[] {
  const all = pieces(text, sources).flatMap((p) => ("source" in p ? [p.source] : []));
  return [...new Set(all)];
}

/** For the clipboard: without the marks and references only this page understands. */
export const copied = (text: string) =>
  text
    .replace(/ ?\[[CIBW]\d+(?:\s*[,;]\s*[CIBW]\d+)*\]/g, "")
    .replaceAll("**", "")
    .replace(/^#{1,6}\s+/gm, "")
    .trim();

export const cardAddress = (ws: string, s: Pick<Source, "board_id" | "id">) => `/w/${ws}/b/${s.board_id}/c/${s.id}`;

/** Where something is. A checklist item is on its card. */
export function addressOf(ws: string, s: Source): string {
  const at = s.workspace_id ?? ws;
  if (s.kind === "workspace") return `/w/${s.id}`;
  return s.kind === "board" ? `/w/${at}/b/${s.id}` : cardAddress(at, s);
}
