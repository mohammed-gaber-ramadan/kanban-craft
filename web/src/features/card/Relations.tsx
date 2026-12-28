// How a card relates to other cards (v0.6.0): what blocks it, what it blocks,
// related cards, duplicates and the checklist item it came from. One compact
// section that is only there when a card has a relation, a small preview of the
// other card, and the form behind Add → Link card.
import "@/lib/i18n-extra";
import { useEffect, useId, useState, type ReactNode } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowRightIcon, CircleAlertIcon, CircleCheckIcon, CircleIcon, Link2Icon, Loader2Icon, SearchIcon, XIcon } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { SelectField } from "@/components/ui/select";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ApiError } from "@/lib/api";
import { v3, type CardLink, type CardMore } from "@/lib/api-v3";
import { dueState, shortDate } from "@/lib/dates";
import { dateConflict } from "@/lib/dependencies";
import { formatDateTime } from "@/lib/i18n";
import { goToCard } from "@/lib/links";
import { useMedia } from "@/lib/media";
import { plain } from "@/lib/plain";
import { PRIORITY_KEY, PriorityIcon, priorityOf } from "@/lib/priority";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/app/errors";
import { HelpLink } from "@/features/help/HelpLink";
import { useText, type TT } from "@/features/v3/text";
import { Section } from "./CardSections";

/** How the other card relates to this one, as this card sees it. */
export type Relation = "blocked_by" | "blocks" | "related" | "duplicate_of" | "has_duplicate" | "item_of";

export function relationName(r: Relation, tt: TT): string {
  switch (r) {
    case "blocked_by":
      return tt("rel.blockedBy", "Blocked by");
    case "blocks":
      return tt("rel.blocks", "Blocks");
    case "related":
      return tt("rel.related", "Related to");
    case "duplicate_of":
      return tt("rel.duplicateOf", "Duplicate of");
    case "has_duplicate":
      return tt("rel.hasDuplicate", "Has duplicate");
    case "item_of":
      return tt("rel.itemOf", "Was a checklist item of");
  }
}

type Change = (work: () => Promise<unknown>, done?: string) => Promise<boolean>;

interface Ids {
  workspaceId: string;
  boardId: string;
  cardId: string;
}

/** The calls behind a relation. Every one of them can be made from either card. */
export function setRelation({ workspaceId: ws, boardId, cardId }: Ids, r: Relation, other: { id: string; board_id: string }, on: boolean): Promise<unknown> {
  switch (r) {
    case "blocked_by":
      return v3.setBlocker(ws, boardId, cardId, other.id, on);
    case "blocks":
      return v3.setBlocker(ws, other.board_id, other.id, cardId, on);
    case "has_duplicate":
      return on ? v3.linkCard(ws, other.board_id, other.id, "duplicate_of", cardId) : v3.unlinkCard(ws, boardId, cardId, other.id);
    case "item_of":
      return Promise.resolve();
    default:
      return on ? v3.linkCard(ws, boardId, cardId, r, other.id) : v3.unlinkCard(ws, boardId, cardId, other.id);
  }
}

/** The groups a card has, in the order they matter. Blocking belongs to the extension. */
export function relationGroups(more: CardMore | undefined): { relation: Relation; cards: CardLink[] }[] {
  if (!more) return [];
  const blocking = !!more.extensions["dependencies"];
  const all: { relation: Relation; cards: CardLink[] }[] = [
    { relation: "blocked_by", cards: blocking ? more.blocked_by : [] },
    { relation: "blocks", cards: blocking ? more.blocking : [] },
    { relation: "duplicate_of", cards: more.duplicate_of ? [more.duplicate_of] : [] },
    { relation: "has_duplicate", cards: more.duplicates ?? [] },
    { relation: "related", cards: more.related ?? [] },
    { relation: "item_of", cards: more.item_of ?? [] },
  ];
  return all.filter((g) => g.cards.length);
}

/** Blockers that still hold a card up. */
export const openBlockers = (more: CardMore | undefined) =>
  more?.extensions["dependencies"] ? more.blocked_by.filter((c) => !c.due_complete && !c.archived) : [];

function Status({ card }: { card: Pick<CardLink, "due_complete"> }) {
  const { tt } = useText();
  const Icon = card.due_complete ? CircleCheckIcon : CircleIcon;
  return (
    <span className={cn("grid size-5 shrink-0 place-items-center", card.due_complete ? "text-moss" : "text-muted-foreground")}>
      <Icon className="size-4" aria-hidden="true" />
      <span className="sr-only">{card.due_complete ? tt("rel.complete", "Complete") : tt("rel.notComplete", "Not complete")}</span>
    </span>
  );
}

function People({ people }: { people: CardLink["assignees"] }) {
  if (!people.length) return null;
  const names = people.map((p) => p.name).join(", ");
  return (
    <span className="flex shrink-0 -space-x-1.5" title={names}>
      {people.slice(0, 3).map((p) => (
        <Avatar key={p.id} name={p.name} avatar={p.avatar} className="size-6 text-[9px] ring-2 ring-popover" />
      ))}
      {people.length > 3 && <span className="ps-2 text-xs text-muted-foreground">+{people.length - 3}</span>}
      <span className="sr-only">{names}</span>
    </span>
  );
}

function Due({ card }: { card: Pick<CardLink, "due_at" | "due_complete"> }) {
  const { t } = useText();
  const state = dueState(card.due_at, card.due_complete);
  if (!state || !card.due_at) return null;
  return (
    <span className={cn("shrink-0 whitespace-nowrap", state === "overdue" && "font-medium text-destructive")} title={formatDateTime(card.due_at)}>
      {t("dates.due")}: {shortDate(card.due_at)}
      {state === "overdue" && ` (${t("due.overdue")})`}
    </span>
  );
}

// ---------------------------------------------------------------- preview

function PreviewBody({ workspaceId, cardId, relation, onOpened }: { workspaceId: string; cardId: string; relation: Relation; onOpened: () => void }) {
  const { t, tt } = useText();
  // Never from memory: access may have changed since the card was linked.
  const query = useQuery({ queryKey: ["cardPreview", workspaceId, cardId], queryFn: () => v3.cardPreview(workspaceId, cardId), staleTime: 0, gcTime: 0, retry: false });
  const c = query.data;
  if (query.error)
    return (
      <p className="text-sm text-muted-foreground" role="alert">
        {query.error instanceof ApiError && query.error.status === 404 ? tt("rel.gone", "You can’t open this card. It may have been deleted or moved to a board you don’t have access to.") : errorMessage(t, query.error)}
      </p>
    );
  if (!c)
    return (
      <p className="grid min-h-24 place-items-center" role="status">
        <Loader2Icon className="size-5 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
        <span className="sr-only">{t("app.loading")}</span>
      </p>
    );
  const p = priorityOf(c.priority);
  const text = plain(c.excerpt);
  return (
    <div className="grid min-w-0 gap-2.5 text-sm" data-testid="card-preview-body">
      <p className="text-xs font-medium text-muted-foreground">{relationName(relation, tt)}</p>
      <p className="text-base leading-snug font-semibold wrap-anywhere" dir="auto">
        {c.title}
      </p>
      <p className="text-xs wrap-anywhere text-muted-foreground" dir="auto">
        {c.board_title} / {c.list_title}
        {c.archived && ` · ${tt("rel.archived", "Archived")}`}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
        <span className="inline-flex items-center gap-1">
          {c.due_complete ? <CircleCheckIcon className="size-4 text-moss" aria-hidden="true" /> : <CircleIcon className="size-4 text-muted-foreground" aria-hidden="true" />}
          {c.due_complete ? tt("rel.complete", "Complete") : tt("rel.notComplete", "Not complete")}
        </span>
        {p > 0 && (
          <span className="inline-flex items-center gap-1">
            <PriorityIcon priority={p} />
            {t(`priority.${PRIORITY_KEY[p]}`)}
          </span>
        )}
        <Due card={c} />
        <People people={c.assignees} />
      </div>
      {text && (
        <p className="line-clamp-4 text-sm wrap-anywhere text-muted-foreground" dir="auto">
          {text}
        </p>
      )}
      <Button
        size="sm"
        className="justify-self-start pointer-coarse:h-11"
        onClick={() => {
          onOpened();
          goToCard(workspaceId, c.board_id, c.id);
        }}
        data-testid="card-preview-open"
      >
        {tt("rel.open", "Open card")}
        <ArrowRightIcon className="rtl:rotate-180" aria-hidden="true" />
      </Button>
    </div>
  );
}

/** A small look at another card: beside the row, or from the bottom of a phone. */
export function CardPreview({ workspaceId, at, open, onClose }: { workspaceId: string; at: { id: string; relation: Relation; el: HTMLElement } | null; open: boolean; onClose: () => void }) {
  const { tt } = useText();
  const phone = !useMedia("(min-width: 40rem)");
  if (!at) return null;
  const title = tt("rel.preview", "Card preview");
  const body = <PreviewBody workspaceId={workspaceId} cardId={at.id} relation={at.relation} onOpened={onClose} />;
  if (phone)
    return (
      <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
        <SheetContent side="bottom" dimNested finalFocus={() => at.el} className="max-h-[80dvh] gap-3 overflow-y-auto rounded-t-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))]" data-testid="card-preview">
          <SheetTitle className="sr-only">{title}</SheetTitle>
          {body}
        </SheetContent>
      </Sheet>
    );
  return (
    <Popover open={open} onOpenChange={(o) => !o && onClose()}>
      <PopoverContent anchor={at.el} title={title} finalFocus={() => at.el} data-testid="card-preview">
        {body}
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------- section

interface SectionProps extends Ids {
  more: CardMore;
  /** This card's own dates, to point out what can't work. */
  dates: { start_at: string | null; start_has_time?: boolean | null; due_at: string | null; due_complete: boolean } | undefined;
  editable: boolean;
  change: Change;
}

export function RelationsSection({ workspaceId, boardId, cardId, more, dates, editable, change }: SectionProps) {
  const { tt } = useText();
  const [at, setAt] = useState<{ id: string; relation: Relation; el: HTMLElement } | null>(null);
  const [open, setOpen] = useState(false);
  const groups = relationGroups(more);
  const count = groups.reduce((n, g) => n + g.cards.length, 0);
  // The card on show was unlinked by someone else.
  const there = at && groups.some((g) => g.relation === at.relation && g.cards.some((c) => c.id === at.id));
  useEffect(() => {
    if (open && !there) setOpen(false);
  }, [open, there]);
  if (!count) return null;
  const waiting = openBlockers(more).length;
  return (
    <Section
      id="relations"
      testId="card-relations"
      icon={<Link2Icon />}
      title={tt("rel.title", "Relationships")}
      aside={
        waiting > 0 && !dates?.due_complete ? (
          <span className="rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-800 dark:bg-red-950 dark:text-red-200" data-testid="relations-blocked">
            {tt("tile.blocked", "Blocked")}
          </span>
        ) : undefined
      }
    >
      <div className="grid grid-cols-1 gap-3">
        {groups.map((g) => (
          <div key={g.relation} role="group" aria-label={relationName(g.relation, tt)} data-testid={`relation-${g.relation}`}>
            <p className="text-xs font-medium text-muted-foreground" aria-hidden="true">
              {relationName(g.relation, tt)}
            </p>
            <ul className="grid grid-cols-1">
              {g.cards.map((c) => {
                const conflict = !dates || dates.due_complete ? null : g.relation === "blocked_by" ? dateConflict(dates, c) : null;
                const late = g.relation === "blocks" && dates && !c.due_complete ? dateConflict(c, dates) : null;
                return (
                  <li key={c.id} className="flex min-w-0 items-start gap-2 border-b py-1.5 last:border-b-0" data-testid="relation-card">
                    <button
                      type="button"
                      className="group/rel flex min-h-8 min-w-0 flex-1 items-start gap-2 rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                      aria-haspopup="dialog"
                      aria-expanded={open && at?.id === c.id && at.relation === g.relation}
                      onClick={(e) => {
                        setAt({ id: c.id, relation: g.relation, el: e.currentTarget });
                        setOpen(true);
                      }}
                      data-testid="relation-open"
                    >
                      <Status card={c} />
                      <span className="min-w-0 flex-1">
                        <span className={cn("block text-sm wrap-anywhere group-hover/rel:underline", c.due_complete && "text-muted-foreground line-through")} dir="auto">
                          {c.title}
                        </span>
                        <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                          <span className="wrap-anywhere" dir="auto">
                            {c.board_id === boardId ? c.list_title : `${c.board_title} / ${c.list_title}`}
                          </span>
                          {c.archived && <span>{tt("rel.archived", "Archived")}</span>}
                          {(g.relation === "blocked_by" || g.relation === "blocks") && <Due card={c} />}
                        </span>
                        {(conflict || late) && (
                          <span className="mt-0.5 flex items-start gap-1 text-xs text-destructive" data-testid="relation-conflict">
                            <CircleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
                            {conflict === "due"
                              ? tt("rel.conflictDue", "It is due after this card is.")
                              : conflict === "start"
                                ? tt("rel.conflictStart", "It is due after this card starts.")
                                : late === "due"
                                  ? tt("rel.lateDue", "It is due before this card is.")
                                  : tt("rel.lateStart", "It starts before this card is due.")}
                          </span>
                        )}
                      </span>
                      {(g.relation === "blocked_by" || g.relation === "blocks") && <People people={c.assignees} />}
                    </button>
                    {editable && g.relation !== "item_of" && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-muted-foreground pointer-coarse:size-11"
                        aria-label={tt("rel.remove", "Remove the link to {{card}}", { card: c.title })}
                        title={tt("rel.removeTitle", "Remove link")}
                        onClick={() => void change(() => setRelation({ workspaceId, boardId, cardId }, g.relation, c, false), tt("rel.removed", "Link removed. Both cards stay as they are."))}
                        data-testid="relation-remove"
                      >
                        <XIcon aria-hidden="true" />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <CardPreview workspaceId={workspaceId} at={at} open={open && !!there} onClose={() => setOpen(false)} />
    </Section>
  );
}

// ------------------------------------------------------------------- form

interface FormProps extends Ids {
  more: CardMore | undefined;
  change: Change;
  onDone: () => void;
}

/** Add → Link card: the relation first, then the card. Choosing the card links it. */
export function LinkCardForm({ workspaceId, boardId, cardId, more, change, onDone }: FormProps) {
  const { t, tt } = useText();
  const [relation, setRelationKind] = useState<Relation>("related");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const ids = { kind: useId(), q: useId(), hint: useId() };
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(typed.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const found = useQuery({ queryKey: ["cardPicker", workspaceId, q], queryFn: () => v3.findCards(workspaceId, q, 12), placeholderData: keepPreviousData, staleTime: 5_000 });

  const kinds: Relation[] = ["related", "duplicate_of", "has_duplicate", ...(more?.extensions["dependencies"] ? (["blocked_by", "blocks"] as Relation[]) : [])];
  const hints: Partial<Record<Relation, ReactNode>> = {
    related: tt("rel.hintRelated", "Both cards show the link. Nothing else changes."),
    duplicate_of: tt("rel.hintDuplicateOf", "The card you choose is the original. Neither card is archived or merged."),
    has_duplicate: tt("rel.hintHasDuplicate", "This card is the original. Neither card is archived or merged."),
    blocked_by: tt("rel.hintBlockedBy", "The card you choose must be done before this one."),
    blocks: tt("rel.hintBlocks", "This card must be done before the card you choose."),
  };
  const linked = new Set(relationGroups(more).find((g) => g.relation === relation)?.cards.map((c) => c.id));
  const cards = (found.data ?? []).filter((c) => c.id !== cardId && !linked.has(c.id)).slice(0, 8);

  return (
    <div className="grid gap-3" data-testid="link-card-form">
      <div className="grid gap-1.5">
        <label htmlFor={ids.kind} className="text-xs font-medium">
          {tt("rel.thisCard", "This card")}
        </label>
        <SelectField
          id={ids.kind}
          className="pointer-coarse:data-[size=default]:h-11"
          value={relation}
          onValueChange={(v) => setRelationKind(v as Relation)}
          options={kinds.map((k) => ({
            value: k,
            label:
              k === "related"
                ? tt("rel.isRelated", "is related to")
                : k === "duplicate_of"
                  ? tt("rel.isDuplicate", "is a duplicate of")
                  : k === "has_duplicate"
                    ? tt("rel.isOriginal", "has a duplicate")
                    : k === "blocked_by"
                      ? tt("rel.isBlocked", "is blocked by")
                      : tt("rel.isBlocking", "blocks"),
          }))}
          data-testid="link-relation"
        />
        <p id={ids.hint} className="text-xs text-muted-foreground">
          {hints[relation]}
        </p>
        <HelpLink to="linked-cards" about={tt("rel.title", "Relationships")} className="-ms-2.5 w-fit" />
      </div>
      <div className="relative">
        <label htmlFor={ids.q} className="sr-only">
          {tt("rel.search", "Search cards by title")}
        </label>
        <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input id={ids.q} autoFocus value={typed} maxLength={200} dir="auto" placeholder={tt("rel.search", "Search cards by title")} className="ps-8 pointer-coarse:h-11" onChange={(e) => setTyped(e.target.value)} data-testid="link-search" />
      </div>
      <p className="sr-only" role="status">
        {found.data && !found.isFetching ? tt("rel.foundCount", "{{n}} card(s) to choose from", { n: cards.length }) : ""}
      </p>
      <ul className="grid max-h-64 grid-cols-1 gap-0.5 overflow-y-auto" aria-label={tt("rel.results", "Cards")}>
        {cards.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              disabled={busy !== null}
              className="flex min-h-11 w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              onClick={async () => {
                setBusy(c.id);
                try {
                  if (await change(() => setRelation({ workspaceId, boardId, cardId }, relation, c, true), tt("rel.linked", "Card linked."))) onDone();
                } finally {
                  setBusy(null);
                }
              }}
              data-testid="link-option"
            >
              <Status card={c} />
              <span className="min-w-0">
                <span className="line-clamp-2 text-sm wrap-anywhere" dir="auto">
                  {c.title}
                </span>
                <span className="block truncate text-xs text-muted-foreground" dir="auto">
                  {c.board_title} / {c.list_title}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {found.error ? (
        <p className="text-sm text-destructive" role="alert">
          {errorMessage(t, found.error)}
        </p>
      ) : (
        found.data &&
        cards.length === 0 && <p className="text-sm text-muted-foreground">{q ? tt("rel.noneFound", "No card matches “{{q}}”.", { q }) : tt("rel.noneYet", "There is no other card to link yet.")}</p>
      )}
    </div>
  );
}
