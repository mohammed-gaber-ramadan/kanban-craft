import "@/lib/i18n-extra";
// Board-level archived items (FR-CRD-05, FR-LST-01): restore cards and lists.
//
// Two tabs with live counts. Each tab has its own loading, error and empty
// state; the empty state appears only once the server has answered and the
// category really is empty. A card whose list is archived can be restored into
// a chosen active list. Restoring updates the board and this panel at once.
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircleIcon, ArchiveIcon, ArchiveRestoreIcon, Loader2Icon, RotateCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, type ArchivedItems, type List } from "@/lib/api";
import { formatDateTime } from "@/lib/i18n";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import type { BoardActions } from "./useBoardActions";

interface Props {
  workspaceId: string;
  boardId: string;
  /** Active lists of the board, in board order (restore destinations). */
  lists: List[];
  canEdit: boolean;
  actions: BoardActions;
  onClose: () => void;
}

type ArchivedCard = ArchivedItems["cards"][number];
type ArchivedList = ArchivedItems["lists"][number];

export default function ArchivedSheet({ workspaceId, boardId, lists, canEdit, actions, onClose }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = keys.archived(workspaceId, boardId);
  const query = useQuery({ queryKey: key, queryFn: () => api.archived(workspaceId, boardId), staleTime: 0 });
  const [tab, setTab] = useState<"cards" | "lists">("cards");
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const rtl = document.documentElement.dir === "rtl";

  /** Runs one restore at a time per item, so a double click can't restore twice. */
  async function run(id: string, restore: () => Promise<boolean>) {
    if (pending.has(id)) return;
    setPending((s) => new Set(s).add(id));
    try {
      if (await restore()) {
        // Drop the row immediately, then confirm with the server.
        qc.setQueryData<ArchivedItems>(key, (old) =>
          old ? { lists: old.lists.filter((l) => l.id !== id), cards: old.cards.filter((c) => c.id !== id) } : old,
        );
      }
    } finally {
      void qc.invalidateQueries({ queryKey: key });
      setPending((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
    }
  }

  const cards = query.data?.cards;
  const archivedLists = query.data?.lists;

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent side={rtl ? "left" : "right"} className="w-full gap-0 data-[side=left]:w-full data-[side=right]:w-full sm:max-w-lg data-[side=left]:sm:max-w-lg data-[side=right]:sm:max-w-lg" data-testid="archived-sheet">
        <SheetHeader className="border-b pe-12">
          <SheetTitle>{t("archived.title")}</SheetTitle>
          <SheetDescription>{t("archived.intro")}</SheetDescription>
        </SheetHeader>
        <Tabs value={tab} onValueChange={(v) => setTab(v as "cards" | "lists")} className="min-h-0 flex-1 gap-0">
          <div className="border-b p-4">
            <TabsList className="h-10 w-full">
              <TabsTrigger value="cards" data-testid="archived-tab-cards">
                {t("archived.cards")}
                <CountBadge value={cards?.length} />
              </TabsTrigger>
              <TabsTrigger value="lists" data-testid="archived-tab-lists">
                {t("archived.lists")}
                <CountBadge value={archivedLists?.length} />
              </TabsTrigger>
            </TabsList>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <TabsContent value="cards">
              <Section
                state={query}
                items={cards}
                empty={<Empty title={t("archived.noCards")} hint={t("archived.noCardsHint")} />}
                testId="archived-cards"
              >
                {cards?.map((c) => (
                  <CardRow
                    key={c.id}
                    card={c}
                    lists={lists}
                    canEdit={canEdit}
                    busy={pending.has(c.id)}
                    onRestore={(to) => run(c.id, async () => (await actions.restoreCard(c.id, to)) !== null)}
                  />
                ))}
              </Section>
            </TabsContent>
            <TabsContent value="lists">
              <Section
                state={query}
                items={archivedLists}
                empty={<Empty title={t("archived.noLists")} hint={t("archived.noListsHint")} />}
                testId="archived-lists"
              >
                {archivedLists?.map((l) => (
                  <ListRow
                    key={l.id}
                    list={l}
                    canEdit={canEdit}
                    busy={pending.has(l.id)}
                    onRestore={() => run(l.id, () => actions.restoreList(l.id, l.title))}
                  />
                ))}
              </Section>
            </TabsContent>
          </div>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

function CountBadge({ value }: { value: number | undefined }) {
  return (
    <span
      className="ms-1.5 min-w-6 rounded-full bg-foreground/10 px-1.5 py-0.5 text-center text-xs font-medium tabular-nums"
      data-testid="archived-count"
    >
      {value ?? "…"}
    </span>
  );
}

interface SectionProps {
  state: { isPending: boolean; error: unknown; refetch: () => unknown };
  items: unknown[] | undefined;
  empty: ReactNode;
  testId: string;
  children: ReactNode;
}

function Section({ state, items, empty, testId, children }: SectionProps) {
  const { t } = useTranslation();
  if (state.isPending) {
    return (
      <div className="grid gap-2" aria-busy="true" aria-label={t("app.loading")}>
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
      </div>
    );
  }
  if (state.error && !items) {
    return (
      <div role="alert" className="grid justify-items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">
        <p className="flex items-center gap-2 font-medium text-destructive">
          <AlertCircleIcon className="size-4" aria-hidden="true" />
          {t("archived.loadFailed")}
        </p>
        <p className="text-muted-foreground">{errorMessage(t, state.error)}</p>
        <Button variant="outline" size="sm" onClick={() => void state.refetch()}>
          <RotateCwIcon aria-hidden="true" />
          {t("archived.retry")}
        </Button>
      </div>
    );
  }
  if (!items || items.length === 0) return <>{empty}</>;
  return (
    <ul className="grid grid-cols-1 gap-2" data-testid={testId}>
      {children}
    </ul>
  );
}

function Empty({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="grid justify-items-center gap-2 rounded-lg border border-dashed px-4 py-10 text-center" data-testid="archived-empty">
      <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
        <ArchiveIcon className="size-5" aria-hidden="true" />
      </span>
      <p className="text-sm font-medium">{title}</p>
      <p className="max-w-xs text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function RestoreButton({ busy, disabled, onClick, label }: { busy: boolean; disabled?: boolean; onClick: () => void; label: string }) {
  const { t } = useTranslation();
  return (
    <Button size="sm" variant="outline" className="shrink-0" disabled={busy || disabled} aria-label={label} onClick={onClick}>
      {busy ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <ArchiveRestoreIcon aria-hidden="true" />}
      {busy ? t("archived.restoring") : t("archived.restore")}
    </Button>
  );
}

interface CardRowProps {
  card: ArchivedCard;
  lists: List[];
  canEdit: boolean;
  busy: boolean;
  onRestore: (toListId?: string) => void;
}

function CardRow({ card, lists, canEdit, busy, onRestore }: CardRowProps) {
  const { t } = useTranslation();
  const selectId = useId();
  const [chosen, setChosen] = useState("");
  const needsDestination = card.list_archived;
  // The chosen list, or the first active one when nothing (valid) was chosen.
  const destination = lists.some((l) => l.id === chosen) ? chosen : (lists[0]?.id ?? "");

  return (
    <li className="grid min-w-0 gap-2 rounded-lg border bg-card p-3 shadow-xs" data-testid="archived-card" data-title={card.title}>
      <p className="text-sm font-medium break-words" dir="auto">
        {card.title}
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted-foreground">{t("archived.listLabel")}</dt>
        <dd className="min-w-0 truncate" dir="auto">
          {card.list_title}
          {needsDestination && (
            <span className="ms-2 rounded bg-amber/15 px-1.5 py-0.5 text-[0.6875rem] font-medium text-foreground">{t("archived.listArchived")}</span>
          )}
        </dd>
        <dt className="text-muted-foreground">{t("archived.archivedLabel")}</dt>
        <dd>
          <time dateTime={card.archived_at}>{formatDateTime(card.archived_at)}</time>
        </dd>
      </dl>
      {canEdit && (
        <div className="flex flex-wrap items-end justify-end gap-2 pt-1">
          {needsDestination &&
            (lists.length > 0 ? (
              <div className="grid min-w-0 flex-1 gap-1">
                <label htmlFor={selectId} className="text-xs text-muted-foreground">
                  {t("archived.restoreInto")}
                </label>
                <SelectField
                  id={selectId}
                  size="sm"
                  value={destination}
                  onValueChange={setChosen}
                  options={lists.map((l) => ({ value: l.id, label: l.title }))}
                  data-testid="restore-destination"
                />
              </div>
            ) : (
              <p className="flex-1 text-xs text-muted-foreground">{t("errors.no_active_list")}</p>
            ))}
          <RestoreButton
            busy={busy}
            disabled={needsDestination && destination === ""}
            label={t("archived.restoreCard", { title: card.title })}
            onClick={() => onRestore(needsDestination ? destination : undefined)}
          />
        </div>
      )}
    </li>
  );
}

interface ListRowProps {
  list: ArchivedList;
  canEdit: boolean;
  busy: boolean;
  onRestore: () => void;
}

function ListRow({ list, canEdit, busy, onRestore }: ListRowProps) {
  const { t } = useTranslation();
  return (
    <li className="grid min-w-0 gap-2 rounded-lg border bg-card p-3 shadow-xs" data-testid="archived-list" data-title={list.title}>
      <div className="flex min-w-0 items-start gap-3">
        <div className="grid min-w-0 flex-1 gap-1">
          <p className="text-sm font-medium break-words" dir="auto">
            {list.title}
          </p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
            <dt className="text-muted-foreground">{t("archived.cardsLabel")}</dt>
            <dd data-testid="archived-list-count">{t("archived.listCards", { count: list.card_count })}</dd>
            <dt className="text-muted-foreground">{t("archived.archivedLabel")}</dt>
            <dd>
              <time dateTime={list.archived_at}>{formatDateTime(list.archived_at)}</time>
            </dd>
          </dl>
        </div>
        {canEdit && <RestoreButton busy={busy} label={t("archived.restoreList", { title: list.title })} onClick={onRestore} />}
      </div>
    </li>
  );
}
