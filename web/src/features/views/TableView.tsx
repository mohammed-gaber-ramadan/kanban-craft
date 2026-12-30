// The board as a table: one row per card (the same filtered cards as the board),
// sortable columns, and quick edits for list, priority, due date and completion.
// Edits go through the same server actions as the board, so both views (and
// everyone else's) update together.
import "@/lib/i18n-extra";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react";
import { SelectField } from "@/components/ui/select";
import { api, type BoardDetail, type Card } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { dayDate, startDay } from "@/lib/calendar";
import { dueState, shortDate } from "@/lib/dates";
import { formatDateTime } from "@/lib/i18n";
import { createdAt, sortCards, type SortKey } from "@/lib/filters";
import { labelColor } from "@/lib/labels";
import {
  PRIORITY_KEY,
  PRIORITY_LEVELS,
  PriorityIcon,
  priorityOf,
} from "@/lib/priority";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import { useBoardMeta } from "@/features/board/boardMeta";
import { cn } from "@/lib/utils";
import { DateField } from "@/components/DateField";
import { WORKDAY_END } from "@/lib/calendar";
import { Avatar } from "@/components/Avatar";
import { v3 } from "@/lib/api-v3";
import { duration, useText } from "@/features/v3/text";
import { confirmWaiting } from "./confirmWaiting";
import { LinkedCards, linksByCard } from "./LinkedCards";
import { readEdges, useDependencies } from "./TimelineDependencies";
import { FieldCell } from "@/features/v3/FieldCell";
import { inFieldOrder } from "@/features/v3/fieldFormat";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  /** Every card of the board, also the ones the filters hide. */
  allCards: Card[];
  canEdit: boolean;
  sort: SortKey;
  onSort: (sort: SortKey) => void;
  onOpenCard: (cardId: string) => void;
  onRefresh: () => void;
}

type Column =
  | "title"
  | "list"
  | "people"
  | "labels"
  | "priority"
  | "start"
  | "due"
  | "checklist"
  | "status";
const SORTABLE: Partial<Record<Column, SortKey>> = {
  title: "title",
  priority: "priority",
  due: "due",
};

export default function TableView({
  workspaceId,
  board,
  allCards,
  canEdit,
  sort,
  onSort,
  onOpenCard,
  onRefresh,
}: Props) {
  const { t } = useTranslation();
  const { tt } = useText();
  const sunday = board.extensions?.["enhanced-calendar"]?.week_start === "sunday";
  const qc = useQueryClient();
  const { labels, people, selecting, selected, toggleSelected } =
    useBoardMeta();
  const [byList, setByList] = useState<"asc" | "desc" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Completion shows at once; the server's answer then confirms (or rolls back).
  const [doneNow, setDoneNow] = useState<Record<string, boolean>>({});
  const lists = useMemo(
    () => [...board.lists].sort((a, b) => (a.position < b.position ? -1 : 1)),
    [board.lists],
  );
  const relations = useDependencies(workspaceId, board.id);
  const links = useMemo(
    () => linksByCard(relations ? readEdges(relations, { id: board.id, cards: allCards }).edges : []),
    [relations, board.id, allCards],
  );
  const listOptions = useMemo(
    () => lists.map((l) => ({ value: l.id, label: l.title })),
    [lists],
  );
  const priorityOptions = useMemo(
    () =>
      PRIORITY_LEVELS.map((x) => ({
        value: String(x),
        label: t(`priority.${PRIORITY_KEY[x]}`),
      })),
    [t],
  );
  const listIndex = useMemo(
    () => new Map(lists.map((l, i) => [l.id, i])),
    [lists],
  );

  const rows = useMemo(() => {
    // Manual order follows the board: list by list, each in its saved order.
    let r =
      sort === "manual"
        ? sortCards(board.cards, "manual").sort(
            (a, b) =>
              (listIndex.get(a.list_id) ?? 0) - (listIndex.get(b.list_id) ?? 0),
          )
        : board.cards;
    if (byList)
      r = [...r].sort(
        (a, b) =>
          ((listIndex.get(a.list_id) ?? 0) - (listIndex.get(b.list_id) ?? 0)) *
          (byList === "asc" ? 1 : -1),
      );
    return r;
  }, [board.cards, sort, byList, listIndex]);

  async function edit(
    card: Card,
    run: () => Promise<unknown>,
    message: string,
  ): Promise<boolean> {
    setBusy(card.id);
    try {
      await run();
      toast.success(message);
      onRefresh();
      await qc.invalidateQueries({
        queryKey: keys.board(workspaceId, board.id),
      });
      return true;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return false;
    } finally {
      setBusy(null);
    }
  }

  const header = (col: Column) => {
    const key = SORTABLE[col];
    const label = t(`table.${col}`);
    if (col === "list") {
      return (
        <button
          type="button"
          className="inline-flex items-center gap-1 font-semibold outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() =>
            setByList(
              byList === "asc" ? "desc" : byList === "desc" ? null : "asc",
            )
          }
        >
          {label}
          {byList === "asc" ? (
            <ArrowUpIcon className="size-3.5" aria-hidden="true" />
          ) : byList === "desc" ? (
            <ArrowDownIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <ArrowUpDownIcon
              className="size-3.5 opacity-40"
              aria-hidden="true"
            />
          )}
        </button>
      );
    }
    if (!key) return label;
    const active = sort === key;
    return (
      <button
        type="button"
        className="inline-flex items-center gap-1 font-semibold outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => {
          setByList(null);
          onSort(active ? "manual" : key);
        }}
        data-testid={`sort-${col}`}
      >
        {label}
        {active ? (
          <ArrowDownIcon className="size-3.5" aria-hidden="true" />
        ) : (
          <ArrowUpDownIcon className="size-3.5 opacity-40" aria-hidden="true" />
        )}
      </button>
    );
  };
  const ariaSort = (col: Column) => {
    if (col === "list")
      return byList === "asc"
        ? "ascending"
        : byList === "desc"
          ? "descending"
          : undefined;
    const key = SORTABLE[col];
    return key && sort === key && !byList
      ? key === "priority"
        ? "descending"
        : "ascending"
      : undefined;
  };
  const fields = useMemo(() => inFieldOrder(board.fields), [board.fields]);
  const timeOn = !!board.extensions?.["time-tracking"];
  const votesOn = !!board.extensions?.["voting"];
  const columns: Column[] = [
    "title",
    "list",
    "people",
    "labels",
    "priority",
    "start",
    "due",
    "checklist",
    "status",
  ];

  return (
    <div
      className="min-h-0 flex-1 overflow-auto p-3 sm:p-6"
      data-testid="table-view"
    >
      <div className="overflow-x-auto rounded-xl border bg-background shadow-sm">
        <table className="w-full min-w-[68rem] border-collapse text-sm">
          <caption className="sr-only">
            {t("table.caption", { board: board.title, count: rows.length })}
          </caption>
          <thead className="bg-muted/60 text-start text-xs text-muted-foreground">
            <tr>
              {selecting && (
                <th scope="col" className="w-10 px-3 py-2">
                  <span className="sr-only">{t("table.select")}</span>
                </th>
              )}
              {columns.map((c) => (
                <th
                  key={c}
                  scope="col"
                  aria-sort={ariaSort(c)}
                  className="px-3 py-2 text-start font-semibold whitespace-nowrap"
                >
                  {header(c)}
                </th>
              ))}
              {fields.map((f) => (
                <th
                  key={f.id}
                  scope="col"
                  aria-sort={sort === `field:${f.id}` ? "ascending" : undefined}
                  className="px-3 py-2 text-start font-semibold whitespace-nowrap"
                >
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-semibold outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      setByList(null);
                      onSort(sort === `field:${f.id}` ? "manual" : `field:${f.id}`);
                    }}
                    data-testid="sort-field"
                  >
                    <span dir="auto">{f.name}</span>
                    {sort === `field:${f.id}` ? (
                      <ArrowDownIcon className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ArrowUpDownIcon className="size-3.5 opacity-40" aria-hidden="true" />
                    )}
                  </button>
                </th>
              ))}
              {timeOn && (
                <th scope="col" className="px-3 py-2 text-start font-semibold whitespace-nowrap">
                  {t("v3.table.time", { defaultValue: "Time / estimate" })}
                </th>
              )}
              {votesOn && (
                <th scope="col" className="px-3 py-2 text-start font-semibold whitespace-nowrap">
                  <button type="button" className="inline-flex items-center gap-1 font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onSort(sort === "votes" ? "manual" : "votes")}>
                    {t("v3.table.votes", { defaultValue: "Votes" })}
                    <ArrowUpDownIcon className="size-3.5 opacity-40" aria-hidden="true" />
                  </button>
                </th>
              )}
              <th
                scope="col"
                className="px-3 py-2 text-start font-semibold whitespace-nowrap"
              >
                {t("table.created")}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={columns.length + 2 + fields.length + (timeOn ? 1 : 0) + (votesOn ? 1 : 0)}
                  className="px-3 py-8 text-center text-muted-foreground"
                >
                  {t("table.empty")}
                </td>
              </tr>
            )}
            {rows.map((c) => {
              const p = priorityOf(c.priority);
              const due = dueState(c.due_at, c.due_complete);
              const disabled = !canEdit || busy === c.id;
              const isSelected = !!selected?.has(c.id);
              return (
                <tr
                  key={c.id}
                  className={cn(
                    "border-t align-middle hover:bg-muted/30",
                    isSelected && "bg-primary/5",
                  )}
                  data-testid="table-row"
                  data-card-title={c.title}
                >
                  {selecting && (
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={isSelected}
                        onChange={() => toggleSelected?.(c.id)}
                        aria-label={t("table.selectCard", { card: c.title })}
                      />
                    </td>
                  )}
                  <th
                    scope="row"
                    className="max-w-72 min-w-48 px-3 py-2 text-start font-medium"
                  >
                    <button
                      type="button"
                      className="line-clamp-2 rounded text-start underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onOpenCard(c.id)}
                      dir="auto"
                      data-testid="table-open"
                    >
                      {c.title}
                    </button>
                    {links.has(c.id) && (
                      <LinkedCards
                        workspaceId={workspaceId}
                        title={c.title}
                        done={!!c.due_complete}
                        links={links.get(c.id)!}
                        onOpenCard={onOpenCard}
                      />
                    )}
                  </th>
                  <td className="px-3 py-2">
                    <SelectField
                      size="sm"
                      className="w-40"
                      value={c.list_id}
                      disabled={!canEdit}
                      readOnly={busy === c.id}
                      aria-label={t("table.listFor", { card: c.title })}
                      onValueChange={(to) =>
                        void edit(
                          c,
                          () =>
                            api.moveCard(workspaceId, board.id, c.id, {
                              to_list_id: to,
                              position: "bottom",
                            }),
                          t("table.moved", {
                            list: lists.find((l) => l.id === to)?.title ?? "",
                          }),
                        )
                      }
                      options={listOptions}
                      data-testid="table-list"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex flex-wrap gap-1">
                      {(c.assignees ?? []).map((id) => {
                        const person = people.get(id);
                        return person ? (
                          <span
                            key={id}
                            className="inline-flex items-center gap-1 rounded-full bg-muted py-0.5 ps-0.5 pe-2 text-xs"
                            title={person.display_name}
                          >
                            <Avatar name={person.display_name} avatar={person.avatar} className="size-5 text-[9px]" />
                            {person.display_name}
                          </span>
                        ) : null;
                      })}
                      {!(c.assignees ?? []).length && (
                        <span className="text-xs text-muted-foreground">
                          {t("toolbar.unassigned")}
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex flex-wrap gap-1">
                      {(c.labels ?? []).map((id) => {
                        const l = labels.get(id);
                        if (!l) return null;
                        const col = labelColor(l.color);
                        return (
                          <span
                            key={id}
                            className="rounded px-1.5 py-0.5 text-xs font-medium"
                            style={{ background: col.bg, color: col.fg }}
                          >
                            {l.name || t(`labels.color.${col.id}`)}
                          </span>
                        );
                      })}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1.5">
                      <PriorityIcon priority={p} />
                      <SelectField
                        size="sm"
                        className="w-36"
                        value={String(p)}
                        disabled={!canEdit}
                        readOnly={busy === c.id}
                        aria-label={t("table.priorityFor", { card: c.title })}
                        onValueChange={(v) => {
                          const value = Number(v);
                          void edit(
                            c,
                            () => pro.setPriority(workspaceId, board.id, c.id, value),
                            t("table.prioritySet", { priority: t(`priority.${PRIORITY_KEY[priorityOf(value)]}`) }),
                          );
                        }}
                        options={priorityOptions}
                        data-testid="table-priority"
                      />
                    </span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                    {c.start_at ? (
                      <span title={c.start_has_time ? formatDateTime(c.start_at) : undefined}>{shortDate(dayDate(startDay(c.start_at, c.start_has_time)))}</span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1">
                      <DateField
                        label={t("table.dueFor", { card: c.title })}
                        value={c.due_at ?? null}
                        withTime
                        defaultTime={WORKDAY_END}
                        disabled={disabled}
                        sunday={sunday}
                        className={cn(
                          due === "overdue" &&
                            "border-destructive text-destructive",
                        )}
                        onSave={(iso) =>
                          edit(
                            c,
                            () =>
                              pro.bulk(workspaceId, board.id, [
                                {
                                  card_ids: [c.id],
                                  action: { type: "due", due_at: iso },
                                },
                              ]),
                            iso
                              ? t("table.dueSet", { date: shortDate(iso) })
                              : t("table.dueCleared"),
                          )
                        }
                        data-testid="table-due"
                      />
                      {due === "overdue" && (
                        <span className="text-xs font-medium text-red-700 dark:text-red-300">
                          {t("due.overdue")}
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {(c.checklist_total ?? 0) > 0 ? (
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="h-1.5 w-14 overflow-hidden rounded-full bg-muted"
                          aria-hidden="true"
                        >
                          <span
                            className="block h-full rounded-full bg-moss"
                            style={{
                              width: `${((c.checklist_done ?? 0) / (c.checklist_total ?? 1)) * 100}%`,
                            }}
                          />
                        </span>
                        {c.checklist_done ?? 0}/{c.checklist_total}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <label className="inline-flex items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={doneNow[c.id] ?? !!c.due_complete}
                        disabled={disabled}
                        onChange={(e) => {
                          const done = e.target.checked;
                          if (done && !confirmWaiting(board, [c.id], tt)) return;
                          setDoneNow((s) => ({ ...s, [c.id]: done }));
                          void edit(
                            c,
                            () =>
                              pro.bulk(workspaceId, board.id, [
                                {
                                  card_ids: [c.id],
                                  action: { type: "complete", done },
                                },
                              ]),
                            done ? t("table.completed") : t("table.reopened"),
                          ).finally(() =>
                            setDoneNow((s) => {
                              const next = { ...s };
                              delete next[c.id];
                              return next;
                            }),
                          );
                        }}
                        data-testid="table-complete"
                      />
                      {c.due_complete
                        ? t("toolbar.status.done")
                        : t("toolbar.status.open")}
                    </label>
                  </td>
                  {fields.map((f) => (
                    <td key={f.id} className="px-3 py-2">
                      <FieldCell
                        field={f}
                        value={c.fields?.[f.id]}
                        editable={canEdit}
                        saving={busy === c.id}
                        cardTitle={c.title}
                        onSave={(v) =>
                          edit(c, () => v3.setFieldValue(workspaceId, board.id, c.id, f.id, v), t("v3.table.fieldSaved", { defaultValue: "{{field}} saved.", field: f.name }))
                        }
                      />
                    </td>
                  ))}
                  {timeOn && (
                    <td className="px-3 py-2 whitespace-nowrap tabular-nums" data-testid="table-time">
                      {c.spent_minutes || c.estimate_minutes ? `${duration(c.spent_minutes ?? 0)}${c.estimate_minutes ? ` / ${duration(c.estimate_minutes)}` : ""}` : "—"}
                    </td>
                  )}
                  {votesOn && <td className="px-3 py-2 tabular-nums">{c.votes ?? 0}</td>}
                  <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                    {shortDate(new Date(createdAt(c.id)).toISOString())}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
