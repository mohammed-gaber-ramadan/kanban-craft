// The Help Center: categories, articles and full-text search. It is one lazily
// loaded page that works without internet, also before signing in.
//
//   #/help                     everything by category
//   #/help?q=labels            search results
//   #/help/<article>?at=<id>   an article, at a heading
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BotIcon,
  ChevronRightIcon,
  Columns3Icon,
  LayoutDashboardIcon,
  LifeBuoyIcon,
  PaletteIcon,
  RocketIcon,
  SearchIcon,
  UsersIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { useText } from "@/features/v3/text";
import { Link, navigate, usePath } from "@/lib/router";
import { cn } from "@/lib/utils";
import { ARTICLES, CATEGORIES, articleBySlug, inCategory } from "./articles";
import { ArticleBody } from "./HelpArticle";
import { finder, search, sections, terms, type Hit } from "./search";
import type { Article } from "./parse";

const ICONS: Record<string, typeof RocketIcon> = {
  start: RocketIcon,
  people: UsersIcon,
  cards: Columns3Icon,
  views: LayoutDashboardIcon,
  automate: ZapIcon,
  look: PaletteIcon,
  ai: BotIcon,
  care: LifeBuoyIcon,
};

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-ring";

export default function HelpPage() {
  const { t } = useText();
  const path = usePath();
  const [bare = "", params] = path.split("?");
  const slug = decodeURIComponent(bare.replace(/^\/help\/?/, ""));
  const query = new URLSearchParams(params).get("q") ?? "";
  const at = new URLSearchParams(params).get("at");
  const article = slug ? articleBySlug(slug) : undefined;
  const center = t("shell.help");

  useEffect(() => {
    document.title = article ? `${article.title} · ${center} · Kanban Craft` : `${center} · Kanban Craft`;
  }, [article, center]);

  // A new page starts at its top, a link to a heading at that heading.
  useEffect(() => {
    if (query) return;
    const heading = at ? document.getElementById(at) : null;
    if (!heading) {
      // Not returned: newer browsers answer with a promise, which isn't a clean-up.
      window.scrollTo({ top: 0 });
      return;
    }
    heading.scrollIntoView({ block: "start" });
    // After the app's own focus on its main region.
    const later = window.setTimeout(() => heading.focus({ preventScroll: true }));
    return () => window.clearTimeout(later);
  }, [slug, at, query]);

  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-1 content-start gap-x-8 gap-y-5 p-4 sm:p-6 lg:grid-cols-[14rem_minmax(0,1fr)]" data-testid="help">
      <header className="flex flex-wrap items-center justify-between gap-3 lg:col-span-2">
        <Link to="/help" className={cn("flex min-h-9 items-center gap-2 rounded-md font-semibold", FOCUS)}>
          <LifeBuoyIcon className="size-5 text-primary" aria-hidden="true" />
          {center}
        </Link>
        <SearchBox query={query} />
      </header>
      <Contents current={slug} />
      <div className="min-w-0">{query ? <Results query={query} /> : article ? <Reading article={article} /> : slug ? <Missing /> : <Overview />}</div>
    </div>
  );
}

function SearchBox({ query }: { query: string }) {
  const { tt } = useText();
  const [text, setText] = useState(query);
  const [known, setKnown] = useState(query);
  // The address changed by itself: a link, or the browser's back button.
  if (known !== query) {
    setKnown(query);
    if (text.trim() !== query) setText(query);
  }
  const label = tt("help.search", "Search the help");
  const change = (value: string) => {
    setText(value);
    const q = value.trim();
    // Only the first letter makes a step to go back from; more letters replace it.
    if (q !== query) navigate(q ? `/help?q=${encodeURIComponent(q)}` : "/help", { replace: !!query });
  };
  return (
    <form role="search" className="relative w-full sm:max-w-sm" onSubmit={(e) => e.preventDefault()}>
      <SearchIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input
        value={text}
        onChange={(e) => change(e.target.value)}
        type="text"
        enterKeyHint="search"
        aria-label={label}
        placeholder={label}
        maxLength={100}
        autoComplete="off"
        className="h-11 ps-9 pe-11"
        data-testid="help-search"
      />
      {text && (
        <button
          type="button"
          onClick={() => change("")}
          aria-label={tt("help.clear", "Clear the search")}
          className={cn("absolute end-1 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-muted", FOCUS)}
        >
          <XIcon className="size-4" aria-hidden="true" />
        </button>
      )}
    </form>
  );
}

function ContentsList({ current }: { current: string }) {
  const { tt } = useText();
  const category = articleBySlug(current)?.category;
  return (
    <nav aria-label={tt("help.contents", "Help articles")} className="grid gap-0.5 text-sm" data-testid="help-contents">
      {CATEGORIES.map((c) => (
        // The key folds the others again when another category is opened.
        <details key={`${c.id}-${c.id === category}`} open={c.id === category} className="group/cat">
          <summary
            className={cn(
              "flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-md px-2 font-medium hover:bg-muted pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden",
              FOCUS,
            )}
          >
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/cat:rotate-90" aria-hidden="true" />
            {c.title}
          </summary>
          <ul className="ms-3.5 grid border-s py-1 ps-1.5">
            {inCategory(c.id).map((a) => (
              <li key={a.slug}>
                <Link
                  to={`/help/${a.slug}`}
                  aria-current={a.slug === current ? "page" : undefined}
                  className={cn(
                    "flex min-h-8 items-center rounded-md px-2 py-1 pointer-coarse:min-h-11",
                    FOCUS,
                    a.slug === current ? "bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {a.title}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </nav>
  );
}

/** All articles: beside the page on a wide screen, folded above it on a small one. */
function Contents({ current }: { current: string }) {
  const { tt } = useText();
  return (
    <>
      <div className="sticky top-20 hidden max-h-[calc(100dvh-6rem)] self-start overflow-y-auto p-0.5 lg:block">
        <ContentsList current={current} />
      </div>
      {current && (
        <details key={current} className="rounded-lg border lg:hidden" data-testid="help-contents-small">
          <summary className={cn("flex min-h-11 cursor-pointer items-center px-3 text-sm font-medium", FOCUS)}>{tt("help.all", "All articles")}</summary>
          <div className="border-t p-2">
            <ContentsList current={current} />
          </div>
        </details>
      )}
    </>
  );
}

function Overview() {
  const { tt } = useText();
  return (
    <div className="grid gap-5">
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{tt("help.welcome", "How can we help?")}</h1>
        <p className="max-w-prose text-sm text-muted-foreground">
          {tt("help.intro", "Everything about Kanban Craft, from the first start to AI assistants. It is part of the app, so it also works without internet.")}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {CATEGORIES.map((c) => {
          const Icon = ICONS[c.id] ?? LifeBuoyIcon;
          return (
            <section key={c.id} aria-labelledby={`cat-${c.id}`} className="rounded-xl border bg-card p-4" data-testid="help-category">
              <h2 id={`cat-${c.id}`} className="flex items-center gap-2 font-semibold">
                <Icon className="size-4 text-primary" aria-hidden="true" />
                {c.title}
              </h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{c.summary}</p>
              <ul className="mt-2 grid text-sm">
                {inCategory(c.id).map((a) => (
                  <li key={a.slug}>
                    <Link to={`/help/${a.slug}`} className={cn("-mx-2 flex min-h-8 items-center rounded-md px-2 py-1 hover:bg-muted hover:underline pointer-coarse:min-h-11", FOCUS)}>
                      {a.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function Reading({ article }: { article: Article }) {
  const { tt } = useText();
  const category = CATEGORIES.find((c) => c.id === article.category);
  const headings = article.blocks.flatMap((b) => (b.t === "h" && b.level === 2 ? [b] : []));
  const index = ARTICLES.indexOf(article);
  const previous = ARTICLES[index - 1];
  const next = ARTICLES[index + 1];
  const onThisPage = tt("help.onThisPage", "On this page");
  return (
    <article className="max-w-[46rem]" aria-labelledby="help-article-title" data-testid="help-article">
      <p className="text-xs font-medium text-muted-foreground">{category?.title}</p>
      <h1 id="help-article-title" className="mt-0.5 text-2xl font-semibold tracking-tight">
        {article.title}
      </h1>
      <p className="mt-1 mb-4 text-muted-foreground">{article.summary}</p>
      {headings.length > 2 && (
        <nav aria-label={onThisPage} className="mb-4 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
          <p className="text-xs font-semibold text-muted-foreground">{onThisPage}</p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5">
            {headings.map((h) => (
              <li key={h.id}>
                <Link to={`/help/${article.slug}?at=${h.id}`} className={cn("inline-flex min-h-7 items-center rounded-sm underline-offset-2 hover:underline pointer-coarse:min-h-11", FOCUS)}>
                  {h.text}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <ArticleBody article={article} />
      <nav aria-label={tt("help.more", "More articles")} className="mt-8 grid gap-2 border-t pt-4 sm:grid-cols-2">
        {previous ? (
          <Neighbour article={previous} word={tt("help.previous", "Previous")}>
            <ArrowLeftIcon className="size-4 shrink-0" aria-hidden="true" />
          </Neighbour>
        ) : (
          <span className="hidden sm:block" />
        )}
        {next && (
          <Neighbour article={next} word={tt("help.next", "Next")} end>
            <ArrowRightIcon className="size-4 shrink-0" aria-hidden="true" />
          </Neighbour>
        )}
      </nav>
    </article>
  );
}

function Neighbour({ article, word, end, children }: { article: Article; word: string; end?: boolean; children: ReactNode }) {
  return (
    <Link to={`/help/${article.slug}`} className={cn("flex items-center gap-3 rounded-lg border p-3 hover:bg-muted", FOCUS, end && "flex-row-reverse text-end")}>
      {children}
      <span className="min-w-0 text-sm">
        <span className="block text-xs text-muted-foreground">{word}</span>
        <span className="font-medium">{article.title}</span>
      </span>
    </Link>
  );
}

function Missing() {
  const { tt } = useText();
  return (
    <div className="grid justify-items-start gap-2" data-testid="help-missing">
      <h1 className="text-xl font-semibold">{tt("help.missing", "This article doesn’t exist")}</h1>
      <p className="text-sm text-muted-foreground">{tt("help.missingText", "It may have been renamed. Search for it above, or look through all articles.")}</p>
      <Link to="/help" className={cn("rounded-sm text-sm text-primary underline underline-offset-2", FOCUS)}>
        {tt("help.all", "All articles")}
      </Link>
    </div>
  );
}

const ALL = sections(ARTICLES);

function Results({ query }: { query: string }) {
  const { tt } = useText();
  const hits = useMemo(() => search(ALL, query), [query]);
  const marked = useMemo(() => finder(terms(query)), [query]);
  return (
    <div className="grid gap-3" data-testid="help-results">
      <h1 className="text-xl font-semibold wrap-anywhere">{tt("help.resultsFor", "Results for “{{query}}”", { query })}</h1>
      <p role="status" className="text-sm text-muted-foreground">
        {hits.length
          ? tt("help.found", "Found: {{n}}", { n: hits.length })
          : tt("help.nothing", "Nothing found. Try fewer or other words, such as “label”, “due date” or “token”.")}
      </p>
      <ul className="grid gap-2">
        {hits.map((h) => (
          <Result key={`${h.section.article.slug}#${h.section.id}`} hit={h} marked={marked} />
        ))}
      </ul>
    </div>
  );
}

function Result({ hit, marked }: { hit: Hit; marked: RegExp }) {
  const { article, heading, id } = hit.section;
  return (
    <li>
      <Link to={`/help/${article.slug}${id ? `?at=${id}` : ""}`} className={cn("block rounded-lg border bg-card p-3 hover:bg-muted", FOCUS)} data-testid="help-result">
        <span className="font-medium">
          <Marked text={heading ? `${article.title} › ${heading}` : article.title} re={marked} />
        </span>
        <span className="mt-0.5 block text-sm text-muted-foreground wrap-anywhere">
          <Marked text={hit.excerpt} re={marked} />
        </span>
      </Link>
    </li>
  );
}

/** The words that were looked for, marked. */
function Marked({ text, re }: { text: string; re: RegExp }) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(
      <mark key={m.index} className="rounded-sm bg-primary/15 text-foreground">
        {m[0]}
      </mark>,
    );
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out;
}
