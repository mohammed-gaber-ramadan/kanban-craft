// A checklist: progress, and items that each have at most one person and one
// deadline of their own. In a wide column the items line up like a table; in a
// narrow one the person and the deadline go under the item's text.
//
// A card can hold hundreds of items, so the rows are plain buttons and share one
// panel (person or deadline) and one menu, opened next to the button used.
import "@/lib/i18n-extra";
import { memo, useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import {
  AlarmClockIcon,
  CalendarIcon,
  CheckIcon,
  CircleAlertIcon,
  EllipsisIcon,
  ListChecksIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UserPlusIcon,
  UserRoundIcon,
} from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent } from "@/components/ui/popover";
import type { Checklist, ChecklistItem, ItemChange, Person } from "@/lib/api";
import { dueState } from "@/lib/dates";
import { formatDateTime } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useText } from "@/features/v3/text";
import { MENU_ITEM, Section } from "./CardSections";
import { PeoplePicker } from "./CardPopovers";
import { DateTimePicker } from "@/components/DateTimePicker";

type Panel = "person" | "due" | "menu";
type OpenPanel = (item: string, panel: Panel, at: HTMLElement) => void;

/** Checkbox, text, person, deadline, menu. */
const COLUMNS = "@[34rem]:grid-cols-[1.75rem_minmax(0,1fr)_8rem_9.5rem_2rem] @[46rem]:grid-cols-[1.75rem_minmax(0,1fr)_11rem_10.5rem_2rem]";
const CHIP =
  "inline-flex h-8 min-w-0 items-center gap-1.5 rounded-md text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11";

/** "25 Dec, 14:00", with the year when it is another one. */
function shortDue(iso: string, language: string): string {
  const d = new Date(iso);
  return new Intl.DateTimeFormat(language === "en-XA" ? "en" : language, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
  }).format(d);
}

interface RowProps {
  item: ChecklistItem;
  editable: boolean;
  editing: boolean;
  openPanel: Panel | null;
  onToggle: (item: ChecklistItem) => void;
  onEdit: (item: string | null) => void;
  onSaveText: (item: string, text: string) => Promise<boolean>;
  onPanel: OpenPanel;
}

/** Edits an item's text in place; starts from the current text every time. */
function TextForm({ text, onSave, onClose }: { text: string; onSave: (text: string) => Promise<boolean>; onClose: () => void }) {
  const { t } = useText();
  const [draft, setDraft] = useState(text);
  return (
    <form
      className="col-span-2 flex min-w-0 flex-wrap gap-2 py-0.5 @[34rem]:col-span-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const next = draft.trim();
        if (next && (next === text || (await onSave(next)))) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }}
    >
      <Input autoFocus aria-label={t("checklist.itemText")} maxLength={500} dir="auto" value={draft} onChange={(e) => setDraft(e.target.value)} className="min-w-32 flex-1" data-testid="checklist-item-text" />
      <Button type="submit" className="pointer-coarse:h-11" disabled={!draft.trim()}>
        {t("card.save")}
      </Button>
      <Button type="button" variant="ghost" className="pointer-coarse:h-11" onClick={onClose}>
        {t("card.cancel")}
      </Button>
    </form>
  );
}

const Row = memo(function Row({ item, editable, editing, openPanel, onToggle, onEdit, onSaveText, onPanel }: RowProps) {
  const { t, tt, i18n } = useText();
  const state = dueState(item.due_at, item.done);
  const open = (panel: Panel) => (e: MouseEvent<HTMLElement>) => onPanel(item.id, panel, e.currentTarget);
  const popup = (panel: Panel) => ({ "aria-haspopup": panel === "menu" ? ("menu" as const) : ("dialog" as const), "aria-expanded": openPanel === panel });

  const person = item.assignee_id && (
    <>
      <Avatar name={item.assignee_name ?? "?"} className="size-7 text-[10px]" />
      <span className="hidden truncate @[34rem]:inline" aria-hidden={editable || undefined}>
        {item.assignee_name}
      </span>
    </>
  );
  const DueIcon = state === "overdue" ? CircleAlertIcon : state === "complete" ? CheckIcon : state === "soon" ? AlarmClockIcon : CalendarIcon;
  const due = item.due_at && (
    <>
      <DueIcon className="size-4 shrink-0" aria-hidden="true" />
      <span className="grid min-w-0 text-start leading-tight" aria-hidden={editable || undefined}>
        <span className="truncate">{shortDue(item.due_at, i18n.language)}</span>
        {(state === "overdue" || state === "soon") && <span className="text-[11px] font-semibold">{t(`due.${state}`)}</span>}
      </span>
    </>
  );
  const dueClass = cn(
    CHIP,
    "max-w-full border px-2",
    state === "overdue"
      ? "border-red-300 bg-red-100 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
      : state === "soon"
        ? "border-amber/50 bg-amber/20"
        : state === "complete"
          ? "text-muted-foreground"
          : "",
  );

  return (
    <li
      className={cn("grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-x-2 border-b py-1", COLUMNS)}
      data-testid="checklist-item"
      data-due={state ?? undefined}
    >
      <label className={cn("-m-1 grid size-9 cursor-pointer place-items-center self-start pointer-coarse:size-11", !editable && "cursor-default")}>
        <input type="checkbox" className="size-4.5 accent-primary" checked={item.done} disabled={!editable} onChange={() => onToggle(item)} aria-label={item.text} />
      </label>
      {editing ? (
        <TextForm text={item.text} onSave={(text) => onSaveText(item.id, text)} onClose={() => onEdit(null)} />
      ) : (
        <>
          <span
            className={cn("min-w-0 py-1 text-sm wrap-anywhere", item.done && "text-muted-foreground line-through", editable && "cursor-text")}
            dir="auto"
            onClick={() => editable && window.getSelection()?.isCollapsed !== false && onEdit(item.id)}
          >
            {item.text}
          </span>
          <div className="col-start-2 row-start-2 flex min-w-0 flex-wrap items-center gap-2 empty:hidden @[34rem]:contents">
            {editable ? (
              <button
                type="button"
                className={cn(CHIP, "-ms-0.5 rounded-full pe-1 hover:bg-muted pointer-coarse:min-w-11 @[34rem]:-ms-1 @[34rem]:justify-self-start @[34rem]:pe-2", !person && "text-muted-foreground")}
                title={item.assignee_name ?? undefined}
                {...popup("person")}
                onClick={open("person")}
                data-testid="item-person"
              >
                <span className="sr-only">
                  {person
                    ? tt("card.itemPerson", "“{{text}}” is assigned to {{name}}. Change", { text: item.text, name: item.assignee_name })
                    : tt("card.itemAssign", "Assign someone to “{{text}}”", { text: item.text })}
                </span>
                {person || (
                  <>
                    <span className="grid size-7 shrink-0 place-items-center rounded-full border border-dashed border-muted-foreground/60" aria-hidden="true">
                      <UserPlusIcon className="size-3.5" />
                    </span>
                    <span aria-hidden="true">{tt("card.assign", "Assign")}</span>
                  </>
                )}
              </button>
            ) : (
              <span className={cn(CHIP, !person && "hidden text-muted-foreground @[34rem]:inline-flex")} title={item.assignee_name ?? undefined} data-testid="item-person">
                {person || <span aria-hidden="true">–</span>}
                {person && <span className="sr-only @[34rem]:hidden">{item.assignee_name}</span>}
              </span>
            )}
            {editable ? (
              <button
                type="button"
                className={due ? cn(dueClass, "hover:brightness-95 dark:hover:brightness-110 @[34rem]:justify-self-start") : cn(CHIP, "px-2 text-muted-foreground hover:bg-muted @[34rem]:justify-self-start")}
                title={item.due_at ? formatDateTime(item.due_at) : undefined}
                {...popup("due")}
                onClick={open("due")}
                data-testid="item-due"
              >
                <span className="sr-only">
                  {item.due_at
                    ? tt("card.itemDue", "“{{text}}” is due {{date}} ({{state}}). Change", { text: item.text, date: formatDateTime(item.due_at), state: t(`due.${state}`) })
                    : tt("card.itemSetDue", "Set a due date and time for “{{text}}”", { text: item.text })}
                </span>
                {due || (
                  <>
                    <CalendarIcon className="size-4" aria-hidden="true" />
                    <span aria-hidden="true">{tt("card.setDue", "Due date")}</span>
                  </>
                )}
              </button>
            ) : (
              <span className={due ? dueClass : cn(CHIP, "hidden text-muted-foreground @[34rem]:inline-flex")} title={item.due_at ? formatDateTime(item.due_at) : undefined} data-testid="item-due">
                {due || <span aria-hidden="true">–</span>}
              </span>
            )}
          </div>
          {editable && (
            <Button
              variant="ghost"
              size="icon"
              className="col-start-3 row-start-1 self-start pointer-coarse:size-11 @[34rem]:col-start-5 @[34rem]:self-center"
              aria-label={tt("card.actionsFor", "Actions for {{name}}", { name: item.text })}
              {...popup("menu")}
              onClick={open("menu")}
              data-testid="item-menu"
            >
              <EllipsisIcon aria-hidden="true" />
            </Button>
          )}
        </>
      )}
    </li>
  );
});

interface Props {
  checklist: Checklist;
  people: Person[];
  editable: boolean;
  sunday: boolean;
  onRename: (title: string) => Promise<boolean>;
  onDelete: () => void;
  onAddItem: (text: string) => Promise<boolean>;
  /** Applies a change to one item at once and saves it. */
  onItem: (item: string, change: ItemChange) => Promise<boolean>;
  onDeleteItem: (item: string) => void;
}

export function ChecklistSection(props: Props) {
  const { checklist, people, editable, sunday, onRename, onDelete, onAddItem, onDeleteItem } = props;
  const { t, tt } = useText();
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [hideDone, setHideDone] = useState(false);
  const [at, setAt] = useState<{ item: string; panel: Panel; el: HTMLElement } | null>(null);
  const [open, setOpen] = useState(false);

  const total = checklist.items.length;
  const done = checklist.items.filter((i) => i.done).length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const items = hideDone ? checklist.items.filter((i) => !i.done) : checklist.items;
  const current = at && checklist.items.find((i) => i.id === at.item);
  const name = checklist.title === t("checklist.defaultTitle") ? null : checklist.title;

  // Rows keep the same handlers from one render to the next, so a change to one
  // item redraws only that row.
  const latest = useRef(props);
  latest.current = props;
  const onToggle = useCallback((i: ChecklistItem) => void latest.current.onItem(i.id, { done: !i.done }), []);
  const onSaveText = useCallback((id: string, value: string) => latest.current.onItem(id, { text: value }), []);
  const onPanel = useCallback<OpenPanel>((item, panel, el) => {
    setAt({ item, panel, el });
    setOpen(true);
  }, []);
  const close = () => setOpen(false);

  // Someone else removed the item whose panel is open.
  useEffect(() => {
    if (open && !current) setOpen(false);
  }, [open, current]);

  async function add(e: FormEvent) {
    e.preventDefault();
    const v = text.trim();
    if (v && (await onAddItem(v))) setText("");
  }

  return (
    <Section
      id={`checklist:${checklist.id}`}
      testId="checklist"
      data={{ "data-title": checklist.title }}
      icon={<ListChecksIcon />}
      title={t("checklist.defaultTitle")}
      label={checklist.title}
      aside={
        name && (
          <span className="min-w-0 text-sm wrap-anywhere" dir="auto">
            {name}
          </span>
        )
      }
      actions={
        <>
          <span className="text-sm tabular-nums" aria-hidden="true" title={`${pct}%`}>
            {done}/{total}
          </span>
          <div
            className="h-2 w-16 overflow-hidden rounded-full bg-muted @[34rem]:w-32"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
            aria-valuetext={`${pct}%`}
            aria-label={t("checklist.progress", { done, total })}
            data-testid="checklist-progress"
          >
            <div className={cn("h-full rounded-full transition-all motion-reduce:transition-none", pct === 100 ? "bg-moss" : "bg-primary")} style={{ width: `${pct}%` }} />
          </div>
          {(editable || done > 0) && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="ghost" size="icon" className="pointer-coarse:size-11" aria-label={tt("card.checklistMenu", "Actions for checklist {{title}}", { title: checklist.title })} data-testid="checklist-menu">
                    <EllipsisIcon aria-hidden="true" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="w-60">
                {done > 0 && (
                  <DropdownMenuItem className={MENU_ITEM} onClick={() => setHideDone((v) => !v)}>
                    <CheckIcon aria-hidden="true" />
                    {hideDone ? t("checklist.showDone", { count: done }) : t("checklist.hideDone")}
                  </DropdownMenuItem>
                )}
                {editable && (
                  <>
                    <DropdownMenuItem className={MENU_ITEM} onClick={() => setRenaming(checklist.title)} data-testid="checklist-rename">
                      <PencilIcon aria-hidden="true" />
                      {tt("card.renameChecklist", "Rename checklist")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className={MENU_ITEM} variant="destructive" onClick={onDelete} data-testid="checklist-delete">
                      <Trash2Icon aria-hidden="true" />
                      {tt("card.deleteChecklist", "Delete checklist")}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </>
      }
    >
      {renaming !== null && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (renaming.trim() && (await onRename(renaming.trim()))) setRenaming(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            e.preventDefault();
            setRenaming(null);
          }}
        >
          <Input autoFocus aria-label={t("checklist.title")} maxLength={200} dir="auto" value={renaming} onChange={(e) => setRenaming(e.target.value)} className="min-w-32 flex-1" data-testid="checklist-rename-title" />
          <Button type="submit" className="pointer-coarse:h-11" disabled={!renaming.trim()}>
            {t("card.save")}
          </Button>
          <Button type="button" variant="ghost" className="pointer-coarse:h-11" onClick={() => setRenaming(null)}>
            {t("card.cancel")}
          </Button>
        </form>
      )}
      <div>
        {items.length > 0 && (
          <div className={cn("hidden gap-x-2 rounded-md bg-muted py-1.5 text-xs font-medium text-muted-foreground @[34rem]:grid", COLUMNS)} aria-hidden="true">
            <span className="col-start-2">{tt("card.colTask", "Task")}</span>
            <span>{tt("card.colAssigned", "Assigned")}</span>
            <span>{tt("card.colDue", "Due date and time")}</span>
          </div>
        )}
        <ul>
          {items.map((item) => (
            <Row
              key={item.id}
              item={item}
              editable={editable}
              editing={editable && editing === item.id}
              openPanel={open && at?.item === item.id ? at.panel : null}
              onToggle={onToggle}
              onEdit={setEditing}
              onSaveText={onSaveText}
              onPanel={onPanel}
            />
          ))}
        </ul>
        {hideDone && done > 0 && (
          <Button variant="link" size="sm" className="px-1" onClick={() => setHideDone(false)}>
            {t("checklist.showDone", { count: done })}
          </Button>
        )}
      </div>

      {editable && at && current && (
        <>
          <Popover open={open && at.panel !== "menu"} onOpenChange={(o) => !o && close()}>
            <PopoverContent
              anchor={at.el}
              finalFocus={() => at.el}
              title={at.panel === "due" ? tt("card.colDue", "Due date and time") : tt("card.assignItem", "Assign this item")}
              data-testid={at.panel === "due" ? "item-due-popover" : "item-person-popover"}
            >
              <p className="-mt-1 line-clamp-2 text-center text-xs wrap-anywhere text-muted-foreground" dir="auto">
                {current.text}
              </p>
              {at.panel === "due" ? (
                <DateTimePicker key={current.id} value={current.due_at} sunday={sunday} clearLabel={tt("card.clearDue", "Clear due date")} onSave={(due_at) => props.onItem(current.id, { due_at })} onDone={close} />
              ) : (
                <>
                  {current.assignee_id && (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-8 pointer-coarse:h-11"
                      onClick={() => {
                        close();
                        void props.onItem(current.id, { assignee_id: null });
                      }}
                      data-testid="item-unassign"
                    >
                      {tt("card.unassign", "Remove {{name}}", { name: current.assignee_name })}
                    </Button>
                  )}
                  <PeoplePicker
                    people={people}
                    selected={new Set(current.assignee_id ? [current.assignee_id] : [])}
                    onPick={(p, on) => {
                      close();
                      void props.onItem(current.id, { assignee_id: on ? p.id : null });
                    }}
                  />
                </>
              )}
            </PopoverContent>
          </Popover>
          <DropdownMenu open={open && at.panel === "menu"} onOpenChange={(o) => !o && close()}>
            <DropdownMenuContent anchor={at.el} align="end" className="w-56" finalFocus={() => at.el}>
              <DropdownMenuItem className={MENU_ITEM} onClick={() => setEditing(current.id)} data-testid="item-edit">
                <PencilIcon aria-hidden="true" />
                {tt("card.editItem", "Edit text")}
              </DropdownMenuItem>
              {current.assignee_id && (
                <DropdownMenuItem className={MENU_ITEM} onClick={() => void props.onItem(current.id, { assignee_id: null })}>
                  <UserRoundIcon aria-hidden="true" />
                  {tt("card.unassignItem", "Remove the person")}
                </DropdownMenuItem>
              )}
              {current.due_at && (
                <DropdownMenuItem className={MENU_ITEM} onClick={() => void props.onItem(current.id, { due_at: null })}>
                  <CalendarIcon aria-hidden="true" />
                  {tt("card.clearDue", "Clear due date")}
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem className={MENU_ITEM} variant="destructive" onClick={() => onDeleteItem(current.id)} data-testid="item-delete">
                <Trash2Icon aria-hidden="true" />
                {tt("card.deleteItem", "Delete item")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}

      {editable &&
        (adding ? (
          <form className="grid gap-2" onSubmit={add}>
            <Input
              autoFocus
              aria-label={t("checklist.itemText")}
              placeholder={t("checklist.itemPlaceholder")}
              maxLength={500}
              dir="auto"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setAdding(false);
                }
              }}
              data-testid="checklist-item-input"
            />
            <div className="flex gap-2">
              <Button type="submit" size="sm" className="pointer-coarse:h-11" disabled={!text.trim()}>
                {t("checklist.addItem")}
              </Button>
              <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={() => setAdding(false)}>
                {t("card.cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <Button variant="ghost" size="sm" className="h-8 justify-self-start px-1.5 text-primary pointer-coarse:h-11" onClick={() => setAdding(true)} data-testid="checklist-add-item">
            <PlusIcon aria-hidden="true" />
            {t("checklist.addItem")}
          </Button>
        ))}
    </Section>
  );
}
