// Full-text search over the articles, section by section, in the browser.
import { textOf, type Article, type Block } from "./parse";

export interface Section {
  article: Article;
  /** Empty for what comes before the first heading. */
  heading: string;
  id: string;
  text: string;
}

export interface Hit {
  section: Section;
  score: number;
  /** A piece of the text around the first word found. */
  excerpt: string;
}

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[’‘]/g, "'");

export function sections(articles: Article[]): Section[] {
  return articles.flatMap((article) => {
    const out: Section[] = [];
    let heading = "";
    let id = "";
    let blocks: Block[] = [];
    const flush = () => {
      const text = textOf(blocks);
      if (text || !heading) out.push({ article, heading, id, text });
      blocks = [];
    };
    for (const b of article.blocks) {
      if (b.t === "h") {
        flush();
        heading = b.text;
        id = b.id;
      } else blocks.push(b);
    }
    flush();
    return out;
  });
}

// Words that say nothing about what is looked for.
const FILLER = new Set("a an the to of in on for is are do does did how what where when why can i my me it and or with be this that you your".split(" "));

/** The words to look for; "labels" also finds "label", "copying" finds "copy". */
export function terms(query: string): string[] {
  const words = fold(query)
    .split(/[^\p{L}\p{N}.+-]+/u)
    .map((w) => w.replace(/^[.+-]+|[.+-]+$/g, ""))
    .filter(Boolean);
  const useful = words.filter((w) => !FILLER.has(w));
  return (useful.length ? useful : words).map((w) => (w.length > 4 ? w.replace(/(ing|ies|es|ed|s)$/, "") : w)).filter((w) => w.length > 0);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** At the start of a word: "ex" finds "export", not "index". */
export const finder = (words: string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(escape).join("|")})`, "giu");

const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

function excerpt(text: string, words: string[]): string {
  const at = fold(text).search(finder(words));
  if (text.length <= 170) return text;
  let from = Math.max(0, at - 50);
  if (from > 0) from = text.indexOf(" ", from) + 1;
  const to = text.lastIndexOf(" ", from + 165);
  return `${from > 0 ? "… " : ""}${text.slice(from, to > from ? to : from + 165)}${to < text.length ? " …" : ""}`;
}

export function search(all: Section[], query: string, limit = 20): Hit[] {
  const words = terms(query);
  if (!words.length) return [];
  const res = words.map((w) => finder([w]));
  const scored = all.map((section) => {
    const { article: a, heading, text } = section;
    const parts: [string, number][] = [
      [fold(a.title), heading ? 6 : 14],
      [fold(heading), 9],
      [fold(a.keywords), heading ? 2 : 8],
      [fold(a.summary), heading ? 0.5 : 4],
    ];
    const body = fold(text);
    let score = 0;
    let found = 0;
    // Words found in the section itself, not only in the article's title.
    let own = heading ? 0 : 1;
    for (const re of res) {
      let s = Math.min(3, count(body, re));
      if (s || re.test(parts[1]![0])) own++;
      re.lastIndex = 0;
      for (const [t, weight] of parts) if (count(t, re)) s += weight;
      if (s) found++;
      score += s;
    }
    return { section, score: own ? score : 0, found };
  });
  // Sections with all words; if there are none, those with most of them.
  const most = Math.max(0, ...scored.filter((s) => s.score > 0).map((s) => s.found));
  const perArticle = new Map<string, number>();
  return scored
    .filter((s) => s.score > 0 && s.found === most)
    .sort((x, y) => y.score - x.score)
    .filter(({ section }) => {
      const n = perArticle.get(section.article.slug) ?? 0;
      perArticle.set(section.article.slug, n + 1);
      return n < 3;
    })
    .slice(0, limit)
    .map(({ section, score }) => ({ section, score, excerpt: excerpt(section.heading ? section.text : section.text || section.article.summary, words) }));
}
