// The template gallery (v0.3.0): starter, workspace and personal templates by
// category. Card templates become cards in a list (members, dates and
// attachments optional); board templates become boards. Every template can be
// looked at first; nothing is made until "Create". Templates can be duplicated,
// edited and deleted by the people allowed to.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useId, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { ArrowLeftIcon, CopyIcon, EyeIcon, LayoutTemplateIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import type { BoardDetail } from "@/lib/api";
import { v3, type Starter, type Template, type TemplateSkipped } from "@/lib/api-v3";
import { navigate } from "@/lib/router";
import { keys } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import { cn } from "@/lib/utils";
import { useText, type TT } from "./text";
import { BoardFacts, BoardPicture, CardOutline } from "./TemplatePreview";
import { userZone } from "@/lib/dates";

type Item = (Template | (Starter & { scope: "starter"; can_edit: false; owner_name: null })) & { starter?: boolean };

/** What the new board had to do without, in words. */
function missing(tt: TT, s: TemplateSkipped): string | undefined {
  const parts = [
    s.members > 0 && tt("templates.skippedMembers", "{{count}} assignments were left out: those people can't open the new board.", { one: "One assignment was left out: that person can't open the new board.", count: s.members }),
    s.files > 0 && tt("templates.skippedFiles", "{{count}} files were left out: they are gone, or you can't open them.", { one: "One file was left out: it is gone, or you can't open it.", count: s.files }),
    s.extensions.length > 0 && tt("templates.skippedExtensions", "Turned off in this workspace: {{names}}.", { names: s.extensions.join(", ") }),
    s.relations > 0 && tt("templates.skippedLinks", "{{count}} links between cards were left out.", { one: "One link between cards was left out.", count: s.relations }),
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : undefined;
}

interface Props {
  workspaceId: string;
  /** The board a card template goes to (absent: the workspace's gallery). */
  board?: BoardDetail;
  listId?: string | null;
  canEdit: boolean;
  /** May make boards here (the workspace's gallery). */
  canCreate?: boolean;
  /** Which kind to show first. */
  kind?: "card" | "board";
  onCreatedCard?: (id: string) => void;
  onClose: () => void;
}

export default function TemplatesDialog({ workspaceId, board, listId, canEdit, canCreate = true, kind: initialKind, onCreatedCard, onClose }: Props) {
  const { t, tt } = useText();
  const categoryId = useId();
  const qc = useQueryClient();
  const [kind, setKind] = useState<"card" | "board">(initialKind ?? (board ? "card" : "board"));
  const [category, setCategory] = useState<string>("all");
  // One template at a time: looked at, used or edited. Null shows the gallery.
  const [open, setOpen] = useState<{ item: Item; as: "preview" | "use" | "edit"; from?: "preview" } | null>(null);
  const gallery = useRef<HTMLUListElement>(null);
  const query = useQuery({ queryKey: ["templates", workspaceId, "preview"], queryFn: () => v3.gallery(workspaceId), staleTime: 0 });
  const back = () => {
    if (!open) return;
    if (open.from) return setOpen({ item: open.item, as: open.from });
    setOpen(null);
    // Focus returns to the template that was open.
    requestAnimationFrame(() => gallery.current?.querySelector<HTMLElement>(`[data-template-id="${CSS.escape(open.item.id)}"] button`)?.focus());
  };
  const usable = (x: Item) => (x.kind === "board" ? canCreate : !!board && canEdit);
  const items: Item[] = useMemo(() => {
    const d = query.data;
    if (!d) return [];
    return [
      ...d.templates,
      ...d.starters.map((s) => ({ ...s, scope: "starter" as const, can_edit: false as const, owner_name: null, starter: true })),
    ].filter((x) => x.kind === kind);
  }, [query.data, kind]);
  const categories = [...new Set(items.map((i) => i.category))].sort();
  const shown = items.filter((i) => category === "all" || i.category === category);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["templates", workspaceId] });
  const scopeName = (s: string) =>
    s === "starter" ? tt("templates.starter", "Starter") : s === "workspace" ? tt("templates.workspace", "Workspace") : tt("templates.personal", "Only me");

  async function act(work: () => Promise<unknown>, done: string) {
    try {
      await work();
      toast.success(done);
      refresh();
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl" data-testid="templates-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LayoutTemplateIcon className="size-5" aria-hidden="true" />
            {tt("templates.title", "Templates")}
          </DialogTitle>
          <DialogDescription>{tt("templates.intro", "Start cards and boards from a template, or reuse your own.")}</DialogDescription>
          <HelpLink to="templates" about={tt("templates.title", "Templates")} className="-ms-2.5 w-fit" />
        </DialogHeader>
        {!open && (
        <>
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label={tt("templates.kind", "Template type")} className="flex rounded-lg bg-muted p-0.5">
            {(["card", "board"] as const).map((k) => (
              <button
                key={k}
                role="tab"
                type="button"
                aria-selected={kind === k}
                onClick={() => {
                  setKind(k);
                  setCategory("all");
                }}
                className={cn("h-8 rounded-md px-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring", kind === k ? "bg-background shadow-sm" : "text-muted-foreground")}
                data-testid={`templates-kind-${k}`}
              >
                {k === "card" ? tt("templates.cards", "Card templates") : tt("templates.boards", "Board templates")}
              </button>
            ))}
          </div>
          <div className="ms-auto flex items-center gap-2 text-sm">
            <label htmlFor={categoryId}>{tt("templates.category", "Category")}</label>
            <SelectField
              id={categoryId}
              size="sm"
              className="w-40"
              value={category}
              onValueChange={setCategory}
              options={[{ value: "all", label: tt("templates.all", "All") }, ...categories.map((c) => ({ value: c, label: c }))]}
              data-testid="templates-category"
            />
          </div>
        </div>
        {query.isPending && <p className="text-sm text-muted-foreground">{t("app.loading")}</p>}
        {query.data && shown.length === 0 && <p className="text-sm text-muted-foreground">{tt("templates.none", "No templates here yet.")}</p>}
        <ul ref={gallery} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="templates-list">
          {shown.map((x) => (
            <li key={x.id} className="grid content-between gap-2 rounded-xl border bg-card p-3" data-testid="template-item" data-template-name={x.name} data-template-id={x.id}>
              <div className="grid gap-1">
                <div className="flex items-start gap-2">
                  <span className="min-w-0 flex-1 font-medium" dir="auto">
                    {x.name}
                  </span>
                  <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{scopeName(x.scope)}</span>
                </div>
                <span className="text-xs text-muted-foreground">
                  {x.category}
                  {x.owner_name ? ` · ${x.owner_name}` : ""}
                </span>
                {x.description && <p className="line-clamp-3 text-sm text-muted-foreground">{x.description}</p>}
                {x.kind === "board" && (
                  <p className="line-clamp-2 text-xs text-muted-foreground">{(x.preview?.lists ?? []).map((l) => l.title).join(" · ")}</p>
                )}
              </div>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" onClick={() => setOpen({ item: x, as: "use" })} disabled={!usable(x)} data-testid="template-use">
                  {tt("templates.use", "Use")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setOpen({ item: x, as: "preview" })} data-testid="template-preview">
                  <EyeIcon aria-hidden="true" />
                  {tt("templates.preview", "Preview")}
                  <span className="sr-only">: {x.name}</span>
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={tt("templates.duplicate", "Duplicate {{name}}", { name: x.name })}
                  onClick={() => void act(() => v3.duplicateTemplate(workspaceId, x.id), tt("templates.duplicated", "A copy was added to your templates."))}
                  data-testid="template-duplicate"
                >
                  <CopyIcon aria-hidden="true" />
                </Button>
                {x.can_edit && !x.starter && (
                  <>
                    <Button size="icon-sm" variant="ghost" aria-label={tt("templates.edit", "Edit {{name}}", { name: x.name })} onClick={() => setOpen({ item: x, as: "edit" })} data-testid="template-edit">
                      <PencilIcon aria-hidden="true" />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={tt("templates.delete", "Delete {{name}}", { name: x.name })}
                      onClick={() => {
                        if (window.confirm(tt("templates.confirmDelete", "Delete the template “{{name}}”?", { name: x.name })))
                          void act(() => v3.deleteTemplate(workspaceId, x.id), tt("templates.deleted", "Template deleted."));
                      }}
                      data-testid="template-delete"
                    >
                      <Trash2Icon aria-hidden="true" />
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
        </>
        )}
        {open && (
          <Button variant="ghost" size="sm" className="-ms-2 w-fit pointer-coarse:h-11" onClick={back} data-testid="template-back">
            <ArrowLeftIcon className="rtl:rotate-180" aria-hidden="true" />
            {tt("templates.back", "Back")}
          </Button>
        )}
        {open?.as === "preview" && (
          <section className="grid gap-3" aria-label={tt("templates.previewOf", "Preview of {{name}}", { name: open.item.name })} data-testid="template-preview-pane">
            <div className="grid gap-0.5">
              <h3 className="text-base font-semibold" dir="auto">
                {open.item.name}
              </h3>
              <p className="text-xs text-muted-foreground">
                {scopeName(open.item.scope)} · {open.item.category}
              </p>
              {open.item.description && <p className="mt-1 text-sm text-muted-foreground">{open.item.description}</p>}
            </div>
            {open.item.preview ? (
              <>
                <BoardPicture preview={open.item.preview} />
                <BoardFacts preview={open.item.preview} />
              </>
            ) : (
              <CardOutline card={open.item.payload} />
            )}
            <div className="flex flex-wrap gap-2">
              <Button autoFocus className="pointer-coarse:h-11" disabled={!usable(open.item)} onClick={() => setOpen({ ...open, as: "use", from: "preview" })} data-testid="template-preview-use">
                {tt("templates.useThis", "Use template")}
              </Button>
              {open.item.can_edit && !open.item.starter && (
                <Button variant="outline" className="pointer-coarse:h-11" onClick={() => setOpen({ ...open, as: "edit", from: "preview" })}>
                  <PencilIcon aria-hidden="true" />
                  {tt("templates.editButton", "Edit")}
                </Button>
              )}
            </div>
            {open.item.kind === "card" && !board && <p className="text-xs text-muted-foreground">{tt("templates.cardNeedsBoard", "Open a board to make a card from it.")}</p>}
          </section>
        )}
        {open?.as === "use" && (
          <UseForm
            item={open.item}
            workspaceId={workspaceId}
            board={board}
            listId={listId}
            onDone={(result) => {
              setOpen(null);
              if (result.card) {
                onClose();
                onCreatedCard?.(result.card);
              } else if (result.board) {
                void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
                onClose();
                navigate(`/w/${workspaceId}/b/${result.board}`);
              }
            }}
            onCancel={back}
          />
        )}
        {open?.as === "edit" && (
          <EditForm
            template={open.item as Template}
            onSave={async (body) => {
              await act(() => v3.updateTemplate(workspaceId, open.item.id, body), tt("templates.saved", "Template saved."));
              setOpen(null);
            }}
            onCancel={back}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function UseForm({
  item,
  workspaceId,
  board,
  listId,
  onDone,
  onCancel,
}: {
  item: Item;
  workspaceId: string;
  board?: BoardDetail;
  listId?: string | null;
  onDone: (r: { card?: string; board?: string }) => void;
  onCancel: () => void;
}) {
  const { t, tt } = useText();
  const listFieldId = useId();
  const lists = [...(board?.lists ?? [])].sort((a, b) => (a.position < b.position ? -1 : 1));
  const [title, setTitle] = useState(item.kind === "card" ? (item.payload.title ?? item.name) : item.name);
  const [list, setList] = useState(listId ?? lists[0]?.id ?? "");
  // A board template holds these only because someone asked for them.
  const has = item.preview;
  const [opts, setOpts] = useState({ assignees: !!has?.assignees, dates: !!has?.dates, attachments: !!has?.attachments });
  const [withCards, setWithCards] = useState(true);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="grid gap-3 rounded-xl border bg-muted/40 p-3"
      data-testid="template-use-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          if (item.kind === "card" && board) {
            const r = await v3.useCardTemplate(workspaceId, item.id, { board_id: board.id, list_id: list, title, options: { ...opts, timezone: userZone() } });
            toast.success(tt("templates.cardCreated", "Card created from “{{name}}”.", { name: item.name }));
            onDone({ card: r.card_id });
          } else {
            const r = await v3.useBoardTemplate(workspaceId, item.id, { title, with_cards: withCards, options: { ...opts, timezone: userZone() } });
            const description = missing(tt, r.skipped);
            toast.success(tt("templates.boardCreated", "Board created from “{{name}}”.", { name: item.name }), { description, duration: description ? 12_000 : undefined });
            onDone({ board: r.board.id });
          }
        } catch (err) {
          toast.error(errorMessage(t, err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3 className="text-sm font-semibold">{tt("templates.useTitle", "Use “{{name}}”", { name: item.name })}</h3>
      <label className="grid gap-1 text-sm">
        {item.kind === "card" ? tt("templates.cardTitle", "Card title") : tt("templates.boardTitle", "Board name")}
        <Input autoFocus value={title} required maxLength={item.kind === "card" ? 512 : 120} onChange={(e) => setTitle(e.target.value)} data-testid="template-use-title" />
      </label>
      {item.kind === "card" ? (
        <>
          <div className="grid gap-1 text-sm">
            <label htmlFor={listFieldId}>{tt("templates.list", "List")}</label>
            <SelectField id={listFieldId} size="sm" value={list} onValueChange={setList} options={lists.map((l) => ({ value: l.id, label: l.title }))} data-testid="template-use-list" />
          </div>
          <fieldset className="grid gap-1 text-sm">
            <legend className="mb-1">{tt("templates.alsoCopy", "Also copy")}</legend>
            {(
              [
                ["assignees", tt("templates.copyMembers", "Members (only people who can open this board)")],
                ["dates", tt("templates.copyDates", "Dates (counted from today)")],
                ["attachments", tt("templates.copyAttachments", "Attachments")],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="flex items-center gap-2">
                <input type="checkbox" checked={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} data-testid={`template-copy-${k}`} />
                {label}
              </label>
            ))}
          </fieldset>
        </>
      ) : (
        !!has?.cards && (
          <fieldset className="grid gap-1 text-sm">
            <legend className="sr-only">{tt("templates.include", "Include")}</legend>
            <label className="flex items-center gap-2 pointer-coarse:min-h-11">
              <input type="checkbox" checked={withCards} onChange={(e) => setWithCards(e.target.checked)} data-testid="template-with-cards" />
              {tt("templates.withCards", "Include the {{count}} cards", { one: "Include the card", count: has.cards })}
            </label>
            {withCards &&
              (
                [
                  ["assignees", tt("templates.copyMembers", "Members (only people who can open this board)")],
                  ["dates", tt("templates.copyDates", "Dates (counted from today)")],
                  ["attachments", tt("templates.copyAttachments", "Attachments")],
                ] as const
              )
                .filter(([k]) => has[k])
                .map(([k, label]) => (
                  <label key={k} className="ms-6 flex items-center gap-2 pointer-coarse:min-h-11">
                    <input type="checkbox" checked={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} data-testid={`template-with-${k}`} />
                    {label}
                  </label>
                ))}
          </fieldset>
        )
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !title.trim() || (item.kind === "card" && !list)} data-testid="template-use-create">
          {item.kind === "card" ? tt("templates.createCard", "Create card") : tt("templates.createBoard", "Create board")}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {tt("common.cancel", "Cancel")}
        </Button>
      </div>
    </form>
  );
}

function EditForm({
  template,
  onSave,
  onCancel,
}: {
  template: Template;
  onSave: (body: { name: string; category: string; description: string; scope: "personal" | "workspace"; payload?: unknown }) => Promise<void>;
  onCancel: () => void;
}) {
  const { tt } = useText();
  const [name, setName] = useState(template.name);
  const [category, setCategory] = useState(template.category);
  const [description, setDescription] = useState(template.description);
  const [scope, setScope] = useState(template.scope);
  const [cardTitle, setCardTitle] = useState(template.payload.title ?? "");
  const [cardBody, setCardBody] = useState(template.payload.description ?? "");
  return (
    <form
      className="grid gap-3 rounded-xl border bg-muted/40 p-3"
      data-testid="template-edit-form"
      onSubmit={(e) => {
        e.preventDefault();
        const payload = template.kind === "card" ? { ...template.payload, title: cardTitle, description: cardBody } : undefined;
        void onSave({ name, category, description, scope, payload });
      }}
    >
      <h3 className="text-sm font-semibold">{tt("templates.editTitle", "Edit template")}</h3>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          {tt("templates.name", "Name")}
          <Input value={name} required maxLength={100} onChange={(e) => setName(e.target.value)} data-testid="template-edit-name" />
        </label>
        <label className="grid gap-1 text-sm">
          {tt("templates.category", "Category")}
          <Input value={category} required maxLength={40} onChange={(e) => setCategory(e.target.value)} />
        </label>
      </div>
      <label className="grid gap-1 text-sm">
        {tt("templates.description", "Description")}
        <Input value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {template.kind === "card" && (
        <>
          <label className="grid gap-1 text-sm">
            {tt("templates.cardTitle", "Card title")}
            <Input value={cardTitle} required maxLength={512} onChange={(e) => setCardTitle(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">
            {tt("templates.cardDescription", "Card description")}
            <textarea className="min-h-20 rounded-md border border-input bg-background p-2 text-sm" value={cardBody} onChange={(e) => setCardBody(e.target.value)} />
          </label>
        </>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={scope === "workspace"} onChange={(e) => setScope(e.target.checked ? "workspace" : "personal")} />
        {tt("templates.shareWorkspace", "Share with the workspace (otherwise only you see it)")}
      </label>
      <div className="flex gap-2">
        <Button type="submit" data-testid="template-edit-save">
          {tt("templates.saveChanges", "Update template")}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {tt("common.cancel", "Cancel")}
        </Button>
      </div>
    </form>
  );
}
