// The Actions menu of a card (copy its link, move, duplicate, make template,
// archive) and the small windows its choices open. People who can't edit have no
// menu, just a button for the link; on phones the menu holds it and Watch.
import "@/lib/i18n-extra";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { ArchiveIcon, ArchiveRestoreIcon, ArrowRightLeftIcon, BookmarkPlusIcon, ChevronDownIcon, CopyIcon, EllipsisIcon, EyeIcon, EyeOffIcon, LinkIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { api, type CardDetail, type CardExtras, type CopyParts, type List } from "@/lib/api";
import { v3, type CardMore } from "@/lib/api-v3";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { cardAddress } from "@/lib/links";
import { useText } from "@/features/v3/text";
import { MENU_ITEM } from "./CardSections";

interface Props {
  workspaceId: string;
  card: CardDetail;
  extras: CardExtras;
  more?: CardMore;
  lists: List[];
  /** The phone header: a "…" button, and Watch moves into the menu. */
  compact: boolean;
  /** May change the card. */
  editable: boolean;
  canRestore: boolean;
  watching: boolean;
  onWatch: () => void;
  onMove: (list: string, position: "top" | "bottom") => Promise<boolean>;
  onTransfer: (board: { id: string; title: string }, list: string) => Promise<boolean>;
  onDuplicate: (list: string, title: string, parts: CopyParts) => Promise<boolean>;
  onArchive: () => void;
  onRestore: () => void;
}

type Window = "move" | "duplicate" | "template";

export function CardActions(props: Props) {
  const { workspaceId, card, lists, compact, editable, canRestore, watching } = props;
  const { t, tt } = useText();
  const [open, setOpen] = useState<Window | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(null);
  async function copyLink() {
    if (await copyText(cardAddress(workspaceId, card.board_id, card.id))) toast.success(tt("links.cardCopied", "Link to this card copied."));
    else toast.error(tt("links.copyFailed", "The browser didn't allow copying. Copy the address from the address bar instead."));
  }
  if (!editable && !canRestore && !compact)
    return (
      <Button variant="outline" size="lg" className="pointer-coarse:h-11" onClick={() => void copyLink()} data-testid="card-copy-link">
        <LinkIcon aria-hidden="true" />
        {tt("links.copy", "Copy link")}
      </Button>
    );
  const title = open === "move" ? t("card.move") : open === "duplicate" ? t("card.duplicate") : tt("card.makeTemplate", "Make template");
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={trigger}
          render={
            compact ? (
              <Button variant="ghost" size="icon" className="size-11" aria-label={t("card.actions")} data-testid="card-actions">
                <EllipsisIcon className="size-5" aria-hidden="true" />
              </Button>
            ) : (
              <Button size="lg" className="pointer-coarse:h-11" data-testid="card-actions">
                {t("card.actions")}
                <ChevronDownIcon aria-hidden="true" />
              </Button>
            )
          }
        />
        <DropdownMenuContent align="end" className="w-56" data-testid="card-actions-menu">
          {compact && (
            <DropdownMenuItem className={MENU_ITEM} onClick={props.onWatch} data-testid="card-watch">
              {watching ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
              {watching ? tt("card.stopWatching", "Stop watching") : t("cardx.watch")}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem className={MENU_ITEM} onClick={() => void copyLink()} data-testid="card-copy-link">
            <LinkIcon aria-hidden="true" />
            {tt("links.copyCard", "Copy card link")}
          </DropdownMenuItem>
          {editable && (
            <>
              <DropdownMenuItem className={MENU_ITEM} onClick={() => setOpen("move")} data-testid="card-move">
                <ArrowRightLeftIcon aria-hidden="true" />
                {tt("card.moveMenu", "Move…")}
              </DropdownMenuItem>
              <DropdownMenuItem className={MENU_ITEM} onClick={() => setOpen("duplicate")} data-testid="card-duplicate">
                <CopyIcon aria-hidden="true" />
                {tt("card.duplicateMenu", "Duplicate…")}
              </DropdownMenuItem>
              <DropdownMenuItem className={MENU_ITEM} onClick={() => setOpen("template")} data-testid="card-make-template">
                <BookmarkPlusIcon aria-hidden="true" />
                {tt("card.templateMenu", "Make template…")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className={MENU_ITEM} variant="destructive" onClick={props.onArchive} data-testid="card-archive">
                <ArchiveIcon aria-hidden="true" />
                {t("card.archive")}
              </DropdownMenuItem>
            </>
          )}
          {canRestore && (
            <DropdownMenuItem className={MENU_ITEM} onClick={props.onRestore}>
              <ArchiveRestoreIcon aria-hidden="true" />
              {t("card.restore")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={open !== null} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" finalFocus={trigger} data-testid="card-action-dialog">
          <DialogTitle>{title}</DialogTitle>
          {open === "move" && <MoveForm workspaceId={workspaceId} card={card} lists={lists} onMove={props.onMove} onTransfer={props.onTransfer} onDone={close} />}
          {open === "duplicate" && <DuplicateForm card={card} extras={props.extras} more={props.more} lists={lists} onDuplicate={props.onDuplicate} onDone={close} />}
          {open === "template" && <TemplateForm workspaceId={workspaceId} card={card} onDone={close} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Form({ submit, disabled, run, onDone, testId, buttonId, children }: { submit: string; disabled?: boolean; run: () => Promise<boolean>; onDone: () => void; testId: string; buttonId?: string; children: ReactNode }) {
  const { t } = useText();
  const [busy, setBusy] = useState(false);
  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (await run()) onDone();
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="grid gap-4" onSubmit={send} data-testid={testId}>
      {children}
      <div className="flex gap-2">
        <Button type="submit" className="pointer-coarse:h-11" disabled={busy || disabled} data-testid={buttonId}>
          {submit}
        </Button>
        <Button type="button" variant="ghost" className="pointer-coarse:h-11" onClick={onDone}>
          {t("card.cancel")}
        </Button>
      </div>
    </form>
  );
}

const options = (lists: List[]) => lists.map((l) => ({ value: l.id, label: l.title }));

type MoveProps = Pick<Props, "workspaceId" | "card" | "lists" | "onMove" | "onTransfer"> & { onDone: () => void };

function MoveForm({ workspaceId, card, lists, onMove, onTransfer, onDone }: MoveProps) {
  const { t, tt } = useText();
  const [board, setBoard] = useState(card.board_id);
  const [list, setList] = useState(card.list_id);
  const [position, setPosition] = useState<"top" | "bottom">("bottom");
  const ids = { board: useId(), list: useId(), position: useId() };
  const here = board === card.board_id;
  const boards = useQuery({ queryKey: ["boards", workspaceId, false, "", "editable"], queryFn: () => api.boards(workspaceId) });
  const other = useQuery({ queryKey: ["board", workspaceId, board], queryFn: () => api.board(workspaceId, board), enabled: !here });
  const choices = (boards.data?.boards ?? []).filter((b) => b.can_edit !== false || b.id === card.board_id);
  const there = [...(other.data?.board.lists ?? [])].sort((a, b) => (a.position < b.position ? -1 : 1));
  const target = here || there.some((l) => l.id === list) ? list : (there[0]?.id ?? "");
  const run = () => {
    const to = choices.find((b) => b.id === board);
    return here ? onMove(target, position) : to ? onTransfer(to, target) : Promise.resolve(false);
  };
  return (
    <Form submit={t("card.move")} disabled={!target} run={run} onDone={onDone} testId="move-form">
      {choices.length > 1 && (
        <div className="grid gap-1.5">
          <Label htmlFor={ids.board}>{tt("card.moveBoard", "Board")}</Label>
          <SelectField
            id={ids.board}
            value={board}
            onValueChange={(v) => {
              setBoard(v);
              setList(v === card.board_id ? card.list_id : "");
            }}
            options={choices.map((b) => ({ value: b.id, label: b.id === card.board_id ? tt("card.moveThisBoard", "{{board}} (this board)", { board: b.title }) : b.title }))}
            data-testid="move-board"
          />
        </div>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor={ids.list}>{t("card.moveTo")}</Label>
        <SelectField id={ids.list} value={target} onValueChange={setList} options={options(here ? lists : there)} disabled={!here && !other.data} data-testid="move-list" />
        {!here && other.data && there.length === 0 && <p className="text-xs text-muted-foreground">{tt("card.moveNoLists", "That board has no lists yet.")}</p>}
      </div>
      {here ? (
        <div className="grid gap-1.5">
          <Label htmlFor={ids.position}>{t("card.position")}</Label>
          <SelectField
            id={ids.position}
            value={position}
            onValueChange={(v) => setPosition(v as "top" | "bottom")}
            options={[
              { value: "top", label: t("card.top") },
              { value: "bottom", label: t("card.bottom") },
            ]}
          />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {tt("card.moveBoardHint", "The card goes to the bottom of that list. Its labels go along; people who can't see that board are unassigned, and the values of this board's custom fields are removed.")}
        </p>
      )}
    </Form>
  );
}

/** The parts a copy can take along that this card has. */
function partsOf(card: CardDetail, extras: CardExtras, more?: CardMore): (keyof CopyParts)[] {
  const items = extras.checklists.flatMap((l) => l.items);
  const has: Record<keyof CopyParts, boolean> = {
    description: !!card.description,
    labels: extras.labels.length > 0,
    priority: !!card.priority,
    checklists: extras.checklists.length > 0,
    progress: items.some((i) => i.done),
    fields: !!more && (Object.keys(more.fields).length > 0 || !!more.location || more.estimate_minutes !== null),
    assignees: extras.assignees.length > 0 || items.some((i) => i.assignee_id),
    dates: !!(extras.dates.start_at || extras.dates.due_at) || items.some((i) => i.due_at),
    attachments: extras.attachments.length > 0,
    relations: !!more && more.related.length + (more.extensions["dependencies"] ? more.blocked_by.length : 0) > 0,
  };
  return (Object.keys(has) as (keyof CopyParts)[]).filter((k) => has[k]);
}

const USUAL: CopyParts = {
  description: true,
  labels: true,
  priority: true,
  checklists: true,
  progress: false,
  fields: true,
  assignees: false,
  dates: false,
  attachments: false,
  relations: false,
};

type DuplicateProps = Pick<Props, "card" | "extras" | "more" | "lists" | "onDuplicate"> & { onDone: () => void };

function DuplicateForm({ card, extras, more, lists, onDuplicate, onDone }: DuplicateProps) {
  const { t, tt, i18n } = useText();
  const [title, setTitle] = useState(t("card.copyOf", { title: card.title }));
  const [list, setList] = useState(card.list_id);
  const [parts, setParts] = useState(USUAL);
  const ids = { title: useId(), list: useId() };
  const names: Record<keyof CopyParts, string> = {
    description: tt("copy.description", "Description"),
    labels: tt("copy.labels", "Labels"),
    priority: tt("copy.priority", "Priority"),
    checklists: tt("copy.checklists", "Checklists"),
    progress: tt("copy.progress", "Keep finished items ticked"),
    fields: tt("copy.fields", "Custom fields and estimate"),
    assignees: tt("copy.assignees", "Assigned members"),
    dates: tt("copy.dates", "Dates and reminders"),
    attachments: tt("copy.attachments", "Attachments"),
    relations: tt("copy.relations", "Links to other cards"),
  };
  const there = partsOf(card, extras, more);
  const taken = there.filter((k) => parts[k] && k !== "progress").map((k) => names[k]);
  return (
    <Form submit={t("card.duplicate")} disabled={!title.trim()} run={() => onDuplicate(list, title.trim(), parts)} onDone={onDone} testId="duplicate-form">
      <div className="grid gap-1.5">
        <Label htmlFor={ids.title}>{t("card.duplicateTitle")}</Label>
        <Input id={ids.title} value={title} maxLength={512} dir="auto" onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={ids.list}>{t("card.duplicateList")}</Label>
        <SelectField id={ids.list} value={list} onValueChange={setList} options={options(lists)} />
      </div>
      {there.length > 0 && (
        <details className="group text-sm" data-testid="duplicate-options">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            <ChevronDownIcon className="size-4 -rotate-90 transition-transform group-open:rotate-0 motion-reduce:transition-none rtl:rotate-90 rtl:group-open:rotate-0" aria-hidden="true" />
            {tt("copy.choose", "Choose what to copy")}
          </summary>
          <div className="mt-2 grid gap-1.5 ps-5.5">
            {there.map((k) => (
              <label key={k} className={cn("flex items-center gap-2 has-disabled:text-muted-foreground pointer-coarse:min-h-11", k === "progress" && "ms-6")}>
                <input
                  type="checkbox"
                  checked={parts[k] && (k !== "progress" || parts.checklists)}
                  disabled={k === "progress" && !parts.checklists}
                  onChange={(e) => setParts({ ...parts, [k]: e.target.checked })}
                  data-testid={`duplicate-${k}`}
                />
                {names[k]}
              </label>
            ))}
          </div>
        </details>
      )}
      <p className="text-xs text-muted-foreground" data-testid="duplicate-hint">
        {taken.length > 0
          ? tt("copy.takes", "The copy gets: {{parts}}. Comments and history stay here.", { parts: new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(taken) })
          : tt("copy.takesTitle", "The copy gets the title only.")}
      </p>
    </Form>
  );
}

function TemplateForm({ workspaceId, card, onDone }: { workspaceId: string; card: CardDetail; onDone: () => void }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const [name, setName] = useState(card.title.slice(0, 100));
  const [category, setCategory] = useState("General");
  const [shared, setShared] = useState(false);
  const ids = { name: useId(), category: useId() };
  async function run() {
    try {
      await v3.createTemplate(workspaceId, { name, category, scope: shared ? "workspace" : "personal", from_card: { board_id: card.board_id, card_id: card.id } });
      toast.success(tt("card.templateSaved", "Template saved. Find it under Templates."));
      void qc.invalidateQueries({ queryKey: ["templates", workspaceId] });
      return true;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return false;
    }
  }
  return (
    <Form submit={tt("templates.create", "Create template")} disabled={!name.trim() || !category.trim()} run={run} onDone={onDone} testId="card-template-form" buttonId="template-save">
      <div className="grid gap-1.5">
        <Label htmlFor={ids.name}>{tt("templates.name", "Name")}</Label>
        <Input id={ids.name} value={name} maxLength={100} required dir="auto" onChange={(e) => setName(e.target.value)} data-testid="template-name" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={ids.category}>{tt("templates.category", "Category")}</Label>
        <Input id={ids.category} value={category} maxLength={40} required onChange={(e) => setCategory(e.target.value)} />
      </div>
      <label className="flex items-center gap-2 text-sm pointer-coarse:min-h-11">
        <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} data-testid="template-shared" />
        {tt("templates.shareWorkspace", "Share with the workspace (otherwise only you see it)")}
      </label>
      <p className="text-xs text-muted-foreground">{tt("templates.keeps", "Keeps the description, labels, priority, custom fields and checklists. Members, dates and attachments can be copied when it is used.")}</p>
    </Form>
  );
}
