// Every article of the Help Center, in reading order. They are plain Markdown
// files in src/help/en and part of this lazily loaded chunk, so the Help Center
// needs no internet and adds nothing to the board's first download.
import categoriesJson from "@/help/en/categories.json";
import picturesJson from "@/help/en/pictures.json";
import { parseArticle, type Article } from "./parse";

const files = import.meta.glob<string>("@/help/en/*/*.md", { query: "?raw", import: "default", eager: true });

/** 2-lists before 10-export. */
const byNumber = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

export const ARTICLES: Article[] = Object.keys(files)
  .sort(byNumber)
  .map((path) => parseArticle(path, files[path]!));

export const CATEGORIES: { id: string; title: string; summary: string }[] = categoriesJson;

/** Width and height of each picture, written by e2e/help-pictures.spec.ts. */
export const PICTURES: Record<string, number[]> = picturesJson;

/** Articles that got another name, so that old links and bookmarks still work. */
const RENAMED: Record<string, string> = { "project-agent": "crafty" };

export const articleBySlug = (slug: string) => ARTICLES.find((a) => a.slug === (RENAMED[slug] ?? slug));
export const inCategory = (id: string) => ARTICLES.filter((a) => a.category === id);
