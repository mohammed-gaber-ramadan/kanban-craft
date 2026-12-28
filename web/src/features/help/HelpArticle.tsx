// One article: its Markdown as elements of the design system, with copy
// buttons, links to other articles and into the app, and numbered pictures.
import { Fragment, type ReactNode } from "react";
import { ExternalLinkIcon, InfoIcon, LightbulbIcon, LinkIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "@/lib/toast";
import { Code } from "@/features/integrations/parts";
import { useText } from "@/features/v3/text";
import { copyText } from "@/lib/clipboard";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import { PICTURES } from "./articles";
import type { Article, Block, Callout, Inline } from "./parse";

type TT = ReturnType<typeof useText>["tt"];

/** `{{origin}}` in an article is the address Kanban Craft is open at. */
const fill = (s: string) => s.replaceAll("{{origin}}", window.location.origin);

/** `help:fields#types` → `/help/fields?at=types`; `app:/my-work` → `/my-work`. */
function linkTarget(to: string): { inside: string } | { outside: string } {
  if (to.startsWith("help:")) {
    const [slug, at] = to.slice(5).split("#");
    return { inside: `/help/${slug}${at ? `?at=${at}` : ""}` };
  }
  return to.startsWith("app:") ? { inside: to.slice(4) } : { outside: to };
}

const LINK = "rounded-sm text-primary underline underline-offset-2 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring";

function Words({ c, tt }: { c: Inline[]; tt: TT }) {
  return c.map((n, i) => {
    switch (n.t) {
      case "text":
        return <Fragment key={i}>{fill(n.v)}</Fragment>;
      case "ui":
        return <strong key={i}>{n.v}</strong>;
      case "em":
        return <em key={i}>{n.v}</em>;
      case "kbd":
        return (
          <kbd key={i} className="rounded border bg-muted px-1.5 py-0.5 font-sans text-[0.85em] whitespace-nowrap">
            {n.v}
          </kbd>
        );
      case "code":
        return (
          <code key={i} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] wrap-anywhere" dir="ltr">
            {fill(n.v)}
          </code>
        );
      case "link": {
        const target = linkTarget(n.to);
        return "inside" in target ? (
          <Link key={i} to={target.inside} className={LINK}>
            {n.v}
          </Link>
        ) : (
          <a key={i} href={target.outside} target="_blank" rel="noopener noreferrer" className={LINK}>
            {n.v}
            <ExternalLinkIcon className="ms-0.5 inline size-3 align-baseline" aria-hidden="true" />
            <span className="sr-only"> {tt("help.newTab", "(opens in a new tab)")}</span>
          </a>
        );
      }
    }
  });
}

const BOX: Record<Callout, { icon: typeof InfoIcon; look: string }> = {
  tip: { icon: LightbulbIcon, look: "border-emerald-600/40 bg-emerald-500/5" },
  note: { icon: InfoIcon, look: "border-primary/40 bg-primary/5" },
  warning: { icon: TriangleAlertIcon, look: "border-amber-600/50 bg-amber-500/10" },
};

function Blocks({ blocks, slug, tt }: { blocks: Block[]; slug: string; tt: TT }) {
  return blocks.map((b, i) => {
    switch (b.t) {
      case "p":
        return (
          <p key={i}>
            <Words c={b.c} tt={tt} />
          </p>
        );
      case "h":
        return <Heading key={i} block={b} slug={slug} tt={tt} />;
      case "ul":
      case "ol": {
        const List = b.t;
        return (
          <List key={i} className={cn("grid grid-cols-1 gap-2 ps-6 marker:text-muted-foreground", b.t === "ol" ? "list-decimal marker:font-semibold" : "list-disc")}>
            {b.items.map((item, j) => (
              <li key={j} className="space-y-2 ps-1">
                <Blocks blocks={item} slug={slug} tt={tt} />
              </li>
            ))}
          </List>
        );
      }
      case "code":
        return (
          <Code
            key={i}
            shown={fill(b.v)}
            label={b.lang === "prompt" ? tt("help.prompt", "example question") : tt("help.command", "command or setting")}
            testId={b.lang === "prompt" ? "help-copy-prompt" : "help-copy"}
          />
        );
      case "table":
        return (
          <div key={i} className="overflow-x-auto rounded-lg border outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={0} role="group" aria-label={tt("help.table", "Table")}>
            <table className="w-full min-w-md text-start text-sm">
              <thead className="bg-muted/60">
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j} scope="col" className="px-3 py-2 text-start font-semibold">
                      <Words c={c} tt={tt} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {b.rows.map((r, j) => (
                  <tr key={j}>
                    {r.map((c, k) => (
                      <td key={k} className="px-3 py-2 align-top">
                        <Words c={c} tt={tt} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "callout": {
        const { icon: Icon, look } = BOX[b.kind];
        const name = b.kind === "tip" ? tt("help.tip", "Tip") : b.kind === "note" ? tt("help.note", "Good to know") : tt("help.warning", "Take care");
        return (
          <div key={i} role="note" aria-label={name} className={cn("grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2.5 rounded-lg border p-3 text-sm", look)}>
            <Icon className="mt-0.5 size-4" aria-hidden="true" />
            <div className="space-y-2">
              <p className="font-semibold">{name}</p>
              <Blocks blocks={b.c} slug={slug} tt={tt} />
            </div>
          </div>
        );
      }
      case "img": {
        const [width, height] = PICTURES[b.src] ?? [];
        const src = `${import.meta.env.BASE_URL}help/${b.src}`;
        return (
          <figure key={i} className="space-y-1.5">
            <a href={src} target="_blank" rel="noopener" className="block overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <img src={src} width={width} height={height} alt={b.alt} loading="lazy" decoding="async" className="mx-auto h-auto max-w-full" />
              <span className="sr-only"> {tt("help.enlarge", "Open the picture in full size (opens in a new tab)")}</span>
            </a>
            <figcaption className="text-xs text-muted-foreground">{b.alt}</figcaption>
          </figure>
        );
      }
    }
  });
}

function Heading({ block, slug, tt }: { block: Extract<Block, { t: "h" }>; slug: string; tt: TT }) {
  const Tag = block.level === 2 ? "h2" : "h3";
  return (
    <div className={cn("group flex items-center gap-1", block.level === 2 ? "pt-5" : "pt-2")}>
      <Tag id={block.id} tabIndex={-1} className={cn("scroll-mt-20 font-semibold tracking-tight outline-none", block.level === 2 ? "text-lg" : "text-base")}>
        {block.text}
      </Tag>
      <button
        type="button"
        className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 outline-none group-hover:opacity-100 hover:bg-muted focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11 pointer-coarse:opacity-100"
        aria-label={tt("help.copyLink", "Copy a link to “{{heading}}”", { heading: block.text })}
        onClick={async () => {
          const at = `${window.location.origin}${window.location.pathname}#/help/${slug}?at=${block.id}`;
          if (await copyText(at)) toast.success(tt("help.linkCopied", "Link copied."));
        }}
        data-testid="help-heading-link"
      >
        <LinkIcon className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export function ArticleBody({ article }: { article: Article }): ReactNode {
  const { tt } = useText();
  return (
    <div className="space-y-3.5 text-[0.94rem] leading-relaxed" data-testid="help-body">
      <Blocks blocks={article.blocks} slug={article.slug} tt={tt} />
    </div>
  );
}
