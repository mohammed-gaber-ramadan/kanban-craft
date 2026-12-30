// One question to Crafty and its answer: text, the cards it names, and the
// changes it prepared.
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { CheckIcon, CircleAlertIcon, CircleCheckIcon, CircleIcon, ClockAlertIcon, CopyIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useText } from "@/features/v3/text";
import type { AiWay, Facts, Source } from "@/lib/api-ai";
import { Offers, type Offer } from "./Actions";
import { blocks, cardAddress, copied, named, type Block, type Line } from "./answer";
import { Face } from "./Face";
import { ManageUsage, useReason } from "./parts";
import { Counts } from "./Welcome";

export interface Turn {
  id: string;
  /** Who was asked. */
  way: AiWay;
  question: string;
  text: string;
  sources: ReadonlyMap<string, Source>;
  model?: string;
  left_out: number;
  /** For a briefing: the numbers it is about, counted by the server. */
  facts?: Facts;
  offers: Offer[];
  /** What could be asked next. */
  next: string[];
  state: "waiting" | "answering" | "done" | "stopped";
  /** Why it stopped: a code from the server, or our own. */
  code?: string;
}

interface Where {
  workspaceId: string;
  boardId: string;
  onOpenCard: (id: string) => void;
}

function CardLink({ source: s, where, children, className }: { source: Source; where: Where; children: ReactNode; className: string }) {
  const { tt } = useText();
  const here = s.board_id === where.boardId;
  const open = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    where.onOpenCard(s.id);
  };
  return (
    <a href={`#${cardAddress(where.workspaceId, s)}`} className={`${className} outline-none focus-visible:ring-2 focus-visible:ring-ring`} data-testid="agent-card" data-ref={s.ref} {...(here ? { onClick: open } : { target: "_blank", rel: "noopener" })}>
      {children}
      {!here && <span className="sr-only"> {tt("help.newTab", "(opens in a new tab)")}</span>}
    </a>
  );
}

function Rich({ blocks: all, where }: { blocks: Block[]; where: Where }) {
  const { tt } = useText();
  const words = (line: Line) =>
    line.map((p, i) =>
      "source" in p ? (
        <CardLink key={i} source={p.source} where={where} className="mx-0.5 inline-block rounded-md bg-[#7c3aed]/12 px-1.5 text-xs leading-5 font-semibold text-[#5b21b6] hover:underline dark:text-[#d0c3ff]">
          <span className="sr-only">{tt("agent.openCard", "Open card {{title}},", { title: p.source.title })} </span>
          {p.source.ref}
        </CardLink>
      ) : p.bold ? (
        <strong key={i} className="font-semibold">
          {p.text}
        </strong>
      ) : (
        <span key={i}>{p.text}</span>
      ),
    );
  const items = (lines: Line[]) => lines.map((l, j) => <li key={j}>{words(l)}</li>);
  return all.map((b, i) => {
    switch (b.kind) {
      case "heading":
        return (
          <h4 key={i} className="mt-1 text-[0.95rem] font-semibold">
            {words(b.lines[0]!)}
          </h4>
        );
      case "bullets":
        return (
          <ul key={i} className="grid list-disc gap-1.5 ps-5 marker:text-[#7c3aed]">
            {items(b.lines)}
          </ul>
        );
      case "numbers":
        return (
          <ol key={i} start={b.from} className="grid list-decimal gap-1.5 ps-5 marker:font-semibold marker:text-[#6d28d9] dark:marker:text-[#c4b5fd]">
            {items(b.lines)}
          </ol>
        );
      case "table":
        return (
          <div key={i} className="overflow-x-auto rounded-lg border" tabIndex={0} role="region" aria-label={tt("agent.table", "Table")}>
            <table className="w-full text-start text-sm">
              <thead className="bg-muted/60">
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j} scope="col" className="px-2.5 py-1.5 text-start text-xs font-semibold">
                      {words(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, j) => (
                  <tr key={j} className="border-t">
                    {r.map((c, k) => (
                      <td key={k} className="min-w-16 px-2.5 py-1.5 align-top">
                        {words(c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      default:
        return (
          <p key={i}>
            {b.lines.map((l, j) => (
              <span key={j} className="block">
                {words(l)}
              </span>
            ))}
          </p>
        );
    }
  });
}

interface Props extends Where {
  turn: Turn;
  onDo: (ids: string[]) => void;
  onDrop: (id: string) => void;
}

export function Said({ turn: x, onDo, onDrop, ...where }: Props) {
  const { tt } = useText();
  const top = useRef<HTMLLIElement>(null);
  // In braces: newer browsers return a promise here, which React would take for a clean-up.
  useEffect(() => {
    top.current?.scrollIntoView({ block: "start" });
  }, []);
  const going = x.state === "answering" || x.state === "waiting";
  const cards = going ? [] : named(x.text, x.sources);
  return (
    // The newest is as tall as the panel, so its question moves to the top and the answer has room below.
    <li ref={top} className="grid min-w-0 scroll-mt-4 content-start gap-3 text-sm leading-relaxed last:min-h-[calc(100cqh-2rem)]" data-testid="agent-turn" data-state={x.state}>
      <p className="ms-8 justify-self-end rounded-2xl rounded-ee-md bg-primary px-3.5 py-2 whitespace-pre-wrap text-primary-foreground wrap-anywhere" dir="auto">
        <span className="sr-only">{tt("agent.you", "You asked:")} </span>
        {x.question}
      </p>
      <div className="grid min-w-0 grid-cols-[1.75rem_minmax(0,1fr)] items-start gap-2.5">
        <Face className="size-7" busy={going} />
        <div className="grid min-w-0 gap-3 pt-0.5">
          {x.state === "waiting" && (
            <p className="flex items-center gap-2 text-muted-foreground" aria-hidden="true">
              <span className="crafty-dots">
                <i />
                <i />
                <i />
              </span>
              {tt("agent.reading", "Reading the board…")}
            </p>
          )}
          {x.facts && <Counts facts={x.facts} small />}
          {x.text.trim() && (
            <div className="grid min-w-0 gap-2.5 wrap-anywhere" dir="auto" data-testid="agent-answer">
              <Rich blocks={blocks(x.text, x.sources)} where={where} />
            </div>
          )}
          {x.offers.length > 0 && <Offers offers={x.offers} sources={x.sources} coming={going} onDo={onDo} onDrop={onDrop} onOpenCard={where.onOpenCard} />}
          {x.state === "stopped" && <Stopped code={x.code!} />}
          {cards.length > 0 && <Cards cards={cards} where={where} />}
          {x.state === "done" && (
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              {x.text.trim() && <Copy text={copied(x.text)} />}
              <p className="min-w-0 flex-1 basis-48">
                {tt("agent.mayBeWrong", "Written by {{model}}, which can be wrong. Check the cards.", { model: x.model ?? (x.way === "claude_api" ? "Claude" : "ChatGPT") })}
                {x.left_out > 0 && ` ${tt("agent.leftOut", "Cards that don’t fit and are left out: {{n}}.", { n: x.left_out })}`}
              </p>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

const FEW = 4;

function Cards({ cards, where }: { cards: Source[]; where: Where }) {
  const { tt } = useText();
  const [all, setAll] = useState(false);
  const title = tt("agent.cards", "Cards in this answer");
  const shown = all ? cards : cards.slice(0, FEW);
  return (
    <section aria-label={title} className="grid min-w-0 gap-1.5" data-testid="agent-sources">
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      <ul className="grid gap-1.5">
        {shown.map((s) => (
          <li key={s.ref} className="relative flex min-w-0 items-start gap-2.5 rounded-xl border bg-card px-3 py-2 hover:border-[#7c3aed]/60">
            <span className={`mt-0.5 [&_svg]:size-4 ${s.done ? "text-emerald-700 dark:text-emerald-300" : s.overdue ? "text-red-700 dark:text-red-300" : "text-muted-foreground"}`} aria-hidden="true">
              {s.done ? <CircleCheckIcon /> : s.overdue ? <ClockAlertIcon /> : <CircleIcon />}
            </span>
            <span className="min-w-0 flex-1 wrap-anywhere">
              <CardLink source={s} where={where} className="rounded font-medium after:absolute after:inset-0 hover:underline">
                <span dir="auto">{s.title}</span>
              </CardLink>
              <span className="block text-xs text-muted-foreground">
                {[s.board, s.list, s.done ? tt("agent.done", "Done") : s.overdue && tt("agent.overdue", "Overdue"), !s.done && s.due].filter(Boolean).join(" · ")}
              </span>
            </span>
            <span className="text-xs text-muted-foreground" aria-hidden="true">
              {s.ref}
            </span>
          </li>
        ))}
      </ul>
      {cards.length > shown.length && (
        <Button variant="ghost" size="sm" className="justify-self-start pointer-coarse:h-11" onClick={() => setAll(true)} data-testid="agent-more-cards">
          {tt("agent.moreCards", "Show {{n}} more", { n: cards.length - shown.length })}
        </Button>
      )}
    </section>
  );
}

function Copy({ text }: { text: string }) {
  const { tt } = useText();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 2000);
    return () => clearTimeout(timer);
  }, [done]);
  // Only offered where the browser allows it (https, or this computer).
  if (!navigator.clipboard) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-ms-2 pointer-coarse:h-11"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => setDone(true),
          () => {},
        )
      }
      data-testid="agent-copy"
    >
      {done ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      {done ? tt("agent.copied", "Copied") : tt("agent.copy", "Copy")}
    </Button>
  );
}

function Stopped({ code }: { code: string }) {
  const { tt } = useText();
  const reason = useReason();
  return (
    <div role="alert" className="grid justify-items-start gap-2 rounded-xl border border-amber-600/50 bg-amber-500/10 p-3" data-testid="agent-stopped" data-code={code}>
      <p className="flex items-start gap-2">
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{code === "stopped" ? tt("agent.youStopped", "You stopped this answer.") : `${reason(code)} ${tt("agent.notAgain", "Nothing is sent again unless you ask again.")}`}</span>
      </p>
      {code === "usage_limit" && <ManageUsage primary />}
    </div>
  );
}
