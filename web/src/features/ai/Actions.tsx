// Changes Crafty prepared, each as a card with a button. What is listed is all
// that will be done: every value the server got is shown, known or not.
import { useId, type ReactNode } from "react";
import { ArchiveIcon, ArrowRightLeftIcon, CheckIcon, CircleAlertIcon, CopyIcon, LinkIcon, ListChecksIcon, ListIcon, Loader2Icon, MessageSquareIcon, PencilIcon, PlusIcon, TagIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useText, type TT } from "@/features/v3/text";
import type { Acted, Args, Source } from "@/lib/api-ai";
import { fromLocalParts } from "@/lib/dates";
import { formatDateTime } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { GLOW } from "./Face";
import { useReason } from "./parts";

export interface Offer {
  id: string;
  do?: string;
  args?: Args;
  /** Why it can't be offered, and about what. */
  problem?: string;
  about?: string;
  state: "open" | "running" | "done" | "failed" | "dropped";
  result?: Acted;
}

const many = (v: unknown) => (Array.isArray(v) ? v.length : 1);

/** "Move 3 cards": what it is, and its picture. */
function heading(tt: TT, what: string, args: Args): [string, ReactNode] {
  const count = many(args.cards);
  switch (what) {
    case "create_card":
      return [tt("act.createCard", "Add a card"), <PlusIcon />];
    case "create_cards":
      return [tt("act.createCards", "Add {{count}} cards", { one: "Add {{count}} card", count }), <PlusIcon />];
    case "update_card":
      return [tt("act.updateCard", "Change a card"), <PencilIcon />];
    case "update_cards":
      return [tt("act.updateCards", "Change {{count}} cards", { one: "Change {{count}} card", count }), <PencilIcon />];
    case "move_cards":
      return [tt("act.moveCards", "Move {{count}} cards", { one: "Move {{count}} card", count }), <ArrowRightLeftIcon />];
    case "duplicate_card":
      return [tt("act.duplicateCard", "Copy a card"), <CopyIcon />];
    case "archive_cards":
      return [tt("act.archiveCards", "Archive {{count}} cards", { one: "Archive {{count}} card", count }), <ArchiveIcon />];
    case "add_comment":
      return [tt("act.addComment", "Write a comment"), <MessageSquareIcon />];
    case "add_checklist":
      return [tt("act.addChecklist", "Add a checklist"), <ListChecksIcon />];
    case "add_checklist_items":
      return [tt("act.addItems", "Add checklist items"), <ListChecksIcon />];
    case "update_checklist_items":
      return [tt("act.updateItems", "Change checklist items"), <ListChecksIcon />];
    case "add_link_attachment":
      return [tt("act.addLink", "Attach a link"), <LinkIcon />];
    case "add_card_link":
      return [tt("act.linkCards", "Link two cards"), <LinkIcon />];
    case "remove_card_link":
      return [tt("act.unlinkCards", "Remove the link between two cards"), <LinkIcon />];
    case "set_card_dependency":
      return [tt("act.dependency", "Set which card waits for the other"), <LinkIcon />];
    case "create_lists":
      return [tt("act.createLists", "Add lists"), <ListIcon />];
    case "rename_list":
      return [tt("act.renameList", "Rename a list"), <ListIcon />];
    case "sort_list":
      return [tt("act.sortList", "Sort a list"), <ListIcon />];
    case "create_label":
      return [tt("act.createLabel", "Add a label"), <TagIcon />];
    default:
      return [what.replaceAll("_", " "), <PencilIcon />];
  }
}

function useWords() {
  const { tt } = useText();
  const names: Record<string, string> = {
    title: tt("act.title", "Title"),
    text: tt("act.text", "Text"),
    name: tt("act.name", "Name"),
    card: tt("act.card", "Card"),
    other_card: tt("act.otherCard", "Other card"),
    cards: tt("act.cards", "Cards"),
    list: tt("act.list", "List"),
    to_list: tt("act.toList", "To list"),
    titles: tt("act.titles", "Names"),
    position: tt("act.position", "Position"),
    description: tt("act.description", "Description"),
    append_description: tt("act.append", "Add to the description"),
    labels: tt("act.labels", "Labels"),
    add_labels: tt("act.addLabels", "Add labels"),
    remove_labels: tt("act.removeLabels", "Take off labels"),
    members: tt("act.members", "People"),
    add_members: tt("act.addMembers", "Add people"),
    remove_members: tt("act.removeMembers", "Take off people"),
    assignee: tt("act.assignee", "Person"),
    priority: tt("act.priority", "Priority"),
    start: tt("act.start", "Start"),
    due: tt("act.due", "Due"),
    clear_due: tt("act.clearDue", "Remove the due date"),
    clear_start: tt("act.clearStart", "Remove the start date"),
    completed: tt("act.completed", "Completed"),
    done: tt("act.done", "Ticked off"),
    checklist: tt("act.checklist", "Checklist"),
    checklists: tt("act.checklists", "Checklists"),
    items: tt("act.items", "Items"),
    item: tt("act.item", "Item"),
    all: tt("act.all", "For each of them"),
    url: tt("act.url", "Address"),
    relation: tt("act.relation", "Kind of link"),
    direction: tt("act.direction", "Order"),
    by: tt("act.by", "By"),
    color: tt("act.color", "Colour"),
  };
  const values: Record<string, string> = {
    me: tt("act.me", "You"),
    none: tt("act.none", "None"),
    low: tt("act.low", "Low"),
    medium: tt("act.medium", "Medium"),
    high: tt("act.high", "High"),
    urgent: tt("act.urgent", "Urgent"),
    top: tt("act.top", "Top"),
    bottom: tt("act.bottom", "Bottom"),
    related: tt("act.related", "Related"),
    duplicate_of: tt("act.duplicateOf", "Duplicate of the other card"),
    has_duplicate: tt("act.hasDuplicate", "The other card is a duplicate"),
    blocked_by: tt("act.blockedBy", "Waits for the other card"),
    blocks: tt("act.blocks", "The other card waits for it"),
    newest: tt("act.newest", "Newest first"),
    oldest: tt("act.oldest", "Oldest first"),
    due: tt("act.byDue", "Due date"),
    title: tt("act.byTitle", "Title"),
    yes: tt("act.yes", "Yes"),
    no: tt("act.no", "No"),
  };
  return { names, values };
}

const FIXED = ["priority", "position", "relation", "direction", "by"];
const PEOPLE = ["members", "add_members", "remove_members", "assignee"];
/** The rest follows, in the order it came. */
const ORDER = ["title", "titles", "name", "text", "card", "cards", "other_card", "relation", "list", "to_list", "position", "due", "start", "priority", "members", "assignee", "labels", "url", "description", "append_description"];
const rank = (key: string) => (ORDER.indexOf(key) + ORDER.length + 1) % (ORDER.length + 1);
const LONG = ["description", "append_description", "text"];
/** What an entry of a list is called by. */
const MAIN = ["title", "text", "item", "card"];

function Fields({ args, sources, leave = [] }: { args: Args; sources: ReadonlyMap<string, Source>; leave?: string[] }) {
  const { names, values } = useWords();
  const one = (key: string, v: unknown): ReactNode => {
    if (typeof v === "boolean") return v ? values.yes : values.no;
    if (typeof v !== "string") return typeof v === "number" ? String(v) : JSON.stringify(v);
    if (key === "card" || key === "other_card" || key === "cards") return sources.get(v.replace(/^\[|\]$/g, ""))?.title ?? v;
    if (FIXED.includes(key) || (PEOPLE.includes(key) && v.toLowerCase() === "me")) return values[v.toLowerCase()] ?? v;
    if (key === "due" || key === "start") {
      const [, day, time] = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)(?::00)?$/.exec(v) ?? [];
      const at = day && fromLocalParts(day, time!);
      return at ? formatDateTime(at) : v;
    }
    if (LONG.includes(key)) return v.split(/\*\*(.+?)\*\*/).map((x, i) => (i % 2 ? <strong key={i} className="font-semibold">{x}</strong> : x));
    return v;
  };
  const value = (key: string, v: unknown): ReactNode => {
    if (Array.isArray(v)) {
      const plain = v.every((x) => typeof x !== "object");
      if (plain && !["cards", "titles"].includes(key)) return v.map((x) => one(key, x)).join(", ");
      return (
        <ul className="grid list-disc gap-1 ps-4">
          {v.map((x: unknown, i) => (
            <li key={i}>{typeof x === "object" && x ? entry(x as Args) : one(key, x)}</li>
          ))}
        </ul>
      );
    }
    return typeof v === "object" && v ? <Fields args={v as Args} sources={sources} /> : one(key, v);
  };
  const entry = (x: Args) => {
    const main = MAIN.find((k) => typeof x[k] === "string");
    const rest = Object.keys(x).filter((k) => k !== main);
    // A checklist with its items needs no more words.
    const only = rest.length === 1 && Array.isArray(x[rest[0]!]) ? rest[0]! : null;
    return (
      <>
        {main && <span className={cn(rest.length > 0 && "font-medium")}>{one(main, x[main])}</span>}
        {only ? value(only, x[only]) : rest.length > 0 && <Fields args={x} sources={sources} leave={main ? [main] : []} />}
      </>
    );
  };
  return (
    <dl className="grid gap-1 text-sm">
      {Object.entries(args)
        .filter(([k]) => !leave.includes(k))
        .sort(([a], [b]) => rank(a) - rank(b))
        .map(([k, v]) => (
          <div key={k} className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
            <dt className="text-xs leading-5 text-muted-foreground">{names[k] ?? k.replaceAll("_", " ")}</dt>
            <dd className="min-w-0 whitespace-pre-wrap wrap-anywhere" dir="auto">
              {value(k, v)}
            </dd>
          </div>
        ))}
    </dl>
  );
}

interface Props {
  offers: Offer[];
  sources: ReadonlyMap<string, Source>;
  /** The answer is still coming in. */
  coming: boolean;
  onDo: (ids: string[]) => void;
  onDrop: (id: string) => void;
  onOpenCard: (id: string) => void;
}

export function Offers({ offers, sources, coming, onDo, onDrop, onOpenCard }: Props) {
  const { tt } = useText();
  const open = offers.filter((o) => o.state === "open" && !o.problem);
  const running = offers.some((o) => o.state === "running");
  return (
    <section aria-label={tt("act.offers", "Changes to confirm")} className="grid min-w-0 gap-2" data-testid="agent-actions">
      {offers.map((o) => (
        <OfferCard key={o.id} offer={o} sources={sources} busy={running || coming} onDo={() => onDo([o.id])} onDrop={() => onDrop(o.id)} onOpenCard={onOpenCard} />
      ))}
      {open.length > 1 && !coming && (
        <Button className={cn(GLOW, "h-10 justify-self-start hover:brightness-110 pointer-coarse:h-11")} disabled={running} onClick={() => onDo(open.map((o) => o.id))} data-testid="agent-do-all">
          <CheckIcon aria-hidden="true" />
          {tt("act.doAll", "Confirm all {{n}}", { n: open.length })}
        </Button>
      )}
    </section>
  );
}

function OfferCard({ offer: o, sources, busy, onDo, onDrop, onOpenCard }: { offer: Offer; sources: ReadonlyMap<string, Source>; busy: boolean; onDo: () => void; onDrop: () => void; onOpenCard: (id: string) => void }) {
  const { tt } = useText();
  const reason = useReason();
  const id = useId();
  if (o.problem)
    return (
      <p className="flex items-start gap-2 rounded-xl border border-dashed p-3 text-sm" data-testid="agent-action" data-state="impossible">
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 wrap-anywhere">
          {reason(o.problem)} {o.about && <span className="text-muted-foreground">({o.about})</span>}
        </span>
      </p>
    );
  const args = o.args ?? {};
  const [name, icon] = heading(tt, o.do ?? "", args);
  const making = o.do === "create_card" && typeof args.title === "string";
  const r = o.result;
  const expired = r?.code === "action_gone";
  return (
    <article aria-labelledby={id} className={cn("grid min-w-0 gap-2.5 rounded-xl border bg-card p-3 shadow-xs", o.state === "open" && "border-[#7c3aed]/50", o.state === "dropped" && "opacity-70")} data-testid="agent-action" data-do={o.do} data-state={o.state}>
      <h4 id={id} className="flex items-center gap-2 text-sm font-semibold">
        <span className="grid size-6 place-items-center rounded-md bg-[#7c3aed]/12 text-[#6d28d9] dark:text-[#c4b5fd] [&_svg]:size-3.5" aria-hidden="true">
          {icon}
        </span>
        {name}
      </h4>
      {o.state !== "dropped" && (
        <>
          {making && (
            <p className="text-base leading-snug font-medium wrap-anywhere" dir="auto">
              {args.title as string}
            </p>
          )}
          <Fields args={args} sources={sources} leave={making ? ["title"] : []} />
        </>
      )}
      <div role="status" className="grid gap-1.5 text-sm empty:hidden">
        {o.state === "done" && (
          <p className="flex flex-wrap items-center gap-x-2 font-medium text-emerald-800 dark:text-emerald-300" data-testid="agent-action-done">
            <CheckIcon className="size-4" aria-hidden="true" />
            {tt("act.isDone", "Done")}
            {r?.things?.slice(0, 5).map((x) => (
              <button key={x.id} type="button" className="rounded text-start font-normal text-foreground underline underline-offset-2 outline-none wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11" onClick={() => onOpenCard(x.id)} data-testid="agent-action-card">
                {x.title}
              </button>
            ))}
          </p>
        )}
        {o.state === "dropped" && <p className="text-muted-foreground">{tt("act.dropped", "Not done.")}</p>}
        {(o.state === "failed" || !!r?.problems?.length) && (
          <div className="grid gap-1 rounded-lg border border-amber-600/50 bg-amber-500/10 p-2" data-testid="agent-action-problem">
            {r?.code && !r.message && <p>{reason(r.code)}</p>}
            {r?.message && <p>{r.message}</p>}
            {r?.problems?.map((p, i) => (
              <p key={i}>
                {p.title && <b>{p.title}: </b>}
                {p.message}
              </p>
            ))}
          </div>
        )}
      </div>
      {(o.state === "open" || o.state === "running" || (o.state === "failed" && !expired)) && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className={cn(GLOW, "h-9 px-4 hover:brightness-110 pointer-coarse:h-11")} disabled={busy} onClick={onDo} aria-describedby={id} data-testid="agent-do">
            {o.state === "running" ? <Loader2Icon className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <CheckIcon aria-hidden="true" />}
            {o.state === "failed" ? tt("act.again", "Try again") : tt("act.confirm", "Confirm")}
          </Button>
          <Button size="sm" variant="ghost" className="h-9 pointer-coarse:h-11" disabled={busy} onClick={onDrop} aria-describedby={id} data-testid="agent-dont">
            {tt("act.not", "Not now")}
          </Button>
        </div>
      )}
    </article>
  );
}
